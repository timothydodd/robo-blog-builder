import Fastify from "fastify";
import multipart from "@fastify/multipart";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BUILDER_ROOT = path.resolve(__dirname, "..", "..");

// Config resolution order:
//   1. ROBO_BLOG_CONFIG env var (absolute or relative to cwd)
//   2. ./robo-blog.config.mjs in cwd
//   3. fallback defaults: ./content, ./site, previewPort 4000
async function loadConfig() {
  const cwd = process.cwd();
  const candidates = [];
  if (process.env.ROBO_BLOG_CONFIG) {
    candidates.push(path.resolve(cwd, process.env.ROBO_BLOG_CONFIG));
  }
  candidates.push(path.resolve(cwd, "robo-blog.config.mjs"));

  for (const c of candidates) {
    try {
      await fs.access(c);
      const mod = await import(`file://${c}`);
      const cfg = mod.default || mod;
      return {
        contentDir: path.resolve(path.dirname(c), cfg.contentDir || "./content"),
        outDir: path.resolve(path.dirname(c), cfg.outDir || "./site"),
        previewPort: cfg.previewPort || 4000,
        editorPort: cfg.editorPort || 5174,
        autoStartPreview: cfg.autoStartPreview !== false,
        _configPath: c,
        _configDir: path.dirname(c),
      };
    } catch { /* try next */ }
  }
  return {
    contentDir: path.resolve(cwd, "content"),
    outDir: path.resolve(cwd, "site"),
    previewPort: 4000,
    editorPort: 5174,
    autoStartPreview: true,
    _configPath: null,
    _configDir: cwd,
  };
}

const CONFIG = await loadConfig();
const CONTENT = CONFIG.contentDir;
const SITE = CONFIG.outDir;
const POSTS = path.join(CONTENT, "posts");
const DRAFTS = path.join(CONTENT, "drafts");
const PAGES = path.join(CONTENT, "pages");
const IMAGES = path.join(CONTENT, "images");
const TAGS_FILE = path.join(CONTENT, "tags.json");
const SITE_FILE = path.join(CONTENT, "site.json");

console.log(`[editor] content = ${CONTENT}`);
console.log(`[editor] out     = ${SITE}`);
if (CONFIG._configPath) console.log(`[editor] config  = ${CONFIG._configPath}`);

const fastify = Fastify({ logger: { level: "info" } });
// Ghost JSON exports can run 50+ MB on mature blogs; the editor is local so a
// generous ceiling is fine.
await fastify.register(multipart, { limits: { fileSize: 100 * 1024 * 1024 } });

fastify.register(async (f) => {
  const st = await import("@fastify/static");
  await fs.mkdir(IMAGES, { recursive: true });
  await f.register(st.default, { root: IMAGES, prefix: "/images/", decorateReply: false });
});

const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

async function readJson(file, fallback) {
  try { return JSON.parse(await fs.readFile(file, "utf8")); }
  catch (e) { if (e.code === "ENOENT" && fallback !== undefined) return fallback; throw e; }
}
async function writeJson(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(data, null, 2) + "\n");
}

function assertSlug(slug) {
  if (!slug || !SLUG_RE.test(slug)) {
    const e = new Error(`Invalid slug: ${slug}`); e.statusCode = 400; throw e;
  }
}

async function listJson(dir) {
  try {
    const files = await fs.readdir(dir);
    const records = [];
    for (const f of files) {
      if (!f.endsWith(".json")) continue;
      const p = path.join(dir, f);
      const r = await readJson(p);
      records.push(r);
    }
    return records;
  } catch (e) { if (e.code === "ENOENT") return []; throw e; }
}

function summary(p) {
  return {
    slug: p.slug, title: p.title, status: p.status,
    published_at: p.published_at, updated_at: p.updated_at,
    feature_image: p.feature_image || null,
    featured: !!p.featured,
    tags: p.tags || [],
    excerpt: p.excerpt || null,
  };
}

// ---------------------------------------------------------------------------
// Posts
// ---------------------------------------------------------------------------

function postDirFor(status) { return status === "draft" ? DRAFTS : POSTS; }

async function findPostFile(slug) {
  for (const dir of [POSTS, DRAFTS]) {
    const p = path.join(dir, `${slug}.json`);
    try { await fs.access(p); return p; } catch { /* try next */ }
  }
  return null;
}

