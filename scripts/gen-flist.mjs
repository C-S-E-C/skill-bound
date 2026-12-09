/**
 * Build `flist.json` from the curated list in `flist.txt`.
 *
 * `flist.txt` is the source of truth and is meant to be edited (or regenerated
 * with `python flist.py`):
 *
 *     v4.0p1
 *     /
 *     /index.html
 *     /js/shell.js
 *     /music/waiting.mp3
 *     https://assets.r2.syntropica.top/logo/white.black.svg
 *
 * The first non-empty line is the version name. Every following line is either a
 * deployment path (`/...`, resolved inside `dist/`) or an absolute URL, which is
 * carried into the manifest without a hash. Blank lines and `#` comments are
 * ignored.
 *
 * `flist.json` itself stays a generated artifact: same shape as before, one hash
 * per local file, so the bootstrap loader and its SHA256 verification are
 * unchanged.
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const EXTERNAL = /^https?:\/\//i;
/** Sizing requests must not stall the build when the CDN is unreachable. */
const EXTERNAL_SIZE_TIMEOUT_MS = 15000;

/**
 * Ask the CDN how large an external asset is.
 *
 * External files are downloaded by the bootstrap page like any local file, so
 * their bytes belong in `requiredBytes`; without this the boot screen reports a
 * package smaller than what it actually fetches. An unreachable CDN degrades to
 * a recorded size of 0 instead of failing the build.
 *
 * A HEAD's `content-length` is not always usable: with `content-encoding:
 * zstd|br|gzip` present the header may be missing or describe the compressed
 * size, while the browser's `arrayBuffer()` sees the decoded bytes that the
 * loader actually counts. In that case (and whenever HEAD fails) download the
 * asset once and measure the decoded length.
 *
 * @param {string} url
 * @returns {Promise<number>}
 */
async function fetchExternalSize(url) {
  try {
    const response = await fetch(url, {
      method: "HEAD",
      signal: AbortSignal.timeout(EXTERNAL_SIZE_TIMEOUT_MS),
    });
    if (response.ok && !response.headers.get("content-encoding")) {
      const length = Number(response.headers.get("content-length"));
      if (Number.isFinite(length) && length > 0) return length;
    }
  } catch {
    // Fall back to GET; the request may simply be slow or HEAD may be blocked.
  }

  try {
    const response = await fetch(url, {
      cache: "no-store",
      signal: AbortSignal.timeout(EXTERNAL_SIZE_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error("HTTP " + response.status);
    return (await response.arrayBuffer()).byteLength;
  } catch (error) {
    console.warn(
      `flist: could not size ${url} (${error.message}), counting 0 bytes`,
    );
    return 0;
  }
}

/**
 * @param {string} root Repository root.
 * @returns {Promise<{name: string, entries: string[]}>}
 */
export async function readSourceList(root) {
  const text = await readFile(join(root, "flist.txt"), "utf8");
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"));

  if (lines.length === 0) {
    throw new Error(
      "flist.txt is empty: the first line must be the version name.",
    );
  }

  const [name, ...entries] = lines;
  return { name, entries };
}

function resolveLocal(distDir, source) {
  const relative = source === "/" ? "index.html" : source.replace(/^\/+/, "");
  return join(distDir, relative);
}

/**
 * @param {object} options
 * @param {string} options.distDir  Built site root.
 * @param {{name: string, entries: string[]}} options.list  Parsed flist.txt.
 * @returns {Promise<object>} A new manifest object.
 */
export async function generateManifest({ distDir, list }) {
  const algorithm = "SHA256";
  const files = [];
  let requiredBytes = 0;
  let externalBytes = 0;

  for (const source of list.entries) {
    if (EXTERNAL.test(source)) {
      const size = await fetchExternalSize(source);
      externalBytes += size;
      requiredBytes += size;
      files.push({ source, hash: "" });
      continue;
    }

    let bytes;
    try {
      bytes = await readFile(resolveLocal(distDir, source));
    } catch {
      throw new Error(
        `flist.txt lists ${source}, but it is not in ${distDir}. ` +
          "Run `npm run build` first, or drop the line.",
      );
    }

    files.push({
      source,
      hash: createHash(algorithm.toLowerCase()).update(bytes).digest("hex"),
    });
    // "/" and "/index.html" are cached under different keys, so both copies are
    // really downloaded: count every entry to keep the total honest.
    requiredBytes += bytes.byteLength;
  }

  if (files.length === 0) {
    throw new Error("flist.txt lists no files, refusing to write an empty manifest.");
  }

  return {
    alg: algorithm,
    // The manifest has no committed counterpart any more: `flist.txt` is the only
    // input. `id` stays at 0 so the loader's optional "update available" prompt
    // never fires; content changes are caught by the per-file hash check, which
    // is the path that actually matters.
    this: { name: list.name, id: 0 },
    lastRequiredUpdate: 0,
    requiredBytes,
    externalBytes,
    files,
  };
}

export async function writeManifest(distDir, manifest) {
  const target = join(distDir, "flist.json");
  await writeFile(target, JSON.stringify(manifest) + "\n", "utf8");
  return target;
}
