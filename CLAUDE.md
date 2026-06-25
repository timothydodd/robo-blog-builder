# robo-blog-builder — notes for Claude

Generic static-blog generator with a bundled local editor. Content lives as JSON (+ Markdown) under `content/`, a local React editor writes to it, a Node builder renders a static `site/`, and a configurable publish step ships the output somewhere (git commit by default). Derived from the robo-blog codebase but scrubbed of robododd.com-specific branding and URLs so other people can use it.

## Three processes, three ports

| Purpose              | How to run           | Default port |
| -------------------- | -------------------- | ------------ |
| Editor UI (Vite)     | `npm run dev`        | 5173         |
| Editor API (Fastify) | (spawned by `dev`)   | 5174         |
| Built-site preview   | auto-starts with dev | 4000         |

`npm run dev` runs the editor API (Fastify) and the UI (Vite) concurrently. Vite proxies `/api` and `/images` to the API. Preview is an **in-process** Fastify+`@fastify/static` server in the API — *not* a spawned `npx serve` (that hit Windows `spawn EINVAL` on Node 20+).

All three ports are configurable via `robo-blog.config.mjs`. All three default to `127.0.0.1` unless `HOST=0.0.0.0` is set (Docker does this).

## Shape of the repo

```
robo-blog-builder/
├── cli/index.mjs          # `robo-blog <command>` entry point
├── core/                  # build pipeline
│   ├── build.mjs          # exports build(config); also runnable standalone
│   ├── lib/               # markdown, imagesize, rss, sitemap, jsonld, util
│   ├── templates/         # default Eta templates (generic — read site.title/logo/icon from it.site)
│   └── assets/            # default CSS (tailwind v4) + main.js + fallback logo files
├── editor/                # local-only React + Vite + Fastify editor
│   ├── server/index.mjs   # Fastify API + in-process preview + setup endpoints
│   └── src/               # React app
├── plugins/git-commit.mjs # built-in publish plugin — template for others
├── tools/                 # one-shots: import-ghost, optimize-images
├── robo-blog.config.mjs   # consumer config (optional — defaults kick in if missing)
├── Dockerfile + docker-compose.yml
└── content/, site/        # user's blog data + build output
```

## Commands

| Command | What it does |
| --- | --- |
| `npm run build` | Render `content/` → `site/`. Clears `site/` first. |
| `npm run dev` | Start the editor (API + Vite UI). Also auto-starts the static preview when `site/` exists. |
| `npm run preview` | Standalone `@fastify/static` server over `site/` on 4000. Only needed if you don't want to run the editor. |
| `npm run publish:site` | Run configured publish plugins in order. |
| `npm run import` | Invoke `tools/import-ghost.mjs`. Prefer the editor's setup wizard. |
| `npm run optimize-images` | Re-encode oversized raster images under `content/images/`. |

CLI subcommands map 1:1 (`node cli/index.mjs <command>`). `build` exits cleanly with a pointer to `npm run dev` if `content/site.json` doesn't exist.

## Content model (source of truth = `content/`)

- `content/site.json` — title, description, url, accent_color, logo, icon, author, navigation[], secondary_navigation[], timezone, locale. **The presence of this file is the "initialized" signal** — the editor's setup wizard runs until it exists.
- `content/posts/<slug>.json` — one post per file. Shape:
  ```json
  {
    "title": "…", "slug": "…", "status": "draft|published",
    "published_at": "ISO", "updated_at": "ISO", "created_at": "ISO",
    "feature_image": "/images/…|null", "feature_image_alt": null, "feature_image_caption": null,
    "excerpt": null, "tags": ["primary","secondary"], "featured": false,
    "content": "# markdown …"
  }
  ```
  First tag = primary tag.
- `content/pages/<slug>.json` — same shape minus `tags` / `featured`.
- `content/drafts/<slug>.json` — same shape as a post with `status:"draft"`. Gitignored. Editor lists them alongside published; builder skips them.
- `content/tags.json` — `[{slug, name, description}]`, sorted by slug.
- `content/images/YYYY/MM/<file>` — served at `/images/…` on the built site and at `/images/…` by the editor API.

## Markdown conventions