fastify.get("/api/posts", async () => {
  const all = [...(await listJson(POSTS)), ...(await listJson(DRAFTS))];
  all.sort((a, b) => new Date(b.updated_at || b.published_at || 0) - new Date(a.updated_at || a.published_at || 0));
  return all.map(summary);
});

fastify.get("/api/posts/:slug", async (req) => {
  assertSlug(req.params.slug);
  const f = await findPostFile(req.params.slug);
  if (!f) { const e = new Error("Not found"); e.statusCode = 404; throw e; }
  return await readJson(f);
});

fastify.put("/api/posts/:slug", async (req) => {
  assertSlug(req.params.slug);
  const body = req.body || {};
  const origSlug = req.params.slug;
  const newSlug = body.slug || origSlug;
  assertSlug(newSlug);

  const now = new Date().toISOString();
  const record = { ...body, slug: newSlug, updated_at: now };
  if (!record.created_at) record.created_at = now;
  if (record.status === "published" && !record.published_at) record.published_at = now;

  const targetDir = postDirFor(record.status);
  const origFile = await findPostFile(origSlug);
  const newFile = path.join(targetDir, `${newSlug}.json`);

  if (origSlug !== newSlug || (origFile && origFile !== newFile)) {
    try {
      await fs.access(newFile);
      const e = new Error(`Slug ${newSlug} already exists at ${path.relative(CONTENT, newFile)}`);
      e.statusCode = 409; throw e;
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
  }
  if (origFile && origFile !== newFile) {
    try { await fs.unlink(origFile); } catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  await writeJson(newFile, record);
  return record;
});

fastify.post("/api/posts", async (req) => {
  const body = req.body || {};
  const slug = body.slug || `post-${Date.now()}`;
  assertSlug(slug);
  const now = new Date().toISOString();
  const record = {
    title: "Untitled",
    status: "draft",
    feature_image: null,
    feature_image_alt: null,
    feature_image_caption: null,
    excerpt: null,
    tags: [],
    featured: false,
    content: "",
    ...body,
    slug,
    created_at: now,
    updated_at: now,
  };
  const existing = await findPostFile(slug);
  if (existing) {
    const e = new Error(`Slug ${slug} exists`); e.statusCode = 409; throw e;
  }
  await writeJson(path.join(postDirFor(record.status), `${slug}.json`), record);
  return record;
});

fastify.delete("/api/posts/:slug", async (req, reply) => {
  assertSlug(req.params.slug);
  const f = await findPostFile(req.params.slug);
  if (!f) { reply.code(404); return { error: "Not found" }; }
  await fs.unlink(f);
  reply.code(204).send();
});

// ---------------------------------------------------------------------------
// Pages
// ---------------------------------------------------------------------------

fastify.get("/api/pages", async () => {
  const all = await listJson(PAGES);
  all.sort((a, b) => (a.title || "").localeCompare(b.title || ""));
  return all.map(summary);
});
fastify.get("/api/pages/:slug", async (req) => {
  assertSlug(req.params.slug);
  return await readJson(path.join(PAGES, `${req.params.slug}.json`));
});
fastify.put("/api/pages/:slug", async (req) => {
  assertSlug(req.params.slug);
  const body = req.body || {};
  const newSlug = body.slug || req.params.slug;
  assertSlug(newSlug);
  const now = new Date().toISOString();
  const record = { ...body, slug: newSlug, updated_at: now };
  if (!record.created_at) record.created_at = now;
  const origPath = path.join(PAGES, `${req.params.slug}.json`);
  const newPath = path.join(PAGES, `${newSlug}.json`);
  if (req.params.slug !== newSlug) {
    try { await fs.unlink(origPath); } catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  await writeJson(newPath, record);
  return record;
});
fastify.post("/api/pages", async (req) => {
  const body = req.body || {};
  const slug = body.slug || `page-${Date.now()}`;
  assertSlug(slug);
  const now = new Date().toISOString();
  const record = {
    title: "Untitled Page", status: "published",
    feature_image: null, feature_image_alt: null, feature_image_caption: null,
    excerpt: null, content: "",
    ...body,
    slug, created_at: now, updated_at: now,
  };
  await writeJson(path.join(PAGES, `${slug}.json`), record);
  return record;
});
fastify.delete("/api/pages/:slug", async (req, reply) => {
  assertSlug(req.params.slug);
  await fs.unlink(path.join(PAGES, `${req.params.slug}.json`));
  reply.code(204).send();
});

// ---------------------------------------------------------------------------
// Tags
// ---------------------------------------------------------------------------

fastify.get("/api/tags", async () => await readJson(TAGS_FILE, []));
fastify.put("/api/tags", async (req) => {
  const body = req.body;
  if (!Array.isArray(body)) { const e = new Error("Body must be an array of tags"); e.statusCode = 400; throw e; }
  for (const t of body) if (!t.slug || !t.name) { const e = new Error("Each tag needs slug + name"); e.statusCode = 400; throw e; }
  const sorted = [...body].sort((a, b) => a.slug.localeCompare(b.slug));
  await writeJson(TAGS_FILE, sorted);
  return sorted;
});

// ---------------------------------------------------------------------------
// Site settings
// ---------------------------------------------------------------------------

fastify.get("/api/site", async () => await readJson(SITE_FILE));
fastify.put("/api/site", async (req) => {
  const body = req.body || {};
  await writeJson(SITE_FILE, body);
  return body;
});

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

fastify.get("/api/images", async () => {
  const out = [];
  async function walk(dir, rel = "") {
    let entries;
    try { entries = await fs.readdir(dir, { withFileTypes: true }); } catch (e) { if (e.code === "ENOENT") return; throw e; }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      const r = path.posix.join(rel, ent.name);
      if (ent.isDirectory()) await walk(full, r);
      else if (/\.(png|jpe?g|gif|webp|svg|avif)$/i.test(ent.name)) {
        const stat = await fs.stat(full);
        const p = `/images/${r}`;
        out.push({ path: p, url: p, size: stat.size, mtime: stat.mtime.toISOString() });
      }
    }
  }
  await walk(IMAGES);
  out.sort((a, b) => b.mtime.localeCompare(a.mtime));
  return out;
});

fastify.post("/api/images", async (req) => {
  const parts = req.parts();
  const uploaded = [];
  const now = new Date();
  const y = String(now.getFullYear());
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const targetDir = path.join(IMAGES, y, m);
  await fs.mkdir(targetDir, { recursive: true });

  for await (const part of parts) {
    if (part.type !== "file") continue;
    const ext = path.extname(part.filename || "").toLowerCase() || ".bin";
    const base = path.basename(part.filename || "file", ext)
      .toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "img";
    const filename = `${base}-${randomUUID().slice(0, 8)}${ext}`;
    const full = path.join(targetDir, filename);
    await fs.writeFile(full, await part.toBuffer());
    const p = `/images/${y}/${m}/${filename}`;
    uploaded.push({ path: p, url: p });
  }
  return uploaded;
});

fastify.delete("/api/images/*", async (req, reply) => {
  const rel = req.params["*"] || "";
  if (rel.includes("..")) { reply.code(400); return { error: "bad path" }; }
  const full = path.join(IMAGES, rel);
  if (!full.startsWith(IMAGES + path.sep)) { reply.code(400); return { error: "bad path" }; }
  await fs.unlink(full);
  reply.code(204).send();
});

// ---------------------------------------------------------------------------
// Setup — first-run wizard endpoints. The editor UI checks /api/setup/status
// on load; if not initialized, it renders the Setup route instead of the
// normal editor. POST /api/setup writes site.json + directory skeleton; the
// Ghost import route streams progress via SSE so the UI can show live output.
// ---------------------------------------------------------------------------

function isInitialized() {
  return fs.access(SITE_FILE).then(() => true, () => false);
}

fastify.get("/api/setup/status", async () => ({
  initialized: await isInitialized(),
  contentDir: CONTENT,
  outDir: SITE,
}));

fastify.post("/api/setup", async (req, reply) => {
  if (await isInitialized()) {
    reply.code(409);
    return { error: "already initialized — delete content/site.json to re-run setup" };
  }

  const body = req.body || {};
  const {
    title,
    description = null,
    url,
    author = null,
    accent_color = "#C2368F",
    initial = "blank",           // "blank" | "ghost" | "keep"
    createSamplePost = true,
    publish = null,              // null | { mode: "commit"|"commit-push", remote?, branch? }
  } = body;

  if (!title || typeof title !== "string") { reply.code(400); return { error: "title required" }; }
  if (!url || !/^https?:\/\//i.test(url)) { reply.code(400); return { error: "url must start with http(s)://" }; }
  if (!/^#[0-9a-fA-F]{3,8}$/.test(accent_color)) { reply.code(400); return { error: "accent_color must be a hex color" }; }
  if (!["blank", "ghost", "keep"].includes(initial)) { reply.code(400); return { error: "invalid initial" }; }

  // Make sure the skeleton exists — for "keep" the user may already have
  // populated these, but creating empty dirs is idempotent.
  for (const sub of ["posts", "pages", "drafts", "images"]) {
    await fs.mkdir(path.join(CONTENT, sub), { recursive: true });
  }

  // Only write site.json when we're *not* keeping existing content — otherwise
  // we'd overwrite whatever they already put there.
  if (initial !== "keep") {
    const site = {
      title,
      description,
      meta_title: null,
      meta_description: null,
      url,
      accent_color,
      icon: null,
      cover_image: null,
      logo: null,
      locale: "en-US",
      timezone: "America/New_York",
      author: author ? { name: author, avatar: null, bio: null, url: null } : null,
      twitter: null,
      facebook: null,
      navigation: [],
      secondary_navigation: [],
      code_injection_head: null,
      code_injection_foot: null,
    };
    await writeJson(SITE_FILE, site);

    // tags.json only needs to exist if it doesn't already.
    try { await fs.access(TAGS_FILE); } catch { await writeJson(TAGS_FILE, []); }

    if (initial === "blank" && createSamplePost) {
      const samplePath = path.join(POSTS, "hello-world.json");
      try { await fs.access(samplePath); }
      catch {
        const now = new Date().toISOString();
        await writeJson(samplePath, {
          title: "Hello, world",
          slug: "hello-world",
          status: "published",
          published_at: now,
          updated_at: now,
          created_at: now,
          feature_image: null,
          feature_image_alt: null,
          feature_image_caption: null,
          excerpt: "The first post on your new blog.",
          tags: [],
          featured: false,
          content: [
            `# Hello from ${title}`,
            "",
            author ? `Written by **${author}**.` : "",
            "",
            "This is a sample post the setup wizard created. Edit or delete it from the editor.",
            "",
            "## What's next",
            "",
            "- Drop images under `content/images/` — the editor uploads there automatically.",
            "- Click **Build site** in the sidebar to render everything to `/site/`.",
            "- Click **Start preview** (or it auto-starts) to see the result at http://localhost:4000.",
            "",
          ].filter(l => l !== "").join("\n") + "\n",
        });
      }
    }
  }

  // Publish config. Only write robo-blog.config.mjs if the user picked a
  // publish mode — otherwise leave defaults in the CLI take over.
  if (publish && publish.mode) {
    const configPath = path.join(CONFIG._configDir, "robo-blog.config.mjs");
    const push = publish.mode === "commit-push" ? "true" : "false";
    const remote = publish.remote && publish.remote !== "origin" ? `\n      remote: ${JSON.stringify(publish.remote)},` : "";
    const branch = publish.branch ? `\n      branch: ${JSON.stringify(publish.branch)},` : "";
    const body = `// Generated by setup wizard. Edit freely — nothing regenerates this.
import gitCommit from "./plugins/git-commit.mjs";

export default {
  // contentDir, outDir, and ports use sensible defaults — override here if you need to.
  autoStartPreview: true,
  publish: [
    gitCommit({
      paths: ["content", "site"],
      message: "publish",
      push: ${push},${remote}${branch}
    }),
  ],
};
`;
    await fs.writeFile(configPath, body);
  }

  return { ok: true, initialized: true };
});

// Ghost import: multipart upload of the JSON file + source URL, spawned as
// an SSE stream so the UI can show live progress (image downloads, etc.).
fastify.post("/api/setup/import-ghost", { logLevel: "warn" }, async (req, reply) => {
  // Read the multipart stream: one file part plus a couple of text fields.
  let exportPath = null;
  let sourceUrl = null;
  let targetUrl = null;
  try {
    const parts = req.parts();
    for await (const part of parts) {
      if (part.type === "file") {
        const tmpDir = path.join(CONTENT, ".tmp");
        await fs.mkdir(tmpDir, { recursive: true });
        exportPath = path.join(tmpDir, `ghost-${Date.now()}.json`);
        await fs.writeFile(exportPath, await part.toBuffer());
      } else {
        if (part.fieldname === "sourceUrl") sourceUrl = part.value;
        if (part.fieldname === "targetUrl") targetUrl = part.value;
      }
    }
  } catch (e) {
    reply.code(400); return { error: e.message || "bad multipart body" };
  }

  if (!exportPath) { reply.code(400); return { error: "Ghost JSON file is required" }; }
  if (!sourceUrl || !/^https?:\/\//i.test(sourceUrl)) {
    reply.code(400); return { error: "sourceUrl must start with http(s)://" };
  }

  reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });
  reply.hijack();

  const send = (type, data) => reply.raw.write(`data: ${JSON.stringify({ type, data })}\n\n`);
  const t0 = Date.now();
  send("start", { time: new Date().toISOString() });

  const script = path.join(BUILDER_ROOT, "tools", "import-ghost.mjs");
  const child = spawn(process.execPath, [script, exportPath], {
    cwd: CONFIG._configDir,
    env: {
      ...process.env,
      FORCE_COLOR: "0",
      ROBO_BLOG_CONTENT_DIR: CONTENT,
      GHOST_SOURCE_URL: sourceUrl,
      IMPORT_TARGET_URL: targetUrl || sourceUrl,
    },
  });

  child.stdout.on("data", (d) => send("stdout", d.toString()));
  child.stderr.on("data", (d) => send("stderr", d.toString()));
  child.on("error", (e) => send("error", e.message));
  child.on("exit", async (code) => {
    // Best-effort cleanup of the uploaded temp file.
    try { await fs.unlink(exportPath); } catch {}
    send("done", { code, duration_ms: Date.now() - t0 });
    reply.raw.end();
  });

  req.raw.on("close", () => {
    if (!child.killed && child.exitCode === null) child.kill();
  });
});

// ---------------------------------------------------------------------------
// Build — SSE stream of the build CLI's stdout/stderr
// ---------------------------------------------------------------------------

let buildRunning = false;

fastify.get("/api/build", { logLevel: "warn" }, (req, reply) => {
  if (buildRunning) {
    reply.code(409).send({ error: "A build is already running" });
    return;
  }
  buildRunning = true;

  reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });
  reply.hijack();

  const send = (type, data) => {
    reply.raw.write(`data: ${JSON.stringify({ type, data })}\n\n`);
  };

  const t0 = Date.now();
  send("start", { time: new Date().toISOString() });

  const cliPath = path.join(BUILDER_ROOT, "cli", "index.mjs");
  const child = spawn(process.execPath, [cliPath, "build"], {
    cwd: CONFIG._configDir,
    env: { ...process.env, FORCE_COLOR: "0" },
  });

  child.stdout.on("data", (d) => send("stdout", d.toString()));
  child.stderr.on("data", (d) => send("stderr", d.toString()));
  child.on("error", (e) => { send("error", e.message); });
  child.on("exit", (code) => {
    send("done", { code, duration_ms: Date.now() - t0 });
    reply.raw.end();
    buildRunning = false;
  });

  req.raw.on("close", () => {
    if (!child.killed && child.exitCode === null) child.kill();
    buildRunning = false;
  });
});

