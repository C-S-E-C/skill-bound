/* ============================================
   Battle physics — Rapier 2D

   The map is static, so blocked tiles are merged into one cuboid per
   horizontal run instead of one collider per tile. The local player is a
   kinematic body driven by Rapier's character controller: it slides along
   walls instead of stopping dead, and cannot tunnel through them when a
   frame takes long.
   ============================================ */

import RAPIER from "@dimforge/rapier2d-compat";

/** Tiles the player cannot walk through. `G` (bush) is walkable. */
export const SOLID_TILES = new Set(["B", "W"]);

const FIXED_STEP = 1 / 60;
// A frame that took longer than this (tab restored, breakpoint) must not try
// to simulate every missed step; dropping the backlog beats a freeze.
const MAX_STEPS_PER_FRAME = 5;

let rapierPromise = null;

function loadRapier() {
    if (!rapierPromise) rapierPromise = RAPIER.init().then(() => RAPIER);
    return rapierPromise;
}

/**
 * @param {{ tileSize: number, hitboxRadius: number }} options
 */
export async function createBattlePhysics({ tileSize, hitboxRadius }) {
    const physics = await loadRapier();
    const world = new physics.World({ x: 0, y: 0 });
    world.timestep = FIXED_STEP;

    const body = world.createRigidBody(
        physics.RigidBodyDesc.kinematicPositionBased(),
    );
    const collider = world.createCollider(
        physics.ColliderDesc.ball(hitboxRadius),
        body,
    );

    // Small skin so the controller does not fight the wall it is touching.
    const controller = world.createCharacterController(Math.max(0.01, hitboxRadius * 0.01));
    controller.setUp({ x: 0, y: 1 });
    controller.enableSnapToGround(0);
    controller.setApplyImpulsesToDynamicBodies(false);

    let staticColliders = [];
    let rows = [];
    let columns = 0;
    let accumulator = 0;

    function addStaticCuboid(centerX, centerY, halfWidth, halfHeight) {
        staticColliders.push(
            world.createCollider(
                physics.ColliderDesc.cuboid(halfWidth, halfHeight)
                    .setTranslation(centerX, centerY),
            ),
        );
    }

    function clearMap() {
        for (const collider of staticColliders) {
            world.removeCollider(collider, false);
        }
        staticColliders = [];
    }

    function isSolidTile(tileX, tileY) {
        if (tileX < 0 || tileY < 0 || tileX >= columns || tileY >= rows.length) {
            return true;
        }
        const row = rows[tileY] || "";
        return SOLID_TILES.has(row[tileX] || "A");
    }

    /** Would the player's circular hitbox touch a solid tile at (x, y)? */
    function isFreeCircle(x, y) {
        const minTileX = Math.floor((x - hitboxRadius) / tileSize);
        const maxTileX = Math.floor((x + hitboxRadius) / tileSize);
        const minTileY = Math.floor((y - hitboxRadius) / tileSize);
        const maxTileY = Math.floor((y + hitboxRadius) / tileSize);
        for (let tileY = minTileY; tileY <= maxTileY; tileY += 1) {
            for (let tileX = minTileX; tileX <= maxTileX; tileX += 1) {
                if (!isSolidTile(tileX, tileY)) continue;
                const left = tileX * tileSize;
                const top = tileY * tileSize;
                const nearestX = clamp(x, left, left + tileSize);
                const nearestY = clamp(y, top, top + tileSize);
                const deltaX = x - nearestX;
                const deltaY = y - nearestY;
                if (deltaX * deltaX + deltaY * deltaY < hitboxRadius * hitboxRadius) {
                    return false;
                }
            }
        }
        return true;
    }

    /**
     * Replace the collision map. Vertical runs are merged per row, then four
     * walls close the map so the player cannot leave it.
     */
    function setMap(nextRows) {
        clearMap();
        rows = Array.isArray(nextRows) ? nextRows : [];
        columns = rows.reduce((max, row) => Math.max(max, row.length), 0);

        rows.forEach((row, tileY) => {
            let runStart = -1;
            for (let tileX = 0; tileX <= columns; tileX += 1) {
                const solid = tileX < columns && SOLID_TILES.has(row[tileX] || "A");
                if (solid && runStart < 0) {
                    runStart = tileX;
                } else if (!solid && runStart >= 0) {
                    const width = tileX - runStart;
                    addStaticCuboid(
                        (runStart + width / 2) * tileSize,
                        (tileY + 0.5) * tileSize,
                        (width * tileSize) / 2,
                        tileSize / 2,
                    );
                    runStart = -1;
                }
            }
        });

        const worldWidth = columns * tileSize;
        const worldHeight = rows.length * tileSize;
        const wall = tileSize * 2;
        // Top / bottom / left / right walls, just outside the tile grid.
        addStaticCuboid(worldWidth / 2, -wall / 2, worldWidth / 2, wall / 2);
        addStaticCuboid(worldWidth / 2, worldHeight + wall / 2, worldWidth / 2, wall / 2);
        addStaticCuboid(-wall / 2, worldHeight / 2, wall / 2, worldHeight / 2);
        addStaticCuboid(worldWidth + wall / 2, worldHeight / 2, wall / 2, worldHeight / 2);

        accumulator = 0;
    }

    /** Move the body immediately (map load, server correction). */
    function teleport(x, y) {
        body.setTranslation({ x, y }, true);
        body.setNextKinematicTranslation({ x, y });
    }

    function position() {
        const translation = body.translation();
        return { x: translation.x, y: translation.y };
    }

    /**
     * Pick the closest walkable spot to (x, y). Spawning inside a wall — or
     * with the hitbox overlapping one — would leave the character controller
     * unable to move at all.
     */
    function resolveFreePosition(x, y) {
        if (!rows.length) return { x, y };
        if (isFreeCircle(x, y)) return { x, y };

        const startTileX = Math.floor(x / tileSize);
        const startTileY = Math.floor(y / tileSize);
        const centerTileX = Math.floor(columns / 2);
        const centerTileY = Math.floor(rows.length / 2);
        // Spiral outwards from the requested tile. The first ring is usually
        // enough, so this never becomes a full-map scan in practice.
        for (let radius = 0; radius < Math.max(columns, rows.length); radius += 1) {
            for (let offsetY = -radius; offsetY <= radius; offsetY += 1) {
                for (let offsetX = -radius; offsetX <= radius; offsetX += 1) {
                    if (radius > 0 && Math.abs(offsetX) !== radius && Math.abs(offsetY) !== radius) continue;
                    const tileX = startTileX + offsetX;
                    const tileY = startTileY + offsetY;
                    if (isSolidTile(tileX, tileY)) continue;
                    const centerX = (tileX + 0.5) * tileSize;
                    const centerY = (tileY + 0.5) * tileSize;
                    if (isFreeCircle(centerX, centerY)) {
                        return { x: centerX, y: centerY };
                    }
                }
            }
        }
        return {
            x: (centerTileX + 0.5) * tileSize,
            y: (centerTileY + 0.5) * tileSize,
        };
    }

    function stepOnce(deltaX, deltaY) {
        if (deltaX !== 0 || deltaY !== 0) {
            controller.computeColliderMovement(collider, { x: deltaX, y: deltaY });
            const movement = controller.computedMovement();
            const current = body.translation();
            body.setNextKinematicTranslation({
                x: current.x + movement.x,
                y: current.y + movement.y,
            });
        }
        world.step();
    }

    /**
     * Advance the simulation with a fixed timestep and return the new position.
     * @param {number} dt seconds since the previous frame
     * @param {number} directionX -1..1
     * @param {number} directionY -1..1
     * @param {number} speed world units per second
     */
    function step(dt, directionX, directionY, speed) {
        accumulator += clamp(dt, 0, 0.25);
        const stepX = directionX * speed * FIXED_STEP;
        const stepY = directionY * speed * FIXED_STEP;
        let steps = 0;
        while (accumulator >= FIXED_STEP && steps < MAX_STEPS_PER_FRAME) {
            stepOnce(stepX, stepY);
            accumulator -= FIXED_STEP;
            steps += 1;
        }
        if (steps >= MAX_STEPS_PER_FRAME) accumulator = 0;
        return { ...position(), stepped: steps > 0 };
    }

    function destroy() {
        clearMap();
        world.free();
    }

    return {
        setMap,
        isSolidTile,
        resolveFreePosition,
        teleport,
        step,
        position,
        destroy,
    };
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}
