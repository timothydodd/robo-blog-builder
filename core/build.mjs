#!/usr/bin/env node
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Eta } from "eta";
import postcss from "postcss";
import tailwindcss from "@tailwindcss/postcss";

import { load as loadHtml } from "cheerio";

import { createRenderer, renderMarkdown } from "./lib/markdown.mjs";
import { buildRss } from "./lib/rss.mjs";
import { buildSitemap } from "./lib/sitemap.mjs";
import { buildArticleJsonLd, buildPageJsonLd, buildWebsiteJsonLd } from "./lib/jsonld.mjs";
import { createImageSizer } from "./lib/imagesize.mjs";
import {
  formatDate, readingTime, buildExcerpt, tagsWithPrimary,
} from "./lib/util.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_TEMPLATES = path.join(__dirname, "templates");
const DEFAULT_ASSETS = path.join(__dirname, "assets");

const POSTS_PER_PAGE = 9;

const ICONS = {
  linkedin: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M20.45 20.45h-3.56v-5.57c0-1.33-.03-3.04-1.85-3.04-1.85 0-2.14 1.45-2.14 2.94v5.67H9.34V9h3.42v1.56h.05c.48-.9 1.64-1.85 3.38-1.85 3.61 0 4.27 2.38 4.27 5.47v6.27zM5.34 7.44a2.06 2.06 0 1 1 0-4.12 2.06 2.06 0 0 1 0 4.12zm1.78 13.01H3.56V9h3.56v11.45zM22.22 0H1.77C.79 0 0 .77 0 1.72v20.56C0 23.23.79 24 1.77 24h20.45c.98 0 1.78-.77 1.78-1.72V1.72C24 .77 23.2 0 22.22 0z"/></svg>`,
  github: `<svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 0C5.37 0 0 5.37 0 12c0 5.3 3.44 9.8 8.21 11.39.6.11.82-.26.82-.58v-2.17c-3.34.73-4.04-1.41-4.04-1.41-.55-1.39-1.33-1.76-1.33-1.76-1.09-.74.08-.73.08-.73 1.2.08 1.84 1.24 1.84 1.24 1.07 1.84 2.81 1.31 3.5 1 .11-.78.42-1.31.76-1.61-2.67-.3-5.47-1.33-5.47-5.93 0-1.31.47-2.38 1.24-3.22-.13-.3-.54-1.52.11-3.18 0 0 1.01-.32 3.3 1.23a11.5 11.5 0 0 1 6 0c2.29-1.55 3.3-1.23 3.3-1.23.66 1.66.25 2.88.12 3.18.77.84 1.23 1.91 1.23 3.22 0 4.61-2.81 5.63-5.48 5.92.43.37.81 1.1.81 2.22v3.29c0 .32.22.7.83.58C20.56 21.8 24 17.3 24 12c0-6.63-5.37-12-12-12z"/></svg>`,
  x: `<svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M18.244 2H21.5l-7.5 8.57L22.88 22H16l-5.36-7L4.5 22H1.24l8.02-9.17L1 2h6.88L12.7 8.36 18.244 2zm-1.14 18h1.84L6.94 3.88H4.98L17.104 20z"/></svg>`,
  mail: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="m3 7 9 6 9-6"/></svg>`,
  rss: `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 11a9 9 0 0 1 9 9"/><path d="M4 4a16 16 0 0 1 16 16"/><circle cx="5" cy="19" r="1.5" fill="currentColor"/></svg>`,
};

function socialIcon(url) {
  const u = (url || "").toLowerCase();
  if (u.includes("linkedin.com")) return ICONS.linkedin;
  if (u.includes("github.com")) return ICONS.github;
  if (u.includes("x.com") || u.includes("twitter.com")) return ICONS.x;
  if (u.startsWith("mailto:")) return ICONS.mail;
  if (u.endsWith("/rss") || u.endsWith("/rss.xml") || u.endsWith("/feed")) return ICONS.rss;
  return null;
}

async function readJson(file) { return JSON.parse(await fs.readFile(file, "utf8")); }

async function readDirJson(dir) {
  let entries = [];
  try { entries = await fs.readdir(dir); } catch { return []; }
  const out = [];
  for (const name of entries) {
    if (!name.endsWith(".json")) continue;
    out.push(await readJson(path.join(dir, name)));
  }
  return out;
}

