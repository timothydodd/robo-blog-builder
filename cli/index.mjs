#!/usr/bin/env node
// robo-blog-builder CLI
//
// Commands: build | dev | preview | publish | import-ghost | optimize-images
//
// First-run setup is handled by the editor UI (run `dev` and open the browser).
// This CLI just drives the build pipeline, preview, and publish plugins.
//
// Looks for robo-blog.config.mjs in cwd (or ROBO_BLOG_CONFIG env). When no
// config file exists, sensible defaults are used (./content, ./site, etc.)
// so Docker users who mount volumes at conventional paths don't need one.

import fs from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILDER_ROOT = path.resolve(__dirname, "..");

const DEFAULTS = {
  contentDir: "./content",
  outDir: "./site",
  previewPort: 4000,
  editorPort: 5174,
  uiPort: 5173,
  publish: [],
};

async function resolveConfig() {
  const cwd = process.cwd();
  const candidates = [];
  if (process.env.ROBO_BLOG_CONFIG) {
    candidates.push(path.resolve(cwd, process.env.ROBO_BLOG_CONFIG));
  }
  candidates.push(path.resolve(cwd, "robo-blog.config.mjs"));

  for (const c of candidates) {
    try {
      await fs.access(c);
      const mod = await import(pathToFileURL(c).href);
      const raw = mod.default || mod;
      const baseDir = path.dirname(c);
      return {
        ...DEFAULTS,
        ...raw,
        contentDir: path.resolve(baseDir, raw.contentDir || DEFAULTS.contentDir),
        outDir: path.resolve(baseDir, raw.outDir || DEFAULTS.outDir),
        _configPath: c,
        _configDir: baseDir,
      };
    } catch { /* try next */ }
  }

  // No config file — fall back to cwd-relative defaults. Good enough for
  // `cd some-site && npx robo-blog build` when the site is conventional.
  return {
    ...DEFAULTS,
    contentDir: path.resolve(cwd, DEFAULTS.contentDir),
    outDir: path.resolve(cwd, DEFAULTS.outDir),
    _configPath: null,
    _configDir: cwd,
  };
}

function spawnNode(script, args = [], opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      stdio: "inherit",
      ...opts,
    });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (signal) return reject(new Error(`killed by ${signal}`));
      if (code !== 0) return reject(new Error(`exit ${code}`));
      resolve();
    });
  });
}

function spawnShell(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, {
      stdio: "inherit",
      shell: process.platform === "win32",
      ...opts,
    });
    child.on("error", reject);
    child.on("exit", (code, signal) => {
      if (signal) return reject(new Error(`killed by ${signal}`));
      if (code !== 0) return reject(new Error(`exit ${code}`));
      resolve();
    });
  });
}

// ---------------------------------------------------------------------------

async function cmdBuild(config) {
  const { build } = await import(pathToFileURL(path.join(BUILDER_ROOT, "core", "build.mjs")).href);
  await build({
    contentDir: config.contentDir,
    outDir: config.outDir,
    templatesDir: config.templatesDir,
    assetsDir: config.assetsDir,
    postsPerPage: config.postsPerPage,
  });
}

async function cmdDev(config) {
  const editorDir = path.join(BUILDER_ROOT, "editor");
  // Delegate to the editor's own dev script (concurrently runs server + vite).
  // Pass config path through env so the server picks up the consumer's paths.
  const env = {
    ...process.env,
    ROBO_BLOG_CONFIG: config._configPath || "",
    EDITOR_PORT: String(config.editorPort),
    VITE_UI_PORT: String(config.uiPort),
  };
  const npm = process.platform === "win32" ? "npm.cmd" : "npm";
  await spawnShell(npm, ["--prefix", editorDir, "run", "dev"], { env });
}

