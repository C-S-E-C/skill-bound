#!/usr/bin/env node
/**
 * Validate a champion asset pack against `change_effects.md`.
 *
 *   node scripts/check-champion.mjs                # every pack under public/champions
 *   node scripts/check-champion.mjs <pack> [...]   # one or more pack folders
 *
 * The contract is deliberately mechanical: sizes, grid layout, file names and
 * the element <-> skill mapping are all fixed, so this script can check a pack
 * without a browser, a bundler or any image library — it only reads the PNG
 * header (IHDR) and the JSON.
 *
 * Exit code 1 when a pack has an error. Warnings never fail the run.
 */
import { readFile, readdir, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const CATALOG_PATH = join(ROOT, "public/data/skills.json");
const CHAMPION_ROOT = join(ROOT, "public/champions");

// ---- the contract (mirror of change_effects.md) --------------------------
const ELEMENTS = [
  "fire", "ice", "lightning", "wind", "water", "shadow", "beacon", "rock",
  "sand", "forest", "time", "space", "soul", "poison", "gold",
];
const SLOT_ORDER = ["offense", "defense", "support", "control", "utility"];
const DIRECTIONS = ["N", "NE", "E", "SE", "S", "SW", "W", "NW"];
/** Idle stills are named after the direction, lower-case (n.png, ne.png, ...). */
const idleFile = (direction) => `${direction.toLowerCase()}.png`;

const CHAR_FRAME = 64;
const CHAR_COLUMNS = 4;
const CHAR_ROWS = 8;
const CHAR_FRAME_MS = [60, 250];

const ICON_SIZE = 48;

const FX_FRAME = 96;
const FX_COLUMNS = 6;
const FX_ROWS = 1;
const FX_FRAME_MS = [40, 300];
const BLEND_MODES = new Set(["add", "normal"]);

const SKILL_LEVELS = [1, 2, 3, 4];
const ID_RE = /^[a-z][a-z0-9]*(?:_[a-z0-9]+)*$/;
const FILE_RE = /^[a-z0-9][a-z0-9_.-]*$/;
const LAYER_HINT = {
  line: "projectile",
  cone: "fan",
  circle: "shockwave",
  bounce: "bounce",
  self: "aura",
  target: "lock-on",
  placed: "zone",
  wall: "wall",
  teleport: "blink",
  trail: "trail",
  global: "screen",
};

// ---- reporting -----------------------------------------------------------
function createReport(packName) {
  const entries = [];
  return {
    packName,
    entries,
    error: (message) => entries.push({ level: "error", message }),
    warn: (message) => entries.push({ level: "warn", message }),
    ok: (message) => entries.push({ level: "ok", message }),
    errors: () => entries.filter((entry) => entry.level === "error").length,
    warnings: () => entries.filter((entry) => entry.level === "warn").length,
  };
}

function printReport(report) {
  const shown = report.entries.filter((entry) => entry.level !== "ok");
  const okCount = report.entries.length - shown.length;
  console.log(`\npack ${report.packName}`);
  for (const entry of report.entries) {
    if (entry.level === "ok") continue;
    const label = entry.level === "error" ? "ERR " : "WARN";
    console.log(`  ${label} ${entry.message}`);
  }
  if (okCount) console.log(`  ok   ${okCount} check(s) passed`);
  console.log(
    `  -> ${report.errors()} error(s), ${report.warnings()} warning(s)`,
  );
}

// ---- helpers -------------------------------------------------------------
function pngInfo(buffer) {
  if (buffer.length < 29) return { error: "file is too short to be a PNG" };
  if (buffer.readUInt32BE(0) !== 0x89504e47 || buffer.readUInt32BE(4) !== 0x0d0a1a0a) {
    return { error: "not a PNG (bad signature)" };
  }
  if (buffer.toString("ascii", 12, 16) !== "IHDR") {
    return { error: "PNG has no IHDR chunk" };
  }
  return {
    width: buffer.readUInt32BE(16),
    height: buffer.readUInt32BE(20),
    bitDepth: buffer[24],
    colorType: buffer[25],
    interlace: buffer[28],
  };
}

function resolveInside(packDir, relativePath) {
  if (typeof relativePath !== "string" || !relativePath.trim()) return null;
  if (isAbsolute(relativePath)) return null;
  const absolute = resolve(packDir, relativePath);
  const inside = relative(packDir, absolute);
  if (!inside || inside.startsWith("..") || isAbsolute(inside)) return null;
  return absolute;
}

async function fileSize(path) {
  try {
    return (await stat(path)).size;
  } catch {
    return null;
  }
}

/**
 * @param {ReturnType<typeof createReport>} report
 * @param {string} packDir
 * @param {string} relativePath
 * @param {{ width: number, height: number, what: string, maxKb?: number }} expected
 */
async function checkPng(report, packDir, relativePath, expected) {
  const absolute = resolveInside(packDir, relativePath);
  if (!absolute) {
    report.error(`${relativePath}: path escapes the pack folder`);
    return null;
  }
  if (!existsSync(absolute)) {
    report.error(`${relativePath}: missing (${expected.what})`);
    return null;
  }
  const size = await fileSize(absolute);
  if (size === null) {
    report.error(`${relativePath}: cannot read`);
    return null;
  }
  if (size === 0) {
    report.error(`${relativePath}: empty file`);
    return null;
  }
  if (expected.maxKb && size > expected.maxKb * 1024) {
    report.warn(`${relativePath}: ${(size / 1024).toFixed(0)} KB (budget ${expected.maxKb} KB)`);
  }
  const info = pngInfo(await readFile(absolute));
  if (info.error) {
    report.error(`${relativePath}: ${info.error}`);
    return null;
  }
  if (info.bitDepth !== 8) {
    report.error(`${relativePath}: bit depth ${info.bitDepth}, expected 8`);
  }
  if (info.colorType !== 6) {
    report.error(`${relativePath}: colour type ${info.colorType}, expected 6 (RGBA)`);
  }
  if (info.interlace !== 0) {
    report.error(`${relativePath}: interlaced PNG, expected non-interlaced`);
  }
  if (info.width !== expected.width || info.height !== expected.height) {
    report.error(
      `${relativePath}: ${info.width}x${info.height}, expected ${expected.width}x${expected.height} (${expected.what})`,
    );
    return info;
  }
  report.ok(`${relativePath}: ${info.width}x${info.height}`);
  return info;
}

/** Files in a folder (empty array when the folder is missing). */
async function listFiles(dir) {
  if (!existsSync(dir)) return [];
  const entries = await readdir(dir, { withFileTypes: true });
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

// ---- the actual checks ---------------------------------------------------
async function checkPack(packDir, catalog) {
  const packName = basename(packDir);
  const report = createReport(packName);

  const manifestPath = join(packDir, "champion.json");
  if (!existsSync(manifestPath)) {
    report.error("champion.json: missing");
    return report;
  }

  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    report.error(`champion.json: invalid JSON (${error.message})`);
    return report;
  }

  // --- manifest ---------------------------------------------------------
  const known = new Set(["schema", "id", "element", "name_zh", "name_en", "character", "fx", "skills", "notes"]);
  for (const key of Object.keys(manifest)) {
    if (!known.has(key)) report.warn(`champion.json: unknown field "${key}" (ignored)`);
  }
  if (manifest.schema !== 1) report.error("champion.json: schema must be 1");
  if (typeof manifest.id !== "string" || !ID_RE.test(manifest.id)) {
    report.error("champion.json: id must be snake_case (a-z, 0-9, _)");
  } else if (manifest.id !== packName) {
    report.error(`champion.json: id "${manifest.id}" does not match folder "${packName}"`);
  }
  if (!ELEMENTS.includes(manifest.element)) {
    report.error(`champion.json: element "${manifest.element}" is not one of ${ELEMENTS.join(", ")}`);
    return report;
  }
  if (typeof manifest.name_zh !== "string" || !manifest.name_zh.trim()) {
    report.error("champion.json: name_zh is required");
  }
  if (manifest.name_en !== undefined && typeof manifest.name_en !== "string") {
    report.error("champion.json: name_en must be a string");
  }

  // --- character --------------------------------------------------------
  const character = manifest.character ?? {};
  if (typeof character !== "object" || Array.isArray(character)) {
    report.error("champion.json: character must be an object");
  } else {
    if (character.frame_ms !== undefined &&
        !(Number.isFinite(character.frame_ms) &&
          character.frame_ms >= CHAR_FRAME_MS[0] &&
          character.frame_ms <= CHAR_FRAME_MS[1])) {
      report.error(`champion.json: character.frame_ms must be ${CHAR_FRAME_MS[0]}..${CHAR_FRAME_MS[1]}`);
    }
    for (const key of Object.keys(character)) {
      if (key !== "frame_ms") report.warn(`champion.json: unknown character field "${key}" (ignored)`);
    }
  }

  await checkPng(report, packDir, "character/walk.png", {
    width: CHAR_FRAME * CHAR_COLUMNS,
    height: CHAR_FRAME * CHAR_ROWS,
    what: `${CHAR_COLUMNS} columns x ${CHAR_ROWS} rows of ${CHAR_FRAME}px`,
    maxKb: 160,
  });

  const idleDir = join(packDir, "character/idle");
  if (existsSync(idleDir)) {
    const expectedIdle = new Set(DIRECTIONS.map((direction) => idleFile(direction)));
    for (const direction of DIRECTIONS) {
      await checkPng(report, packDir, `character/idle/${idleFile(direction)}`, {
        width: CHAR_FRAME,
        height: CHAR_FRAME,
        what: "idle still",
        maxKb: 32,
      });
    }
    for (const name of await listFiles(idleDir)) {
      if (!expectedIdle.has(name)) {
        report.warn(`character/idle/${name}: not a direction still (unused)`);
      }
    }
  } else {
    report.warn("character/idle/: not provided (walk frame 0 will be used for idling)");
  }
  for (const name of await listFiles(join(packDir, "character"))) {
    if (name !== "walk.png") report.warn(`character/${name}: not part of the pack (unused)`);
  }

  // --- fx defaults ------------------------------------------------------
  const fx = manifest.fx ?? {};
  if (typeof fx !== "object" || Array.isArray(fx)) {
    report.error("champion.json: fx must be an object");
  } else {
    if (fx.frame_ms !== undefined &&
        !(Number.isFinite(fx.frame_ms) &&
          fx.frame_ms >= FX_FRAME_MS[0] &&
          fx.frame_ms <= FX_FRAME_MS[1])) {
      report.error(`champion.json: fx.frame_ms must be ${FX_FRAME_MS[0]}..${FX_FRAME_MS[1]}`);
    }
    if (fx.blend !== undefined && !BLEND_MODES.has(fx.blend)) {
      report.error(`champion.json: fx.blend must be "add" or "normal"`);
    }
    for (const key of Object.keys(fx)) {
      if (!["frame_ms", "blend"].includes(key)) {
        report.warn(`champion.json: unknown fx field "${key}" (ignored)`);
      }
    }
  }

  // --- skills -----------------------------------------------------------
  const expectedSkills = catalog.get(manifest.element) ?? [];
  const overrides = manifest.skills ?? {};
  if (typeof overrides !== "object" || Array.isArray(overrides)) {
    report.error("champion.json: skills must be an object keyed by skill id");
  } else {
    const expectedIds = new Set(expectedSkills.map((skill) => skill.id));
    for (const [skillId, value] of Object.entries(overrides)) {
      if (!expectedIds.has(skillId)) {
        report.error(
          `champion.json: skills.${skillId} is not a ${manifest.element} skill ` +
          `(expected ${[...expectedIds].join(", ")})`,
        );
        continue;
      }
      if (typeof value !== "object" || Array.isArray(value) || value === null) {
        report.error(`champion.json: skills.${skillId} must be an object`);
        continue;
      }
      for (const key of Object.keys(value)) {
        if (!["blend", "frame_ms"].includes(key)) {
          report.warn(`champion.json: unknown skills.${skillId} field "${key}" (ignored)`);
        }
      }
      if (value.blend !== undefined && !BLEND_MODES.has(value.blend)) {
        report.error(`champion.json: skills.${skillId}.blend must be "add" or "normal"`);
      }
      if (value.frame_ms !== undefined &&
          !(Number.isFinite(value.frame_ms) &&
            value.frame_ms >= FX_FRAME_MS[0] &&
            value.frame_ms <= FX_FRAME_MS[1])) {
        report.error(`champion.json: skills.${skillId}.frame_ms must be ${FX_FRAME_MS[0]}..${FX_FRAME_MS[1]}`);
      }
    }
  }

  const expectedFiles = new Set();
  for (const skill of expectedSkills) {
    for (const level of SKILL_LEVELS) {
      expectedFiles.add(`fx/${skill.id}_lv${level}.png`);
      expectedFiles.add(`icons/${skill.id}_lv${level}.png`);
      await checkPng(report, packDir, `fx/${skill.id}_lv${level}.png`, {
        width: FX_FRAME * FX_COLUMNS,
        height: FX_FRAME * FX_ROWS,
        what: `${FX_COLUMNS} frames of ${FX_FRAME}px (${skill.id} lv${level}, ${LAYER_HINT[skill.shape] ?? skill.shape})`,
        maxKb: 96,
      });
      await checkPng(report, packDir, `icons/${skill.id}_lv${level}.png`, {
        width: ICON_SIZE,
        height: ICON_SIZE,
        what: `icon (${skill.id} lv${level})`,
        maxKb: 32,
      });
    }
  }

  // Leftovers from a renamed/replaced skill set are the most common mistake.
  for (const folder of ["fx", "icons"]) {
    for (const name of await listFiles(join(packDir, folder))) {
      const relativePath = `${folder}/${name}`;
      if (!expectedFiles.has(relativePath)) {
        report.warn(`${relativePath}: not part of this element's kit (unused)`);
      }
      if (!FILE_RE.test(name)) {
        report.error(`${relativePath}: file names must be lower-case a-z 0-9 _ . -`);
      }
    }
  }

  return report;
}

// ---- entry point ---------------------------------------------------------
async function loadCatalog() {
  const data = JSON.parse(await readFile(CATALOG_PATH, "utf8"));
  const byElement = new Map();
  for (const skill of data.skills) {
    if (!byElement.has(skill.element)) byElement.set(skill.element, []);
    byElement.get(skill.element).push(skill);
  }
  // Keep the pack order deterministic: offense, defense, support, control, utility.
  for (const skills of byElement.values()) {
    skills.sort((left, right) => SLOT_ORDER.indexOf(left.category) - SLOT_ORDER.indexOf(right.category));
  }
  return byElement;
}

async function main() {
  const args = process.argv.slice(2).filter((arg) => !arg.startsWith("-"));
  const catalog = await loadCatalog();
  let packs = [];

  if (args.length) {
    packs = args.map((arg) => resolve(process.cwd(), arg));
    for (const pack of packs) {
      if (!existsSync(pack)) {
        console.error(`pack not found: ${pack}`);
        process.exitCode = 1;
      }
    }
    packs = packs.filter((pack) => existsSync(pack));
  } else {
    if (!existsSync(CHAMPION_ROOT)) {
      console.error(`no packs: ${relative(ROOT, CHAMPION_ROOT)} does not exist`);
      process.exitCode = 1;
      return;
    }
    const entries = await readdir(CHAMPION_ROOT, { withFileTypes: true });
    packs = entries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => join(CHAMPION_ROOT, entry.name))
      .sort();

    // index.json is how the game discovers champions.
    const indexPath = join(CHAMPION_ROOT, "index.json");
    if (!existsSync(indexPath)) {
      console.error("public/champions/index.json: missing (array of champion ids)");
      process.exitCode = 1;
    } else {
      try {
        const index = JSON.parse(await readFile(indexPath, "utf8"));
        if (!Array.isArray(index) || index.some((id) => typeof id !== "string" || !ID_RE.test(id))) {
          console.error("public/champions/index.json: must be an array of snake_case ids");
          process.exitCode = 1;
        } else {
          const indexed = new Set(index);
          for (const dir of packs) {
            if (!indexed.has(basename(dir))) {
              console.error(`public/champions/index.json: missing "${basename(dir)}"`);
              process.exitCode = 1;
            }
          }
          for (const id of index) {
            if (!packs.some((dir) => basename(dir) === id)) {
              console.error(`public/champions/index.json: "${id}" has no folder`);
              process.exitCode = 1;
            }
          }
        }
      } catch (error) {
        console.error(`public/champions/index.json: invalid JSON (${error.message})`);
        process.exitCode = 1;
      }
    }
  }

  let errors = 0;
  for (const pack of packs) {
    const report = await checkPack(pack, catalog);
    printReport(report);
    errors += report.errors();
  }

  const total = packs.length;
  console.log(`\n${total} pack(s) checked, ${errors} error(s)`);
  if (errors) process.exitCode = 1;
}

await main();
