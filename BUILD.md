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
| `npm run build` | Build into `dist/` and generate `dist/flist.json` |
| `npm run flist` | Only regenerate the manifest from an existing `dist/` |
| `python flist.py` | Pick which files go into `flist.txt` |

`npm run flist` never builds. If a path listed in `flist.txt` is missing from
`dist/`, it fails with the exact path instead of writing a short manifest.

## Layout

```
index.html              bootstrapper (Vite entry)
home.html               app start screen (Vite entry)
battle.html  dashboard.html  lang.html  login.html  pair.html
return.html  settings.html  signup.html  inv-demo.html   (Vite entries)
public/                 everything served verbatim, one directory per URL
  css/     -> /css/...
  js/      -> /js/...          shell scripts + page scripts
  music/   -> /music/...       background track
  data/    -> /data/...
  images/  -> /images/...
  lang/  maps/  pwa/  sw.js  CNAME  dynamic.json
  404.html  getdev.html  mapeditor.html  logout.html
flist.txt               curated precache list (the only input)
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
   `public/` verbatim to `dist/`. `public/images/effects.backup/` is excluded: it
   is a 438 MB untracked scratch copy that a CI checkout does not have, and
   excluding it keeps a laptop build identical to the deployed one.
2. **`flist.json` is generated from `flist.txt`** — every listed path is hashed
   against the file that landed in `dist/`.

## The precache list

`flist.txt` is the hand-edited source of truth. First non-empty line is the
version name; every following line is one path or URL:

```
v4.0p1
/
/index.html
/home.html
/css/global.css
/js/shell.js
/music/waiting.mp3
https://assets.r2.syntropica.top/logo/white.black.svg
```

- a line starting with `/` is a deployment path, resolved inside `dist/`;
- a line starting with `http://` or `https://` is carried into the manifest
  without a hash (it is fetched from a CDN at runtime);
- blank lines and `#` comments are ignored;
- the order is preserved in `flist.json`.

Nothing is included implicitly — if a file is not in `flist.txt` it is not
precached, so the app will need the network for it.

### Curating it

```
npm run build     # so dist/ reflects current sources
python flist.py   # pick files, set the version name
npm run build     # regenerate dist/flist.json from flist.txt
```

`flist.py` scans `dist/`, preselects whatever is already in `flist.txt`, keeps
the existing order, preserves external URLs and writes the list back.

`images/` is 423 MB and deliberately never precached: only the four tile sprites
the renderer needs at startup are listed. The rest is fetched on demand and
cached by `sw.js`.

## Version fields

`flist.txt` is the only input. The generated `dist/flist.json` carries
`this.name`, `this.id` and `lastRequiredUpdate`:

- **`this.name`** comes from line 1 of `flist.txt`. It is a human label; the
  runtime never displays it.
- **`this.id`** is always `0`, and **`lastRequiredUpdate`** is always `0`. There
  is no committed manifest to carry a counter any more, and the loader only used
  the id to decide whether to show an optional "update available" prompt.
- Updates no longer depend on those numbers: the loader re-hashes every cached
  file and forces a download on the first mismatch (`invalidCache` in
  `index.html`). A first-time visitor is forced by `curVerId` being `null`.

Consequence: the `confirm("Update to the latest choosable version?")` prompt can
never fire. Updates are silent and content-driven, which is the path that
mattered anyway.

## Why stylesheets and page scripts are not bundled

Both are served from `public/` on their original URLs:

- **Cascade order.** Vite emits per-entry CSS *before* shared CSS, which would
  turn `global.css -> battle.css` into `battle.css -> global.css`. Those files
  both style `body`, `*` and `:root`, so the inversion changes the rendered page.
- **URL stability.** Every precached URL is hash-verified; renaming assets would
  churn the manifest for no benefit.
- The page scripts are classic `<script src>` tags sharing globals (`battle.js`
  and `battle-render.js` are mutually referential). Vite leaves those tags alone.

Nothing is bundled today, so `build.minify` is `false` and a build is
byte-identical between a laptop and CI.

## Converting a page to ES modules

1. Move its script into `src/`, and replace the `<script src>` tags with a single
   `<script type="module" src="/src/....js">`.
2. Replace the `<link rel="stylesheet">` tags with `import "./page.css"` inside
   that module. Vite then owns the cascade for that page — check the rendered
   result, because entry CSS lands before shared CSS.
3. Add the emitted `dist/assets/*.js` to `flist.txt` (`python flist.py` lists it).
4. Turn `build.minify` back on — `"terser"` runs in-process and needs no esbuild
   service process.

## Troubleshooting

- **`parse5 error code missing-whitespace-between-attributes`** — Vite parses the
  pages strictly, browsers do not. It points at the exact offset; usually a
  missing space between two attributes.
- **`No matching HTML proxy module found from ...`** — the same file was resolved
  under two spellings, typically a mapped drive (`subst A:\ D:\...`). Both
  `vite.config.js` and `scripts/build.mjs` canonicalise the project root with
  `realpathSync.native` (which follows a subst mapping).
- **`flist.txt lists ... but it is not in dist`** — a listed file was removed or
  never built. Drop the line or rebuild.

## Deployment

`.github/workflows/deploy.yml` runs `npm ci`, `npm run build`, and uploads
`dist/` to GitHub Pages. The artifact is ~424 MB, of which 423 MB is `images/`.
