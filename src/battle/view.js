/* ============================================
   Battle view — PixiJS

   The world is a single container that is only translated (the camera);
   tiles are a recycled pool covering the visible area, so moving never
   re-uploads a 3200x3200 bitmap. Players are containers in world space.
   The local player is drawn by the DOM self layer at screen centre.
   ============================================ */

import {
    AnimatedSprite,
    Application,
    Container,
    Graphics,
    Rectangle,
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
/** Champion walk sheet: 4 columns x 8 rows of 64px frames (rows N..NW). */
const CHAMPION_FRAME = 64;
const CHAMPION_WALK_COLUMNS = 4;
const CHAMPION_WALK_MS = 110;
/** 64px art on a 32px tile map, slightly under two tiles tall. */
const CHAMPION_SPRITE_SCALE = 0.75;
const TILE_MARGIN = 1;
/** F3 movement routes fade out over this window instead of one frame. */
const DEBUG_ROUTE_RETENTION_MS = 3000;

/**
 * Remote players are drawn from a short snapshot buffer instead of easing
 * towards the newest packet.
 *
 * The old loop did `x += (target - x) * dt * 14`, which is an exponential
 * filter with a ~71ms time constant: every packet was still visually "in
 * flight" for a tenth of a second. Interpolating between two timestamped
 * samples and extrapolating briefly when a packet is late removes that
 * constant lag, and makes motion follows wall-clock time rather than packet
 * arrival, so a dropped frame no longer stutters the player.
 *
 * 45ms is about two 50Hz updates: enough to smooth jitter, small enough that
 * the opponent still feels immediate.
 */
const INTERP_DELAY_MS = 45;
/** Predicted motion is capped so a lost packet cannot fling a player. */
const EXTRAPOLATE_MAX_MS = 120;
/** Update speed cap for extrapolation, in world units/sec. */
const MAX_EXTRAPOLATE_SPEED = 320;
/** A jump larger than this is a teleport/respawn, not motion. */
const SNAP_DISTANCE = 320;
/** How long samples are kept for interpolation. */
const SAMPLE_RETENTION_MS = 1000;
const MAX_SAMPLES = 12;
/** Pushing against a wall stops the position; after this long, stop predicting. */
const HALT_AFTER_MS = 80;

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
    // One-shot skill effects live above the units they are cast around.
    const fxLayer = new Container();
    // Bomb markers sit above every unit and effect; they are pooled by key.
    const bombLayer = new Container();
    world.addChild(tileLayer, gridLayer, debugLayer, playerLayer, fxLayer, bombLayer);
    app.stage.addChild(world);

    const tilePool = [];
    let rows = [];
    let columns = 0;
    let mapVersion = 0;
    let visibleKey = "";

    const playerViews = new Map();

    // ---- bomb-mode overlay (planted fuse + carrier marker) ----
    const bombMarkers = new Map();
    function bombMarker(key) {
        let marker = bombMarkers.get(key);
        if (!marker) {
            const icon = new Graphics();
            icon.circle(0, 0, 9).fill({ color: 0x2b1408, alpha: 0.9 }).stroke({ width: 2, color: 0xffb347 });
            icon.rect(-1.5, -14, 3, 6).fill(0xffd166);
            icon.circle(7, -16, 2.2).fill(0xff7b2d);
            const label = new Text({
                text: "",
                resolution: 2,
                style: {
                    fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace",
                    fontSize: 12,
                    fill: 0xffd166,
                    stroke: { color: 0x000000, width: 3 },
                },
            });
            label.anchor.set(0.5, 1);
            bombLayer.addChild(icon, label);
            marker = { icon, label, lastText: "" };
            bombMarkers.set(key, marker);
        }
        return marker;
    }

    function drawBombOverlay(overlay, now) {
        const active = new Set();
        if (overlay) {
            for (const bomb of overlay.planted || []) {
                const key = `bomb-${bomb.side}`;
                active.add(key);
                const marker = bombMarker(key);
                marker.icon.position.set(bomb.x, bomb.y);
                marker.icon.scale.set(1);
                marker.icon.alpha = 0.72 + 0.28 * Math.sin(now / 150);
                const text = `${Math.max(0, Math.ceil(bomb.fuseLeft))}s`;
                if (marker.lastText !== text) {
                    marker.lastText = text;
                    marker.label.text = text;
                }
                marker.label.position.set(bomb.x, bomb.y - 18);
                marker.icon.visible = true;
                marker.label.visible = true;
            }
            for (const carrier of overlay.carriers || []) {
                const key = `carrier-${carrier.id}`;
                active.add(key);
                const marker = bombMarker(key);
                marker.icon.position.set(carrier.x, carrier.y - 46);
                marker.icon.scale.set(0.72);
                marker.icon.alpha = 0.55 + 0.45 * Math.sin(now / 260);
                if (marker.lastText !== "持弹") {
                    marker.lastText = "持弹";
                    marker.label.text = "持弹";
                }
                marker.label.position.set(carrier.x, carrier.y - 58);
                marker.icon.visible = true;
                marker.label.visible = true;
            }
        }
        for (const [key, marker] of bombMarkers) {
            if (active.has(key)) continue;
            marker.icon.visible = false;
            marker.label.visible = false;
        }
    }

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

        // Champion art replaces the circle as soon as the walk sheet loads;
        // the circle stays as the fallback while it is missing or loading.
        const sprite = new Sprite();
        sprite.anchor.set(0.5, 1);
        sprite.y = PLAYER_RADIUS + 2;
        sprite.scale.set(CHAMPION_SPRITE_SCALE);
        sprite.visible = false;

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

        // One-way latency towards this peer, refreshed by rtc's probes.
        const latencyLabel = new Text({
            text: "",
            resolution: 2,
            style: {
                fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace",
                fontSize: 10,
                fill: 0x8fe3ff,
                stroke: { color: 0x000000, width: 3 },
            },
        });
        latencyLabel.anchor.set(0.5, 0);
        latencyLabel.y = PLAYER_RADIUS + 3;
        latencyLabel.visible = false;

        // Combat status: a slim bar above the name tag, hidden until the
        // record carries hp/maxHp (i.e. after the battle starts).
        const hpBar = new Graphics();
        hpBar.visible = false;

        root.addChild(sprite, body, label, latencyLabel, hpBar);
        return {
            root,
            body,
            sprite,
            label,
            latencyLabel,
            hpBar,
            hp: null,
            maxHp: 0,
            downed: false,
            dead: false,
            championId: null,
            walkFrames: null,
            playerId: player.id == null ? null : String(player.id),
            facing: 2, // east

            latencyText: "",
            isSelf,
            color,
            team: player.team,
            name: String(player.name || "PLAYER"),
            x: Number(player.x) || 0,
            y: Number(player.y) || 0,
            // Interpolation state: arrival times are the only clock the
            // renderer needs, so unsynchronised device clocks never matter.
            samples: [],
            halted: false,
        };
    }

    function destroyPlayerView(view) {
        playerLayer.removeChild(view.root);
        view.root.destroy({ children: true });
    }

    function syncPlayers(players, selfId) {
        const startedAt = performance.now();
        const now = startedAt;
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
            view.playerId = player.id == null ? view.playerId : String(player.id);
            const zIndex = isSelf ? 1 : 0;
            if (view.root.zIndex !== zIndex) view.root.zIndex = zIndex;

            // Health/downed flags ride along with the roster record; a missing
            // value means "no combat state yet", so the bar stays hidden.
            const nextHp = Number(player.hp);
            const nextMaxHp = Number(player.maxHp);
            view.hp = Number.isFinite(nextHp) ? nextHp : null;
            view.maxHp = Number.isFinite(nextMaxHp) && nextMaxHp > 0 ? nextMaxHp : 0;
            view.downed = player.downed === true;
            view.dead = player.dead === true || player.isDead === true;

            // `moving === false` comes from the binary position frame and means
            // "I stopped": the predictor must not keep going past this sample.
            pushSample(view, x, y, now, player.moving !== false);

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

            const championId = String(player.champion || "");
            if (championId !== view.championId) {
                view.championId = championId;
                view.walkFrames = null;
                view.sprite.visible = false;
                view.body.visible = true;
                view.label.y = -PLAYER_RADIUS - 4;
                if (championId) {
                    championWalkSheet(championId).then((frames) => {
                        if (!frames || view.championId !== championId) return;
                        view.walkFrames = frames;
                        view.sprite.texture = frames[view.facing][0];
                        view.sprite.visible = true;
                        view.body.visible = false;
                        view.label.y = -PLAYER_RADIUS - 28;
                    });
                }
            }

            // Latency is measured against this peer, so it is meaningless for
            // the local player (always 0ms). A peer that never answers stands
            // in as a grey "?" instead of an invisible blank: silence here used
            // to look like the feature was broken.
            const latency = Number(player.latencyMs);
            const stale = player.latencyStale === true;
            const showLatency = !isSelf && (stale || (Number.isFinite(latency) && latency > 0));
            view.latencyLabel.visible = showLatency;
            if (showLatency) {
                const text = stale ? "?" : formatLatency(latency);
                if (view.latencyText !== text) {
                    view.latencyText = text;
                    view.latencyLabel.text = text;
                    view.latencyLabel.style.fill = stale ? 0x8b98a8 : latencyColor(latency);
                }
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

    /** Redraw the hp bar; the label's y depends on whether the sprite loaded. */
    function drawHealthBar(view) {
        const bar = view.hpBar;
        if (!bar) return;
        if (!view.maxHp || view.dead) {
            bar.visible = false;
            return;
        }
        bar.visible = true;
        const ratio = Math.min(1, Math.max(0, (Number(view.hp) || 0) / view.maxHp));
        const width = 44;
        const height = 5;
        const y = view.label.y - 8 - height;
        const color = ratio > 0.5 ? 0x5ce07a : ratio > 0.25 ? 0xf0c04a : 0xe05050;
        bar.clear();
        bar.roundRect(-width / 2, y, width, height, 2).fill({ color: 0x10121a, alpha: 0.85 });
        if (ratio > 0) {
            bar.roundRect(-width / 2 + 1, y + 1, Math.max(1, (width - 2) * ratio), height - 2, 1)
                .fill({ color, alpha: 0.95 });
        }
    }

    /**
     * Floating damage numbers. They live in world space above the victim and
     * fade out, so they scroll with the camera like everything else.
     */
    const damageFloaters = [];

    function showDamage({ x, y, amount, crit = false } = {}) {
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        const value = Math.max(0, Math.round(Number(amount) || 0));
        const label = new Text({
            text: crit ? `${value}!` : String(value),
            resolution: 2,
            style: {
                fontFamily: "ui-monospace, SFMono-Regular, Consolas, monospace",
                fontSize: crit ? 15 : 13,
                fontWeight: crit ? "bold" : "normal",
                fill: crit ? 0xffd54a : 0xffffff,
                stroke: { color: 0x000000, width: 4 },
            },
        });
        label.anchor.set(0.5, 1);
        label.position.set(x + (Math.random() * 14 - 7), y - PLAYER_RADIUS - 6);
        fxLayer.addChild(label);
        damageFloaters.push({ label, age: 0, life: 0.9, rise: crit ? 46 : 34 });
    }

    function updateFloaters(dt) {
        for (let index = damageFloaters.length - 1; index >= 0; index -= 1) {
            const item = damageFloaters[index];
            item.age += dt;
            const progress = item.age / item.life;
            if (progress >= 1) {
                if (item.label.parent) item.label.parent.removeChild(item.label);
                item.label.destroy();
                damageFloaters.splice(index, 1);
                continue;
            }
            item.label.y -= item.rise * dt;
            item.label.alpha = 1 - progress * progress;
        }
    }

    /**
     * @param {number} dt seconds since the previous frame
     * @param {{ x: number, y: number }} self local player position
     */
    function render(dt, self, hidden = null, bombOverlay = null) {
        const width = app.screen.width;
        const height = app.screen.height;
        stats.canvasWidth = width;
        stats.canvasHeight = height;

        camera.x = self.x;
        camera.y = self.y;
        world.position.set(Math.round(width / 2 - self.x), Math.round(height / 2 - self.y));

        syncTiles(visibleRange(width, height));

        // Remote players are sampled at `now - INTERP_DELAY_MS`: far enough
        // behind the newest packet to always have a second sample to
        // interpolate towards, close enough not to feel delayed. The local
        // player is the camera anchor and is pinned exactly in every frame.
        const now = performance.now();
        const target = now - INTERP_DELAY_MS;
        playerViews.forEach((view) => {
            if (view.isSelf) {
                // The local player never goes through syncPlayers' samples
                // (those only refresh on roster packets), so its direction has
                // to come from the frame-to-frame movement of the camera
                // anchor. Without this the sprite was frozen facing east.
                const dx = self.x - view.x;
                const dy = self.y - view.y;
                view.x = self.x;
                view.y = self.y;
                view.root.position.set(view.x, view.y);
                updateChampionSprite(view, now, dx, dy);
                view.root.visible = true;
                view.root.alpha = view.dead ? 0.35 : view.downed ? 0.8 : 1;
                drawHealthBar(view);
                return;
            }
            const position = samplePosition(view, target, now);
            if (position) {
                view.x = position.x;
                view.y = position.y;
            }
            view.root.position.set(view.x, view.y);
            // A unit hiding in grass (or behind a leaf canopy) is not drawn for
            // the opposing team. Sampling keeps running while hidden, so a
            // reveal snaps the sprite to its real position instead of leaving
            // it where it vanished, and no hidden trail is drawn.
            const hiddenNow = hidden && view.playerId != null && hidden.has(view.playerId);
            view.root.visible = !hiddenNow;
            if (!hiddenNow) updateChampionSprite(view, now);
            view.root.alpha = view.dead ? 0.35 : view.downed ? 0.8 : 1;
            drawHealthBar(view);
        });

        drawBombOverlay(bombOverlay, now);
        updateFloaters(dt);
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
        playSkillFx,
        showDamage,
        destroy,
        get screen() {
            return app.screen;
        },
    };
}

/**
 * Sliced walk-sheet frames per champion, cached by promise so two players
 * picking the same champion wait on a single image.
 */
const championSheetCache = new Map();

function championWalkSheet(championId) {
    if (!championId) return Promise.resolve(null);
    const cached = championSheetCache.get(championId);
    if (cached) return cached;
    const promise = loadTexture(`/champions/${championId}/character/walk.webp`)
        .then((base) => {
            const rows = [];
            for (let row = 0; row < 8; row += 1) {
                const frames = [];
                for (let column = 0; column < CHAMPION_WALK_COLUMNS; column += 1) {
                    frames.push(new Texture({
                        source: base.source,
                        frame: new Rectangle(
                            column * CHAMPION_FRAME,
                            row * CHAMPION_FRAME,
                            CHAMPION_FRAME,
                            CHAMPION_FRAME,
                        ),
                    }));
                }
                rows.push(frames);
            }
            return rows;
        })
        .catch((error) => {
            console.warn(`Champion sprite failed: ${championId}`, error);
            championSheetCache.delete(championId);
            return null;
        });
    championSheetCache.set(championId, promise);
    return promise;
}

/**
 * Row order of the walk sheet is N, NE, E, SE, S, SW, W, NW while the angle
 * table starts at east (0deg), so `+2` maps angle buckets onto rows.
 */
function updateChampionSprite(view, now, dx = null, dy = null) {
    if (!view.walkFrames) return;
    let moving;
    if (dx !== null || dy !== null) {
        // Local player: direction comes straight from this frame's movement.
        moving = Math.abs(dx) > 0.01 || Math.abs(dy) > 0.01;
        if (moving) applyFacing(view, dx, dy);
    } else {
        // Remote players: the newest two interpolated samples give direction.
        const samples = view.samples;
        moving = samples.length >= 2 && !view.halted;
        if (moving) {
            const last = samples[samples.length - 1];
            const previous = samples[samples.length - 2];
            applyFacing(view, last.x - previous.x, last.y - previous.y);
        }
    }
    const frames = view.walkFrames[view.facing];
    const frame = moving ? Math.floor(now / CHAMPION_WALK_MS) % frames.length : 0;
    if (view.sprite.texture !== frames[frame]) view.sprite.texture = frames[frame];
}

/** Map a movement delta onto the walk sheet row (0 = north, +2 = east). */
function applyFacing(view, dx, dy) {
    if (dx === 0 && dy === 0) return;
    const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
    const bucket = Math.round(angle / 45);
    const next = ((((bucket % 8) + 8) % 8) + 2) % 8;
    if (next !== view.facing) view.facing = next;
}

/** One-shot skill sheets: 6 horizontal frames of 96px, 80ms each (480ms). */
const FX_FRAME = 96;
const FX_COLUMNS = 6;
const FX_FRAME_MS = 80;
const fxSheetCache = new Map();

function skillFxSheet(url) {
    const cached = fxSheetCache.get(url);
    if (cached) return cached;
    const promise = loadTexture(url)
        .then((base) => {
            const frames = [];
            for (let column = 0; column < FX_COLUMNS; column += 1) {
                frames.push(new Texture({
                    source: base.source,
                    frame: new Rectangle(column * FX_FRAME, 0, FX_FRAME, FX_FRAME),
                }));
            }
            return frames;
        })
        .catch((error) => {
            console.warn(`Skill fx failed: ${url}`, error);
            fxSheetCache.delete(url);
            return null;
        });
    fxSheetCache.set(url, promise);
    return promise;
}

/**
 * Play a skill's 6-frame effect at a world position. `url` is the per-level
 * sheet (e.g. /champions/fire_swordsman/fx/slash_lv1.webp); the sprite is
 * rotated so it points along the caster's facing (east is baked in).
 */
function playSkillFx({ url, x, y, angle = 0 } = {}) {
    if (!url || !Number.isFinite(x) || !Number.isFinite(y)) return;
    skillFxSheet(url).then((frames) => {
        if (!frames) return;
        const sprite = new AnimatedSprite(frames);
        sprite.anchor.set(0.5, 0.5);
        sprite.position.set(x, y);
        sprite.rotation = Number(angle) || 0;
        // animationSpeed counts frames per 60Hz tick.
        sprite.animationSpeed = (1000 / 60) / FX_FRAME_MS;
        sprite.loop = false;
        fxLayer.addChild(sprite);
        let cleaned = false;
        const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            if (sprite.parent) sprite.parent.removeChild(sprite);
            sprite.destroy();
        };
        sprite.onComplete = cleanup;
        setTimeout(cleanup, FX_FRAME_MS * FX_COLUMNS + 500);
    });
}

