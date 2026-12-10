/**
 * 5v5 双向爆破（bomb / demolition）——纯状态机，不碰 DOM，方便自测。
 *
 * 规则来源：用户提供的《5v5 双向爆破》规则页（首测方案）。
 * 每方台座各有一枚自己的炸弹；只能搬本方的炸弹，进入敌方安置区按住 5 秒完成
 * 安置，60 秒后引爆；防守方在炸弹 1 格内按住 10 秒拆除，拆完 12 秒后炸弹回到
 * 对方台座。先引爆者胜，同一时刻两枚都爆判平局；团灭不判负。
 *
 * 计时一律使用 battleClock（秒），由调用方传入；模块内部不做任何计时器。
 */

export const BOMB_RULES = Object.freeze({
    plantSeconds: 5,
    defuseSeconds: 10,
    fuseSeconds: 60,
    matchSeconds: 8 * 60,
    respawnSeconds: 12,
    resetSeconds: 12,
    // “1 格内”按角色中心到炸弹中心计算，略微放宽到 1.6 格以覆盖斜角站位。
    defuseRangeTiles: 1.6,
    plantZoneTiles: 5,
    simultaneousSeconds: 0.15,
});

const SIDES = ["A", "B"];

export function otherSide(side) {
    return side === "A" ? "B" : "A";
}

function makeBomb(side, pedestal) {
    return {
        side,
        state: "home", // home | carried | dropped | planted | defused | exploded
        carrierId: null,
        x: pedestal?.x || 0,
        y: pedestal?.y || 0,
        homeX: pedestal?.x || 0,
        homeY: pedestal?.y || 0,
        plantedAt: 0,
        fuseEndsAt: 0,
        explodedAt: 0,
        defuseDoneAt: 0,
        returnAt: 0,
    };
}

export function createBombMatch({ clock = 0, pedestals = null } = {}) {
    return {
        startedAt: clock,
        clock,
        overtime: false,
        over: false,
        winner: null, // "A" | "B" | "draw"
        reason: null, // "explode" | "defuse" | "time"
        bombs: {
            A: makeBomb("A", pedestals?.A),
            B: makeBomb("B", pedestals?.B),
        },
    };
}

export function bombOf(match, side) {
    return match.bombs[side];
}

export function bombAvailable(match, side) {
    const bomb = match.bombs[side];
    return !match.over && (bomb.state === "home" || bomb.state === "dropped");
}

/** 本队拾起自己的炸弹（台座或掉落在地）。队伍校验交给调用方。 */
export function pickUp(match, side, playerId, x, y) {
    if (!bombAvailable(match, side)) return false;
    const bomb = match.bombs[side];
    bomb.state = "carried";
    bomb.carrierId = String(playerId);
    bomb.x = x;
    bomb.y = y;
    return true;
}

export function dropBomb(match, side, x, y) {
    const bomb = match.bombs[side];
    if (bomb.state !== "carried") return false;
    bomb.state = "dropped";
    bomb.carrierId = null;
    bomb.x = x;
    bomb.y = y;
    return true;
}

/** 掉进水里/不可达时挪到最近的合法陆地，保持“掉落”状态。 */
export function relocateBomb(match, side, x, y) {
    const bomb = match.bombs[side];
    if (bomb.state !== "dropped" && bomb.state !== "home") return false;
    bomb.x = x;
    bomb.y = y;
    return true;
}

export function canPlantNow(match, now) {
    // 加时赛不能重新开始安置：只有截止前已经开始读条的安置可以完成。
    // `now` 是绝对时钟，要以 match.startedAt 为基准换算成对局内时间。
    return !match.over && now - match.startedAt <= BOMB_RULES.matchSeconds;
}

/** 安置完成：炸弹固定在起手位置，开始 60 秒倒计时。 */
export function plantBomb(match, side, playerId, x, y, clock, startedAt = clock) {
    if (!canPlantNow(match, startedAt)) return false;
    const bomb = match.bombs[side];
    if (bomb.state !== "carried" || bomb.carrierId !== String(playerId)) return false;
    bomb.state = "planted";
    bomb.carrierId = null;
    bomb.x = x;
    bomb.y = y;
    bomb.plantedAt = clock;
    bomb.fuseEndsAt = clock + BOMB_RULES.fuseSeconds;
    return true;
}

