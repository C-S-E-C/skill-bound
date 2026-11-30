/**
 * Regenerate `flist.json` from the contents of `dist/`.
 *
 * The manifest is the bootstrap loader's precache list: every entry is
 * downloaded, hash-verified, and stored in the `app_files` CacheStorage bucket
 * before the app iframe is allowed to start. Paths must therefore describe the
 * *deployed* tree, not the repository tree.
 *
 * Version fields (`alg`, `this`, `lastRequiredUpdate`) are preserved from the
 * committed manifest so that version bumps stay an explicit human decision.
 */
import { createHash } from "node:crypto";
import { readFile, readdir, stat, writeFile } from "node:fs/promises";
import { join, posix, relative, sep } from "node:path";

/**
 * Directories whose contents ship inside the precache manifest.
 *
 * `/assets/` holds everything Vite emitted (bundled CSS, and later any module
 * chunks), so it has to be precached alongside the verbatim trees.
 */
const INCLUDED_PREFIXES = [
  "/assets/",
  "/css/",
  "/js/",
  "/data/",
  "/music/",
  "/maps/",
  "/pwa/",
];

/** Exact files precached from the repository root. */
const INCLUDED_FILES = new Set(["/", "/index.html"]);

/** Top-level pages. They are served from the repository root. */
const INCLUDED_ROOT_PAGE = /^\/[^/]+\.html$/;

/**
 * Pages that exist but are not part of the shipped app payload: the error page,
 * the two developer tools, and the inventory demo scratch page.
 */
const EXCLUDED_SOURCES = new Set([
  "/404.html",
  "/getdev.html",
  "/mapeditor.html",
  "/inv-demo.html",
]);

/**
 * `images/` is ~423MB and deliberately *not* precached; only the four tile
 * sprites the battle renderer needs at startup are listed.
 */
const INCLUDED_IMAGE = /^\/images\/(?:ground|bushes|water|block)\.webp$/;

const SUPPORTED_EXTENSIONS = new Set([
  ".html", ".css", ".js", ".mjs", ".json", ".map",
  ".mp3", ".wav", ".ogg", ".m4a", ".aac",
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".ico",
  ".mp4", ".webm", ".mov", ".mkv",
]);

export function toManifestPath(root, absolutePath) {
  return "/" + relative(root, absolutePath).split(sep).join("/");
}

function isPrecached(manifestPath) {
  if (EXCLUDED_SOURCES.has(manifestPath)) return false;
  if (INCLUDED_FILES.has(manifestPath)) return true;
  if (INCLUDED_ROOT_PAGE.test(manifestPath)) return true;
  if (INCLUDED_IMAGE.test(manifestPath)) return true;
  return INCLUDED_PREFIXES.some((prefix) => manifestPath.startsWith(prefix));
}

function hasSupportedExtension(manifestPath) {
  return SUPPORTED_EXTENSIONS.has(posix.extname(manifestPath).toLowerCase());
}

async function walk(directory, out = []) {
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const full = join(directory, entry.name);
    if (entry.isDirectory()) {
      await walk(full, out);
    } else if (entry.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function hashFile(algorithm, bytes) {
  return createHash(algorithm.toLowerCase()).update(bytes).digest("hex");
}

/**
 * Keep the order of sources that already exist in the manifest (so diffs stay
 * readable), then append newly discovered files in a stable order.
 */
function orderSources(found, previousOrder) {
  const foundSet = new Set(found);
  const ordered = previousOrder.filter((source) => foundSet.has(source));
  const seen = new Set(ordered);
  const appended = [...foundSet]
    .filter((source) => !seen.has(source))
    .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  return [...ordered, ...appended];
}

/**
 * @param {object} options
 * @param {string} options.distDir   Built site root.
 * @param {object} options.manifest  The committed manifest (source of version fields).
 * @returns {Promise<object>} A new manifest object.
 */
export async function generateManifest({ distDir, manifest }) {
  const algorithm = String(manifest.alg || "SHA256").toUpperCase();
  const files = Array.isArray(manifest.files) ? manifest.files : [];

  const previousOrder = files
    .map((entry) => entry.source)
    .filter((source) => typeof source === "string");

  // Externally hosted cache entries are authored by hand; carry them over
  // untouched. Older entries keep the URL in `source`, newer ones in `url`.
  const external = files.filter((entry) => {
    const url = typeof entry.url === "string" ? entry.url : entry.source;
    return typeof url === "string" && /^\s*https?:\/\//i.test(url);
  });

  const absoluteFiles = await walk(distDir);
  const available = new Map();
  for (const absolute of absoluteFiles) {
    const manifestPath = toManifestPath(distDir, absolute);
    if (!hasSupportedExtension(manifestPath) || !isPrecached(manifestPath)) {
      continue;
    }
    available.set(manifestPath, absolute);
  }

  // The "/" alias refers to index.html; it is cached but excluded from the
  // byte total, matching checkflist.py's accounting.
  if (available.has("/index.html")) {
    available.set("/", available.get("/index.html"));
  }

  // Refuse to publish a manifest for a missing or half-built output. Without
  // this, pointing `--flist-only` at an empty `dist/` silently produces a
  // manifest that contains nothing but the external URLs, and the bootstrap
  // loader would then wipe its cache down to those two entries.
  const REQUIRED = ["/index.html", "/home.html", "/js/shell.js"];
  const missing = REQUIRED.filter((source) => !available.has(source));
  if (missing.length > 0) {
    throw new Error(
      `Refusing to write flist.json: ${distDir} is missing ${missing.join(", ")}. ` +
        "Run `npm run build` first — `npm run flist` only re-hashes an existing build.",
    );
  }

  const orderedSources = orderSources([...available.keys()], previousOrder);

  const result = [];
  let requiredBytes = 0;
  for (const source of orderedSources) {
    const absolute = available.get(source);
    const bytes = await readFile(absolute);
    const size = (await stat(absolute)).size;
    result.push({ source, hash: hashFile(algorithm, bytes) });
    if (source !== "/") requiredBytes += size;
  }

  // Preserve externally hosted cache entries exactly as authored.
  result.push(...external.map((entry) => ({ ...entry })));

  const next = {
    alg: algorithm,
    this: { ...(manifest.this || {}) },
    lastRequiredUpdate: Number(manifest.lastRequiredUpdate || 0),
    requiredBytes,
    files: result,
  };

  return next;
}

export async function writeManifest(distDir, manifest) {
  const target = join(distDir, "flist.json");
  await writeFile(
    target,
    JSON.stringify(manifest, null, 4) + "\n",
    "utf8",
  );
  return target;
}
