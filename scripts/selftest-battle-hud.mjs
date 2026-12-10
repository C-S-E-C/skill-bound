import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
// resources.js / hud-view.js 都是自执行脚本：挂到 globalThis 上，require 只为触发执行。
require("../public/hud/resources.js");
require("../public/hud/hud-view.js");
const R = globalThis.HudResources;
const V = globalThis.HudView;

let pass = 0;
let fail = 0;
function ok(name, cond, detail = "") {
    if (cond) pass += 1;
    else fail += 1;
    console.log(`${cond ? "PASS" : "FAIL"} ${name}${detail ? `: ${detail}` : ""}`);
}

// 1. 潮量：开局 1 层；5/7 号位要正层且花 1 层；2/4/8 号位零层仍可起手；水尺免费
const water = R.create("water");
ok("water starts at 1/3", water.value === 1 && water.max === 3);
const cast5 = R.actions(water, 5).find((a) => a.phase === "cast");
ok("water slot5 cast enabled at 1", Boolean(cast5 && cast5.enabled));
if (cast5) R.apply(water, cast5.id, { level: 1, rank: 1 });
ok("water slot5 spends the layer", water.value === 0);
ok("water slot5 blocked at 0", R.slotState(water, 5).usable === false);
ok("water slot2 still castable at 0", R.actions(water, 2).some((a) => a.phase === "cast" && a.enabled));
const gauge = R.actions(water, 1).find((a) => a.phase === "cast");
ok("water gauge is free", Boolean(gauge && gauge.enabled));
if (gauge) R.apply(water, gauge.id, { level: 1, rank: 1 });
ok("water gauge keeps 0", water.value === 0);
// 潮量没有被动回复：只能靠取水/接浮标/退款等动作拿回（resources.js 的设计）。
R.tick(water, 5);
ok("water has no passive regen", water.value === 0);

// 2. 砂量：开局 0，但砂藏是场上物件；埋藏/领取通过 actions 暴露
const sand = R.create("sand");
ok("sand starts at 0/3", sand.value === 0 && sand.max === 3);
const sandCast = R.actions(sand, 1).find((a) => a.phase === "cast");
ok("sand slot1 cast enabled", Boolean(sandCast && sandCast.enabled));
if (sandCast) R.apply(sand, sandCast.id, { level: 1, rank: 1 });
ok("sand keeps cache bookkeeping", Array.isArray(sand.caches));

// 2b. 砂量：离战 10 秒清空（noteCombat → tick）
const combatSand = R.create("sand");
combatSand.value = 2;
R.combat(combatSand);
const expiry = R.tick(combatSand, 9.9);
ok("sand keeps stacks before 10s", combatSand.value === 2 && expiry.length === 0, JSON.stringify(expiry));
const expired = R.tick(combatSand, 0.2);
ok("sand expires after 10s out of combat", combatSand.value === 0 && expired.length === 1, JSON.stringify(expired));

// 3. 金币：开局 0、上限 6、需要筹码的技能开局不可用
const gold = R.create("gold");
ok("gold starts at 0/6", gold.value === 0 && gold.max === 6);
ok("gold slot2 blocked at 0", R.slotState(gold, 2).usable === false);
ok("gold slot1 cast enabled", R.actions(gold, 1).some((a) => a.phase === "cast" && a.enabled));

// 4. HudView.availability 返回 {usable, hint}
const availability = V.availability(gold, 2);
ok("availability gives usable boolean", typeof availability.usable === "boolean");
ok("availability gives hint text", typeof availability.hint === "string");

// 5. 资源条只对应三个元素，且目录里的元素名与 hud.json 一致
const catalog = JSON.parse(readFileSync("public/data/skill-catalog.json", "utf8"));
const byElement = Object.fromEntries(catalog.map((hero) => [hero.element, hero.id]));
ok(
    "catalog maps water/sand/gold champions",
    byElement.water === "water_warden" && byElement.sand === "sand_wanderer" && byElement.gold === "gold_maul",
);
ok("HudView.meter exported", typeof V.meter === "function");

// 6. HudView.meter 用最小 DOM 垫片渲染（battle 里就是这样调用）
function makeEl(tag) {
    return {
        tag,
        children: [],
        className: "",
        textContent: "",
        dataset: {},
        attrs: {},
        append(...kids) { this.children.push(...kids); },
        replaceChildren() { this.children = []; },
        setAttribute(key, value) { this.attrs[key] = String(value); },
    };
}
const documentShim = { createElement: makeEl };
globalThis.document = documentShim;
const meterHost = makeEl("div");
V.meter(meterHost, water, (name) => `./hud/icons/${name}.webp`);
const flat = [];
(function walk(el) {
    flat.push(el);
    (el.children || []).forEach(walk);
})(meterHost);
const texts = flat.map((el) => el.textContent).filter(Boolean);
ok("meter renders label", texts.includes("潮量"));
ok("meter renders count", texts.some((t) => /\d+ \/ 3/.test(t)));
ok("meter sets aria-label", typeof meterHost.attrs["aria-label"] === "string", meterHost.attrs["aria-label"]);
delete globalThis.document;

console.log(`\n${fail === 0 ? "ALL PASS" : `${fail} FAILED`} — ${pass}/${pass + fail}`);
process.exit(fail === 0 ? 0 : 1);
