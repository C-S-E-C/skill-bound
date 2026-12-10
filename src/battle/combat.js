/* ============================================
   Skill combat math — pure functions, no DOM/Pixi.

   The eight skills *are* the weapons: a cast resolves hits against the
   opposing team, and each hit carries the catalog's per-level damage. This
   module only answers "who is in the shape, and for how much"; health,
   downed/rescue timers and networking live in battle.js so they can be
   tested without a browser.

   Coordinate conventions match the rest of the game: world pixels, y down,
   angle 0 = east, positive angles rotate clockwise on screen (the same
   angle the FX sprites are rotated by).
   ============================================ */

export const COMBAT_LEVEL = 1;

/** Half width of a line/wall/trail band, in tiles. */
const BAND_HALF_WIDTH_TILES = 0.9;
/** Fan skills are described as 90 degree cones. */
const CONE_HALF_ANGLE = Math.PI / 4;
/** Placed/teleport skills land on a point; the point hits a small disc. */
const POINT_RADIUS_TILES = 1.5;
/** Bounce skills chain to further enemies inside this radius. */
const BOUNCE_RADIUS_TILES = 6;
const BOUNCE_MAX_TARGETS = 4;

const DAMAGE_LABEL_HINTS = ["命中伤害", "伤害", "每段伤害", "基础伤害"];

/** Damage of one hit at `level` (1..4); 0 for buffs/heals and placed objects. */
export function skillDamage(skill, level = COMBAT_LEVEL) {
    if (!skill || skill.damages_enemies === false) return 0;
    const values = Array.isArray(skill.damage_sample?.values)
        ? skill.damage_sample.values
        : [];
    const damage = Number(values[Math.max(0, level - 1)]);
    if (Number.isFinite(damage) && damage > 0) return damage;

    // Fallback for catalogs without damage_sample: first stat whose label
    // reads like damage (e.g. "命中伤害", "断层伤害").
    const stat = (skill.stats || []).find((entry) =>
        DAMAGE_LABEL_HINTS.some((hint) => String(entry?.label || "").includes(hint)),
    );
    const fallback = Number(stat?.values?.[Math.max(0, level - 1)]);
    return Number.isFinite(fallback) && fallback > 0 ? fallback : 0;
}

/** The skill's headline area value in tiles (range length or radius). */
export function skillAreaTiles(skill, level = COMBAT_LEVEL) {
    const values = Array.isArray(skill?.area?.values) ? skill.area.values : [];
    const value = Number(values[Math.max(0, level - 1)]);
    return Number.isFinite(value) && value > 0 ? value : 1;
}

export function areaIsRadius(skill) {
    return skill?.area?.measure === "radius";
}

function normalizeAngle(angle) {
    const twoPi = Math.PI * 2;
    let value = Number(angle) || 0;
    value %= twoPi;
    if (value < -Math.PI) value += twoPi;
    if (value > Math.PI) value -= twoPi;
    return value;
}

/**
 * Does `shape` cover `target` for a cast at (x, y) facing `angle`?
 *
 * `targets` is the caller's flat list; for target/bounce shapes the caller
 * resolves the nearest enemy first (see resolveSkillHits).
 */
function shapeCovers(shape, cast, target, skill, level, tileSize, targetRadius) {
    const range = skillAreaTiles(skill, level) * tileSize;
    const dx = target.x - cast.x;
    const dy = target.y - cast.y;
    const distance = Math.hypot(dx, dy);
    const reach = range + targetRadius;
    const cos = Math.cos(cast.angle);
    const sin = Math.sin(cast.angle);
    const forward = dx * cos + dy * sin;
    const lateral = Math.abs(dx * -sin + dy * cos);

    switch (shape) {
        case "line":
        case "wall":
        case "trail": {
            if (forward < -targetRadius || forward > reach) return false;
            const halfWidth =
                (shape === "line" ? BAND_HALF_WIDTH_TILES : BAND_HALF_WIDTH_TILES * 0.8) *
                tileSize;
            return lateral <= halfWidth + targetRadius;
        }
        case "cone": {
            if (distance > reach) return false;
            if (distance <= targetRadius) return true;
            const toTarget = Math.atan2(dy, dx);
            const delta = Math.abs(normalizeAngle(toTarget - cast.angle));
            return delta <= CONE_HALF_ANGLE;
        }
        case "circle":
        case "self": {
            // Radius around the caster (self skills) or around the cast point.
            return distance <= reach;
        }
        case "teleport":
        case "placed": {
            if (areaIsRadius(skill) && shape === "placed") {
                // A field centred on the caster's placement point: the
                // catalog only gives one radius, so treat it as the field.
                return distance <= reach;
            }
            const pointRadius = POINT_RADIUS_TILES * tileSize;
            const endX = cast.x + cos * Math.min(range, range);
            const endY = cast.y + sin * Math.min(range, range);
            return Math.hypot(target.x - endX, target.y - endY) <= pointRadius + targetRadius;
        }
        case "target": {
            // Lock-on: handled before shapeCovers by the nearest-target pass.
            return distance <= reach;
        }
        case "bounce": {
            return distance <= reach;
        }
        default:
            return distance <= reach;
    }
}

