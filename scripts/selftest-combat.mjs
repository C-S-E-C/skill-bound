/* Combat math checks — node scripts/selftest-combat.mjs */
import { COMBAT_LEVEL, resolveSkillHits, skillDamage, skillAreaTiles } from "../src/battle/combat.js";

const TILE = 32;
const catalog = JSON.parse(
    (await import("node:fs")).readFileSync(new URL("../public/data/skill-catalog.json", import.meta.url), "utf8"),
);
const hero = (id) => catalog.find((entry) => entry.id === id);
const skill = (heroId, skillId) =>
    hero(heroId).skills.find((entry) => entry.id === skillId);

const player = (id, team, x, y, extra = {}) => ({ id, team, x, y, hp: 1000, ...extra });

let passed = 0;
function check(name, condition) {
    if (condition) {
        console.log("PASS ", name);
        passed += 1;
    } else {
        console.log("FAIL ", name);
        process.exitCode = 1;
    }
}

check("lv1 damage from damage_sample", skillDamage(skill("fire_swordsman", "pitch_rivet")) === 130);
check("lv4 damage", skillDamage(skill("fire_swordsman", "pitch_rivet"), 4) === 249);
check("buff skill deals 0", skillDamage(skill("fire_swordsman", "kiln_run")) === 0);
check("area reads level value", skillAreaTiles(skill("fire_swordsman", "pitch_rivet"), 1) === 9);

const rivet = skill("fire_swordsman", "pitch_rivet");
const cast = { x: 0, y: 0, angle: 0, team: "A" };

const hitLine = resolveSkillHits(cast, rivet, [player("b1", "B", 160, 0)], { tileSize: TILE });
check("line hits the enemy on the ray", hitLine.hits.length === 1 && hitLine.hits[0].amount === 130);
check("line hit carries distance", hitLine.hits[0].distance === 160);

const missLateral = resolveSkillHits(cast, rivet, [player("b1", "B", 160, 80)], { tileSize: TILE });
check("line misses far to the side", missLateral.hits.length === 0);

const missBehind = resolveSkillHits(cast, rivet, [player("b1", "B", -80, 0)], { tileSize: TILE });
check("line misses behind the caster", missBehind.hits.length === 0);

const tooFar = resolveSkillHits(cast, rivet, [player("b1", "B", 320, 0)], { tileSize: TILE });
check("line misses beyond range", tooFar.hits.length === 0);

const ally = resolveSkillHits(cast, rivet, [player("a2", "A", 160, 0)], { tileSize: TILE });
check("same team is never hit", ally.hits.length === 0);

const downed = resolveSkillHits(cast, rivet, [player("b1", "B", 160, 0, { hp: 0, downed: true })], {
    tileSize: TILE,
});
check("downed enemies are not hit", downed.hits.length === 0);

const fan = skill("wind_archer", "umbrella_pivot");
const coneHit = resolveSkillHits({ x: 0, y: 0, angle: 0, team: "A" }, fan, [player("b1", "B", 160, 90)], {
    tileSize: TILE,
});
check("cone hits inside 45deg", coneHit.hits.length === 1);
const coneMiss = resolveSkillHits({ x: 0, y: 0, angle: 0, team: "A" }, fan, [player("b1", "B", 90, 160)], {
    tileSize: TILE,
});
check("cone misses outside the fan", coneMiss.hits.length === 0);

const selfSkill = skill("water_warden", "ballast_drop");
const around = resolveSkillHits({ x: 0, y: 0, angle: 0, team: "A" }, selfSkill, [player("b1", "B", 100, 80)], {
    tileSize: TILE,
});
check("self/radius hits around the caster", around.hits.length === 1);

const lock = skill("water_warden", "undertow_hook");
const lockCast = { x: 0, y: 0, angle: Math.PI, team: "A" };
const lockHit = resolveSkillHits(lockCast, lock, [player("b1", "B", 100, 0), player("b2", "B", 260, 0)], {
    tileSize: TILE,
});
check("lock-on picks the nearest target regardless of facing", lockHit.hits.length === 1 && lockHit.hits[0].id === "b1");

const crit = resolveSkillHits(cast, rivet, [player("b1", "B", 160, 0)], { tileSize: TILE, streak: 3 });
check("fourth consecutive hit crits", crit.crit === true && crit.hits[0].amount === 260);
check("crit resets the streak", crit.streak === 0);

const streak = resolveSkillHits(cast, rivet, [player("b1", "B", 160, 0)], { tileSize: TILE, streak: 1 });
check("a normal hit extends the streak", streak.streak === 2 && streak.crit === false);

const whiff = resolveSkillHits(cast, rivet, [], { tileSize: TILE, streak: 2 });
check("a miss resets the streak", whiff.streak === 0);

check("combat level is 1", COMBAT_LEVEL === 1);

if (!process.exitCode) {
    console.log(`\nALL PASS — ${passed}/${passed}`);
}