fastify.get("/api/build/status", async () => ({ running: buildRunning }));

// ---------------------------------------------------------------------------
// Preview — in-process static server bound to previewPort. start/stop/status.
// Calling start while one is running is a no-op and returns the existing
// instance.
// ---------------------------------------------------------------------------

// In-process preview: a second Fastify app that serves SITE on previewPort.
// Previously we spawned `npx serve` — that hit spawn EINVAL on Windows with
// Node 20+ (CVE-2024-27980 fix blocks .cmd spawns without shell:true) and
// added an npx install step to every start. Running in-process is simpler,
// cross-platform, and starts instantly.

let previewApp = null;
let previewStartedAt = null;

function previewUrl() { return `http://localhost:${CONFIG.previewPort}/`; }

function previewState() {
  return {
    running: !!previewApp,
    url: previewApp ? previewUrl() : null,
    port: CONFIG.previewPort,
    started_at: previewStartedAt,
  };
}

async function startPreview() {
  if (previewApp) return previewState();
  try { await fs.access(SITE); }
  catch {
    const e = new Error(`Output directory does not exist: ${SITE}. Run a build first.`);
    e.statusCode = 409; throw e;
  }

  const st = await import("@fastify/static");
  const app = Fastify({ logger: false });
  await app.register(st.default, {
    root: SITE,
    prefix: "/",
    index: "index.html",
    // Redirect /foo to /foo/ so the builder's per-post dirs resolve cleanly.
    redirect: true,
  });

  // Catch-all: if a request for /foo/ didn't match a file, try /foo/index.html
  // (this is usually picked up by the `index` option above, but having the
  // fallback makes the behavior predictable for weirdly-cased paths).
  app.setNotFoundHandler(async (req, reply) => {
    reply.code(404).type("text/html").send(`<!doctype html><meta charset=utf-8>
<title>Not found</title><body style="font:14px system-ui;padding:2rem">
<h1>404</h1><p>No file at <code>${req.url}</code> in <code>${SITE}</code>.</p>
</body>`);
  });

  const host = process.env.HOST || "127.0.0.1";
  try {
    await app.listen({ port: CONFIG.previewPort, host });
  } catch (e) {
    // Surface a cleaner message if the port is busy.
    if (e.code === "EADDRINUSE") {
      const err = new Error(`Port ${CONFIG.previewPort} is already in use.`);
      err.statusCode = 409;
      throw err;
    }
    throw e;
  }

  previewApp = app;
  previewStartedAt = new Date().toISOString();
  return previewState();
}

