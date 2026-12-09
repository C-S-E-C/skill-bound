/* ============================================
   Champion catalog (public/data/skill-catalog.json) and asset URLs.

   The catalog is the single source of truth for the 15 champions and their
   8 skills (slot 1..8, slot 8 is the ultimate). Champion art lives next to
   the catalog under /champions/<id>/ (see change_effects.md).
   ============================================ */

const CATALOG_URL = "/data/skill-catalog.json";

/** Asset directions, in walk-atlas row order (N first, clockwise). */
export const DIRECTION_KEYS = ["n", "ne", "e", "se", "s", "sw", "w", "nw"];

let catalogPromise = null;

/**
 * Load and normalise the champion catalog once. A failed fetch is retried on
 * the next call (the caller decides whether missing art should block a match).
 *
 * @returns {Promise<Array<{id:string, element:string, nameZh:string,
 *   nameEn:string, skills:Array<{id:string, slot:number, nameZh:string, shape:string}>}>>}
 */
export function loadChampionCatalog() {
    if (!catalogPromise) {
        catalogPromise = fetch(CATALOG_URL, { cache: "no-cache" })
            .then((response) => {
                if (!response.ok) throw new Error(`champion catalog HTTP ${response.status}`);
                return response.json();
            })
            .then((data) => {
                const list = Array.isArray(data) ? data : data?.champions;
                if (!Array.isArray(list)) throw new Error("champion catalog has no champion list");
                return list.filter(isChampion).map(normaliseChampion);
            })
            .catch((error) => {
                // Let the next caller retry instead of caching the failure.
                catalogPromise = null;
                throw error;
            });
    }
    return catalogPromise;
}

function isChampion(value) {
    return !!value && typeof value.id === "string" && /^[a-z0-9_]+$/.test(value.id);
}

function normaliseChampion(raw) {
    const skills = (Array.isArray(raw.skills) ? raw.skills : [])
        .filter((skill) => skill && typeof skill.id === "string" && /^[a-z0-9_]+$/.test(skill.id))
        .map((skill) => ({
            id: skill.id,
            slot: Number(skill.slot) || 0,
            nameZh: String(skill.name_zh || skill.id),
            shape: String(skill.shape || "self"),
        }))
        .filter((skill) => skill.slot >= 1 && skill.slot <= 8)
        .sort((left, right) => left.slot - right.slot);
    return {
        id: raw.id,
        element: String(raw.element || ""),
        nameZh: String(raw.name_zh || raw.id),
        nameEn: String(raw.name_en || raw.id),
        skills,
    };
}

export function championById(catalog, championId) {
    return (catalog || []).find((champion) => champion.id === championId) || null;
}

export function championAssetUrl(championId, relativePath) {
    return `/champions/${championId}/${relativePath}`;
}

export function championWalkUrl(championId) {
    return championAssetUrl(championId, "character/walk.webp");
}

export function championIdleUrl(championId, direction) {
    return championAssetUrl(championId, `character/idle/${direction}.webp`);
}

export function championPortraitUrl(championId, direction = "s") {
    return championIdleUrl(championId, direction);
}

/**
 * 48x48 skill icon. Level 1 is the default; the level tick row is baked into
 * each icon, so higher levels simply use their own file.
 */
export function championSkillIconUrl(championId, skillId, level = 1) {
    const safeLevel = Math.min(4, Math.max(1, Number(level) || 1));
    return championAssetUrl(championId, `icons/${skillId}_lv${safeLevel}.webp`);
}

export function championSkillFxUrl(championId, skillId, level = 1) {
    const safeLevel = Math.min(4, Math.max(1, Number(level) || 1));
    return championAssetUrl(championId, `fx/${skillId}_lv${safeLevel}.webp`);
}
