# robo-blog-builder

JSON-driven static blog generator with a bundled local editor. Content lives as JSON (+ Markdown) on disk, a React editor writes to it, a Node builder renders a static `site/`, and a configurable publish step puts it somewhere.

It started as a way to **migrate off Ghost**: import a Ghost JSON export, keep your posts/pages/images/tags as plain files you own, edit them locally, and publish a fast static site anywhere. Ghost isn't required, though — point it at your own content and publish wherever you like.

## Why this exists

If you're running a [Ghost](https://ghost.org/) blog and want out from under a hosted CMS, this gives you a clean exit:

1. Export your Ghost content as JSON.
2. Run it through the setup wizard's **Ghost import** (or `npm run import`). It rewrites Ghost URLs, downloads your images, preserves Ghost's `kg-*` cards, and lands everything as JSON + Markdown under `content/`.
3. Edit locally in the bundled editor, build a static site, and publish via git (or your own plugin).

No database, no hosting lock-in — just files you own and a static `site/` you can host anywhere.

For the backstory and a walkthrough of how this all came together, see [Building a static blog to replace Ghost](https://robododd.com/building-a-static-blog-to-replace-ghost/).

## Shape of things

```
robo-blog-builder/
├── cli/                 # `node cli/index.mjs <command>` entry point
├── core/                # build pipeline (Markdown → HTML, RSS, sitemap, CSS)
│   ├── build.mjs        # exports build(config); also runnable standalone
│   ├── lib/             # markdown, image sizer, rss, sitemap, json-ld, util
│   ├── templates/       # default Eta templates
│   └── assets/          # default CSS + main.js + logos
├── editor/              # local React + Vite editor, Fastify JSON-file API
├── plugins/             # publish plugins — each is just a module
│   └── git-commit.mjs
├── tools/               # one-shots: Ghost import, image optimizer
├── robo-blog.config.mjs # site config
├── Dockerfile           # single-container editor
└── docker-compose.yml
```

Your content goes in `./content/` alongside the builder (see *Content layout* below).

## Quick start (local)

```bash
npm install
npm --prefix editor install
npm run dev          # editor UI at http://localhost:5173
```

On a fresh checkout with no `content/site.json`, the editor boots into a setup wizard — fill in the site basics, pick an initial content mode (blank / Ghost import / keep), choose a publish mode, and it scaffolds everything for you. After that, the usual commands:

```bash
npm run build        # render content/ → site/
npm run preview      # serve site/ on http://localhost:4000
npm run publish:site # run publish plugins in order
```

## Quick start (Docker)

```bash
docker compose up --build
```

Opens the editor on 5173, the API on 5174, and auto-starts a static preview on 4000 when `site/` exists. The host directory is mounted into the container, so all edits land on disk — including the setup wizard's output.

Override content/out locations by mounting elsewhere in `docker-compose.yml` (e.g. `./my-blog:/app/content`).

## The config file

`robo-blog.config.mjs` ties everything together. Paths are resolved relative to the file itself.

```js
import gitCommit from "./plugins/git-commit.mjs";

export default {
  contentDir: "./content",
  outDir: "./site",
  previewPort: 4000,
  editorPort: 5174,
  uiPort: 5173,

  publish: [
    gitCommit({
      paths: ["content", "site"],
      message: "publish",
      push: true,
      // remote: "origin",
      // branch: "main",
    }),
  ],
};
```

### Publish plugins

A plugin is any object shaped `{ name, publish(ctx) }`. They're not npm packages — just `.mjs` files in this repo. Drop a new one under `plugins/`, import it in your config, and it runs on `npm run publish:site`.

The plugin receives `{ contentDir, outDir, configDir, logger }`. What it does from there is entirely up to it — commit to git, upload to Azure Blob, ship to S3, hit a webhook.

Built-in: **git-commit** (stages paths, commits if changed, optionally pushes). See [`plugins/git-commit.mjs`](plugins/git-commit.mjs) as the template for writing your own.

Publish order matters — list the steps you want run in sequence. A typical "commit-and-push" config has only git-commit with `push: true`. A typical "commit-then-upload" config runs an uploader plugin first, then git-commit with `push: false` to record what went out.

## Content layout

```
content/
├── site.json          # title, description, url, navigation, theme, etc.
├── tags.json          # [{slug, name, description}]
├── posts/<slug>.json  # one file per post
├── pages/<slug>.json  # one file per page (no tags/featured)
├── drafts/<slug>.json # draft posts (gitignored, skipped by build)
└── images/YYYY/MM/<file>
```

A post JSON:

```json
{
  "title": "...",
  "slug": "...",
  "status": "draft|published",
  "published_at": "ISO",
  "updated_at": "ISO",
  "feature_image": "/images/2026/04/hero.webp",
  "excerpt": null,
  "tags": ["primary", "secondary"],
  "featured": false,
  "content": "# markdown …"
}
```

First tag is primary. `feature_image` paths start with `/images/` and resolve to `content/images/...` at build time.

## CLI commands

| Command | What it does |
| --- | --- |
| `build` | Render `content/` → `out/`. Clears out first. |
| `dev` | Start the editor UI + Fastify API. Runs the setup wizard on first visit if `content/site.json` is missing. |
| `preview` | In-process Fastify static server over `site/` on `previewPort`. |
| `publish` | Run each publish plugin in sequence. |
| `import-ghost [file]` | Import a Ghost JSON export into `content/`. Set `GHOST_SOURCE_URL` for image downloads. (Also available from the setup wizard.) |
| `optimize-images` | Re-encode oversized raster images under `content/images/`. |

Every command respects `robo-blog.config.mjs`. Without a config file, defaults to `./content` and `./site`.

## Notes on the editor

- The editor is **local-only**. It's a Fastify server doing file I/O on `content/`, fronted by a Vite React app. Never deploy it.
- **Build** and **Preview** buttons live in the sidebar. Preview stays running across page navigations; clicking again stops it.
- Preview auto-starts with the editor if `site/` already exists. Set `autoStartPreview: false` in `robo-blog.config.mjs` to opt out.
- Image uploads land in `content/images/<YYYY>/<MM>/<base>-<uuid8><ext>` and are served at `/images/*` by the same Fastify server, so editor-side URLs match production.

## Notes on the build

- Tailwind v4, CSS-first (no `tailwind.config.js`). Sources scanned are already-rendered HTML under `site/**/*.html` plus `core/templates/**/*.eta`.
- Image variants: for every `feature_image`, the builder writes 400/800/1200w WEBP variants and emits `srcset` + `sizes`. Skipped for SVG/GIF.
- Legacy anchors: a trailing `{#custom-id}` after a heading pins an explicit id (see `core/lib/markdown.mjs`). Useful for migrations that need to preserve existing deep links.
- Ghost import: `tools/import-ghost.mjs` handles the original Ghost export format. It rewrites `__GHOST_URL__`, strips `/size/wXXX/` responsive variants, preserves Ghost's kg-* cards as raw HTML, and downloads images with a browser UA (Cloudflare blocks bare `fetch`).

## License

MIT.
