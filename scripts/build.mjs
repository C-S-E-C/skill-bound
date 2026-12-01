/**
 * Production build.
 *
 *   1. Vite emits the HTML documents listed in `vite.config.js`, and copies
 *      `public/` verbatim on top.
 *   2. `flist.json` is generated from the curated list in `flist.txt`, hashed
 *      against the files that actually landed in `dist/`.
 *
 * Stylesheets and classic `<script src>` tags stay out of the bundle: bundling
 * the CSS would invert the cascade against `global.css`, and converting the
 * 3288 lines of globally-scoped page scripts to ES modules is a separate
 * change. See BUILD.md.
 *
 * Usage:
 *   node scripts/build.mjs                full build
 *   node scripts/build.mjs --flist-only   regenerate dist/flist.json only
 *   node scripts/build.mjs --sync-repo    also write flist.json back to the repo
 */
import { realpathSync } from "node:fs";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import viteConfig from "../vite.config.js";
import {
  generateManifest,
  readSourceList,
  writeManifest,
} from "./gen-flist.mjs";

// Same canonicalisation as vite.config.js: a mapped drive must not yield two
// spellings of the same path, or Vite's ids and the copied output disagree.
function canonicalPath(target) {
  try {
    return realpathSync.native(target);
  } catch {
    return realpathSync(target);
  }
}

const root = canonicalPath(resolve(dirname(fileURLToPath(import.meta.url)), ".."));
const dist = join(root, "dist");
const publicDir = join(root, "public");

const args = new Set(process.argv.slice(2));
const flistOnly = args.has("--flist-only");
const syncRepo = args.has("--sync-repo");

/**
 * Local-only leftovers that must never reach the artifact. `effects.backup/` is
 * an untracked 438 MB scratch copy that is absent from a CI checkout; excluding
 * it keeps a laptop build identical to the deployed one.
 */
const EXCLUDED_PATHS = [
  /[\\/]effects\.backup([\\/]|$)/,
  /[\\/]\.DS_Store$/,
];

function isExcluded(source) {
  return EXCLUDED_PATHS.some((pattern) => pattern.test(source));
}

/**
 * Vite's `publicDir` copy has no filter, so the build copies `public/` itself and
 * turns `publicDir` off for the build only. The dev server still uses it.
 */
async function copyPublic() {
  await cp(publicDir, dist, {
    recursive: true,
    filter: (source) => !isExcluded(source),
  });
}

async function runVite() {
  const { build } = await import("vite");
  // The config is imported natively instead of being read by Vite, so Vite does
  // not have to bundle it (which would require spawning the esbuild service).
  await build({ ...viteConfig, configFile: false });
}

async function regenerateManifest() {
  const list = await readSourceList(root);
  let previous = {};
  try {
    previous = JSON.parse(await readFile(join(root, "flist.json"), "utf8"));
  } catch {
    // No committed manifest yet: `alg` defaults to SHA256 and the id to 0.
  }

  const next = await generateManifest({ distDir: dist, list, previous });
  const written = await writeManifest(dist, next);
  if (syncRepo) {
    await writeFile(
      join(root, "flist.json"),
      JSON.stringify(next, null, 4) + "\n",
      "utf8",
    );
  }
  const bytes = next.requiredBytes;
  console.log(
    `flist.json: "${next.this.name}" · ${next.files.length} entries · ` +
      `${(bytes / 1048576).toFixed(2)} MB -> ${written}`,
  );
}

async function main() {
  if (!flistOnly) {
    await rm(dist, { recursive: true, force: true });
    await mkdir(dist, { recursive: true });
    await runVite();
    await copyPublic();
  }
  await regenerateManifest();
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
