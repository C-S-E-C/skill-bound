/* ============================================
   Battle engine — PixiJS view + Rapier physics

   One object owns the map, the simulation and the rendering. `battle.js`
   keeps the netcode and the HUD; everything visual goes through here.
   ============================================ */

import { createBattlePhysics } from "./physics.js";
import { createBattleView } from "./view.js";

const DEFAULT_MAP = "air.map";
const FALLBACK_SIZE = 100;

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
            const rows = (await response.text())
                .split(/\r?\n/)
                .map((line) => line.trim())
                .filter(Boolean);
            if (!rows.length) throw new Error("empty map");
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

    function render(dt, self) {
        view.render(dt, self);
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
