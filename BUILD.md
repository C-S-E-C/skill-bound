# Build and deploy

The site used to ship straight from the repository: GitHub Pages uploaded the
whole checkout and the root `index.html` bootstrapper fetched everything itself.
It is now a Vite project, but the runtime contract is unchanged — the same
hash-verified `flist.json` precache, the same service worker, and a URL for every
page that matches its filename.

## Commands

| Command | What it does |
| --- | --- |
| `npm install` | Install Vite, PixiJS and Rapier (`@dimforge/rapier2d-compat`) |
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
public/                 served verbatim, one directory per URL
  js/      -> /js/...          classic page scripts (not bundled)
  music/   -> /music/...       background track
  data/    -> /data/...
  images/  -> /images/...
  lang/  maps/  pwa/  sw.js  CNAME  dynamic.json
  404.html  getdev.html  mapeditor.html  logout.html
src/css/                page stylesheets, bundled by Vite
flist.txt               curated precache list (the only input)
scripts/                build + manifest code
```

Pages sit at the repository root so their URL is their filename. Stylesheets live
in `src/css/` and are bundled; everything else whose URL must not move lives in
`public/`, which Vite copies untouched.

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
  without a hash (it is fetched from a CDN at runtime); the build sends it a
  `HEAD` request to measure its size, and when `content-length` is missing or
  the response is content-encoded (`zstd`, `br`, `gzip`) it downloads the file
  once to measure the decoded length the browser will actually store;
- blank lines and `#` comments are ignored;
- the order is preserved in `flist.json`.

`requiredBytes` is the byte total the boot screen shows and the progress bar
divides by. It sums every local entry measured from `dist/` — `/` and
`/index.html` are cached under different keys, so both are counted — plus the
CDN size of every external URL (`externalBytes` records that part). External
files are downloaded like any other, so leaving them out used to make the
displayed package smaller than what the browser actually fetched. If a CDN
still cannot be reached at build time it is counted as 0 with a warning, and
the boot page clamps its display so it never prints "done" larger than the
total it is shown against.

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

## Stylesheets and page scripts

**Stylesheets are bundled.** `src/css/*.css` are Vite inputs: each page links one
of them (`<link rel="stylesheet" href="/src/css/pair.css">`) and Vite emits a
per-page bundle under `dist/assets/`.

The cascade is preserved by `@import`, not by luck. Vite emits per-entry CSS
*before* shared CSS, so two separate `<link>` tags (`global.css` then
`pair.css`) would come out as `pair.css` then `global.css` and lose the authored
order — `global.css` would win on `body`'s `color`. Instead every page
stylesheet starts with:

```css
@import "./global.css";
```

which is inlined at that position, so `global` is always first inside the
bundle. `global.css` itself stays standalone for the pages that only use it
(`login.html`, `settings.html`, `return.html`).

**Page scripts are not bundled.** `public/js/*.js` are classic `<script src>`
tags sharing globals — `battle.js` and `battle-render.js` are mutually
referential, and `dom`, `players`, `selfState` are implicit globals. Vite only
bundles `type="module"` entries, so the tags are left alone. Converting them is
the remaining step (see below).

Bundled CSS is minified with **lightningcss** (`build.cssMinify`). Vite's default
`esbuild` needs its helper process, which this environment forbids; lightningcss
is a native addon and runs in-process. It rewrites `::before` to `:before` and
drops quotes around simple attribute values — both equivalent CSS.

`build.minify` stays `false` because there is no JavaScript chunk to minify, so a
build is byte-identical between a laptop and CI.

## Converting a page to ES modules

1. Move its script into `src/`, and replace the `<script src>` tags with a single
   `<script type="module" src="/src/....js">`.
2. Leave the stylesheet `<link>` alone — the page CSS already lives in `src/css/`
   and is bundled. Keep its `@import "./global.css";` so the cascade stays put.
3. Add the emitted `dist/assets/*.js` to `flist.txt` (`python flist.py` lists it).
4. Turn `build.minify` back on — `"terser"` runs in-process and needs no esbuild
   service process. `cssMinify` already does the CSS.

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