- **Heading anchors** — `{#custom-id}` after a heading pins an explicit `id` (`core/lib/markdown.mjs#explicitIdPlugin`). Useful for preserving legacy anchors across migrations.
- **Raw HTML for Ghost cards** — `kg-bookmark-card`, `kg-gallery-card`, `kg-callout-card`, `kg-file-card`, and captioned `kg-image-card` are kept as raw HTML blocks inside Markdown. They don't round-trip through Markdown cleanly. Styling is in `core/assets/app.css`.
- **Plain images** (no caption) are standard `![alt](/images/…)`.
- **Fenced code blocks** carry a language tag; highlighting via `markdown-it-prism`. A handful of Ghost language aliases (`pshell`, `powerShell`, bare `b`) are remapped in `core/lib/markdown.mjs#LANG_ALIASES`.
- **External vs internal links** — during post-processing, any `<a href="http…">` whose host doesn't match `site.url`'s host gets `target="_blank" rel="noopener noreferrer"`. Internal-to-site links stay in the same tab. `renderMarkdown` must be called with `{ siteUrl }` for this to work.

## The setup wizard (in-editor, not CLI)

First-run setup is a React route, **not** a CLI command. Delete the old CLI-based wizard from memory — it doesn't exist here.

- `GET /api/setup/status` — `{ initialized }` based on whether `content/site.json` exists.
- `App.tsx` checks status on load; if not initialized, renders `<Setup>` in place of the normal layout.
- `POST /api/setup` — validates + writes `content/site.json`, tags.json, directory skeleton; optionally writes a sample post; optionally writes `robo-blog.config.mjs` with a git-commit publish plugin.
- `POST /api/setup/import-ghost` — multipart upload (JSON file + source URL + target URL), spawns `tools/import-ghost.mjs` with `GHOST_SOURCE_URL` + `IMPORT_TARGET_URL` in env, streams stdout/stderr back as SSE. Content dir location overrideable via `ROBO_BLOG_CONTENT_DIR` env.
- Multipart file size limit is 100 MB — mature Ghost exports run big.

If `site.json` disappears (manually deleted, or fresh content dir mounted), the editor drops back into setup on next load. That's by design.

## Publish plugins

A plugin is any module exporting a factory that returns `{ name, publish(ctx) }`. Plugins live under `plugins/` in source control — **no npm packages, no plugin registry**. To write a new one, copy `git-commit.mjs` and modify. Import it in `robo-blog.config.mjs`.

Context passed to `publish()`:
```js
{ contentDir, outDir, configDir, logger: { info, warn, error } }
```

The CLI's `cmdPublish` iterates `config.publish` in order. Plugins are sequential, not parallel — ordering matters (commit AFTER anything that uploads, typically).

## The editor

`editor/` is a **local-only** React + Vite + Tailwind v4 app. Never deploy it. Fastify (`editor/server/index.mjs`) wraps `content/` file I/O:

- `GET/PUT/POST/DELETE /api/posts[/:slug]`, same for `/api/pages`.
- `GET/PUT /api/tags` (whole array), `GET/PUT /api/site`.
- `GET/POST/DELETE /api/images` — uploads land in `content/images/<YYYY>/<MM>/<base>-<uuid8><ext>`.
- `GET /api/build` (SSE), `GET /api/build/status`.
- `GET /api/preview/status`, `POST /api/preview/start|stop` — in-process.
- `GET /api/publish` (SSE) — runs the configured publish pipeline.
- `GET /api/setup/status`, `POST /api/setup`, `POST /api/setup/import-ghost` (SSE).

Key UI patterns to preserve:
- Markdown editor is TipTap + `tiptap-markdown`. Call `editor.storage.markdown.getMarkdown()` to read back. Ctrl/Cmd+S triggers save.
- Slug auto-generates from title unless the user edits the slug field (`slugEdited` flag).
- UI primitives in `editor/src/components/ui/` are hand-rolled — not shadcn. Keep new primitives tiny and inline when you can.
- Unsaved-changes guard: `editor/src/lib/dirty.ts` is a module-level coordinator. `PostEdit` calls `setDirty(true/false)`; `NavLink`s and `beforeunload` call `confirmDiscard()` before navigating. The app runs on `BrowserRouter`, so React Router's `useBlocker` isn't available — the module-level flag is the workaround.
- **Sidebar title + logo** come from `/api/site`. The Layout listens for a `site-updated` custom event and refetches when Settings save fires it, so renames appear instantly without a page reload.
- **Document title** (browser tab) is set by the Layout to `"<site.title> · Editor"`. The hardcoded string in `index.html` is just a pre-hydration placeholder.

## Builder pipeline

`core/build.mjs` exports `build(config)` — called by the CLI with paths resolved from `robo-blog.config.mjs` (or sensible defaults). Standalone run (`node core/build.mjs`) uses `./content` + `./site` relative to cwd.

