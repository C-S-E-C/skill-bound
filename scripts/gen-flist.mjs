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
 * @param {object} [options.previous]  Existing flist.json, for `alg` and the
 *                                     version id.
 * @returns {Promise<object>} A new manifest object.
 */
export async function generateManifest({ distDir, list, previous = {} }) {
  const algorithm = String(previous.alg || "SHA256").toUpperCase();
  const files = [];
  let requiredBytes = 0;

  for (const source of list.entries) {
    if (EXTERNAL.test(source)) {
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
    // The "/" alias points at index.html, which is already counted separately.
    if (source !== "/") requiredBytes += bytes.byteLength;
  }

  if (files.length === 0) {
    throw new Error("flist.txt lists no files, refusing to write an empty manifest.");
  }

  return {
    alg: algorithm,
    // The version name comes from flist.txt; the numeric id is preserved so the
    // loader's "update available" prompt does not fire on every deploy.
    this: { name: list.name, id: Number(previous.this?.id ?? 0) },
    lastRequiredUpdate: Number(previous.lastRequiredUpdate ?? 0),
    requiredBytes,
    files,
  };
}

export async function writeManifest(distDir, manifest) {
  const target = join(distDir, "flist.json");
  await writeFile(target, JSON.stringify(manifest, null, 4) + "\n", "utf8");
  return target;
}