async function stopPreview() {
  if (!previewApp) return { running: false };
  const app = previewApp;
  previewApp = null;
  previewStartedAt = null;
  await app.close();
  return { running: false };
}

fastify.get("/api/preview/status", async () => previewState());
fastify.post("/api/preview/start", async () => await startPreview());
fastify.post("/api/preview/stop",  async () => await stopPreview());

// ---------------------------------------------------------------------------
// Publish — runs configured publish plugins via the CLI, streams stdout/stderr.
// ---------------------------------------------------------------------------

let publishRunning = false;

fastify.get("/api/publish", { logLevel: "warn" }, (req, reply) => {
  if (publishRunning) {
    reply.code(409).send({ error: "A publish is already running" });
    return;
  }
  publishRunning = true;

  reply.raw.writeHead(200, {
    "Content-Type": "text/event-stream",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-Accel-Buffering": "no",
  });
  reply.hijack();

  const send = (type, data) => {
    reply.raw.write(`data: ${JSON.stringify({ type, data })}\n\n`);
  };
  const t0 = Date.now();
  send("start", { time: new Date().toISOString() });

  const cliPath = path.join(BUILDER_ROOT, "cli", "index.mjs");
  const child = spawn(process.execPath, [cliPath, "publish"], {
    cwd: CONFIG._configDir,
    env: { ...process.env, FORCE_COLOR: "0" },
  });

  child.stdout.on("data", (d) => send("stdout", d.toString()));
  child.stderr.on("data", (d) => send("stderr", d.toString()));
  child.on("error", (e) => send("error", e.message));
  child.on("exit", (code) => {
    send("done", { code, duration_ms: Date.now() - t0 });
    reply.raw.end();
    publishRunning = false;
  });
  req.raw.on("close", () => {
    if (!child.killed && child.exitCode === null) child.kill();
    publishRunning = false;
  });
});

// ---------------------------------------------------------------------------
// Error handler + startup
// ---------------------------------------------------------------------------

fastify.setErrorHandler((err, req, reply) => {
  req.log.error(err);
  reply.code(err.statusCode || 500).send({ error: err.message || "internal" });
});

const PORT = Number(process.env.PORT) || CONFIG.editorPort;
const HOST = process.env.HOST || "127.0.0.1";
try {
  await fastify.listen({ port: PORT, host: HOST });
} catch (e) {
  console.error(e);
  process.exit(1);
}

// Auto-start the static preview once the editor is up. Skipped gracefully
// when the output dir doesn't exist yet (first run before build) or when the
// config has autoStartPreview: false.
if (CONFIG.autoStartPreview) {
  try {
    await fs.access(SITE);
    await startPreview();
    console.log(`[preview] serving ${SITE} on ${previewUrl()}`);
  } catch (e) {
    if (e.code === "ENOENT") {
      console.log(`[preview] ${SITE} not built yet — skipping auto-start. Click "Start preview" after your first build.`);
    } else {
      console.warn(`[preview] auto-start failed: ${e.message}`);
    }
  }
}