function teamColor(team) {
    return TEAM_COLORS[team] ?? TEAM_COLORS.A;
}

/** Green / amber / red buckets, so a bad link is readable at a glance. */
function latencyColor(ms) {
    if (ms <= 60) return 0x53f08a;
    if (ms <= 120) return 0xffcc55;
    return 0xff6b6b;
}

function formatLatency(ms) {
    return `${Math.round(ms)}ms`;
}

/**
 * Record one received position.
 *
 * Samples are timestamped on *arrival*, which is the only clock both frames
 * can be trusted to share (the two devices' wall clocks may differ by hours).
 */
function pushSample(view, x, y, now, moving) {
    const samples = view.samples;
    const last = samples[samples.length - 1];
    if (last && last.x === x && last.y === y) {
        // Same position. A stop frame ("moving: false") disables prediction;
        // a player pushing against a wall keeps reporting "moving" with no
        // movement, so after a moment record a zero-velocity sample instead.
        view.halted = !moving;
        if (moving && now - last.t > HALT_AFTER_MS) {
            samples.push({ x, y, t: now });
        }
        return;
    }
    if (last && Math.hypot(x - last.x, y - last.y) > SNAP_DISTANCE) {
        // Teleport/respawn: the old history would drag the circle across the map.
        samples.length = 0;
    }
    view.halted = !moving;
    samples.push({ x, y, t: now });
    while (samples.length > MAX_SAMPLES) samples.shift();
}

