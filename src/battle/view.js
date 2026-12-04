/* ============================================
   Battle view — PixiJS

   The world is a single container that is only translated (the camera);
   tiles are a recycled pool covering the visible area, so moving never
   re-uploads a 3200x3200 bitmap. Players are containers in world space.
   The local player is drawn by the DOM self layer at screen centre.
   ============================================ */

import {
    Application,
    Container,
    Graphics,
    Sprite,
    Text,
    Texture,
    TextureStyle,
} from "pixi.js";

const TEAM_COLORS = {
    A: 0x33b5ff,
    B: 0xff5f95,
};

/** The local player: green and always above the other players. */
const SELF_COLOR = 0x37f07d;

const FALLBACK_TILE_COLORS = {
    A: 0x1d2b3e,
    G: 0x1f3a2b,
    W: 0x16324a,
    B: 0x2a2f3a,
};

const PLAYER_RADIUS = 14;
const TILE_MARGIN = 1;
/** F3 movement routes fade out over this window instead of one frame. */
const DEBUG_ROUTE_RETENTION_MS = 3000;

/**
 * @param {{
 *   mount: HTMLElement,
 *   tileSize: number,
 *   tileSources: Record<string, string>,
 *   background?: number,
 * }} options
 */
export async function createBattleView({ mount, tileSize, tileSources, background = 0x0d1320 }) {
    const app = new Application();
    await app.init({
        background,
        antialias: false,
        autoDensity: true,
        autoStart: false,
        resizeTo: mount,
        resolution: Math.min(window.devicePixelRatio || 1, 2),
        preference: "webgl",
        powerPreference: "high-performance",
    });

    mount.appendChild(app.canvas);
    app.canvas.style.position = "absolute";
    app.canvas.style.inset = "0";
    app.canvas.style.width = "100%";
    app.canvas.style.height = "100%";

    // Pixel art: never smooth tiles or text when the camera is scaled later.
    TextureStyle.defaultOptions.scaleMode = "nearest";

    const textures = new Map();
    await Promise.all(
        Object.entries(tileSources).map(async ([tile, source]) => {
            try {
                textures.set(tile, await loadTexture(source));
            } catch (error) {
                console.warn(`Tile sprite failed: ${source}`, error);
                textures.set(tile, createFallbackTexture(app, tile, tileSize));
            }
        }),
    );

    const world = new Container();
    const tileLayer = new Container();
    const gridLayer = new Graphics();
    const debugLayer = new Graphics();
    const playerLayer = new Container();
    // Sort by zIndex so the local player can stay on top of everyone else.
    playerLayer.sortableChildren = true;
    world.addChild(tileLayer, gridLayer, debugLayer, playerLayer);
    app.stage.addChild(world);

    const tilePool = [];
    let rows = [];
    let columns = 0;
    let mapVersion = 0;
    let visibleKey = "";

    const playerViews = new Map();
    const camera = { x: 0, y: 0 };
    let debugRoutes = null;

    const stats = {
        canvasWidth: 0,
        canvasHeight: 0,
        terrainMs: 0,
        playersMs: 0,
        projectilesMs: 0,
        effectsMs: 0,
        projectileCount: 0,
        effectCount: 0,
        tileCount: 0,
        playerCount: 0,
    };

    function textureFor(tile) {
        return textures.get(tile) || textures.get("A");
    }

    function setMap(nextRows) {
        rows = Array.isArray(nextRows) ? nextRows : [];
        columns = rows.reduce((max, row) => Math.max(max, row.length), 0);
        mapVersion += 1;
        drawGrid();
        // Force a full pool refresh on the next render.
        visibleKey = "";
    }

    /** Faint tile grid every two tiles, like the old canvas renderer. */
    function drawGrid() {
        gridLayer.clear();
        if (!rows.length) return;
        const step = tileSize * 2;
        const mapPixelWidth = columns * tileSize;
        const mapPixelHeight = rows.length * tileSize;
        for (let x = 0; x <= mapPixelWidth; x += step) {
            gridLayer.moveTo(x, 0).lineTo(x, mapPixelHeight);
        }
        for (let y = 0; y <= mapPixelHeight; y += step) {
            gridLayer.moveTo(0, y).lineTo(mapPixelWidth, y);
        }
        gridLayer.stroke({ width: 1, color: 0xffffff, alpha: 0.06 });
    }

    function visibleRange(width, height) {
        const left = -world.x - tileSize * TILE_MARGIN;
        const top = -world.y - tileSize * TILE_MARGIN;
        return {
            x0: Math.max(0, Math.floor(left / tileSize)),
            y0: Math.max(0, Math.floor(top / tileSize)),
            x1: Math.min(columns - 1, Math.ceil((left + width) / tileSize)),
            y1: Math.min(rows.length - 1, Math.ceil((top + height) / tileSize)),
        };
    }

    function syncTiles(range) {
        if (!rows.length || range.x1 < range.x0 || range.y1 < range.y0) return;
        const key = `${range.x0}:${range.y0}:${range.x1}:${range.y1}:${mapVersion}`;
        if (key === visibleKey) return;
        visibleKey = key;

        const startedAt = performance.now();
        let used = 0;
        for (let tileY = range.y0; tileY <= range.y1; tileY += 1) {
            const row = rows[tileY] || "";
            for (let tileX = range.x0; tileX <= range.x1; tileX += 1) {
                let sprite = tilePool[used];
                if (!sprite) {
                    sprite = new Sprite();
                    tilePool.push(sprite);
                    tileLayer.addChild(sprite);
                }
                sprite.texture = textureFor(row[tileX] || "A");
                sprite.position.set(tileX * tileSize, tileY * tileSize);
                sprite.visible = true;
                used += 1;
            }
        }
        for (let index = used; index < tilePool.length; index += 1) {
            tilePool[index].visible = false;
        }

        stats.tileCount = used;
        stats.terrainMs = performance.now() - startedAt;
    }

    function createPlayerView(player, isSelf) {
        const root = new Container();
        // Higher zIndex = drawn later = on top (the local player never hides
        // under a remote one standing on the same spot).
        root.zIndex = isSelf ? 1 : 0;
        const color = isSelf ? SELF_COLOR : teamColor(player.team);

        const body = new Graphics()
            .circle(0, 0, PLAYER_RADIUS)
            .fill(color)
            .stroke({ width: 2, color: 0xe9f5ff });

        const label = new Text({
            text: String(player.name || "PLAYER"),
            resolution: 2,
            style: {
                fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace",
                fontSize: 11,
                fill: 0xffffff,
                stroke: { color: 0x000000, width: 3 },
            },
        });
        label.anchor.set(0.5, 1);
        label.y = -PLAYER_RADIUS - 4;

        root.addChild(body, label);
        return {
            root,
            body,
            label,
            isSelf,
            color,
            team: player.team,
            name: String(player.name || "PLAYER"),
            x: Number(player.x) || 0,
            y: Number(player.y) || 0,
            targetX: Number(player.x) || 0,
            targetY: Number(player.y) || 0,
        };
    }

    function destroyPlayerView(view) {
        playerLayer.removeChild(view.root);
        view.root.destroy({ children: true });
    }

    function syncPlayers(players, selfId) {
        const startedAt = performance.now();
        const seen = new Set();

        players.forEach((player, id) => {
            seen.add(id);
            const isSelf = String(id) === String(selfId);

            const x = Number(player.x);
            const y = Number(player.y);
            if (!Number.isFinite(x) || !Number.isFinite(y)) return;

            let view = playerViews.get(id);
            if (!view) {
                view = createPlayerView(player, isSelf);
                view.x = x;
                view.y = y;
                view.root.position.set(x, y);
                playerLayer.addChild(view.root);
                playerViews.set(id, view);
            }
            view.isSelf = isSelf;
            const zIndex = isSelf ? 1 : 0;
            if (view.root.zIndex !== zIndex) view.root.zIndex = zIndex;

            view.targetX = x;
            view.targetY = y;

            const name = String(player.name || "PLAYER");
            if (view.name !== name) {
                view.name = name;
                view.label.text = name;
            }
            // The local player is green (the old "you" colour); everyone else
            // uses their team colour.
            const color = isSelf ? SELF_COLOR : teamColor(player.team);
            if (view.color !== color) {
                view.color = color;
                view.body
                    .clear()
                    .circle(0, 0, PLAYER_RADIUS)
                    .fill(color)
                    .stroke({ width: 2, color: 0xe9f5ff });
            }
        });

        for (const [id, view] of playerViews) {
            if (seen.has(id)) continue;
            destroyPlayerView(view);
            playerViews.delete(id);
        }

        stats.playerCount = playerViews.size;
        stats.playersMs = performance.now() - startedAt;
    }

    function drawDebug() {
        debugLayer.clear();
        if (!debugRoutes) return;
        const now = performance.now();
        for (const entry of debugRoutes.values()) {
            const segments = Array.isArray(entry.segments) ? entry.segments : [];
            // Drop expired segments so a long debugging session does not keep
            // growing the trail.
            entry.segments = segments.filter(
                (segment) => now - segment.at <= DEBUG_ROUTE_RETENTION_MS,
            );
            for (const segment of entry.segments) {
                const age = now - segment.at;
                const alpha = Math.max(0.12, 1 - age / DEBUG_ROUTE_RETENTION_MS);
                drawRoute(segment.direct, 0xffffff, alpha);
                drawRoute(segment.shortest, 0x39e06f, alpha);
                drawRoute(segment.smooth, 0x33aaff, alpha);
            }
        }
    }

    function drawRoute(points, color, alpha = 0.9) {
        if (!Array.isArray(points) || points.length < 2) return;
        debugLayer.moveTo(points[0].x, points[0].y);
        for (let index = 1; index < points.length; index += 1) {
            debugLayer.lineTo(points[index].x, points[index].y);
        }
        debugLayer.stroke({ width: 2, color, alpha });
    }

    /**
     * @param {number} dt seconds since the previous frame
     * @param {{ x: number, y: number }} self local player position
     */
    function render(dt, self) {
        const width = app.screen.width;
        const height = app.screen.height;
        stats.canvasWidth = width;
        stats.canvasHeight = height;

        camera.x = self.x;
        camera.y = self.y;
        world.position.set(Math.round(width / 2 - self.x), Math.round(height / 2 - self.y));

        syncTiles(visibleRange(width, height));

        // Remote players ease towards their last reported position instead of
        // teleporting on every packet; a large jump is a real teleport/correction.
        // The local player is the camera anchor: pin it exactly, so the circle
        // and the world can never drift apart by a smoothing frame.
        const smoothing = Math.min(1, dt * 14);
        const snapDistance = 320;
        playerViews.forEach((view) => {
            if (view.isSelf) {
                view.x = self.x;
                view.y = self.y;
            } else {
                const deltaX = view.targetX - view.x;
                const deltaY = view.targetY - view.y;
                if (Math.hypot(deltaX, deltaY) > snapDistance) {
                    view.x = view.targetX;
                    view.y = view.targetY;
                } else {
                    view.x += deltaX * smoothing;
                    view.y += deltaY * smoothing;
                }
            }
            view.root.position.set(view.x, view.y);
        });

        drawDebug();
        app.render();
    }

    function setDebugRoutes(routes) {
        // The caller keeps the Map alive; redraw happens in render().
        debugRoutes = routes;
    }

    function destroy() {
        for (const view of playerViews.values()) destroyPlayerView(view);
        playerViews.clear();
        app.destroy(true, { children: true });
    }

    return {
        stats,
        setMap,
        syncPlayers,
        setDebugRoutes,
        render,
        destroy,
        get screen() {
            return app.screen;
        },
    };
}

function teamColor(team) {
    return TEAM_COLORS[team] ?? TEAM_COLORS.A;
}

/**
 * Plain <img> loading instead of Pixi's `Assets`: the tile set is four known
 * files that are already precached, and Assets' format probing can keep its
 * promise pending on machines/browsers where the detection images never settle.
 */
function loadTexture(source) {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.crossOrigin = "anonymous";
        image.onload = () => {
            const texture = Texture.from(image);
            texture.source.style.scaleMode = "nearest";
            resolve(texture);
        };
        image.onerror = () => reject(new Error(`image failed to load: ${source}`));
        image.src = source;
    });
}

function createFallbackTexture(app, tile, tileSize) {
    const color = FALLBACK_TILE_COLORS[tile] ?? FALLBACK_TILE_COLORS.A;
    return app.renderer.generateTexture(
        new Graphics().rect(0, 0, tileSize, tileSize).fill(color),
    );
}
