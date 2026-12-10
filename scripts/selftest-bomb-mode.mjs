// 自测：5v5 双向爆破纯状态机。node scripts/selftest-bomb-mode.mjs
import {
    BOMB_RULES,
    bombAvailable,
    bombOf,
    canPlantNow,
    createBombMatch,
    defuseBomb,
    dropBomb,
    fuseRemaining,
    matchRemaining,
    pickUp,
    plantBomb,
    relocateBomb,
    tickBombMatch,
} from "../src/battle/bomb-mode.js";

let passed = 0;
let failed = 0;
function check(name, condition) {
    if (condition) {
        passed += 1;
        console.log(`  ok   ${name}`);
    } else {
        failed += 1;
        console.log(`  FAIL ${name}`);
    }
}

const ped = { A: { x: 320, y: 320 }, B: { x: 3200, y: 3200 } };

// --- 初始与拾取 ---
let m = createBombMatch({ clock: 0, pedestals: ped });
check("初始两枚都在台座", m.bombs.A.state === "home" && m.bombs.B.state === "home");
check("台座坐标写入", m.bombs.A.x === 320 && m.bombs.B.y === 3200);
check("可拾取", bombAvailable(m, "A") && pickUp(m, "A", "p1", 100, 100));
check("拾取后禁止重复拾取", !bombAvailable(m, "A") && !pickUp(m, "A", "p2", 0, 0));
check("携带者记录", bombOf(m, "A").carrierId === "p1");

// --- 掉落 / 队友接手 / 挪位 ---
check("掉落", dropBomb(m, "A", 200, 200) && bombOf(m, "A").state === "dropped");
check("掉水里挪位保持状态", relocateBomb(m, "A", 260, 260) && bombOf(m, "A").state === "dropped" && bombOf(m, "A").x === 260);
check("掉落可被队友拾取", pickUp(m, "A", "p2", 260, 260) && bombOf(m, "A").carrierId === "p2");

// --- 安置 ---
m = createBombMatch({ clock: 10, pedestals: ped });
pickUp(m, "A", "p1", 100, 100);
check("对方炸弹不能由我安置", !plantBomb(m, "B", "p1", 0, 0, 20));
check("非携带者不能安置", !plantBomb(m, "A", "p2", 0, 0, 20));
check("安置成功", plantBomb(m, "A", "p1", 640, 640, 20, 18));
check("安置状态与倒计时", bombOf(m, "A").state === "planted" && Math.abs(bombOf(m, "A").fuseEndsAt - 80) < 1e-9);
check("引爆剩余时间", Math.abs(fuseRemaining(m, "A", 30) - 50) < 1e-9);
check("对局剩余时间", Math.abs(matchRemaining(m, 10) - 480) < 1e-9);
check("截止后不能新开始安置", !canPlantNow(m, m.startedAt + BOMB_RULES.matchSeconds + 1));

// --- 拆除 ---
let d = createBombMatch({ clock: 0, pedestals: ped });
pickUp(d, "A", "p1", 0, 0);
plantBomb(d, "A", "p1", 640, 640, 100, 96);
check("拆除成功", defuseBomb(d, "A", 150));
check("拆除后不引爆", tickBombMatch(d, 161, false).length === 0 && !d.over);
check("12 秒后回台座", tickBombMatch(d, 162, false).some((e) => e.type === "returned") && bombOf(d, "A").state === "home");
check("回台座坐标", bombOf(d, "A").x === ped.A.x && bombOf(d, "A").y === ped.A.y);
check("恰好拆完算成功", (() => {
    const x = createBombMatch({ clock: 0, pedestals: ped });
    pickUp(x, "A", "p1", 0, 0);
    plantBomb(x, "A", "p1", 0, 0, 100, 100);
    return defuseBomb(x, "A", 160);
})());
check("超过引爆时刻不能再拆", (() => {
    const x = createBombMatch({ clock: 0, pedestals: ped });
    pickUp(x, "A", "p1", 0, 0);
    plantBomb(x, "A", "p1", 0, 0, 100, 100);
    return !defuseBomb(x, "A", 161);
})());

// --- 引爆与胜负 ---
let e = createBombMatch({ clock: 0, pedestals: ped });
pickUp(e, "A", "p1", 0, 0);
plantBomb(e, "A", "p1", 0, 0, 100, 100);
let ev = tickBombMatch(e, 159, false);
check("未到点不爆", !e.over && ev.length === 0);
ev = tickBombMatch(e, 160, false);
check("到点引爆", e.over && e.winner === "A" && e.reason === "explode");
check("引爆事件", ev.some((x) => x.type === "exploded" && x.side === "A") && ev.some((x) => x.type === "ended"));

// 双爆：同时 → 平局
let s = createBombMatch({ clock: 0, pedestals: ped });
pickUp(s, "A", "p1", 0, 0);
pickUp(s, "B", "p2", 0, 0);
plantBomb(s, "A", "p1", 0, 0, 100, 100);
plantBomb(s, "B", "p2", 0, 0, 100, 100);
tickBombMatch(s, 160, false);
check("同时爆炸判平局", s.over && s.winner === "draw");

// 双爆：一枚先到点 → 先爆先赢，即使另一枚也在倒计时
let w = createBombMatch({ clock: 0, pedestals: ped });
pickUp(w, "A", "p1", 0, 0);
pickUp(w, "B", "p2", 0, 0);
plantBomb(w, "A", "p1", 0, 0, 100, 100); // 160 爆
plantBomb(w, "B", "p2", 0, 0, 101, 101); // 161 爆
tickBombMatch(w, 160, false);
check("先爆先赢", w.over && w.winner === "A");

// --- 时间到 ---
let t = createBombMatch({ clock: 0, pedestals: ped });
tickBombMatch(t, BOMB_RULES.matchSeconds - 1, false);
check("未到 8 分钟", !t.over);
ev = tickBombMatch(t, BOMB_RULES.matchSeconds, false);
check("8 分钟无炸弹判平", t.over && t.winner === "draw" && t.reason === "time");
check("平局事件", ev.some((x) => x.type === "ended" && x.winner === "draw"));

// 有炸弹 → 加时
let o = createBombMatch({ clock: 0, pedestals: ped });
pickUp(o, "A", "p1", 0, 0);
plantBomb(o, "A", "p1", 0, 0, BOMB_RULES.matchSeconds - 30, BOMB_RULES.matchSeconds - 35);
tickBombMatch(o, BOMB_RULES.matchSeconds + 1, false);
check("已安置进入加时", !o.over && o.overtime === true);
check("加时里不能开始新安置", !canPlantNow(o, BOMB_RULES.matchSeconds + 2));

// 截止前已开始安置 → 加时（activePlant）
let ap = createBombMatch({ clock: 0, pedestals: ped });
tickBombMatch(ap, BOMB_RULES.matchSeconds + 1, true);
check("截止前开始的安置进入加时", !ap.over && ap.overtime === true);

let at = createBombMatch({ clock: 0, pedestals: ped });
tickBombMatch(at, BOMB_RULES.matchSeconds, false);
check("已结束不再重复结算", tickBombMatch(at, BOMB_RULES.matchSeconds + 5, false).length === 0);

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exitCode = 1;