async function writeHtml(file, html) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, html);
}

async function copyDir(src, dst) {
  try { await fs.cp(src, dst, { recursive: true }); } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
}

function absoluteUrl(baseUrl, p) {
  if (!p) return "";
  if (/^https?:/i.test(p)) return p;
  if (!p.startsWith("/")) p = "/" + p;
  return baseUrl.replace(/\/$/, "") + p;
}

function minifyCss(css) {
  return css
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([{}:;,>+~])\s*/g, "$1")
    .replace(/;}/g, "}")
    .trim();
}

async function buildSiteCss({ assetsDir, siteDir }) {
  const inputPath = path.join(assetsDir, "app.css");
  const input = await fs.readFile(inputPath, "utf8");
  const tailwindResult = await postcss([tailwindcss()]).process(input, {
    from: inputPath,
    to: path.join(siteDir, "assets", "app.css"),
    map: false,
  });
  let vendor = "";
  try {
    vendor = await fs.readFile(path.join(assetsDir, "vendor", "cookiedialog.min.css"), "utf8");
  } catch { /* optional */ }
  return minifyCss(tailwindResult.css + "\n" + vendor);
}

/**
 * Build a static site from a config object.
 *
 * config.contentDir     absolute path to content/ (site.json, posts/, pages/, tags.json, images/)
 * config.outDir         absolute path to the site output directory (will be cleared)
 * config.templatesDir   optional — override default Eta templates dir
 * config.assetsDir      optional — override default assets dir
 * config.postsPerPage   optional — pagination size (default 9)
 */
