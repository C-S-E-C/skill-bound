import { createLogger, defineConfig } from "vite";
import { realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Canonicalise the project root. On Windows a mapped drive (subst, e.g. A:\ ->
// D:\Documents\DEV) makes the same file reachable under two names: Vite
// realpaths some ids to the target and keeps others under the mapped drive,
// which breaks its HTML proxy modules. Only realpathSync.native follows a subst
// mapping, so prefer it and fall back to the plain implementation.
function canonicalPath(target) {
  try {
    return realpathSync.native(target);
  } catch {
    return realpathSync(target);
  }
}

const root = canonicalPath(dirname(fileURLToPath(import.meta.url)));

/**
 * The pages intentionally use classic `<script src>` tags (see BUILD.md), so
 * Vite emits one "can't be bundled without type=module" warning per tag on
 * every build — about thirty lines of noise that hide real problems. Only that
 * exact message is dropped.
 */
const logger = createLogger();
const warn = logger.warn.bind(logger);
logger.warn = (message, options) => {
  const text = typeof message === "string" ? message : message?.message ?? "";
  if (text.includes('can\'t be bundled without type="module"')) return;
  warn(message, options);
};

/**
 * HTML pages processed by Vite.
 *
 * Every page sits at the repository root, so its URL mirrors its filename.
 * Fragments that are not real documents (`public/logout.html`,
 * `public/getdev.html`) and the error page are shipped verbatim from `public/`,
 * because Rollup's HTML entry requires a document.
 *
 * All other assets live in `public/`, mirroring their URL: `public/images/...`
 * is served at `/images/...`, `public/css/...` at `/css/...`. Vite copies that
 * tree untouched, so stylesheet order, filenames and the `flist.json` hash list
 * all stay exactly as they were.
 */
const htmlEntries = {
  index: "index.html",
  home: "home.html",
  battle: "battle.html",
  dashboard: "dashboard.html",
  "inv-demo": "inv-demo.html",
  lang: "lang.html",
  login: "login.html",
  pair: "pair.html",
  return: "return.html",
  settings: "settings.html",
  signup: "signup.html",
};

export default defineConfig({
  root,
  base: "/",
  publicDir: resolve(root, "public"),
  customLogger: logger,
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // The site has always shipped untranspiled modern JavaScript (classic
    // <script> tags, no build step), so "esnext" preserves existing behaviour
    // instead of introducing a syntax baseline nobody tested against.
    target: "esnext",
    // Nothing is bundled yet: stylesheets and page scripts are served verbatim
    // from public/, so there is no chunk to minify. Leaving minification off
    // keeps `npm run build` byte-identical between a laptop and CI (and avoids
    // depending on the esbuild service). Turn it on once pages import modules.
    minify: false,
    assetsDir: "assets",
    // Vite must know about public/ so `/css/...` and `/js/...` resolve as public
    // assets instead of emitting "doesn't exist at build time" warnings. The copy
    // itself is done by scripts/build.mjs, which can exclude the local-only
    // effects.backup/ tree that this option has no filter for.
    copyPublicDir: false,
    // The deployed tree is hash-verified by flist.json + sw.js, so hashed
    // filenames would only churn the manifest. Stable names keep diffs small.
    rollupOptions: {
      input: Object.fromEntries(
        Object.entries(htmlEntries).map(([name, file]) => [
          name,
          resolve(root, file),
        ]),
      ),
      output: {
        entryFileNames: "assets/[name].js",
        chunkFileNames: "assets/[name].js",
        assetFileNames: "assets/[name][extname]",
      },
    },
  },
  server: {
    port: 5173,
  },
});