/** Closest target inside `reach` (target/bounce helpers). */
function nearestTarget(cast, targets, reach, tileSize, targetRadius) {
    let best = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const target of targets) {
        const distance = Math.hypot(target.x - cast.x, target.y - cast.y);
        if (distance > reach + targetRadius) continue;
        if (distance < bestDistance) {
            best = target;
            bestDistance = distance;
        }
    }
    return best;
}

/**
 * Resolve one cast into a deterministic hit list.
 *
 * @param {{x:number,y:number,angle:number,team:string}} cast
 * @param {any} skill catalog skill
 * @param {Array<{id:string,x:number,y:number,team:string,hp?:number,downed?:boolean,dead?:boolean}>} players
 * @param {{tileSize:number, level?:number, streak?:number, targetRadius?:number}} options
 * @returns {{hits:Array<{id:string,amount:number,crit:boolean,distance:number}>, crit:boolean, streak:number}}
 */
export function resolveSkillHits(cast, skill, players, options = {}) {
    const tileSize = Number(options.tileSize) || 32;
    const level = Number(options.level) || COMBAT_LEVEL;
    const streak = Math.max(0, Number(options.streak) || 0);
    const targetRadius = Number(options.targetRadius) || 14;
    const base = skillDamage(skill, level);
    const shape = String(skill?.shape || "circle");

    const empty = { hits: [], crit: false, streak };
    if (!base || !skill) return empty;

    const enemies = (players || []).filter(
        (player) =>
            player &&
            player.id != null &&
            player.team !== cast.team &&
            !player.downed &&
            !player.dead &&
            Number(player.hp ?? 1) > 0,
    );

    const range = skillAreaTiles(skill, level) * tileSize;
    const byDistance = [];
    const hitIds = new Set();

    if (shape === "target" || shape === "bounce") {
        const first = nearestTarget(cast, enemies, range, tileSize, targetRadius);
        if (first) {
            byDistance.push(first);
            hitIds.add(String(first.id));
        }
        if (shape === "bounce") {
            // Chain to the next closest enemy within BOUNCE_RADIUS_TILES of
            // the previous victim, like the catalog's "弹射/弹跳半径".
            let anchor = first;
            while (anchor && byDistance.length < BOUNCE_MAX_TARGETS) {
                const chain = enemies
                    .filter((enemy) => !hitIds.has(String(enemy.id)))
                    .filter(
                        (enemy) =>
                            Math.hypot(enemy.x - anchor.x, enemy.y - anchor.y) <=
                            BOUNCE_RADIUS_TILES * tileSize + targetRadius,
                    )
                    .sort(
                        (a, b) =>
                            Math.hypot(a.x - anchor.x, a.y - anchor.y) -
                            Math.hypot(b.x - anchor.x, b.y - anchor.y),
                    )[0];
                if (!chain) break;
                byDistance.push(chain);
                hitIds.add(String(chain.id));
                anchor = chain;
            }
        }
    } else {
        for (const enemy of enemies) {
            if (shapeCovers(shape, cast, enemy, skill, level, tileSize, targetRadius)) {
                byDistance.push(enemy);
                hitIds.add(String(enemy.id));
            }
        }
    }

    if (!byDistance.length) return { hits: [], crit: false, streak: 0 };

    const crit = streak + 1 >= 4;
    const nextStreak = crit ? 0 : streak + 1;
    const hits = byDistance.map((enemy) => ({
        id: String(enemy.id),
        amount: crit ? base * 2 : base,
        crit,
        distance: Math.hypot(enemy.x - cast.x, enemy.y - cast.y),
    }));
    return { hits, crit, streak: nextStreak };
}
