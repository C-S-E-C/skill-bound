/* Battle-side grass visibility + skill FX wiring, checked in Node. */
import { readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
// The repo is `"type": "module"`, so a UMD file loaded through require() would
// come back as an empty module. Evaluate it as a classic script instead.
const source = readFileSync(join(root, "public/live/visibility.js"), "utf8");
const GrassVision = new Function("globalThis", `${source}; return globalThis.GrassVision;`)(globalThis);

let failed = 0;
const check = (name, ok, detail = "") => {
    if (!ok) failed += 1;
    console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? " — " + detail : ""}`);
};

// Same mapping as src/js/battle.js#terrainAt.
const rows = readFileSync(join(root, "public/maps/1.map"), "utf8").trimEnd().split("\n");
const terrainAt = (x, y) => {
    const cell = rows[y]?.[x];
    if (cell === "G") return "grass";
    if (cell === "B") return "wall";
    if (cell === "W") return "water";
    return "ground";
};
// Find a real grass tile and a real open tile on map 1.
let grass = null, open = null;
for (let y = 0; y < rows.length && !(grass && open); y += 1) {
    for (let x = 0; x < rows[y].length; x += 1) {
        if (rows[y][x] === "G" && !grass) grass = { x: x + 0.5, y: y + 0.5 };
        if (rows[y][x] === "A" && !open) open = { x: x + 0.5, y: y + 0.5 };
    }
}
check("map has grass and open tiles", Boolean(grass && open));
const world = { time: 10, terrainAt };
const viewer = { team: "A" };
const enemyInGrass = { id: "e1", team: "B", ...grass, alive: true };
const enemyOpen = { id: "e2", team: "B", ...open, alive: true };
const mateInGrass = { id: "m1", team: "A", ...grass, alive: true };

check("enemy standing in grass is hidden", GrassVision.isVisible(viewer, enemyInGrass, world) === false);
check("enemy on open ground is visible", GrassVision.isVisible(viewer, enemyOpen, world) === true);
check("own teammate in grass stays visible", GrassVision.isVisible(viewer, mateInGrass, world) === true);
check("hidden enemy is not selectable", GrassVision.canSelect(viewer, enemyInGrass, world) === false);
const reveal = [{ team: "A", targetId: "e1", from: 9, until: 12 }];
check("reveal un-hides the enemy until it expires",
    GrassVision.isVisible(viewer, enemyInGrass, { ...world, reveals: reveal }) === true &&
    GrassVision.isVisible(viewer, enemyInGrass, { ...world, time: 13, reveals: reveal }) === false);
check("flattened grass stops hiding", GrassVision.isVisible(viewer, enemyInGrass,
    { ...world, flattened: [{ x: Math.floor(grass.x), y: Math.floor(grass.y), from: 9, until: 12 }] }) === true);

// FX URL used by the skill-cast broadcast must exist for a real champion.
const catalog = JSON.parse(readFileSync(join(root, "public/data/skill-catalog.json"), "utf8"));
const hero = catalog.find((c) => c.id === "fire_swordsman");
const skill = hero.skills[0];
const url = `/champions/${hero.id}/fx/${skill.id}_lv1.webp`;
check("skill fx asset exists", existsSync(join(root, "public", url)), url);
check("skill has slot + cooldown", Number.isInteger(skill.slot) && Array.isArray(skill.cooldown_s));

process.exit(failed ? 1 : 0);