/** 拆除成功：定时器清除；12 秒后炸弹回到对方台座。 */
export function defuseBomb(match, targetSide, clock) {
    const bomb = match.bombs[targetSide];
    if (match.over || bomb.state !== "planted") return false;
    // “恰好拆完算拆除成功”：完成时刻不晚于引爆时刻。
    if (clock > bomb.fuseEndsAt + 1e-6) return false;
    bomb.state = "defused";
    bomb.defuseDoneAt = clock;
    bomb.returnAt = clock + BOMB_RULES.resetSeconds;
    return true;
}

export function fuseRemaining(match, side, now) {
    const bomb = match.bombs[side];
    if (bomb.state !== "planted") return 0;
    return Math.max(0, bomb.fuseEndsAt - now);
}

export function matchRemaining(match, now) {
    return Math.max(0, BOMB_RULES.matchSeconds - (now - match.startedAt));
}

function resolveExplosion(match, side) {
    const bomb = match.bombs[side];
    if (bomb.state !== "planted") return;
    bomb.state = "exploded";
    bomb.explodedAt = bomb.fuseEndsAt;

    const other = match.bombs[otherSide(side)];
    if (match.over) return;
    match.over = true;
    match.reason = "explode";

    if (other.state === "exploded") {
        // 两枚同时爆炸判平局（给网络/帧误差留 0.15 秒）。
        match.winner =
            Math.abs(bomb.explodedAt - other.explodedAt) < BOMB_RULES.simultaneousSeconds
                ? "draw"
                : bomb.explodedAt < other.explodedAt
                    ? side
                    : other.side;
        return;
    }
    if (other.state === "planted") {
        // 另一枚还没爆，但它可能更早到点：以引爆时刻更早的一方为准。
        match.winner =
            Math.abs(bomb.explodedAt - other.fuseEndsAt) < BOMB_RULES.simultaneousSeconds
                ? "draw"
                : bomb.explodedAt <= other.fuseEndsAt
                    ? side
                    : other.side;
        return;
    }
    match.winner = side;
}

/**
 * 每帧推进：处理引爆、拆除后的回台座、时间到。
 * activePlant 表示当前是否有人在合法安置（截止前开始、尚未完成）。
 * 返回值是一个事件数组，调用方按事件广播/播放特效。
 */
export function tickBombMatch(match, now, activePlant = false) {
    const events = [];
    if (match.over) return events;

    for (const side of SIDES) {
        const bomb = match.bombs[side];
        if (bomb.state === "defused" && now >= bomb.returnAt) {
            bomb.state = "home";
            bomb.carrierId = null;
            bomb.x = bomb.homeX;
            bomb.y = bomb.homeY;
            bomb.plantedAt = 0;
            bomb.fuseEndsAt = 0;
            events.push({ type: "returned", side });
        }
        if (bomb.state === "planted" && now >= bomb.fuseEndsAt) {
            resolveExplosion(match, side);
            events.push({ type: "exploded", side });
            break;
        }
    }

    if (match.over) {
        events.push({ type: "ended", winner: match.winner, reason: match.reason });
        return events;
    }

    if (now - match.startedAt >= BOMB_RULES.matchSeconds) {
        const anyPlanted = SIDES.some((side) => match.bombs[side].state === "planted");
        if (anyPlanted || activePlant) {
            match.overtime = true;
        } else {
            match.over = true;
            match.reason = "time";
            match.winner = "draw";
            events.push({ type: "ended", winner: "draw", reason: "time" });
        }
    }
    return events;
}

export function bombStateLabel(bomb) {
    switch (bomb.state) {
        case "home":
            return "台座";
        case "carried":
            return "携带中";
        case "dropped":
            return "掉落";
        case "planted":
            return "已安置";
        case "defused":
            return "已拆除";
        case "exploded":
            return "已引爆";
        default:
            return "";
    }
}
