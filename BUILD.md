# Build and deploy

The site used to ship straight from the repository: GitHub Pages uploaded the
whole checkout and the root `index.html` bootstrapper fetched everything itself.
It is now a Vite project, but the runtime contract is unchanged — the same
hash-verified `flist.json` precache, the same service worker, and a URL for every
page that matches its filename.

## Commands

| Command | What it does |
| --- | --- |
| `npm install` | Install Vite (the only dependency) |
| `npm run dev` | Vite dev server on <http://localhost:5173> |
| `npm run build` | Build into `dist/` and regenerate `dist/flist.json` |
| `npm run flist` | Only regenerate the manifest from an existing `dist/` |

`npm run flist` never builds. If `dist/` is empty or missing it now fails loudly
instead of writing a manifest that lists nothing but the external URLs. Run
`npm run build` whenever page or asset files change.

`npm run dev` serves the pages directly and skips the bootstrapper's precache and
service worker: the dev server injects `/@vite/client` into `index.html`, so the
served bytes never match the hashes in `flist.json`. The check is driven by
Vite's `%MODE%` HTML substitution. To exercise the real cache/update flow, run
`npm run build` and open the built site (`server.bat` serves `dist/`).

## Layout

```
index.html              bootstrapper (Vite entry)
home.html               app start screen (Vite entry) — was app_files/index.html
battle.html  dashboard.html  lang.html  login.html  pair.html
return.html  settings.html  signup.html  inv-demo.html   (Vite entries)
public/                 everything served verbatim, one directory per URL
  css/     -> /css/...
  js/      -> /js/...          shell scripts + page scripts
  music/   -> /music/...
  data/    -> /data/...
  images/  -> /images/...
  lang/  maps/  pwa/  sw.js  CNAME  dynamic.json
  404.html  getdev.html  mapeditor.html  logout.html
scripts/                build + manifest code
```

Pages sit at the repository root so their URL is their filename. Anything whose
URL must not move lives in `public/`, and Vite copies that tree untouched.

`logout.html`, `getdev.html` and `404.html` are not real documents (bare
`<script>`, stub text), so they are shipped verbatim instead of being Vite
entries.

## What the build does

`scripts/build.mjs` runs two steps:

1. **Vite emits the HTML entries** listed in `vite.config.js` and copies
   `public/` verbatim to `dist/`. Any future `<script type="module">` or
   `import` is bundled from here. `public/images/effects.backup/` is excluded:
   it is a 438 MB untracked scratch copy that a CI checkout does not have, and
   excluding it keeps a laptop build identical to the deployed one.
2. **`flist.json` is regenerated from `dist/`** — every precached file is
   re-hashed against the algorithm recorded in the manifest.

`images/` is 423 MB and deliberately *not* precached: only the four tile sprites
the renderer needs at startup are listed. The rest is fetched on demand and
cached by `sw.js`.

## Why stylesheets and page scripts are not bundled yet

Both are served from `public/` on their original URLs:

- **Cascade order.** Vite emits per-entry CSS *before* shared CSS, which would
  turn `global.css -> battle.css` into `battle.css -> global.css`. Those files
  both style `body`, `*` and `:root`, so the inversion changes the rendered page.
  Keeping the stylesheets out of the bundler preserves the authored order.
- **URL stability.** Every precached URL is hash-verified; renaming assets would
  churn the manifest for no benefit.
- The page scripts are classic `<script src>` tags sharing globals (`battle.js`
  and `battle-render.js` are mutually referential). Vite leaves those tags alone.

## Converting a page to ES modules

1. Move its script into `src/`, and replace the `<script src>` tags with a single
   `<script type="module" src="/src/....js">`.
2. Replace the `<link rel="stylesheet">` tags with `import "./page.css"` inside
   that module. Vite then owns the cascade for that page — check the rendered
   result, because entry CSS lands before shared CSS.
3. Turn `build.minify` back on in `vite.config.js` once there is a chunk to
   minify.

## Version bumps

`flist.json` carries `this.id` / `lastRequiredUpdate`. The bootstrap loader
forces a re-download when the cached files fail their hash check, so content
changes apply without a bump — but bump `this.id` whenever you want the version
stored in `localStorage.curVerId` to advance.

`npm run build` preserves those fields from the committed `flist.json`; it only
rewrites hashes and `requiredBytes`.

The two Python helpers now work against the new layout:

- `python flist.py` curates the precache list from `dist/` (run `npm run build`
  first) and rewrites `flist.json`.
- `python checkflist.py` resolves each manifest source against `dist/`, then
  `public/`, then the repository root, and repairs stale hashes.

## Troubleshooting

- **`parse5 error code missing-whitespace-between-attributes`** — Vite parses the
  pages strictly, browsers do not. It points at the exact offset; usually a
  missing space between two attributes. Fix the HTML rather than disabling Vite.
- **`No matching HTML proxy module found from ...`** — the same file was resolved
  under two spellings, typically a mapped drive (`subst A:\ D:\...`). Both
  `vite.config.js` and `scripts/build.mjs` canonicalise the project root with
  `realpathSync.native` (which follows a subst mapping) to prevent this.
- **`Refusing to write flist.json`** — `dist/` is missing or half-built. Run
  `npm run build`; `npm run flist` only re-hashes an existing build.

## Deployment

`.github/workflows/deploy.yml` runs `npm ci`, `npm run build`, and uploads
`dist/` to GitHub Pages. The artifact is ~431 MB, of which 423 MB is `images/`.