/**
 * Position at `target` (a timestamp on the arrival clock): interpolate between
 * the two samples that bracket it, or extrapolate briefly from the newest pair
 * when the next packet has not arrived yet.
 */
function samplePosition(view, target, now) {
    const samples = view.samples;
    if (!samples.length) return null;

    while (samples.length > 2 && now - samples[0].t > SAMPLE_RETENTION_MS) {
        samples.shift();
    }

    if (samples.length === 1) return samples[0];

    const newest = samples[samples.length - 1];
    if (target >= newest.t) {
        if (view.halted) return newest;
        const previous = samples[samples.length - 2];
        const span = newest.t - previous.t;
        if (span <= 0) return newest;
        const aheadMs = Math.min(target - newest.t, EXTRAPOLATE_MAX_MS);
        if (aheadMs <= 0) return newest;
        let vx = ((newest.x - previous.x) / span) * 1000;
        let vy = ((newest.y - previous.y) / span) * 1000;
        const speed = Math.hypot(vx, vy);
        if (speed > MAX_EXTRAPOLATE_SPEED) {
            vx = (vx / speed) * MAX_EXTRAPOLATE_SPEED;
            vy = (vy / speed) * MAX_EXTRAPOLATE_SPEED;
        }
        return {
            x: newest.x + (vx * aheadMs) / 1000,
            y: newest.y + (vy * aheadMs) / 1000,
        };
    }

    if (target <= samples[0].t) return samples[0];

    let index = samples.length - 2;
    while (index > 0 && samples[index].t > target) index -= 1;
    const a = samples[index];
    const b = samples[index + 1];
    const span = b.t - a.t;
    if (span <= 0) return b;
    const k = Math.min(1, Math.max(0, (target - a.t) / span));
    return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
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