async function cmdPreview(config) {
  try { await fs.access(config.outDir); }
  catch {
    console.error(`Output directory not found: ${config.outDir}`);
    console.error("Run `robo-blog build` first.");
    process.exit(1);
  }

  // Serve in-process via Fastify rather than shelling out to `npx serve` —
  // avoids the Windows `spawn EINVAL` on .cmd files and skips the npx install
  // step. Fastify + @fastify/static are declared as deps at the root.
  const { default: Fastify } = await import("fastify");
  const fastifyStatic = (await import("@fastify/static")).default;

  const app = Fastify({ logger: false });
  await app.register(fastifyStatic, {
    root: path.resolve(config.outDir),
    prefix: "/",
    index: "index.html",
    redirect: true,
  });

  const host = process.env.HOST || "127.0.0.1";
  try {
    await app.listen({ port: config.previewPort, host });
  } catch (e) {
    if (e.code === "EADDRINUSE") {
      console.error(`Port ${config.previewPort} is already in use.`);
      process.exit(1);
    }
    throw e;
  }

  console.log(`Serving ${config.outDir} on http://localhost:${config.previewPort}/`);
  console.log("Press Ctrl+C to stop.");

  const shutdown = async () => { await app.close().catch(() => {}); process.exit(0); };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

async function cmdPublish(config) {
  const plugins = Array.isArray(config.publish) ? config.publish : [];
  if (plugins.length === 0) {
    console.log("No publish plugins configured in robo-blog.config.mjs — nothing to do.");
    return;
  }

  const ctx = {
    contentDir: config.contentDir,
    outDir: config.outDir,
    configDir: config._configDir,
    logger: {
      info:  (msg) => console.log(`[publish] ${msg}`),
      warn:  (msg) => console.warn(`[publish] ${msg}`),
      error: (msg) => console.error(`[publish] ${msg}`),
    },
  };

  for (const plugin of plugins) {
    if (typeof plugin?.publish !== "function") {
      console.warn(`[publish] skipping plugin without publish() fn: ${plugin?.name || "(anonymous)"}`);
      continue;
    }
    const name = plugin.name || "(anonymous)";
    console.log(`\n→ ${name}`);
    await plugin.publish(ctx);
  }
}

async function cmdImportGhost(config, extraArgs) {
  const script = path.join(BUILDER_ROOT, "tools", "import-ghost.mjs");
  await spawnNode(script, extraArgs, {
    cwd: config._configDir,
    env: { ...process.env, ROBO_BLOG_CONTENT_DIR: config.contentDir },
  });
}

async function cmdOptimizeImages(config, extraArgs) {
  const script = path.join(BUILDER_ROOT, "tools", "optimize-images.mjs");
  await spawnNode(script, extraArgs, {
    cwd: config._configDir,
    env: { ...process.env, ROBO_BLOG_CONTENT_DIR: config.contentDir },
  });
}

// ---------------------------------------------------------------------------

// Build requires site.json to exist — everything downstream reads it. If it's
// missing, direct the user to run the editor and complete setup there.
async function requireSiteJson(config) {
  const siteJson = path.join(config.contentDir, "site.json");
  try { await fs.access(siteJson); return true; } catch {
    console.error(`content/site.json not found at ${siteJson}`);
    console.error("Run `npm run dev` and open the editor — it will walk you through setup.");
    return false;
  }
}

function usage() {
  console.log(`robo-blog-builder

Usage:
  robo-blog <command> [args]

Commands:
  build              Render content/ → site/
  dev                Start the local editor (Fastify + Vite)
  preview            Serve site/ on the configured preview port
  publish            Run all configured publish plugins in order
  import-ghost       Import a Ghost JSON export into content/
  optimize-images    Re-encode/resize oversized images under content/images/
  help               Show this message
`);
}

const [, , cmd, ...rest] = process.argv;

try {
  const config = await resolveConfig();

  switch (cmd) {
    case "build":
      if (!(await requireSiteJson(config))) process.exit(1);
      await cmdBuild(config); break;
    case "dev":              await cmdDev(config); break;
    case "preview":          await cmdPreview(config); break;
    case "publish":          await cmdPublish(config); break;
    case "import-ghost":     await cmdImportGhost(config, rest); break;
    case "optimize-images":  await cmdOptimizeImages(config, rest); break;
    case "help":
    case "--help":
    case "-h":
    case undefined:
      usage();
      break;
    default:
      console.error(`Unknown command: ${cmd}`);
      usage();
      process.exit(1);
  }
} catch (err) {
  console.error(err.stack || err.message || err);
  process.exit(1);
}