export async function build(config) {
  const {
    contentDir,
    outDir,
    templatesDir = DEFAULT_TEMPLATES,
    assetsDir = DEFAULT_ASSETS,
    postsPerPage = POSTS_PER_PAGE,
  } = config;

  if (!contentDir) throw new Error("build(config): contentDir is required");
  if (!outDir) throw new Error("build(config): outDir is required");

  const CONTENT = path.resolve(contentDir);
  const SITE = path.resolve(outDir);
  const TEMPLATES = templatesDir;
  const ASSETS = assetsDir;

  const t0 = Date.now();
  console.log("Building static site…");

  const site = await readJson(path.join(CONTENT, "site.json"));
  const tags = await readJson(path.join(CONTENT, "tags.json"));
  const tagsBySlug = new Map(tags.map(t => [t.slug, t]));

  const rawPosts = await readDirJson(path.join(CONTENT, "posts"));
  const rawPages = await readDirJson(path.join(CONTENT, "pages"));

  const md = createRenderer();
  const eta = new Eta({ views: TEMPLATES, cache: true, autoEscape: false });
  const imageSizer = createImageSizer(CONTENT);

  function extractToc(html) {
    const $ = loadHtml(`<root>${html}</root>`, null, false);
    const items = [];
    $("h2, h3").each((_, el) => {
      const $el = $(el);
      const id = $el.attr("id");
      if (!id) return;
      items.push({ level: el.tagName === "h3" ? 3 : 2, id, text: $el.text().trim() });
    });
    const h2Count = items.filter(i => i.level === 2).length;
    return h2Count >= 3 ? items : null;
  }

  const FEATURE_VARIANT_WIDTHS = [400, 800, 1200];

  const published = rawPosts.filter(p => p.status === "published");
  const posts = await Promise.all(published.map(async p => {
    const { primary, rest } = tagsWithPrimary(p.tags || [], tagsBySlug);
    const content_html = await renderMarkdown(md, p.content, { imageSizer, siteUrl: site.url });
    const featureSize = p.feature_image ? await imageSizer.size(p.feature_image) : null;
    const featureSrcset = p.feature_image ? await imageSizer.variants(p.feature_image, FEATURE_VARIANT_WIDTHS) : null;
    return {
      ...p,
      primary_tag: primary,
      tags: [primary, ...rest].filter(Boolean),
      content_html,
      toc: extractToc(content_html),
      feature_image_width: featureSize ? featureSize.width : null,
      feature_image_height: featureSize ? featureSize.height : null,
      feature_image_srcset: featureSrcset,
      og_image: p.feature_image ? await imageSizer.socialImage(p.feature_image) : null,
      subtitle: p.excerpt || null,
      excerpt: p.excerpt || buildExcerpt(p.content),
      reading_time: readingTime(p.content),
      published_at_formatted: formatDate(p.published_at, site.locale),
      updated_at_formatted: p.updated_at ? formatDate(p.updated_at, site.locale) : null,
    };
  }));
  posts.sort((a, b) => new Date(b.published_at) - new Date(a.published_at));

  const pages = await Promise.all(rawPages.map(async p => {
    const featureSize = p.feature_image ? await imageSizer.size(p.feature_image) : null;
    const featureSrcset = p.feature_image ? await imageSizer.variants(p.feature_image, FEATURE_VARIANT_WIDTHS) : null;
    return {
      ...p,
      content_html: await renderMarkdown(md, p.content, { imageSizer, siteUrl: site.url }),
      subtitle: p.excerpt || null,
      excerpt: p.excerpt || buildExcerpt(p.content),
      feature_image_width: featureSize ? featureSize.width : null,
      feature_image_height: featureSize ? featureSize.height : null,
      feature_image_srcset: featureSrcset,
      og_image: p.feature_image ? await imageSizer.socialImage(p.feature_image) : null,
    };
  }));

  // Site cover used as the og:image fallback (home, pages without a feature image).
  const coverOgImage = site.cover_image ? await imageSizer.socialImage(site.cover_image) : null;

  // EBUSY/EACCES on Windows/WSL-NTFS when preview is serving the dir — subsequent writes overwrite in place.
  await fs.mkdir(SITE, { recursive: true });
  for (const entry of await fs.readdir(SITE)) {
    const p = path.join(SITE, entry);
    try {
      await fs.rm(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (e) {
      if (e.code === "EBUSY" || e.code === "EACCES" || e.code === "EPERM") continue;
      console.warn(`  (warn) could not remove ${path.relative(SITE, p)}: ${e.code || e.message}`);
    }
  }

  await copyDir(path.join(CONTENT, "images"), path.join(SITE, "images"));
  await fs.mkdir(path.join(SITE, "assets"), { recursive: true });
  await fs.mkdir(path.join(SITE, "assets", "vendor"), { recursive: true });
  await fs.copyFile(path.join(ASSETS, "main.js"), path.join(SITE, "assets", "main.js"));
  for (const logo of ["logo.png", "logo.webp"]) {
    try { await fs.copyFile(path.join(ASSETS, logo), path.join(SITE, "assets", logo)); }
    catch (e) { if (e.code !== "ENOENT") throw e; }
  }
  try {
    await fs.copyFile(
      path.join(ASSETS, "vendor", "cookiedialog.min.js"),
      path.join(SITE, "assets", "vendor", "cookiedialog.min.js"),
    );
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }

  const nVariants = await imageSizer.writePendingVariants(path.join(SITE, "images"));
  if (nVariants > 0) console.log(`  ${nVariants} responsive image variants`);

  function renderPage({ body, pageTitle, pageDescription, canonicalPath, ogType, ogImage, bodyClass, articleMeta, jsonLd }) {
    return eta.render("layout", {
      site,
      body,
      socialIcon,
      pageTitle: pageTitle || site.title,
      pageDescription: pageDescription || site.description || "",
      canonicalUrl: absoluteUrl(site.url, canonicalPath || "/"),
      baseUrl: site.url.replace(/\/$/, ""),
      ogType: ogType || "website",
      ogImage: ogImage ? absoluteUrl(site.url, ogImage) : "",
      bodyClass: bodyClass || "",
      articleMeta: articleMeta || null,
      jsonLd: jsonLd || null,
    });
  }

  const baseUrl = site.url.replace(/\/$/, "");

  const totalPages = Math.max(1, Math.ceil(posts.length / postsPerPage));
  for (let i = 1; i <= totalPages; i++) {
    const start = (i - 1) * postsPerPage;
    const slice = posts.slice(start, start + postsPerPage);
    const body = eta.render("home", {
      site, posts: slice,
      isFirstPage: i === 1,
      pagination: {
        current: i, totalPages,
        prev: i === 2 ? "/" : i > 2 ? `/page/${i - 1}/` : null,
        next: i < totalPages ? `/page/${i + 1}/` : null,
      },
    });
    const canonicalPath = i === 1 ? "/" : `/page/${i}/`;
    const html = renderPage({
      body,
      pageTitle: site.meta_title || site.title,
      pageDescription: site.meta_description || site.description || "",
      canonicalPath,
      ogImage: coverOgImage,
      bodyClass: "home-template" + (i === 1 ? " is-home" : ""),
      jsonLd: i === 1 ? buildWebsiteJsonLd({ site, baseUrl }) : null,
    });
    const outPath = i === 1
      ? path.join(SITE, "index.html")
      : path.join(SITE, "page", String(i), "index.html");
    await writeHtml(outPath, html);
  }
  console.log(`  ${totalPages} home page(s)`);

  for (const p of posts) {
    const related = posts.filter(r => r.slug !== p.slug && r.primary_tag?.slug === p.primary_tag?.slug).slice(0, 3);
    const body = eta.render("post", { post: p, related, site });
    const canonicalPath = `/${p.slug}/`;
    const html = renderPage({
      body,
      pageTitle: `${p.title} — ${site.title}`,
      pageDescription: p.excerpt,
      canonicalPath,
      ogType: "article",
      ogImage: p.og_image,
      bodyClass: "post-template",
      articleMeta: {
        published_at: p.published_at,
        updated_at: p.updated_at,
        primary_tag: p.primary_tag,
      },
      jsonLd: buildArticleJsonLd({ site, post: p, canonical: absoluteUrl(site.url, canonicalPath), baseUrl }),
    });
    await writeHtml(path.join(SITE, p.slug, "index.html"), html);
  }
  console.log(`  ${posts.length} posts`);

  for (const pg of pages) {
    const body = eta.render("page", { page: pg });
    const canonicalPath = `/${pg.slug}/`;
    const html = renderPage({
      body,
      pageTitle: `${pg.title} — ${site.title}`,
      pageDescription: pg.excerpt || site.description || "",
      canonicalPath,
      ogImage: pg.og_image || coverOgImage,
      bodyClass: "page-template",
      jsonLd: buildPageJsonLd({ site, page: pg, canonical: absoluteUrl(site.url, canonicalPath), baseUrl }),
    });
    await writeHtml(path.join(SITE, pg.slug, "index.html"), html);
  }
  console.log(`  ${pages.length} pages`);

  let nTagsRendered = 0;
  for (const t of tags) {
    const tagPosts = posts.filter(p => p.primary_tag?.slug === t.slug || p.tags?.some(x => x.slug === t.slug));
    if (!tagPosts.length) continue;
    const body = eta.render("tag", { tag: t, posts: tagPosts });
    const html = renderPage({
      body,
      pageTitle: `${t.name} — ${site.title}`,
      pageDescription: t.description || `Posts tagged ${t.name}`,
      canonicalPath: `/tag/${t.slug}/`,
      bodyClass: "tag-template",
    });
    await writeHtml(path.join(SITE, "tag", t.slug, "index.html"), html);
    nTagsRendered++;
  }
  console.log(`  ${nTagsRendered} tag pages`);

  const rss = buildRss({ site, posts, baseUrl });
  await fs.writeFile(path.join(SITE, "rss.xml"), rss);

  const sitemap = buildSitemap({
    posts, pages, tags: tags.filter(t => posts.some(p => p.tags?.some(x => x.slug === t.slug))),
    baseUrl,
  });
  await fs.writeFile(path.join(SITE, "sitemap.xml"), sitemap);

  await fs.writeFile(path.join(SITE, "robots.txt"),
    `User-agent: *\nAllow: /\nSitemap: ${baseUrl}/sitemap.xml\n`);

  console.log("  running tailwind…");
  const css = await buildSiteCss({ assetsDir: ASSETS, siteDir: SITE });
  await fs.writeFile(path.join(SITE, "assets", "app.css"), css);
  console.log(`  wrote ${(css.length / 1024).toFixed(1)} KB minified CSS`);

  console.log(`Done in ${((Date.now() - t0) / 1000).toFixed(1)}s → ${path.relative(process.cwd(), SITE) || SITE}/`);

  return { posts: posts.length, pages: pages.length, tags: nTagsRendered, variants: nVariants };
}

// Standalone invocation — resolve ./content and ./site relative to cwd.
const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  build({
    contentDir: path.resolve(process.cwd(), "content"),
    outDir: path.resolve(process.cwd(), "site"),
  }).catch(err => { console.error(err); process.exit(1); });
}