Steps:
1. Load `site.json`, `tags.json`, all `posts/*.json`, `pages/*.json`.
2. For each post/page: `renderMarkdown()` → HTML (async — it resolves image dimensions via `sharp`), Cheerio post-process (`<pre>` copy buttons, `loading="lazy"` on `<img>`, external link handling keyed on `site.url`).
3. Compute reading time (220 wpm) + plain-text excerpt if `excerpt` is null.
4. Sort posts desc by `published_at`. Skip drafts.
5. Render Eta templates. `_post-card.eta` is a partial used by `home.eta` and `tag.eta`.
6. Emit paginated home pages, `<slug>/index.html` per post/page, `tag/<slug>/index.html` per used tag, plus `rss.xml`, `sitemap.xml`, `robots.txt`.
7. Write responsive WEBP variants (400/800/1200 w) for every `feature_image` into `site/images/` via `imageSizer.writePendingVariants()`. Templates emit the matching `srcset`. First home card + article hero get `fetchpriority="high"` + `loading="eager"` for LCP.
8. Compile Tailwind (PostCSS plugin, not CLI — avoids `@parcel/watcher` native binary) over rendered HTML + templates. Vendor CSS concatenated, minified with a pure-JS minifier (no cssnano dep).

**Trap 1**: `renderMarkdown()` is async — it probes image sizes via `sharp`. Callers must `await` it or the output becomes `[object Promise]`.

**Trap 2**: Partial body renders (`eta.render("post", …)`) don't inherit the layout's context. Pass cross-cutting data explicitly — e.g. `post.eta` reads `it.site.author`, so `site` has to be in the render args.

**Trap 3**: `imageSizer.variants(src, widths)` *queues* variant generation and returns a srcset descriptor. Actual encode/write happens in `writePendingVariants(siteImagesDir)`, which must run **after** `content/images/` is copied to `site/images/` so variants land alongside their sources.

## Templates read from `it.site`, not hardcoded strings

The builder is generic — `core/templates/layout.eta` reads:
- `it.site.title` for the wordmark in the header
- `it.site.logo` for the site-head `<img>` (omitted entirely when unset)
- `it.site.icon` for the favicon (omitted when unset)
- `it.site.accent_color` via CSS variables

Don't reintroduce hardcoded strings like `"RoboDodd"` or paths like `/assets/logo.webp` in templates. If something's site-specific, it goes through `it.site`. The default assets in `core/assets/logo.{png,webp}` exist only as fallback files; the template doesn't reference them.

## Docker

`docker compose up --build` brings up the editor with:
- UI on 5173, API on 5174, preview on 4000
- Host repo mounted at `/app` (anonymous volumes keep `node_modules` intact)
- `HOST=0.0.0.0` + `VITE_HOST=0.0.0.0` so mapped ports are reachable

Setup wizard works the same in Docker — just hit `http://localhost:5173` and fill it in. File I/O lands on the host via the mount.

To point the container at a content dir outside the repo, edit `docker-compose.yml` and mount the path at `/app/content` (or wherever your config points).

## Constraints / gotchas

- **Windows user.** Many things spawn child processes; be careful with `.cmd`/`.bat` files. Node 20.12+ throws `spawn EINVAL` on them without `shell: true`. **Prefer in-process solutions** (see preview server) over shelling out to Node CLI tools like `serve`. If a build fails, surface the error — don't retry blindly.
- **Sharp requires native binaries.** The Dockerfile installs `libvips` for sharp to pick up. Don't remove that unless you know what you're doing.
- **Preview, build, and publish all share Fastify.** Running builds while preview is serving is fine (writes happen in place). If you kill the editor, the preview dies with it — intentional.
- **Third-party assets are self-hosted**, not loaded from CDNs. Drop files under `core/assets/vendor/` and reference `/assets/vendor/…`.
- **Plugins are source-controlled modules**, not npm packages. The config imports them by relative path.
- **Tailwind v4 config is CSS-first** (`@theme`, `@source` in `core/assets/app.css` and `editor/src/index.css`). No `tailwind.config.js`.
- **Setup wizard lives in the editor UI** — if you're tempted to add a `robo-blog init` CLI command, stop. We removed that path intentionally; a fresh user runs `npm run dev` and fills the form.
- **Ghost importer is parameterized via env** (`GHOST_SOURCE_URL`, `IMPORT_TARGET_URL`, `ROBO_BLOG_CONTENT_DIR`). No hardcoded robododd.com anywhere — don't reintroduce it.

## Style

- No emojis in code or docs unless asked.
- Don't add co-authored lines to git commits.
- Commit only when the user asks; otherwise leave them to review the diff.
- Minimal deps. If a problem can be solved with 30 lines of stdlib or an existing dep, don't add a new one.
- Error out with actionable messages. "Output dir not found — run `npm run build` first" beats a generic ENOENT stack trace.
