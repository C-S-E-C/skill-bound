/* ============================================
   Battle engine — PixiJS view + Rapier physics

   One object owns the map, the simulation and the rendering. `battle.js`
   keeps the netcode and the HUD; everything visual goes through here.
   ============================================ */

import { createBattlePhysics } from "./physics.js";
import { createBattleView } from "./view.js";

const DEFAULT_MAP = "air.map";
const FALLBACK_SIZE = 100;

/** Walkable/solid characters every map may use, even without an image. */
const DEFAULT_TILE_CHARS = ["A", "G", "W", "B"];
/** What an unknown character in a row becomes (the renderer's own fallback). */
const FALLBACK_TILE = "A";

/**
 * Parse a map file into rectangular rows.
 *
 * Map files are a 100x100 grid of tile characters, one row per line, and the
 * author appends a credit line at the very end:
 *
 *     AAAA...AAAA
 *     ...           (100 rows)
 *     MAP BY ARTHURCHENCHEN
 *
 * Parsing every non-empty line as a row used to turn that credit into a 101st
 * row: only its first 14-21 characters were tiles, the rest defaulted to
 * ground, so the map showed a blank row at the bottom that the player could
 * walk on. The grid width is therefore taken from the *most common* line
 * length — real rows all agree — and any line of a different width is treated
 * as metadata and ignored.
 *
 * Characters without tile art are coerced to ground, matching what the map
 * editor reports ("这些格子会按 A 处理") instead of silently dropping a row.
 *
 * @param {string} text raw file contents
 * @param {Iterable<string>} [tileChars] accepted tile characters
 * @returns {string[]} rows of equal width
 */
export function parseMapText(text, tileChars = DEFAULT_TILE_CHARS) {
    const allowed = tileChars instanceof Set ? tileChars : new Set(tileChars);
    const lines = String(text ?? "")
        .split(/\r?\n/)
        .map((line) => line.trim())
        .filter(Boolean);
    if (!lines.length) throw new Error("empty map");

    const width = dominantRowWidth(lines);
    const rows = [];
    const skipped = [];
    lines.forEach((line, index) => {
        if (line.length !== width) {
            // Credit/comment line. Naming it makes a malformed row easy to
            // find (an uneven row shrinks the map height by one).
            skipped.push(index + 1);
            return;
        }
        rows.push(Array.from(line, (char) => (allowed.has(char) ? char : FALLBACK_TILE)).join(""));
    });
    if (!rows.length) throw new Error("empty map");
    if (skipped.length) {
        // Informational only: every map file ends with a credit line.
        const where = skipped.slice(0, 5).join(", ") + (skipped.length > 5 ? ", ..." : "");
        console.info(`[map] ignored ${skipped.length} non-grid line(s): ${where} (grid width ${width})`);
    }
    return rows;
}

/** The length shared by the most lines; ties go to the wider one. */
function dominantRowWidth(lines) {
    const counts = new Map();
    for (const line of lines) {
        counts.set(line.length, (counts.get(line.length) || 0) + 1);
    }
    let width = 0;
    let best = 0;
    for (const [length, count] of counts) {
        if (count > best || (count === best && length > width)) {
            width = length;
            best = count;
        }
    }
    return width;
}

/**
 * @param {{
 *   mount: HTMLElement,
 *   tileSize: number,
 *   hitboxRadius: number,
 *   moveSpeed: number,
 *   tileSources: Record<string, string>,
 * }} options
 */
export async function createBattleEngine({
    mount,
    tileSize,
    hitboxRadius,
    moveSpeed,
    tileSources,
}) {
    const [view, physics] = await Promise.all([
        createBattleView({ mount, tileSize, tileSources }),
        createBattlePhysics({ tileSize, hitboxRadius }),
    ]);
    // Whatever has art is a valid tile in a map file.
    const tileChars = new Set(Object.keys(tileSources ?? {}));
    for (const char of DEFAULT_TILE_CHARS) tileChars.add(char);

    const stats = view.stats;
    stats.mapWidth = 0;
    stats.mapHeight = 0;
    stats.physicsMs = 0;

    let mapRows = [];

    function applyMap(rows) {
        mapRows = rows;
        view.setMap(rows);
        physics.setMap(rows);
        stats.mapWidth = rows.reduce((max, row) => Math.max(max, row.length), 0);
        stats.mapHeight = rows.length;
    }

    /**
     * Load a map and rebuild both the tile pool and the collision world.
     * A missing/broken map falls back to an empty field instead of leaving the
     * player with a black screen.
     */
    async function loadMap(mapName) {
        const safeName = sanitizeMapName(mapName);
        try {
            const response = await fetch(`/maps/${safeName}`);
            if (!response.ok) throw new Error(`map not found: ${safeName}`);
            const rows = parseMapText(await response.text(), tileChars);
            applyMap(rows);
            return { name: safeName, rows };
        } catch (error) {
            console.warn(`Map load failed (${safeName}); using fallback field.`, error);
            applyMap(new Array(FALLBACK_SIZE).fill("A".repeat(FALLBACK_SIZE)));
            return { name: safeName, rows: mapRows };
        }
    }

    /** Move the body to a walkable spot near (x, y). */
    function teleport(x, y) {
        const free = physics.resolveFreePosition(Number(x) || 0, Number(y) || 0);
        physics.teleport(free.x, free.y);
        return free;
    }

    function position() {
        return physics.position();
    }

    /**
     * Apply a server position only when it really differs: accepting small
     * echoes every frame would fight the local simulation.
     */
    function teleportIfFar(x, y, threshold = 12) {
        const current = physics.position();
        if (Math.hypot(current.x - x, current.y - y) <= threshold) return current;
        return teleport(x, y);
    }

    /** Advance physics; returns the authoritative local position. */
    function stepPlayer(dt, directionX, directionY, speed = moveSpeed) {
        const startedAt = performance.now();
        const next = physics.step(dt, directionX, directionY, speed);
        stats.physicsMs = performance.now() - startedAt;
        return next;
    }

    function syncPlayers(players, selfId) {
        view.syncPlayers(players, selfId);
    }

    function render(dt, self, hidden = null, bombOverlay = null) {
        view.render(dt, self, hidden, bombOverlay);
    }

    /** Fire-and-forget one-shot effect; the view owns the sprite lifetime. */
    function playSkillFx(effect) {
        view.playSkillFx(effect);
    }

    /** Floating damage numbers above a victim. */
    function showDamage(effect) {
        view.showDamage?.(effect);
    }

    function setDebugRoutes(routes) {
        view.setDebugRoutes(routes);
    }

    function destroy() {
        view.destroy();
        physics.destroy();
    }

    return {
        stats,
        loadMap,
        teleport,
        teleportIfFar,
        stepPlayer,
        syncPlayers,
        render,
        playSkillFx,
        showDamage,
        setDebugRoutes,
        position,
        destroy,
        get mapRows() {
            return mapRows;
        },
    };
}

export function sanitizeMapName(mapName) {
    if (typeof mapName !== "string") return DEFAULT_MAP;
    const trimmed = mapName.trim();
    if (!/^[A-Za-z0-9._-]+\.map$/.test(trimmed)) return DEFAULT_MAP;
    return trimmed;
}
