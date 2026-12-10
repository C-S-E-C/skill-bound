/* ============================================
   Battle Page Script (2D camera style)
   Layer 1: self (always screen center)
   Layer 2: map + other players
   ============================================ */

import { createBattleEngine } from "../battle/engine.js";
import { createChampionPick, PICK_MESSAGE_TYPES } from "../battle/champion-pick.js";
import {
    championById,
    championPortraitUrl,
    championSkillFxUrl,
    championSkillIconUrl,
    loadChampionCatalog,
} from "../battle/champions.js";
import { COMBAT_LEVEL, resolveSkillHits } from "../battle/combat.js";
import {
    BOMB_RULES,
    bombStateLabel,
    canPlantNow,
    createBombMatch,
    defuseBomb,
    dropBomb,
    fuseRemaining,
    matchRemaining,
    otherSide,
    pickUp,
    plantBomb,
    relocateBomb,
    tickBombMatch,
} from "../battle/bomb-mode.js";

let TILE_SIZE = 32;
const DEFAULT_MAP = "air.map";
const DEFAULT_TILE = "A";
const BASIC_MOVE_SPEED = 200; // world units/sec
let Speed_multifier = 1;
/**
 * Position updates are 8-byte binary frames (see `encodePositionFrame`), not
 * ~450-byte JSON envelopes, so 50Hz costs ~400 B/s per player — less than the
 * old 31Hz JSON stream while feeling noticeably more responsive.
 */
let SEND_INTERVAL_MS = 20;
/** Pick screens close synchronously, then the countdown starts after a short
 * grace so every client's "3" appears at (nearly) the same wall-clock moment. */
const COUNTDOWN_START_DELAY_MS = 120;
const COUNTDOWN_SECONDS = 3;
const DIAGONAL_SPEED_MULTIPLIER = 1 / Math.sqrt(2);
const WATER_SPEED_MULTIPLIER = 0.6;
const PLAYER_HITBOX_RADIUS = 14;
const PLAYER_HITBOX_RADIUS_SQUARED =
    PLAYER_HITBOX_RADIUS * PLAYER_HITBOX_RADIUS;
/**
 * Combat numbers the catalog does not carry: downed window (玩法.md: 30s),
 * rescue hold (8s, one tile, rescuer must stand still), respawn after death
 * (10s; skills are no longer droppable, so death only costs time) and the
 * revived share of max HP.
 */
const COMBAT_DOWNED_SECONDS = 30;
const COMBAT_RESCUE_SECONDS = 8;
const COMBAT_RESCUE_RANGE = TILE_SIZE;
const COMBAT_RESPAWN_SECONDS = 10;
const COMBAT_REVIVE_HP_RATIO = 0.4;
const COMBAT_MESSAGE_TYPE = "damage";
const BOMB_MODE_MESSAGE_TYPE = "bomb_event";
/** `?mode=bomb`（或 demolition）开启 5v5 双向爆破。 */
let bombMode = false;
const BLOCK_TILE = "B";
const BATTLE_PROTOCOL = "skillbound.battle.v1";
/**
 * Fast-path movement frame. The first byte is the frame opcode: values 0..15
 * are reserved for `net.PacketType`, so everything above that belongs to the
 * battle protocol.
 *
 *   0        0xC1 opcode
 *   1        flags (bit 0: still moving)
 *   2..3     x, uint16 little-endian (world pixels)
 *   4..5     y, uint16 little-endian
 *   6..7     sequence, uint16 little-endian
 */
const POSITION_FRAME = 0xc1;
const POSITION_FRAME_BYTES = 8;
const POSITION_FLAG_MOVING = 0x01;
const TILE_IMAGES = {
    A: "/images/ground.webp",
    G: "/images/bushes.webp",
    W: "/images/water.webp",
    B: "/images/block.webp",
};

let rtcReady = false;
let rtcExpectedPeerIds = [];
let netHandoffComplete = false;
const webrtcReadyPeers = new Set();
const playerCredits = new Map();
// Movement arrives at 50Hz, so these de-duplication sets must be bounded or
// they grow by millions of entries over a long session.
const validatedMoveMessages = createBoundedSet(4096);
const movementVotes = new Map();
const movementResults = createBoundedSet(4096);
const MAX_MOVEMENT_VOTES = 2048;
const debugState = {
    enabled: false,
    // id -> { segments: [{ direct, shortest, smooth, at }] }
    routes: new Map(),
};
/** Keep recent movement routes on screen for a few seconds, not one frame. */
const DEBUG_ROUTE_RETENTION_MS = 3000;
let battlePeerIds = [];
let battlePlayers = [];
let myId = null;
let sessionId = null;
let sessionMismatchLogged = false;
let battlefield = DEFAULT_MAP;
let SelfUpdaateMessageCount = 0;
let mapRows = [];
/** Monotonic match clock (seconds). Grass reveals and skill cooldowns use it. */
let battleClock = 0;
/** Player ids the local viewer must not see this frame (hidden in grass). */
const hiddenPlayerIds = new Set();
/** slot -> match second when that skill is castable again. */
const skillCooldowns = new Map();

/**
 * 局内个人资源（潮量 / 砂量 / 金币）。只有这三个元素的角色有资源条，规则来自
 * design/hud.json，运行时代码在 public/hud/resources.js；其余角色只按冷却。
 */
const HUD_RESOURCE_ELEMENTS = new Set(["water", "sand", "gold"]);
let hudState = null; // { element, state }
let hudHintTimer = 0;
const cooldownTimers = new Map();
let mapWidth = 100;
let mapHeight = 100;

const players = new Map();
let selfState = { id: null, name: "YOU", x: 1600, y: 1600, team: "A" };

/**
 * peerId -> player id. The DataChannel only tells us which *peer* a frame came
 * from; the roster from the pairing page tells us which player that peer is.
 */
const peerToPlayer = new Map();
/** playerId -> one-way latency in ms, filled by the rtc `latency` event. */
const playerLatency = new Map();
/** Cheap counters for the F3 overlay: are position frames actually flowing? */
const netStats = {
    positionFrames: 0,
    positionBytes: 0,
    windowFrames: 0,
    windowStartedAt: 0,
    framesPerSecond: 0,
};
let positionSeq = 0;
let lastSentDirection = { dx: 0, dy: 0 };
let wasMoving = false;
const unknownPeerLogged = new Set();

// Pixi + Rapier. Created in init(); null until then (or on pages where the
// battle view failed to start).
let engine = null;
let battleRenderStats = {
    canvasWidth: 0,
    canvasHeight: 0,
    terrainMs: 0,
    playersMs: 0,
    projectilesMs: 0,
    effectsMs: 0,
    projectileCount: 0,
    effectCount: 0,
    physicsMs: 0,
    tileCount: 0,
    playerCount: 0,
    mapWidth: 0,
    mapHeight: 0,
};

const keys = new Set();
let lastFrameTime = 0;
let lastSendTime = 0;
let started = false;
let countdownActive = false;
let countdownStartedAt = 0;
let countdownTimer = null;
/** Set while the 120ms pre-countdown grace is pending. */
let countdownPendingTimer = null;
const frameStats = {
    fps: 0,
    frameMs: 0,
    lastFrameAt: 0,
    frames: 0,
    sampleStartedAt: 0,
};

const dom = {
    sessionId: null,
    connectionState: null,
    pixiStage: null,
    debugStatus: null,
    scene: null,
    startGame: null,
    countdown: null,
    selfName: null,
    inventory: null,
    gamepadPicker: null,
    championLabel: null,
    pickScreen: null,
    pickGrid: null,
    pickRoster: null,
    pickConfirm: null,
    pickHint: null,
    hudState: null,
    hudMeter: null,
    hudHint: null,
    modeBar: null,
    modeClock: null,
    modeObjective: null,
    modeBombA: null,
    modeBombB: null,
    bombPrompt: null,
    bombPromptFill: null,
    bombPromptText: null,
    bombBanner: null,
};

const inventoryState = {
    slotKeys: new Map([
        ["i", 1], ["o", 2], ["p", 3], ["l", 4],
        [",", 5], ["m", 6], ["n", 7], ["j", 8],
    ]),
};

/**
 * Champion pick phase. It starts after the WebRTC handoff and before the 3-2-1
 * countdown: every player picks one champion, a champion can only be held by
 * one player, and the battle only starts once everyone confirmed. The network
 * side of it lives in src/battle/champion-pick.js.
 */
const championPickState = {
    active: false,
    pending: false,
    catalog: [],
    machine: null,
    roster: new Map(), // peerId -> { name, team, playerId }
    hideTimer: null,
};
/** playerId -> championId, kept across roster snapshots. */
const championByPlayer = new Map();

/**
 * Combat runtime that is not per-player: crit streaks per attacker, the local
 * rescue hold and each player's spawn point. Health itself lives on the
 * player records so roster snapshots and the renderer read the same numbers.
 */
const skillCombat = {
    ready: false,
    streak: new Map(), // attackerId -> consecutive hits
    rescue: { targetId: null, progress: 0 },
    spawns: new Map(), // playerId -> { x, y }
};

/**
 * 5v5 双向爆破 runtime。规则计算在 src/battle/bomb-mode.js 里，这里只保存
 * 本地的安置/拆除读条、台座区域和 HUD 状态。
 */
const bombState = {
    ready: false,
    zones: null, // { A: { spawn, plant }, B: { spawn, plant } } in world px
    match: null,
    plant: { active: false, progress: 0, startedAt: 0 },
    defuse: { active: false, progress: 0, targetSide: null, anchorX: 0, anchorY: 0 },
    busy: false,
    finished: false,
    bannerTimer: null,
};

const gamepadState = {
    leftX: 0,
    leftY: 0,
    rightSlot: null,
    selectedIndex: null,
    knownCount: -1,
};
const GAMEPAD_DEADZONE = 0.22;

window.addEventListener("DOMContentLoaded", init);

async function init() {
    cacheDom();

    myId = localStorage.getItem("userid") || sessionStorage.getItem("myId");

    const params = new URLSearchParams(window.location.search);
    sessionId =
        params.get("sessionId") ||
        params.get("matchId") ||
        sessionStorage.getItem("sessionId") ||
        sessionStorage.getItem("matchId") ||
        sessionStorage.getItem("groupId");

    battlefield =
        params.get("battlefield") ||
        sessionStorage.getItem("battlefield") ||
        DEFAULT_MAP;

    const modeParam = String(params.get("mode") || "").toLowerCase();
    bombMode = modeParam === "bomb" || modeParam === "demolition";

    if (!myId || !sessionId) {
        setStatus("Missing user/session id. Back to pair...");
        setTimeout(() => {
            window.location.href = "pair.html";
        }, 1200);
        return;
    }

    selfState.id = myId;
    selfState.name = myId;

    sessionStorage.setItem("sessionId", sessionId);
    sessionStorage.setItem("matchId", sessionId);

    dom.sessionId.textContent = sessionId;
    setSelfName(myId);
    players.set(myId, selfState);

    try {
        engine = await createBattleEngine({
            mount: dom.pixiStage,
            tileSize: TILE_SIZE,
            hitboxRadius: PLAYER_HITBOX_RADIUS,
            moveSpeed: BASIC_MOVE_SPEED,
            tileSources: TILE_IMAGES,
        });
    } catch (error) {
        console.error("Battle engine failed to start:", error);
        setStatus("Renderer failed to start: " + (error?.message || error));
        return;
    }
    battleRenderStats = engine.stats;

    await loadMap(battlefield);
    if (bombMode) await loadBaseZones(battlefield);
    await connectBattleWebRTC();
    bindEvents();
    // Draw the local player before the first frame: it lives in the Pixi world
    // now, not in a DOM layer pinned to the screen centre.
    renderPlayers();

    requestAnimationFrame(gameLoop);
}

function cacheDom() {
    dom.sessionId = document.getElementById("session-id");
    dom.connectionState = document.getElementById("connection-state");
    dom.pixiStage = document.getElementById("pixi-stage");
    dom.debugStatus = document.getElementById("debug-status");
    dom.scene = document.getElementById("scene");
    dom.startGame = document.getElementById("start-game");
    dom.countdown = document.getElementById("countdown");
    dom.selfName = document.getElementById("self-name");
    dom.inventory = document.getElementById("inventory");
    dom.gamepadPicker = document.getElementById("gamepad-picker");
    dom.championLabel = document.getElementById("champion-label");
    dom.pickScreen = document.getElementById("pick-screen");
    dom.pickGrid = document.getElementById("pick-grid");
    dom.pickRoster = document.getElementById("pick-roster");
    dom.pickConfirm = document.getElementById("pick-confirm");
    dom.pickHint = document.getElementById("pick-hint");
    dom.hudState = document.getElementById("hud-state");
    dom.hudMeter = document.getElementById("hud-meter");
    dom.hudHint = document.getElementById("hud-hint");
    dom.modeBar = document.getElementById("mode-bar");
    dom.modeClock = document.getElementById("mode-clock");
    dom.modeObjective = document.getElementById("mode-objective");
    dom.modeBombA = document.getElementById("mode-bomb-a");
    dom.modeBombB = document.getElementById("mode-bomb-b");
    dom.bombPrompt = document.getElementById("bomb-prompt");
    dom.bombPromptFill = document.getElementById("bomb-prompt-fill");
    dom.bombPromptText = document.getElementById("bomb-prompt-text");
    dom.bombBanner = document.getElementById("bomb-banner");
}

/** The local player is drawn by PixiJS now; the DOM label is optional. */
function setSelfName(name) {
    if (dom.selfName) dom.selfName.textContent = name;
}

function bindEvents() {
    bindInventoryEvents();
    bindGamepadEvents();

    window.addEventListener("keyup", (e) => {
        if (bombMode && (e.key === "f" || e.key === "F")) cancelBombInteraction();
    });

    window.addEventListener("keydown", (e) => {
        if (e.key.toLowerCase() === "f" && !e.repeat) bombInteractPress();
        if (handleInventoryKey(e)) return;
        if (SKILL_CAST_KEYS.has(e.key) && !e.repeat) {
            e.preventDefault();
            castSkill(Number(e.key));
            return;
        }
        if (e.key === "F3") {
            e.preventDefault();
            debugState.enabled = !debugState.enabled;
            document.getElementById("battle-root").classList.toggle("debug-mode", debugState.enabled);
            updateDebugOverlay();
            renderDebugRoutes();
            log(debugState.enabled ? "Debug mode enabled." : "Debug mode disabled.");
            return;
        }
        if (
            [
                "ArrowUp",
                "ArrowDown",
                "ArrowLeft",
                "ArrowRight",
                "w",
                "a",
                "s",
                "d",
                "W",
                "A",
                "S",
                "D",
            ].includes(e.key)
        ) {
            e.preventDefault();
        }
        keys.add(e.key.toLowerCase());
    });

    window.addEventListener("keyup", (e) => {
        keys.delete(e.key.toLowerCase());
    });

    window.addEventListener("blur", () => {
        keys.clear();
    });

    // The Pixi renderer resizes itself (`resizeTo`), so no resize handler is
    // needed here; the next frame picks up the new viewport.

    // Battle starts automatically when every expected WebRTC peer confirms readiness.
    if (dom.startGame) dom.startGame.remove();
}

function bindGamepadEvents() {
    dom.gamepadPicker?.addEventListener("change", () => {
        gamepadState.selectedIndex = dom.gamepadPicker.value === ""
            ? null
            : Number(dom.gamepadPicker.value);
        gamepadState.rightSlot = null;
        updateInventoryMode();
        log(gamepadState.selectedIndex == null
            ? "Keyboard mode selected."
            : "Controller selected.");
    });
    window.addEventListener("gamepadconnected", () => {
        refreshGamepadPicker();
        log("Gamepad connected. Select a controller below.");
    });
    window.addEventListener("gamepaddisconnected", (event) => {
        if (Number(event.gamepad?.index) === gamepadState.selectedIndex) {
            gamepadState.selectedIndex = null;
            gamepadState.rightSlot = null;
        }
        refreshGamepadPicker();
        gamepadState.leftX = 0;
        gamepadState.leftY = 0;
        log("Gamepad disconnected.");
    });
    refreshGamepadPicker();
}

function listGamepads() {
    if (!navigator.getGamepads) return [];
    try {
        return Array.from(navigator.getGamepads() || []).filter(Boolean);
    } catch (_) {
        return [];
    }
}

function refreshGamepadPicker() {
    if (!dom.gamepadPicker) return;
    const gamepads = listGamepads();
    const previous = gamepadState.selectedIndex;
    dom.gamepadPicker.innerHTML = "";
    // Keyboard is always the first entry so a connected controller can be
    // abandoned without unplugging it.
    dom.gamepadPicker.add(new Option("键盘（无手柄）", ""));
    if (!gamepads.length) {
        dom.gamepadPicker.add(new Option("未检测到手柄", ""));
        gamepadState.selectedIndex = null;
        dom.gamepadPicker.value = "";
        updateInventoryMode();
        return;
    }
    gamepads.forEach((gamepad) => {
        dom.gamepadPicker.add(new Option(
            `${gamepad.index}: ${gamepad.id || "Unnamed controller"}`,
            String(gamepad.index),
        ));
    });
    const selected = gamepads.some((gamepad) => gamepad.index === previous)
        ? previous
        : null; // fresh page load: stay on keyboard until a controller is picked
    gamepadState.selectedIndex = selected;
    dom.gamepadPicker.value = selected == null ? "" : String(selected);
    updateInventoryMode();
}

/**
 * The skill bar is a horizontal row on keyboard and a ring once a controller
 * is in use, matching the two input layouts.
 */
function updateInventoryMode() {
    if (!dom.inventory) return;
    const circular = gamepadState.selectedIndex != null;
    dom.inventory.classList.toggle("mode-gamepad", circular);
    const slots = dom.inventory.querySelectorAll(".inventory-slot");
    slots.forEach((slot, index) => {
        slot.style.setProperty("--slot-angle", `${index * 45}deg`);
    });
}

function bindInventoryEvents() {
    dom.pickConfirm?.addEventListener("click", onPickConfirm);
    if (!dom.inventory) return;

    dom.inventory.querySelectorAll(".inventory-slot").forEach((slot) => {
        slot.addEventListener("click", () => selectInventorySlot(Number(slot.dataset.slot)));
    });

    // Reserved extension points for future context-menu and touch controls.
    dom.inventory.addEventListener("contextmenu", (event) => {
        event.preventDefault();
    });
}

function handleInventoryKey(event) {
    const key = event.key.toLowerCase();
    const slot = inventoryState.slotKeys.get(key);
    if (!slot) return false;
    event.preventDefault();
    selectInventorySlot(slot);
    return true;
}

function selectInventorySlot(slotNumber, source = "Keyboard") {
    // Empty slots intentionally do nothing until item definitions are added.
    if (slotNumber < 1 || slotNumber > 8) return;
    dom.inventory?.querySelectorAll(".inventory-slot").forEach((slot) => {
        slot.classList.toggle(
            "is-gamepad-selected",
            Number(slot.dataset.slot) === slotNumber,
        );
    });
    showInventory();
}

/** The skill bar is permanent now: slots belong to the champion, not pickups. */
function showInventory() {
    if (!dom.inventory) return;
    dom.inventory.classList.add("is-visible");
    dom.inventory.setAttribute("aria-hidden", "false");
}

async function connectBattleWebRTC() {
    readBattleSession();

    while (typeof net === "undefined" || typeof rtc === "undefined") {
        await wait(50);
    }

    const localPeerId = Number(net.status().localPeerId);

    if (!net.status().connected) {
        // The Worker decides the address; no connection parameters any more.
        await net.connect().catch((error) => {
            if (!/already connected/i.test(error.message)) throw error;
        });
    }

    rtc.on("open", (peer) => {
        rtcReady = true;
        setStatus("WebRTC connected");
        log("WebRTC open: " + peer.peerId);
        battleSend({ type: "webrtc_ready", peerId: localPeerId }, peer.peerId);
        battleSend({ type: "match_joined", state: buildGameState() }, peer.peerId);
        finishNetHandoff();
    });
    rtc.on("message", (event) => {
        // Movement is an 8-byte binary frame now; everything else stays a JSON
        // envelope. A peer that still sends JSON strings is handled as before.
        if (typeof event.data !== "string") {
            handlePositionFrame(event.data, event.peerId);
            return;
        }
        let data;
        try {
            data = JSON.parse(event.data);
        } catch {
            return;
        }
        if (data.protocol !== BATTLE_PROTOCOL) return;
        if (data.sessionId !== sessionId) {
            // A different matchId means the two clients did not agree on the
            // room id, which silently drops every position update.
            if (!sessionMismatchLogged) {
                sessionMismatchLogged = true;
                log(`Ignoring packets for session ${data.sessionId} (local ${sessionId})`);
            }
            return;
        }
        handleMessage(data.payload, data);
        relayBattleEnvelope(data, event.peerId);
    });
    // One event per peer per second (see src/net/rtc.js).
    rtc.on("latency", (stats) => {
        const playerId = peerToPlayer.get(Number(stats.peerId));
        if (!playerId) return;
        // Keep the whole snapshot: the HUD needs `stale` (peer never answered a
        // probe, usually an older build) as much as the millisecond figure.
        playerLatency.set(playerId, stats);
        renderPlayers();
    });
    rtc.on("close", (peer) => {
        rtcReady = false;
        log("WebRTC closed: " + peer.peerId + ". Reconnecting...");
        schedulePeerReconnect(Number(peer.peerId));
    });
    rtc.on("error", (error) => {
        setStatus("WebRTC error");
        log("WebRTC error: " + error.message);
    });

    const allPeerIds = uniquePeerIds([...battlePeerIds, localPeerId]);
    rtcExpectedPeerIds = allPeerIds.filter((peerId) => peerId !== localPeerId);
    const outgoingPeerIds = rtcExpectedPeerIds.filter((peerId) => localPeerId < peerId);
    if (!rtcExpectedPeerIds.length) {
        rtcReady = true;
        setStatus("Pick your champion");
        beginChampionPick();
        return;
    }

    // Dial every peer at once. Awaiting them one by one made the mesh start
    // take N handshakes end to end, and one unreachable peer held the whole
    // start back for its full timeout.
    await Promise.all(outgoingPeerIds.map((peerId) => rtc.connect(peerId, {
        autoDisconnectNet: false,
        sessionId: `${sessionId}:${Math.min(localPeerId, peerId)}:${Math.max(localPeerId, peerId)}`,
    }).catch((error) => {
        log(`WebRTC connect failed for ${peerId}: ${error.message}`);
    })));
    const openPeerIds = rtc.status().openPeerIds.map(Number);
    openPeerIds.forEach((peerId) => {
        battleSend({ type: "webrtc_ready", peerId: localPeerId }, peerId);
        battleSend({ type: "match_joined", state: buildGameState() }, peerId);
    });
    setStatus(`WebRTC mesh ${outgoingPeerIds.length} outgoing / ${rtcExpectedPeerIds.length} peers`);
    finishNetHandoff();
    applyInitialPlayers();
}


/* ---------------------------------------------------------------
   Champion pick phase: after the WebRTC handoff, before the countdown.
   The reconciliation rules live in src/battle/champion-pick.js; this block
   is the UI + network glue: one pick per player, no duplicates, and every
   player has to confirm before the battle countdown starts.
   --------------------------------------------------------------- */

function pickLocalPeerId() {
    try {
        return Number(net.status().localPeerId) || 0;
    } catch (_) {
        return 0;
    }
}

function pickRoster() {
    const roster = new Map();
    (Array.isArray(battlePlayers) ? battlePlayers : []).forEach((player) => {
        const peerId = Number(player?.peerId);
        if (!peerId) return;
        roster.set(peerId, {
            name: String(player.name || player.id || `Player ${peerId}`),
            team: player.team === "B" ? "B" : "A",
            playerId: String(player.id || player.name || peerId),
        });
    });
    return roster;
}

/**
 * Fills the eight skill slots with the local player's champion kit. Skill
 * levels start at 1; with pickups gone the bar only reflects the champion.
 */
function renderSkillSlots(championId) {
    if (!dom.inventory) return;
    const champion = championById(championPickState.catalog, championId);
    const skills = new Map((champion?.skills || []).map((skill) => [Number(skill.slot), skill]));
    dom.inventory.querySelectorAll(".inventory-slot").forEach((button) => {
        const slot = Number(button.dataset.slot || 0);
        const skill = skills.get(slot);
        button.classList.toggle("has-icon", Boolean(skill));
        button.classList.toggle("is-empty", !skill);
        if (skill) {
            button.style.backgroundImage = `url("${championSkillIconUrl(champion.id, skill.id, 1)}")`;
            button.title = `${skill.nameZh} · Lv.1`;
            button.setAttribute("aria-label", skill.nameZh);
            const level = button.querySelector(".slot-level");
            if (level) level.textContent = "1";
        } else {
            button.style.backgroundImage = "";
            button.title = "";
            button.setAttribute("aria-label", `Skill slot ${slot} (empty)`);
            const level = button.querySelector(".slot-level");
            if (level) level.textContent = "";
        }
    });
    dom.inventory.classList.add("is-visible");
    dom.inventory.setAttribute("aria-hidden", "false");
    if (dom.championLabel) dom.championLabel.textContent = champion ? champion.nameZh : "";
    initResourceHud(championId);
}

function hudIcon(name) {
    return `./hud/icons/${name}.webp`;
}

/** 有资源条的角色建状态；其余角色隐藏资源条。 */
function initResourceHud(championId) {
    const champion = championById(championPickState.catalog, championId);
    const element = champion?.element || null;
    const supported = HUD_RESOURCE_ELEMENTS.has(element) && globalThis.HudResources;
    hudState = supported ? { element, state: globalThis.HudResources.create(element) } : null;
    if (dom.hudState) dom.hudState.hidden = !hudState;
    renderResourceHud();
    refreshSlotFunding();
}

function renderResourceHud() {
    if (!hudState || !dom.hudMeter) return;
    if (globalThis.HudView?.meter) {
        globalThis.HudView.meter(dom.hudMeter, hudState.state, hudIcon);
    }
}

/** 提示条；2.4 秒后自动收起，避免长期挡住画面。 */
function setHudHint(text) {
    if (!dom.hudHint) return;
    dom.hudHint.textContent = text || "";
    clearTimeout(hudHintTimer);
    if (text) {
        hudHintTimer = setTimeout(() => {
            if (dom.hudHint) dom.hudHint.textContent = "";
        }, 2400);
    }
}

/** 资源不足的技能槽压暗（有冷却时冷却遮罩优先，CSS 里两者叠加）。 */
function refreshSlotFunding() {
    if (!dom.inventory) return;
    dom.inventory.querySelectorAll(".inventory-slot").forEach((button) => {
        const slot = Number(button.dataset.slot || 0);
        let funded = true;
        let hint = "";
        if (hudState && globalThis.HudResources) {
            const state = globalThis.HudResources.slotState(hudState.state, slot);
            funded = state.usable;
            hint = state.hint || "";
        }
        button.classList.toggle("is-unfunded", !funded);
        if (!funded && hint) button.title = hint;
    });
}

/** 施放前扣/得资源；资源不足返回 false（不广播、不放特效）。 */
function spendResourceForCast(slot) {
    if (!hudState) return true;
    const R = globalThis.HudResources;
    const actions = R.actions(hudState.state, slot);
    const cast = actions.find((action) => action.phase === "cast" && action.enabled);
    if (!cast) {
        const why = actions.find((action) => action.phase === "cast")?.why || "资源不足";
        setHudHint(why);
        return false;
    }
    const result = R.apply(hudState.state, cast.id, { level: 1, rank: 1 });
    if (result) log(`Resource ${hudState.element}: ${result}`);
    renderResourceHud();
    refreshSlotFunding();
    return true;
}

async function beginChampionPick() {
    if (started || countdownActive || championPickState.active || championPickState.pending) return;
    championPickState.pending = true;
    try {
        await openChampionPick();
    } catch (error) {
        log("Pick phase failed; starting the battle directly: " + error.message);
        beginAutomaticStart();
    } finally {
        championPickState.pending = false;
    }
}

/** The async body of beginChampionPick, so `pending` covers the catalog fetch. */
async function openChampionPick() {
    applyInitialPlayers();

    if (!championPickState.catalog.length) {
        try {
            championPickState.catalog = await loadChampionCatalog();
        } catch (error) {
            log("Champion catalog failed; starting without a pick phase: " + error.message);
            beginAutomaticStart();
            return;
        }
    }

    const localPeerId = pickLocalPeerId();
    if (!localPeerId) {
        log("No local peer id; skipping the pick phase.");
        beginAutomaticStart();
        return;
    }

    const peers = uniquePeerIds([...battlePeerIds, localPeerId]);
    championPickState.roster = pickRoster();
    championPickState.machine = createChampionPick({
        localPeerId,
        peerIds: peers,
        onChange: handleChampionPickChange,
    });
    championPickState.active = true;

    renderPickGrid();
    // A reconnecting client restores the champion it already had.
    if (selfState.champion) {
        const restored = championPickState.machine.selectLocal(selfState.champion);
        if (restored.ok) broadcastChampionPick();
    }
    showChampionPick();
    setStatus("Pick your champion");
    log(`Pick phase open for ${peers.length} player(s).`);
}

function handleChampionPickChange(snapshot) {
    renderChampionPick(snapshot);
    if (snapshot.complete && championPickState.active) startChampionBattle(snapshot);
}

function broadcastChampionPick() {
    const machine = championPickState.machine;
    if (!machine || !machine.localPick) return;
    battleSend({
        type: PICK_MESSAGE_TYPES.pick,
        peerId: machine.localPeerId,
        champion: machine.localPick,
    });
}

function renderPickGrid() {
    if (!dom.pickGrid) return;
    if (dom.pickGrid.childElementCount) {
        renderChampionPick(championPickState.machine?.snapshot());
        return;
    }
    championPickState.catalog.forEach((champion) => {
        const card = document.createElement("button");
        card.type = "button";
        card.className = "pick-card";
        card.dataset.champion = champion.id;

        const portrait = document.createElement("img");
        portrait.className = "pick-card-portrait";
        portrait.src = championPortraitUrl(champion.id);
        portrait.alt = champion.nameZh;
        portrait.loading = "lazy";
        portrait.draggable = false;

        const name = document.createElement("span");
        name.className = "pick-card-name";
        name.textContent = champion.nameZh;

        const meta = document.createElement("span");
        meta.className = "pick-card-meta";
        meta.textContent = champion.element;

        const owner = document.createElement("span");
        owner.className = "pick-card-owner";

        card.append(portrait, name, meta, owner);
        card.addEventListener("click", () => onPickCardClick(champion.id));
        dom.pickGrid.appendChild(card);
    });
}

function renderChampionPick(snapshot) {
    const machine = championPickState.machine;
    if (!dom.pickGrid || !machine) return;
    const state = snapshot || machine.snapshot();
    const localPeerId = machine.localPeerId;
    const picks = state.picks || {};
    const confirmed = new Set(state.confirmed || []);
    const localPick = state.localPick || null;
    const confirmedLocal = confirmed.has(localPeerId);
    // `picks` is keyed by peerId (peerId -> championId); the grid needs the
    // reverse lookup. Reading picks[championId] found nothing and every card
    // fell through to the "已被选走" placeholder.
    const owners = new Map();
    Object.entries(picks).forEach(([peerId, championId]) => {
        if (championId) owners.set(String(championId), Number(peerId));
    });

    dom.pickGrid.querySelectorAll(".pick-card").forEach((card) => {
        const championId = card.dataset.champion;
        const owner = owners.get(String(championId)) || null;
        const mine = owner === localPeerId;
        const ownerInfo = owner ? championPickState.roster.get(owner) : null;
        card.classList.toggle("is-mine", mine);
        card.classList.toggle("is-taken", !!owner && !mine);
        card.classList.toggle("is-confirmed", !!owner && confirmed.has(owner));
        card.disabled = !!owner && !mine;
        const ownerLabel = card.querySelector(".pick-card-owner");
        if (ownerLabel) {
            ownerLabel.textContent = owner
                ? mine
                    ? (confirmedLocal ? "已确认" : "你的选择")
                    : `${ownerInfo ? ownerInfo.name : `Player ${owner}`}${confirmed.has(owner) ? " · 已确认" : " · 选择中"}`
                : "";
        }
    });

    if (dom.pickRoster) {
        dom.pickRoster.textContent = "";
        const title = document.createElement("h2");
        title.textContent = "玩家";
        dom.pickRoster.appendChild(title);
        machine.peers.forEach((peerId) => {
            const info = championPickState.roster.get(peerId);
            const champion = picks[peerId]
                ? championById(championPickState.catalog, picks[peerId])
                : null;
            const row = document.createElement("div");
            row.className = "pick-roster-row";
            row.classList.toggle("is-self", peerId === localPeerId);
            row.classList.toggle("is-confirmed", confirmed.has(peerId));

            const who = document.createElement("span");
            who.className = "pick-roster-name";
            who.textContent = `${info ? info.name : `Player ${peerId}`}${info ? ` · ${info.team}` : ""}`;

            const choice = document.createElement("span");
            choice.className = "pick-roster-choice";
            choice.textContent = champion
                ? `${champion.nameZh}${confirmed.has(peerId) ? " ✓" : ""}`
                : "未选择";

            row.append(who, choice);
            dom.pickRoster.appendChild(row);
        });
    }

    if (dom.pickConfirm) {
        dom.pickConfirm.disabled = !localPick || confirmedLocal;
        dom.pickConfirm.textContent = confirmedLocal
            ? (state.complete ? "开始战斗…" : "已确认 · 等待其他玩家")
            : "确认选择";
    }

    const notices = machine.takeNotices();
    if (notices.length) setPickHint(notices[notices.length - 1]);
    else if (localPick) setPickHint(`已选择 ${championById(championPickState.catalog, localPick)?.nameZh || localPick}`);
}

function setPickHint(text) {
    if (dom.pickHint) dom.pickHint.textContent = text || "";
}

function onPickCardClick(championId) {
    const machine = championPickState.machine;
    if (!machine || !championPickState.active) return;
    const result = machine.selectLocal(championId);
    if (!result.ok) {
        if (result.reason === "taken") setPickHint("这个角色已经被选走了，换一个吧");
        return;
    }
    broadcastChampionPick();
}

function onPickConfirm() {
    const machine = championPickState.machine;
    if (!machine || !championPickState.active) return;
    const result = machine.confirmLocal();
    if (!result.ok) return;
    battleSend({ type: PICK_MESSAGE_TYPES.confirm, peerId: machine.localPeerId });
}

function showChampionPick() {
    const screen = dom.pickScreen;
    if (!screen) return;
    screen.hidden = false;
    // Let the browser paint the hidden state first so the CSS transition runs.
    requestAnimationFrame(() => screen.classList.add("is-open"));
}

function hideChampionPick({ instant = false } = {}) {
    const screen = dom.pickScreen;
    if (!screen) return;
    screen.classList.remove("is-open");
    clearTimeout(championPickState.hideTimer);
    championPickState.hideTimer = null;
    if (instant) {
        screen.hidden = true;
        return;
    }
    championPickState.hideTimer = setTimeout(() => {
        championPickState.hideTimer = null;
        screen.hidden = true;
    }, 220);
}

/**
 * Small grace before the countdown so the client that finished picking first
 * does not start its "3" one network RTT before everyone else; that skew used
 * to let its `game_start` cut a slower client's countdown short.
 */
function scheduleCountdown() {
    if (started || countdownActive || countdownPendingTimer) return;
    countdownPendingTimer = setTimeout(() => {
        countdownPendingTimer = null;
        beginAutomaticStart();
    }, COUNTDOWN_START_DELAY_MS);
}

function setPlayerChampion(playerId, championId) {
    if (!playerId || !championId) return;
    const id = String(playerId);
    championByPlayer.set(id, championId);
    const existing = players.get(id);
    if (existing) existing.champion = championId;
    if (id === String(myId)) selfState.champion = championId;
}

function startChampionBattle(snapshot) {
    const machine = championPickState.machine;
    if (!machine || !championPickState.active) return;
    const state = snapshot || machine.snapshot();
    const champions = {};
    Object.entries(state.picks || {}).forEach(([peerId, championId]) => {
        const entry = championPickState.roster.get(Number(peerId));
        const playerId = entry?.playerId || peerToPlayer.get(Number(peerId));
        if (!playerId) return;
        champions[playerId] = championId;
        setPlayerChampion(playerId, championId);
    });
    if (!selfState.champion) {
        selfState.champion = champions[String(myId)] || state.localPick || null;
    }
    if (selfState.champion) sessionStorage.setItem("championId", selfState.champion);

    championPickState.active = false;
    machine.finish();
    // Hide the overlay before the countdown writes its first frame; otherwise
    // the dark pick screen covers "3" for the fade-out and the countdown
    // looks like it starts at "2".
    hideChampionPick({ instant: true });
    // Everyone applies the same table and starts its own countdown, so one
    // lost confirmation packet cannot leave a client on the pick screen.
    battleSend({ type: PICK_MESSAGE_TYPES.start, champions });
    // Visual failures must never swallow the countdown: a thrown error here
    // used to leave the pick screen closed with no 3-2-1 at all.
    try {
        renderSkillSlots(selfState.champion);
    } catch (error) {
        log("renderSkillSlots failed: " + String(error));
    }
    try {
        applyInitialPlayers();
    } catch (error) {
        log("applyInitialPlayers failed: " + String(error));
    }
    scheduleCountdown();
    log("Champion pick complete: " + JSON.stringify(champions));
}

function beginAutomaticStart() {
    clearTimeout(countdownPendingTimer);
    countdownPendingTimer = null;
    if (started || countdownActive) return;
    countdownActive = true;
    countdownStartedAt = performance.now();
    let step = COUNTDOWN_SECONDS;
    setStatus(`All players connected. Starting in ${step}...`);
    if (dom.countdown) dom.countdown.textContent = String(step);
    countdownTimer = setInterval(() => {
        step -= 1;
        if (step > 0) {
            setStatus(`All players connected. Starting in ${step}...`);
            if (dom.countdown) dom.countdown.textContent = String(step);
            return;
        }
        clearInterval(countdownTimer);
        countdownTimer = null;
        countdownActive = false;
        started = true;
        initCombatState();
        if (bombMode) startBombMatch();
        if (dom.countdown) dom.countdown.textContent = "GO";
        battleSend({ type: "game_start", state: buildGameState() });
        setStatus("Battle started");
        log("Automatic countdown complete.");
        setTimeout(() => {
            if (dom.countdown) dom.countdown.textContent = "";
        }, 650);
    }, 1000);
}

function uniquePeerIds(values) {
    return Array.from(new Set(values.map(Number))).filter(
        (peerId) => Number.isInteger(peerId) && peerId > 0,
    );
}

function finishNetHandoff() {
    if (netHandoffComplete || !rtcExpectedPeerIds.length) return;
    const openPeerIds = rtc.status().openPeerIds.map(Number);
    const allChannelsOpen = rtcExpectedPeerIds.every((peerId) =>
        openPeerIds.includes(Number(peerId)),
    );
    const allPeersConfirmed = rtcExpectedPeerIds.every((peerId) =>
        webrtcReadyPeers.has(Number(peerId)),
    );
    if (!allChannelsOpen || !allPeersConfirmed) {
        setStatus(
            `WebRTC ${openPeerIds.length}/${rtcExpectedPeerIds.length} open, ` +
            `${webrtcReadyPeers.size}/${rtcExpectedPeerIds.length} confirmed`,
        );
        return;
    }

    netHandoffComplete = true;
    rtcReady = true;
    setStatus("All players connected. Starting...");
    log("WebRTC mesh ready; keeping Net available for reconnects.");
    beginChampionPick();
}

const reconnectTimers = new Map();

function schedulePeerReconnect(peerId) {
    if (!peerId || reconnectTimers.has(peerId)) return;
    reconnectTimers.set(peerId, setTimeout(async () => {
        reconnectTimers.delete(peerId);
        if (!rtcExpectedPeerIds.includes(peerId)) return;
        try {
            await ensureNetConnected();
            await rtc.connect(peerId, {
                autoDisconnectNet: false,
                sessionId,
            });
            log("WebRTC reconnect requested: " + peerId);
        } catch (error) {
            log("WebRTC reconnect failed: " + error.message);
            schedulePeerReconnect(peerId);
        }
    }, 1000));
}

async function ensureNetConnected() {
    if (net.status().connected) return;
    await net.connect().catch((error) => {
        if (!/already connected/i.test(error.message)) throw error;
    });
}

function readBattleSession() {
    try {
        battlePeerIds = JSON.parse(sessionStorage.getItem("battlePeers") || "[]")
            .map(Number)
            .filter(Boolean);
    } catch {
        battlePeerIds = [];
    }
    try {
        battlePlayers = JSON.parse(sessionStorage.getItem("battlePlayers") || "[]");
    } catch {
        battlePlayers = [];
    }
    indexPlayersByPeer(battlePlayers);
}

/**
 * The pairing page hands over one roster entry per peer, so the battle page
 * knows which player id owns each DataChannel. Without this the binary
 * position frames (peerId only) could not be attributed to a player.
 */
function indexPlayersByPeer(roster) {
    (Array.isArray(roster) ? roster : []).forEach((player) => {
        const peerId = Number(player?.peerId);
        if (!peerId) return;
        peerToPlayer.set(peerId, String(player.id || player.name || peerId));
    });
}

function applyInitialPlayers() {
    if (!battlePlayers.length) return;
    indexPlayersByPeer(battlePlayers);
    const statePlayers = {};
    battlePlayers.forEach((player) => {
        statePlayers[player.id || player.name] = {
            id: player.id || player.name,
            name: player.name || player.id,
            team: player.team || "A",
        };
    });
    applyGameState({ battlefield, players: statePlayers });
}

function battleSend(payload, peerId) {
    const envelope = {
        protocol: BATTLE_PROTOCOL,
        sessionId,
        senderId: myId,
        // Only a *directed* message needs relaying. A broadcast already reached
        // every open channel; relaying it again made each update fan out n-2
        // extra times (8 players ~ 6x the traffic) and pushed the mesh into
        // congestion, which is exactly where the perceived lag came from.
        relay: Boolean(peerId),
        hops: 0,
        messageId:
            myId +
            "-" +
            Date.now().toString(36) +
            "-" +
            Math.random().toString(36).slice(2),
        payload: {
            userId: myId,
            matchId: sessionId,
            sessionId,
            ...payload,
        },
    };
    seenBattleMessages.add(envelope.messageId);
    sendBattleEnvelope(envelope, peerId);
}

const seenBattleMessages = createBoundedSet(2048);

function sendBattleEnvelope(envelope, peerId) {
    const encoded = JSON.stringify(envelope);
    try {
        if (peerId) {
            rtc.send(encoded, peerId);
        } else {
            rtc.broadcast(encoded);
        }
    } catch (_) {
        // The local state still advances before every send; broadcasts are best-effort while channels open.
    }
}

/** At most one relay hop, and only for directed traffic. */
function relayBattleEnvelope(envelope, fromPeerId) {
    if (envelope.relay !== true) return;
    if ((envelope.hops || 0) >= 1) return;
    if (!envelope.messageId || seenBattleMessages.has(envelope.messageId)) return;
    seenBattleMessages.add(envelope.messageId);
    const relayed = { ...envelope, hops: 1 };
    rtc.status().openPeerIds.forEach((peerId) => {
        if (peerId !== fromPeerId) sendBattleEnvelope(relayed, peerId);
    });
}

function buildGameState() {
    const statePlayers = {};
    players.forEach((player, id) => {
        statePlayers[id] = {
            ...player,
            champion: player.champion || championByPlayer.get(String(id)) || undefined,
        };
    });
    statePlayers[selfState.id] = selfState;
    return {
        battlefield,
        players: statePlayers,
    };
}

function handleMessage(msg, envelope = null) {
    if (
        msg.type === "paired" &&
        (msg.matchId || msg.sessionId || msg.groupId)
    ) {
        sessionId = msg.matchId || msg.sessionId || msg.groupId;
        dom.sessionId.textContent = sessionId;
        sessionStorage.setItem("sessionId", sessionId);
        sessionStorage.setItem("matchId", sessionId);
    }

    if (msg.type === "pairing_complete") {
        if (msg.matchId) {
            sessionId = msg.matchId;
            dom.sessionId.textContent = sessionId;
            sessionStorage.setItem("sessionId", sessionId);
            sessionStorage.setItem("matchId", sessionId);
        }
        if (msg.battlefield) {
            battlefield = msg.battlefield;
            sessionStorage.setItem("battlefield", battlefield);
            loadMap(battlefield);
        }
        started = false;
        setStatus("Waiting for all players to connect...");
        log("Pairing complete; waiting for the full WebRTC mesh.");
        return;
    }

    if (msg.type === "match_joined") {
        if (msg.state) {
            applyGameState(msg.state);
        }
        if (msg.private?.name) {
            selfState.name = msg.private.name;
            setSelfName(msg.private.name);
        }
        log("Match joined.");
        return;
    }

    if (msg.type === "webrtc_ready") {
        const peerId = Number(msg.peerId);
        if (peerId) {
            webrtcReadyPeers.add(peerId);
            // The frame that announces readiness also tells us which player id
            // sits behind that peer, which is what the 8-byte position frames
            // rely on (they carry no player id).
            if (envelope?.senderId) peerToPlayer.set(peerId, String(envelope.senderId));
            log("WebRTC confirmed by " + peerId + ".");
            if (championPickState.active && championPickState.machine) {
                // Late joiners get the current table; duplicate resolution runs
                // on both sides, so a reordered snapshot is harmless.
                battleSend({
                    type: PICK_MESSAGE_TYPES.sync,
                    snapshot: championPickState.machine.snapshot(),
                }, peerId);
            }
            finishNetHandoff();
        }
        return;
    }

    if (msg.type === "game_start") {
        // A peer whose countdown finished a beat earlier must not cut this
        // client's 3-2-1 short; letting the local countdown finish costs a few
        // milliseconds and keeps the display consistent on every screen.
        if (countdownActive) return;
        clearTimeout(countdownPendingTimer);
        countdownPendingTimer = null;
        started = true;
        countdownActive = false;
        countdownStartedAt = 0;
        if (countdownTimer) clearInterval(countdownTimer);
        countdownTimer = null;
        if (dom.countdown) dom.countdown.textContent = "GO";
        if (msg.state) applyGameState(msg.state);
        initCombatState();
        if (bombMode) startBombMatch();
        setStatus("Battle started");
        log("Game started.");
        setTimeout(() => {
            if (dom.countdown) dom.countdown.textContent = "";
        }, 650);
        return;
    }

    if (msg.type === "game_state" && msg.state) {
        applyGameState(msg.state);
        return;
    }

    if (msg.type === "player_update" && msg.player) {
        updateSinglePlayer(msg.player, envelope);
        return;
    }

    if (msg.type === BOMB_MODE_MESSAGE_TYPE) {
        handleBombEvent(msg);
        return;
    }

    if (msg.type === "skill_cast" && msg.playerId) {
        handleSkillCast(msg);
        return;
    }

    if (msg.type === COMBAT_MESSAGE_TYPE && msg.playerId) {
        applyRemoteDamage(msg);
        return;
    }

    if (msg.type === "rescued" && msg.playerId) {
        applyRescued(msg);
        return;
    }

    if (msg.type === "move_vote" && msg.moveId) {
        receiveMovementVote(msg);
        return;
    }

    if (msg.type === "move_result" && msg.moveId) {
        applyMovementResult(msg);
        return;
    }

    if (msg.type === PICK_MESSAGE_TYPES.pick && championPickState.active) {
        championPickState.machine?.applyRemotePick(Number(msg.peerId), String(msg.champion || ""));
        return;
    }

    if (msg.type === PICK_MESSAGE_TYPES.confirm && championPickState.active) {
        championPickState.machine?.applyConfirm(Number(msg.peerId));
        return;
    }

    if (msg.type === PICK_MESSAGE_TYPES.sync && championPickState.active) {
        championPickState.machine?.applySnapshot(msg.snapshot);
        return;
    }

    if (msg.type === PICK_MESSAGE_TYPES.start && !started) {
        if (championPickState.active) {
            const champions = msg.champions || {};
            Object.entries(champions).forEach(([playerId, championId]) => {
                setPlayerChampion(playerId, championId);
            });
            selfState.champion = champions[String(myId)] || selfState.champion || null;
            if (selfState.champion) sessionStorage.setItem("championId", selfState.champion);
            championPickState.active = false;
            championPickState.machine?.finish();
            hideChampionPick({ instant: true });
            try {
                renderSkillSlots(selfState.champion);
            } catch (error) {
                log("renderSkillSlots failed: " + String(error));
            }
            try {
                applyInitialPlayers();
            } catch (error) {
                log("applyInitialPlayers failed: " + String(error));
            }
            scheduleCountdown();
        }
        return;
    }

    if (msg.type === "error") {
        log("Error: " + (msg.message || "unknown"));
    }
}

function applyGameState(state) {
    if (state.battlefield && state.battlefield !== battlefield) {
        battlefield = state.battlefield;
        sessionStorage.setItem("battlefield", battlefield);
        loadMap(battlefield);
    }

    const rawPlayers = state.players || {};
    const next = new Map();

    Object.values(rawPlayers).forEach((p) => {
        const pos = readPlayerPos(p);
        const id = String(p.id || p.userId || "");
        // A roster snapshot may not carry combat fields (the older state shape
        // had none); fall back to the live record so hp is never wiped.
        const existing = players.get(id);
        const record = {
            id,
            name: String(p.name || p.playerName || p.id || "PLAYER"),
            team: p.team || "A",
            x: pos.x,
            y: pos.y,
            hp: Number.isFinite(Number(p.hp)) ? Number(p.hp) : (existing?.hp ?? null),
            maxHp: Number(p.max_hp ?? p.maxHp) > 0 ? Number(p.max_hp ?? p.maxHp) : (existing?.maxHp ?? null),
            downed: p.downed === true,
            dead: !!(p.dead || p.is_dead || p.isDead),
            downedUntil: Number(p.downedUntil) || existing?.downedUntil || 0,
            respawnAt: Number(p.respawnAt) || existing?.respawnAt || 0,
            isDead: !!(p.is_dead || p.isDead),
            champion: p.champion || championByPlayer.get(id) || null,
        };

        if (!record.id) return;
        next.set(record.id, record);

        if (record.champion) setPlayerChampion(record.id, record.champion);
        if (record.id === String(myId)) {
            // The server can echo slightly stale self positions; throttle correction so local movement stays responsive.
            if (SelfUpdaateMessageCount % 10 === 0) {
                selfState = {
                    ...selfState,
                    ...record,
                    hp: Number.isFinite(Number(record.hp)) ? record.hp : selfState.hp,
                    maxHp: Number(record.maxHp) || selfState.maxHp,
                };
                const corrected = engine?.teleportIfFar(selfState.x, selfState.y);
                if (corrected) {
                    selfState.x = corrected.x;
                    selfState.y = corrected.y;
                }
            }
            SelfUpdaateMessageCount++;
            setSelfName(record.name);
        }
    });

    players.clear();
    next.forEach((v, k) => players.set(k, v));

    renderPlayers();
}

/**
 * Append a movement route to the player's debug trail. The renderer fades
 * segments out over DEBUG_ROUTE_RETENTION_MS, so a path stays visible for a
 * few seconds instead of blinking for a single frame.
 */
function recordDebugRoute(id, route) {
    const now = performance.now();
    let trail = debugState.routes.get(id);
    if (!trail) {
        trail = { segments: [] };
        debugState.routes.set(id, trail);
    }
    trail.segments.push({
        direct: route.direct,
        shortest: route.shortest,
        smooth: route.smooth,
        at: now,
    });
    trail.segments = trail.segments.filter(
        (segment) => now - segment.at <= DEBUG_ROUTE_RETENTION_MS,
    );
}

/** A movement is never judged against more than this much elapsed time. */
const MAX_VALIDATION_WINDOW_MS = 250;

function validateRemoteMovement(id, previous, next, messageId) {
    if (!messageId || validatedMoveMessages.has(messageId)) return;
    validatedMoveMessages.add(messageId);

    const now = performance.now();
    // The allowance follows the *real* time since this player's previous
    // packet. An unreliable channel drops updates, and judging a 2-frame gap
    // against a fixed one-frame budget flagged honest movement as cheating.
    const elapsedMs = clamp(
        now - (previous.lastMoveAt || now - SEND_INTERVAL_MS),
        SEND_INTERVAL_MS,
        MAX_VALIDATION_WINDOW_MS,
    );
    const directDistance = distance(previous, next);
    const allowedDistance =
        BASIC_MOVE_SPEED * Speed_multifier * (elapsedMs / 1000) * 1.5 + TILE_SIZE * 0.5;

    // Fast path: normal movement never needs a path search. Most packets stop
    // here, which is what keeps the 50Hz input loop from running a BFS per
    // received frame.
    if (directDistance <= allowedDistance) return;

    const route = buildMovementRoutes(previous, next);
    if (debugState.enabled) recordDebugRoute(id, route);
    const shortestDistance = route.shortest.length > 1
        ? routeLength(route.shortest)
        : directDistance;
    if (shortestDistance <= allowedDistance + TILE_SIZE * 1.5) {
        updateDebugOverlay();
        return;
    }
    updateDebugOverlay();
    renderDebugRoutes();

    const vote = {
        type: "move_vote",
        moveId: messageId,
        playerId: id,
        voterId: myId,
        valid: false,
    };
    recordMovementVote(vote);
    battleSend(vote);
}

function recordMovementVote(vote) {
    if (!vote?.moveId || movementResults.has(vote.moveId)) return;
    let record = movementVotes.get(vote.moveId);
    if (!record) {
        record = { playerId: vote.playerId, votes: new Map(), announced: false };
        movementVotes.set(vote.moveId, record);
        // Map iteration is insertion order, so the first key is the oldest.
        if (movementVotes.size > MAX_MOVEMENT_VOTES) {
            movementVotes.delete(movementVotes.keys().next().value);
        }
    }
    if (!record.votes.has(vote.voterId)) record.votes.set(vote.voterId, !!vote.valid);
    finalizeMovementVote(vote.moveId, record);
}

function receiveMovementVote(vote) {
    if (!vote.voterId || vote.voterId === myId || vote.valid !== false) return;
    recordMovementVote(vote);
}

function finalizeMovementVote(moveId, record) {
    if (record.announced || record.votes.size < movementVoteThreshold()) return;
    const invalidVotes = Array.from(record.votes.values()).filter((valid) => !valid).length;
    if (invalidVotes < movementVoteThreshold()) return;
    record.announced = true;
    const result = {
        type: "move_result",
        moveId,
        playerId: record.playerId,
        valid: false,
        decidedBy: myId,
    };
    applyMovementResult(result);
    battleSend(result);
}

function movementVoteThreshold() {
    const totalPeers = uniquePeerIds([
        ...battlePeerIds,
        Number(net.status().localPeerId),
    ]).length;
    return Math.max(1, Math.floor(totalPeers / 2) + 1);
}

function applyMovementResult(result) {
    if (movementResults.has(result.moveId)) return;
    movementResults.add(result.moveId);
    if (!result.valid) applyCredit(result.playerId, -1);
    updateDebugOverlay();
}

function applyCredit(id, delta) {
    const current = playerCredits.get(id) ?? 100;
    playerCredits.set(id, clamp(current + delta, 0, 100));
}

function updateSinglePlayer(p, envelope = null) {
    const pos = readPlayerPos(p);
    const id = String(p.id || p.userId || "");
    if (!id) return;

    const prev = players.get(id) || {};
    if (envelope && prev.x != null && prev.y != null) {
        validateRemoteMovement(id, prev, pos, envelope.messageId);
    }
    const record = {
        ...prev,
        id,
        name: String(p.name || p.playerName || prev.name || id),
        team: p.team || prev.team || "A",
        x: pos.x,
        y: pos.y,
        hp: p.hp,
        maxHp: p.max_hp,
        isDead: !!(p.is_dead || p.isDead),
        lastMoveAt: performance.now(),
    };

    players.set(id, record);
    if (id === String(myId)) {
        selfState = { ...selfState, ...record };
        // The echo of our own movement is close to the body; only a real
        // correction (respawn, cheat ruling) should move it.
        const corrected = engine?.teleportIfFar(selfState.x, selfState.y);
        if (corrected) {
            selfState.x = corrected.x;
            selfState.y = corrected.y;
        }
        setSelfName(record.name);
    }

    renderPlayers();
}

/* ---------------------------------------------------------------- movement
 * Position updates are the one message that runs at frame rate, so they get a
 * fixed-size binary frame instead of a JSON envelope: 8 bytes on the wire plus
 * the transport's 1-byte frame header, versus ~450 bytes of JSON before.
 * ------------------------------------------------------------------------ */

function encodePositionFrame(x, y, seq, moving) {
    const frame = new Uint8Array(POSITION_FRAME_BYTES);
    const view = new DataView(frame.buffer);
    frame[0] = POSITION_FRAME;
    frame[1] = moving ? POSITION_FLAG_MOVING : 0;
    view.setUint16(2, clamp(Math.round(Number(x) || 0), 0, 0xffff), true);
    view.setUint16(4, clamp(Math.round(Number(y) || 0), 0, 0xffff), true);
    view.setUint16(6, seq & 0xffff, true);
    return frame;
}

function decodePositionFrame(bytes) {
    if (!bytes || bytes.byteLength < POSITION_FRAME_BYTES) return null;
    if (bytes[0] !== POSITION_FRAME) return null;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    return {
        x: view.getUint16(2, true),
        y: view.getUint16(4, true),
        seq: view.getUint16(6, true),
        moving: (bytes[1] & POSITION_FLAG_MOVING) !== 0,
    };
}

function sendPositionFrame(moving) {
    positionSeq = (positionSeq + 1) & 0xffff;
    const frame = encodePositionFrame(selfState.x, selfState.y, positionSeq, moving);
    netStats.positionFrames += 1;
    netStats.positionBytes += frame.byteLength;
    const now = performance.now();
    if (!netStats.windowStartedAt) netStats.windowStartedAt = now;
    netStats.windowFrames += 1;
    if (now - netStats.windowStartedAt >= 1000) {
        netStats.framesPerSecond =
            (netStats.windowFrames * 1000) / (now - netStats.windowStartedAt);
        netStats.windowStartedAt = now;
        netStats.windowFrames = 0;
    }
    if (typeof rtc !== "undefined") rtc.broadcast(frame);
}

function handlePositionFrame(bytes, peerId) {
    const frame = decodePositionFrame(bytes);
    if (!frame) return;

    const peer = Number(peerId);
    const id = peerToPlayer.get(peer);
    if (!id) {
        // The roster has not arrived yet (or this peer is not a player). The
        // next frames will be attributed once it does.
        if (!unknownPeerLogged.has(peer)) {
            unknownPeerLogged.add(peer);
            log(`Position frames from unindexed peer ${peer}; waiting for the roster.`);
        }
        return;
    }

    const previous = players.get(id) || null;
    // The data channel is unordered: a stale frame must not overwrite a newer
    // position. The modular difference also handles the 16-bit wrap-around.
    // After a pause (reconnect, respawn) the sequence can be anything, so the
    // ordering rule only applies to frames from the same burst.
    if (typeof previous?.seq === "number" &&
        performance.now() - (previous.lastMoveAt || 0) < 500) {
        const delta = (frame.seq - previous.seq) & 0xffff;
        if (delta === 0 || delta > 0x8000) return;
    }

    if (previous) {
        validateRemoteMovement(id, previous, frame, `${peer}:${frame.seq}`);
    } else if (!players.has(id)) {
        // First frame before any roster snapshot: create the record so the
        // player is visible instead of silently dropped.
        log(`Position frames arrived for ${id} before its roster entry.`);
    }

    const record = {
        ...(previous || {}),
        id,
        name: previous?.name || id,
        team: previous?.team || "A",
        x: frame.x,
        y: frame.y,
        moving: frame.moving,
        seq: frame.seq,
        lastMoveAt: performance.now(),
    };
    players.set(id, record);
    // Always push to the renderer: even an unchanged position matters when the
    // frame says "stopped", and the interpolator needs periodic samples to
    // notice a player who is pushing against a wall.
    renderPlayers();
}

function readPlayerPos(player) {
    const px = Number(player.x ?? player.pos?.x ?? player.position?.x);
    const py = Number(player.y ?? player.pos?.y ?? player.position?.y);

    // Keep players visible even when older/newer server payloads omit position fields.
    const fallbackSeed = hashCode(
        String(player.id || player.userId || "unknown"),
    );
    const safeRangeX = Math.max(1, mapWidth * TILE_SIZE - 400);
    const safeRangeY = Math.max(1, mapHeight * TILE_SIZE - 400);
    const fallbackX = 200 + (fallbackSeed % safeRangeX);
    const fallbackY = 200 + ((fallbackSeed * 13) % safeRangeY);

    return {
        x: Number.isFinite(px) ? px : fallbackX,
        y: Number.isFinite(py) ? py : fallbackY,
    };
}

function gameLoop(timestamp) {
    if (!lastFrameTime) lastFrameTime = timestamp;
    const frameStartedAt = performance.now();
    const dt = Math.max(0, (timestamp - lastFrameTime) / 1000);
    lastFrameTime = timestamp;
    pollGamepad();
    updateSelfMovement(dt, timestamp);
    battleClock += Math.min(dt, 0.25);
    if (started && !skillCombat.ready) initCombatState();
    updateCombatTimers(dt);
    if (bombMode) updateBombState(dt);
    if (hudState && started && globalThis.HudResources) {
        const messages = globalThis.HudResources.tick(hudState.state, dt);
        if (messages && messages.length) {
            renderResourceHud();
            refreshSlotFunding();
        }
    }
    updateVisibility();
    engine?.render(dt, selfState, hiddenPlayerIds, buildBombOverlay());

    frameStats.frameMs = performance.now() - frameStartedAt;
    frameStats.frames += 1;
    if (!frameStats.sampleStartedAt) frameStats.sampleStartedAt = timestamp;
    if (timestamp - frameStats.sampleStartedAt >= 500) {
        frameStats.fps = frameStats.frames * 1000 / (timestamp - frameStats.sampleStartedAt);
        frameStats.frames = 0;
        frameStats.sampleStartedAt = timestamp;
    }
    if (debugState.enabled) updateDebugOverlay();
    requestAnimationFrame(gameLoop);
}

function updateSelfMovement(dt, now) {
    if (!engine) return;
    // The world is visible behind the pick overlay; freeze the character so a
    // player cannot walk around (or send position frames) before the match.
    if (championPickState.active) return;
    if (selfState.downed || selfState.dead) return;
    if (bombState.match?.over) return;
    const dir = getInputDirection();
    const moving = dir.dx !== 0 || dir.dy !== 0;
    if (moving) selfState.facing = Math.atan2(dir.dy, dir.dx);
    const directionChanged =
        dir.dx !== lastSentDirection.dx || dir.dy !== lastSentDirection.dy;

    // Rapier's character controller owns collision: it slides along walls and
    // runs at a fixed 60Hz regardless of the render frame rate. selfState is
    // just the mirror the netcode reads.
    const previous = { x: selfState.x, y: selfState.y };
    const position = engine.stepPlayer(
        dt,
        dir.dx,
        dir.dy,
        BASIC_MOVE_SPEED * Speed_multifier,
    );
    selfState.x = position.x;
    selfState.y = position.y;

    // 安置 / 拆除读条会被移动打断（规则页：主动移动会清零进度）。
    if (bombMode && moving && (bombState.plant.active || bombState.defuse.active)) {
        cancelBombInteraction();
    }

    // 出生室只允许本队进入：物理引擎不知道规则，所以在移动后把闯入者退回去。
    if (bombMode && bombState.match) {
        const forbidden = enemySpawnZone();
        if (forbidden && pointInZone(selfState.x, selfState.y, forbidden)) {
            selfState.x = previous.x;
            selfState.y = previous.y;
            engine.teleport(previous.x, previous.y);
        }
    }

    // Send while moving, plus one extra frame on the transition to idle so
    // remote players stop exactly where we did. A direction change is sent
    // immediately instead of waiting up to one interval: that wait used to be
    // pure input-to-screen latency (up to 32ms just to start moving).
    if (!moving && !wasMoving) return;
    if (!directionChanged && now - lastSendTime < SEND_INTERVAL_MS) return;

    lastSendTime = now;
    lastSentDirection = { dx: dir.dx, dy: dir.dy };
    wasMoving = moving;
    sendPositionFrame(moving);
    updateDebugOverlay();
    renderDebugRoutes();
}

function getInputDirection() {
    let dx = 0;
    let dy = 0;

    if (keys.has("w") || keys.has("arrowup")) dy -= 1;
    if (keys.has("s") || keys.has("arrowdown")) dy += 1;
    if (keys.has("a") || keys.has("arrowleft")) dx -= 1;
    if (keys.has("d") || keys.has("arrowright")) dx += 1;

    dx += gamepadState.leftX;
    dy += gamepadState.leftY;
    dx = clamp(dx, -1, 1);
    dy = clamp(dy, -1, 1);

    if (dx !== 0 && dy !== 0) {
        dx *= DIAGONAL_SPEED_MULTIPLIER;
        dy *= DIAGONAL_SPEED_MULTIPLIER;
    }

    return { dx, dy };
}

function pollGamepad() {
    if (!navigator.getGamepads) return;
    let gamepads;
    try {
        gamepads = navigator.getGamepads();
    } catch (_) {
        return;
    }
    const available = Array.from(gamepads || []).filter(Boolean);
    // Rebuild the <select> only when the set of controllers changes. The old
    // condition rebuilt it every frame while keyboard mode was active, because
    // "no controller selected" is now a valid, persistent state.
    if (gamepadState.knownCount !== available.length) {
        gamepadState.knownCount = available.length;
        refreshGamepadPicker();
    }
    const gamepad = available.find((candidate) => candidate.index === gamepadState.selectedIndex);
    if (!gamepad) {
        gamepadState.leftX = 0;
        gamepadState.leftY = 0;
        gamepadState.rightSlot = null;
        return;
    }

    const axes = Array.from(gamepad.axes || []);
    const left = readStickAxes(axes, 0, 1);
    const right = readStickAxes(axes, 2, 3);
    gamepadState.leftX = applyGamepadDeadzone(left.x);
    gamepadState.leftY = applyGamepadDeadzone(left.y);

    if (gamepadState.leftX === 0 && gamepadState.leftY === 0) {
        gamepadState.leftX = gamepadButtonAxis(gamepad, 15, 14);
        gamepadState.leftY = gamepadButtonAxis(gamepad, 13, 12);
    }

    const rightX = applyGamepadDeadzone(right.x);
    const rightY = applyGamepadDeadzone(right.y);
    const rightSlot = getGamepadInventorySlot(rightX, rightY) || getGamepadButtonSlot(gamepad);
    if (rightSlot !== gamepadState.rightSlot) {
        gamepadState.rightSlot = rightSlot;
        if (rightSlot) selectInventorySlot(rightSlot, "Gamepad right stick");
    }

}

function readStickAxes(axes, xIndex, yIndex) {
    // Standard mapping uses 0/1 and 2/3; the fallback supports RC adapters that expose fewer axes.
    if (axes.length >= yIndex + 1) {
        return { x: Number(axes[xIndex]) || 0, y: Number(axes[yIndex]) || 0 };
    }
    return { x: 0, y: 0 };
}

function gamepadButtonAxis(gamepad, positiveIndex, negativeIndex) {
    const positive = gamepad.buttons?.[positiveIndex]?.pressed ? 1 : 0;
    const negative = gamepad.buttons?.[negativeIndex]?.pressed ? 1 : 0;
    return positive - negative;
}

function getGamepadButtonSlot(gamepad) {
    const buttonMap = [
        [4, 1], [0, 2], [5, 3], [1, 4],
        [9, 5], [3, 6], [8, 7], [2, 8],
    ];
    for (const [button, slot] of buttonMap) {
        if (gamepad.buttons?.[button]?.pressed) return slot;
    }
    return null;
}

function applyGamepadDeadzone(value) {
    if (Math.abs(value) <= GAMEPAD_DEADZONE) return 0;
    const sign = Math.sign(value);
    return sign * (Math.abs(value) - GAMEPAD_DEADZONE) / (1 - GAMEPAD_DEADZONE);
}

function getGamepadInventorySlot(x, y) {
    if (x === 0 && y === 0) return null;
    const angle = Math.atan2(y, x);
    if (angle >= -Math.PI / 8 && angle < Math.PI / 8) return 4;
    if (angle >= Math.PI / 8 && angle < 3 * Math.PI / 8) return 5;
    if (angle >= 3 * Math.PI / 8 && angle < 5 * Math.PI / 8) return 6;
    if (angle >= 5 * Math.PI / 8 && angle < 7 * Math.PI / 8) return 7;
    if (angle >= 7 * Math.PI / 8 || angle < -7 * Math.PI / 8) return 8;
    if (angle >= -7 * Math.PI / 8 && angle < -5 * Math.PI / 8) return 1;
    if (angle >= -5 * Math.PI / 8 && angle < -3 * Math.PI / 8) return 2;
    return 3;
}

function buildMovementRoutes(previous, next) {
    const direct = [{ x: previous.x, y: previous.y }, { x: next.x, y: next.y }];
    const shortest = findShortestRoute(previous, next);
    const smooth = smoothRoute(shortest);
    return { direct, shortest, smooth };
}

/** How far around a movement pair the route search may wander, in tiles. */
const MAX_ROUTE_TILES = 6;

function findShortestRoute(start, end, maxRadius = MAX_ROUTE_TILES) {
    const startTile = worldToTile(start);
    const endTile = worldToTile(end);
    // One movement step is a few pixels, so only the tiles between the two
    // endpoints can matter. The old full-map BFS ran on every received packet
    // (hundreds of times per second in a 4v4) and was a real frame-time cost.
    const minX = Math.max(0, Math.min(startTile.x, endTile.x) - maxRadius);
    const maxX = Math.min(mapWidth - 1, Math.max(startTile.x, endTile.x) + maxRadius);
    const minY = Math.max(0, Math.min(startTile.y, endTile.y) - maxRadius);
    const maxY = Math.min(mapHeight - 1, Math.max(startTile.y, endTile.y) + maxRadius);
    const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    const cameFrom = new Map([[tileKey(startTile), null]]);
    const queue = [startTile];
    // Index-based queue: `Array#shift()` made the old BFS O(n) per node.
    let head = 0;
    let found = false;
    while (head < queue.length) {
        const current = queue[head];
        head += 1;
        if (current.x === endTile.x && current.y === endTile.y) {
            found = true;
            break;
        }
        for (const [dx, dy] of directions) {
            const candidate = { x: current.x + dx, y: current.y + dy };
            if (
                candidate.x < minX ||
                candidate.x > maxX ||
                candidate.y < minY ||
                candidate.y > maxY
            ) continue;
            const key = tileKey(candidate);
            if (cameFrom.has(key)) continue;
            if (
                isBlockedByTile(
                    candidate.x * TILE_SIZE + TILE_SIZE / 2,
                    candidate.y * TILE_SIZE + TILE_SIZE / 2,
                )
            ) continue;
            cameFrom.set(key, current);
            queue.push(candidate);
        }
    }
    if (!found) return [{ x: start.x, y: start.y }, { x: end.x, y: end.y }];
    const path = [];
    let cursor = endTile;
    while (cursor && cameFrom.has(tileKey(cursor))) {
        path.unshift({ x: cursor.x * TILE_SIZE + TILE_SIZE / 2, y: cursor.y * TILE_SIZE + TILE_SIZE / 2 });
        cursor = cameFrom.get(tileKey(cursor));
    }
    return path.length ? path : [{ x: start.x, y: start.y }, { x: end.x, y: end.y }];
}

function smoothRoute(route) {
    return route.map((point, index) => {
        if (index === 0 || index === route.length - 1) return point;
        const previous = route[index - 1];
        const next = route[index + 1];
        return { x: point.x * 0.65 + (previous.x + next.x) * 0.175, y: point.y * 0.65 + (previous.y + next.y) * 0.175 };
    });
}

function worldToTile(point) {
    return { x: Math.floor(point.x / TILE_SIZE), y: Math.floor(point.y / TILE_SIZE) };
}

function tileKey(tile) { return `${tile.x},${tile.y}`; }
function distance(a, b) { return Math.hypot(b.x - a.x, b.y - a.y); }
function routeLength(route) { return route.slice(1).reduce((sum, point, index) => sum + distance(route[index], point), 0); }

/**
 * Load a map through the engine and mirror the tile data the netcode still
 * uses for spawn fallbacks, movement validation and the debug route finder.
 */
async function loadMap(mapName) {
    if (!engine) return;
    const result = await engine.loadMap(mapName);
    mapRows = engine.mapRows;
    mapWidth = battleRenderStats.mapWidth || mapWidth;
    mapHeight = battleRenderStats.mapHeight || mapHeight;
    // Also visible in the event log, so "which map did this match load?" no
    // longer needs the devtools network tab.
    log(`Map: ${result?.name || mapName} (${mapWidth}x${mapHeight})`);
    // Spawning inside a wall would freeze the character controller, so the
    // engine snaps the body to the nearest walkable tile.
    const position = engine.teleport(selfState.x, selfState.y);
    selfState.x = position.x;
    selfState.y = position.y;
}

/** Push the current player roster to the renderer (self included). */
function renderPlayers() {
    // A `game_state` payload from a peer can arrive without us in it; keep the
    // local record so the local circle is never destroyed by the roster sync.
    if (engine && myId && !players.has(myId)) {
        players.set(myId, { ...selfState, id: myId });
    }
    // Latency lives in its own map because a roster snapshot replaces every
    // record; injecting it here keeps the numbers on screen across snapshots.
    if (playerLatency.size) {
        for (const [id, player] of players) {
            const stats = playerLatency.get(id);
            if (!stats) continue;
            player.latencyMs = Math.max(0, Number(stats.latencyMs) || 0);
            player.latencyStale = stats.stale === true;
        }
    }
    engine?.syncPlayers(players, String(myId));
}

function renderDebugRoutes() {
    // The renderer draws these from world coordinates every frame.
    engine?.setDebugRoutes(debugState.enabled ? debugState.routes : null);
}

function updateDebugOverlay() {
    if (!dom.debugStatus) return;
    if (!debugState.enabled) {
        dom.debugStatus.textContent = "";
        return;
    }
    const stats = battleRenderStats || {};
    const totalRenderMs = Math.max(
        0.001,
        Number(stats.terrainMs || 0) + Number(stats.playersMs || 0) +
        Number(stats.projectilesMs || 0) + Number(stats.effectsMs || 0),
    );
    const percent = (value) => `${(Number(value || 0) / totalRenderMs * 100).toFixed(1)}%`;
    const entries = Array.from(playerCredits.entries()).map(([id, credit]) => `${id}: credit ${credit}`);
    // One line per peer: the one-way figure is what the name tags show, and
    // rtt/jitter/loss explain why it looks the way it does.
    const links = (typeof rtc !== "undefined" && typeof rtc.latencies === "function"
        ? rtc.latencies()
        : []
    ).map((link) => {
        const name = peerToPlayer.get(Number(link.peerId)) || `peer ${link.peerId}`;
        const probes = `${link.received}/${link.sent} probes`;
        if (link.stale) {
            return `  ${name}: ? no PONG (${probes}) - peer may be an older build`;
        }
        return `  ${name}: ${formatLatency(link.latencyMs)} one-way` +
            ` | rtt ${Math.round(link.rttMs)}ms` +
            ` | jitter ${link.jitterMs.toFixed(1)}ms` +
            ` | loss ${link.lossPct}%` +
            ` | ${probes}`;
    });
    dom.debugStatus.textContent = [
        "F3 DEBUG",
        `FPS: ${(frameStats.fps || 0).toFixed(1)} | frame: ${frameStats.frameMs.toFixed(2)}ms`,
        `View: ${stats.canvasWidth || 0}x${stats.canvasHeight || 0} | map: ${stats.mapWidth || 0}x${stats.mapHeight || 0}`,
        `Render: ${totalRenderMs.toFixed(2)}ms | physics: ${Number(stats.physicsMs || 0).toFixed(2)}ms`,
        `Terrain: ${Number(stats.terrainMs || 0).toFixed(2)}ms (${percent(stats.terrainMs)})`,
        `Players: ${Number(stats.playersMs || 0).toFixed(2)}ms (${percent(stats.playersMs)})`,
        `Tiles: ${stats.tileCount || 0} | players drawn: ${stats.playerCount || 0}`,
        `Projectiles: ${Number(stats.projectilesMs || 0).toFixed(2)}ms / ${stats.projectileCount || 0} (${percent(stats.projectilesMs)})`,
        `Effects: ${Number(stats.effectsMs || 0).toFixed(2)}ms / ${stats.effectCount || 0} (${percent(stats.effectsMs)})`,
        `Net: ${(netStats.framesPerSecond || 0).toFixed(1)} pos frames/s` +
            ` | ${netStats.positionFrames} sent | ${(netStats.positionBytes / 1024).toFixed(1)} KiB`,
        ...links,
        `Self: (${Math.round(selfState.x)}, ${Math.round(selfState.y)})`,
        ...entries,
    ].join("\n");
}

/** `42ms`, or `-` before the first probe comes back. */
function formatLatency(ms) {
    const value = Number(ms);
    if (!Number.isFinite(value) || value < 0) return "-";
    return `${Math.round(value)}ms`;
}

function isTile(worldX, worldY, tileType) {
    return getMapCellByWorld(worldX, worldY) === tileType;
}

function isBlockedByTile(worldX, worldY) {
    const minTileX = Math.floor((worldX - PLAYER_HITBOX_RADIUS) / TILE_SIZE);
    const maxTileX = Math.floor((worldX + PLAYER_HITBOX_RADIUS) / TILE_SIZE);
    const minTileY = Math.floor((worldY - PLAYER_HITBOX_RADIUS) / TILE_SIZE);
    const maxTileY = Math.floor((worldY + PLAYER_HITBOX_RADIUS) / TILE_SIZE);

    // Check every tile touched by the circular hitbox, not only the tile under the player's center.
    for (let tileY = minTileY; tileY <= maxTileY; tileY++) {
        for (let tileX = minTileX; tileX <= maxTileX; tileX++) {
            if (
                getMapCell(tileX, tileY) !== "W" &&
                getMapCell(tileX, tileY) !== "B"
            )
                continue;
            if (circleIntersectsTile(worldX, worldY, tileX, tileY)) {
                return true;
            }
        }
    }
    return false;
}

function getMapCellByWorld(worldX, worldY) {
    const tileX = Math.floor(worldX / TILE_SIZE);
    const tileY = Math.floor(worldY / TILE_SIZE);
    return getMapCell(tileX, tileY);
}

/** Map a tile code onto the vocabulary GrassVision expects. */
function terrainAt(tileX, tileY) {
    const cell = getMapCell(tileX, tileY);
    if (cell === "G") return "grass";
    if (cell === "B") return "wall";
    if (cell === "W") return "water";
    return "ground";
}

/**
 * Recompute which enemy units are hidden under grass for the local viewer.
 * Own team is always visible; an enemy standing on a grass tile is hidden
 * until a reveal effect marks them (same rule as the design demo pages).
 * With no server in the mesh this is a rendering-side rule: it stops the
 * local client drawing hidden enemies, it cannot stop a cheating peer.
 */
function updateVisibility() {
    hiddenPlayerIds.clear();
    const vision = globalThis.GrassVision;
    if (!vision || !started) return;
    const world = { time: battleClock, terrainAt };
    const viewer = { team: selfState.team || "A" };
    for (const [id, player] of players) {
        if (String(id) === String(myId)) continue;
        if (player.team != null && player.team === viewer.team) continue;
        if (!vision.isVisible(viewer, player, world)) {
            hiddenPlayerIds.add(String(id));
        }
    }
}

const SKILL_CAST_KEYS = new Set(["1", "2", "3", "4", "5", "6", "7", "8"]);

/** Cast the skill in `slot`: broadcast once, then play its six-frame effect. */
function castSkill(slot) {
    if (!started || championPickState.active) return false;
    // Downed/dead players cannot cast; revive is the only action then.
    if (selfState.downed || selfState.dead) return false;
    if (bombState.match?.over) return false;
    // 出生室内不能向外攻击（规则页第 1 条）。
    if (bombMode && inOwnSpawn()) return false;
    const championId = championByPlayer.get(String(myId)) || selfState.champion;
    if (!championId) return false;
    const champion = championById(championPickState.catalog, championId);
    const skill = (champion?.skills || []).find((entry) => Number(entry.slot) === slot);
    if (!skill) return false;
    const readyAt = skillCooldowns.get(slot) || 0;
    if (battleClock < readyAt) return false;
    if (!spendResourceForCast(slot)) return false;
    const cooldown = Number(skill.cooldown_s?.[0] ?? 0);
    skillCooldowns.set(slot, battleClock + cooldown);
    const cast = {
        type: "skill_cast",
        playerId: String(myId),
        championId,
        skillId: skill.id,
        slot,
        x: selfState.x,
        y: selfState.y,
        angle: Number.isFinite(Number(selfState.facing)) ? Number(selfState.facing) : 0,
    };
    // Resolve before broadcasting: the claim (with the crit streak the caster
    // alone can know) travels with the cast, so every victim applies exactly
    // the damage the caster computed while still recomputing the shape locally.
    const resolved = resolveSkillHits(
        { x: cast.x, y: cast.y, angle: cast.angle, team: selfState.team },
        skill,
        [...players.values()],
        {
            tileSize: TILE_SIZE,
            level: COMBAT_LEVEL,
            streak: skillCombat.streak.get(String(myId)) || 0,
            targetRadius: PLAYER_HITBOX_RADIUS,
        },
    );
    skillCombat.streak.set(String(myId), resolved.streak);
    cast.level = COMBAT_LEVEL;
    cast.hits = resolved.hits.map((hit) => ({
        id: hit.id,
        amount: hit.amount,
        crit: hit.crit,
    }));
    battleSend(cast);
    playSkillCast(cast);
    applyOwnCastHits(cast);
    markSlotCooling(slot, cooldown);
    log(`Cast ${skill.id} (slot ${slot})`);
    return true;
}

function playSkillCast(cast) {
    if (!cast || !cast.championId || !cast.skillId) return;
    // An effect drawn at a hidden caster's position would leak the very
    // location the grass is meant to hide (design rule: attacking from grass
    // does not reveal you). Authority still resolves the cast; only the local
    // drawing step is skipped.
    if (cast.playerId != null && hiddenPlayerIds.has(String(cast.playerId))) return;
    const x = Number(cast.x);
    const y = Number(cast.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    engine?.playSkillFx({
        url: championSkillFxUrl(cast.championId, cast.skillId, 1),
        x,
        y,
        angle: Number(cast.angle) || 0,
    });
}

/* ============================================
   Combat: health, downed / rescue / respawn, damage application.
   ============================================ */

function championMaxHp(championId) {
    const champion = championById(championPickState.catalog, championId || selfState.champion);
    const hp = Number(champion?.base_stats?.max_hp);
    return Number.isFinite(hp) && hp > 0 ? hp : 1000;
}

function findSkill(championId, skillId) {
    const champion = championById(championPickState.catalog, championId);
    return (champion?.skills || []).find((skill) => skill.id === skillId) || null;
}

function initCombatState() {
    if (!started || skillCombat.ready) return;
    skillCombat.ready = true;
    skillCombat.spawns.clear();
    players.forEach((record, id) => {
        const max = Number(record.maxHp) > 0 ? Number(record.maxHp) : championMaxHp(record.champion);
        record.maxHp = max;
        if (record.hp == null) record.hp = max;
        record.downed = !!record.downed;
        record.dead = !!record.dead || !!record.isDead;
        skillCombat.spawns.set(String(id), { x: Number(record.x) || 0, y: Number(record.y) || 0 });
    });
    const self = players.get(String(myId));
    if (self) {
        selfState.hp = Number(self.hp);
        selfState.maxHp = Number(self.maxHp);
        selfState.downed = !!self.downed;
        selfState.dead = !!self.dead;
    }
    renderPlayers();
}

/** Damage numbers above everyone else a local cast hit has been claimed to hit. */
function applyOwnCastHits(cast) {
    const hits = Array.isArray(cast.hits) ? cast.hits : [];
    for (const hit of hits) {
        if (String(hit.id) === String(myId)) continue;
        const target = players.get(String(hit.id));
        if (target) {
            engine?.showDamage?.({ x: target.x, y: target.y, amount: hit.amount, crit: hit.crit });
        }
    }
}

function damageSelf(amount, sourceId = null, crit = false) {
    if (!started || !skillCombat.ready) return;
    if (selfState.dead || selfState.downed) return;
    const max = Number(selfState.maxHp) || championMaxHp(selfState.champion);
    selfState.maxHp = max;
    const hp = Math.max(0, (Number(selfState.hp) || 0) - Math.max(0, Number(amount) || 0));
    selfState.hp = hp;
    const record = players.get(String(myId));
    if (record) {
        record.hp = hp;
        record.maxHp = max;
    }
    engine?.showDamage?.({
        x: selfState.x,
        y: selfState.y,
        amount: Math.max(0, Number(amount) || 0),
        crit: crit === true,
    });
    if (hp <= 0) {
        enterDowned(sourceId);
    } else {
        broadcastCombatState();
    }
    renderPlayers();
}

function enterDowned(sourceId) {
    if (bombMode) dropCarriedBomb();
    selfState.hp = 0;
    selfState.downed = true;
    selfState.downedUntil = battleClock + COMBAT_DOWNED_SECONDS;
    selfState.downedBy = sourceId == null ? null : String(sourceId);
    const record = players.get(String(myId));
    if (record) {
        record.hp = 0;
        record.downed = true;
        record.downedUntil = selfState.downedUntil;
    }
    broadcastCombatState();
    setHudHint("你被击倒了：队友靠近按住 F 救起，否则 30 秒后阵亡");
}

function broadcastCombatState() {
    battleSend({
        type: COMBAT_MESSAGE_TYPE,
        playerId: String(myId),
        hp: Number(selfState.hp) || 0,
        maxHp: Number(selfState.maxHp) || championMaxHp(selfState.champion),
        downed: !!selfState.downed,
        dead: !!selfState.dead,
        downedUntil: Number(selfState.downedUntil) || 0,
        respawnAt: Number(selfState.respawnAt) || 0,
    });
}

function applyRemoteDamage(msg) {
    const id = String(msg.playerId);
    if (id === String(myId)) return;
    const record = players.get(id);
    if (!record) return;
    if (Number.isFinite(Number(msg.hp))) record.hp = Math.max(0, Number(msg.hp));
    if (Number(msg.maxHp) > 0) record.maxHp = Number(msg.maxHp);
    record.downed = !!msg.downed;
    record.dead = !!msg.dead;
    record.downedUntil = Number(msg.downedUntil) || 0;
    record.respawnAt = Number(msg.respawnAt) || 0;
    renderPlayers();
}

/**
 * A remote cast: recompute the shape locally ("everyone calculates"), but let
 * the claim decide whether *we* were hit — only the caster knows its crit
 * streak, so its amount is authoritative for the victim.
 */
function handleSkillCast(cast) {
    const caster = players.get(String(cast.playerId));
    const skill = findSkill(cast.championId, cast.skillId);
    const claimed = Array.isArray(cast.hits)
        ? cast.hits.map((hit) => ({
            id: String(hit.id),
            amount: Math.max(0, Number(hit.amount) || 0),
            crit: !!hit.crit,
        }))
        : [];
    if (skill && caster) {
        const resolved = resolveSkillHits(
            {
                x: Number(cast.x) || 0,
                y: Number(cast.y) || 0,
                angle: Number(cast.angle) || 0,
                team: caster.team,
            },
            skill,
            [...players.values()],
            {
                tileSize: TILE_SIZE,
                level: Number(cast.level) || COMBAT_LEVEL,
                streak: skillCombat.streak.get(String(cast.playerId)) || 0,
                targetRadius: PLAYER_HITBOX_RADIUS,
            },
        );
        skillCombat.streak.set(String(cast.playerId), resolved.streak);
        const selfId = String(myId);
        const claimedSelf = claimed.find((hit) => hit.id === selfId);
        const localSelf = resolved.hits.find((hit) => hit.id === selfId);
        if (claimedSelf && !localSelf) log("Cast verify: claim hits me, local shape does not");
        if (!claimedSelf && localSelf) log("Cast verify: local shape hits me, claim does not");
        if (claimedSelf || localSelf) {
            damageSelf(
                claimedSelf ? claimedSelf.amount : localSelf.amount,
                cast.playerId,
                claimedSelf ? claimedSelf.crit : localSelf.crit,
            );
        }
        const shown = claimed.length ? claimed : resolved.hits;
        for (const hit of shown) {
            if (hit.id === selfId) continue;
            const target = players.get(hit.id);
            if (target) {
                engine?.showDamage?.({ x: target.x, y: target.y, amount: hit.amount, crit: hit.crit });
            }
        }
    }
    playSkillCast(cast);
}

function updateCombatTimers(dt) {
    if (!started || !skillCombat.ready) return;
    if (selfState.downed && battleClock >= (Number(selfState.downedUntil) || 0)) {
        selfState.downed = false;
        selfState.dead = true;
        selfState.respawnAt = battleClock + respawnSeconds();
        const record = players.get(String(myId));
        if (record) {
            record.downed = false;
            record.dead = true;
            record.respawnAt = selfState.respawnAt;
        }
        broadcastCombatState();
        setHudHint(`你阵亡了：${respawnSeconds()} 秒后在出生点复活`);
        renderPlayers();
    }
    if (selfState.dead && battleClock >= (Number(selfState.respawnAt) || 0)) {
        respawnSelf();
    }
    updateRescue(dt);
}

function respawnSelf() {
    selfState.dead = false;
    selfState.downed = false;
    selfState.downedUntil = 0;
    selfState.respawnAt = 0;
    selfState.hp = Number(selfState.maxHp) || championMaxHp(selfState.champion);
    const spawn = skillCombat.spawns.get(String(myId));
    if (spawn) {
        selfState.x = spawn.x;
        selfState.y = spawn.y;
        engine?.teleport(spawn.x, spawn.y);
    }
    const record = players.get(String(myId));
    if (record) {
        record.dead = false;
        record.downed = false;
        record.hp = selfState.hp;
        record.x = selfState.x;
        record.y = selfState.y;
    }
    // Remotes hold the old death position until a fresh frame arrives.
    lastSentDirection = { dx: 0, dy: 0 };
    wasMoving = false;
    sendPositionFrame(false);
    broadcastCombatState();
    setHudHint("回到出生点了");
    renderPlayers();
}

function downedTeammateInRange() {
    let best = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    players.forEach((record, id) => {
        if (String(id) === String(myId) || !record.downed) return;
        if (record.team && selfState.team && record.team !== selfState.team) return;
        const away = Math.hypot(Number(record.x) - selfState.x, Number(record.y) - selfState.y);
        if (away <= COMBAT_RESCUE_RANGE && away < bestDistance) {
            best = { id: String(id), name: record.name || "队友", record };
            bestDistance = away;
        }
    });
    return best;
}

function resetRescue() {
    skillCombat.rescue.targetId = null;
    skillCombat.rescue.progress = 0;
}

function updateRescue(dt) {
    // 面前有炸弹/正在安置时，F 优先给爆破规则（救援让位）。
    if (bombState.busy) return;
    if (selfState.downed || selfState.dead) {
        if (skillCombat.rescue.targetId) {
            resetRescue();
            setRescueHint("");
        }
        return;
    }
    const target = downedTeammateInRange();
    const dir = getInputDirection();
    const standingStill = dir.dx === 0 && dir.dy === 0;
    if (!target || !keys.has("f") || !standingStill) {
        if (skillCombat.rescue.targetId) {
            resetRescue();
            setRescueHint("");
        }
        return;
    }
    if (skillCombat.rescue.targetId !== target.id) {
        skillCombat.rescue.targetId = target.id;
        skillCombat.rescue.progress = 0;
    }
    skillCombat.rescue.progress += dt;
    const left = Math.max(0, COMBAT_RESCUE_SECONDS - skillCombat.rescue.progress);
    setRescueHint(`按住 F 救起 ${target.name}（${left.toFixed(1)}s）`);
    if (skillCombat.rescue.progress >= COMBAT_RESCUE_SECONDS) {
        reviveTeammate(target);
        resetRescue();
        setRescueHint("");
    }
}

function reviveTeammate(target) {
    const record = target.record;
    const max = Number(record.maxHp) || championMaxHp(record.champion);
    const hp = Math.max(1, Math.round(max * COMBAT_REVIVE_HP_RATIO));
    record.hp = hp;
    record.maxHp = max;
    record.downed = false;
    record.dead = false;
    record.downedUntil = 0;
    battleSend({ type: "rescued", playerId: target.id, rescuerId: String(myId), hp });
    renderPlayers();
    log(`Rescued ${target.name}`);
}

function applyRescued(msg) {
    const id = String(msg.playerId);
    if (id === String(myId)) {
        if (!selfState.downed) return;
        selfState.downed = false;
        selfState.dead = false;
        selfState.downedUntil = 0;
        selfState.hp = Number(msg.hp) ||
            Math.round((Number(selfState.maxHp) || championMaxHp(selfState.champion)) * COMBAT_REVIVE_HP_RATIO);
        const record = players.get(String(myId));
        if (record) {
            record.downed = false;
            record.dead = false;
            record.hp = selfState.hp;
        }
        broadcastCombatState();
        setHudHint("队友把你救起来了");
        renderPlayers();
        return;
    }
    const record = players.get(id);
    if (!record) return;
    record.downed = false;
    record.dead = false;
    record.hp = Number(msg.hp) || record.hp;
    renderPlayers();
}

/** The rescue hint is refreshed every frame, so unlike setHudHint it never auto-hides. */
function setRescueHint(text) {
    if (!dom.hudHint) return;
    dom.hudHint.textContent = text || "";
}

/* ====================================================================== *
 *  5v5 双向爆破（bomb / demolition mode）
 *
 *  规则见用户提供的《5v5 双向爆破》规则页；计时/状态机全部在
 *  src/battle/bomb-mode.js（纯函数）。这里只做三件事：
 *   1. 本地玩家的 F 交互（拾取 / 放下 / 安置 / 拆除）与进度读条；
 *   2. 把离散动作以 bomb_event 广播，接收方按同一状态机重放；
 *   3. 模式 HUD（对局时钟、炸弹倒计时、目标提示、横幅）。
 *
 *  网络上一律传“时长”而不是绝对时间：battleClock 各端不同步，传绝对
 *  时间会让接收端算出错误的引信剩余时间。
 * ====================================================================== */

function bombTeamOf(team) {
    return team === "B" ? "B" : "A";
}

function teamName(side) {
    return side === "A" ? "蓝方" : "红方";
}

function zoneCenter(zone) {
    return {
        x: (Number(zone.x) + Number(zone.w) / 2) * TILE_SIZE,
        y: (Number(zone.y) + Number(zone.h) / 2) * TILE_SIZE,
    };
}

/** world 坐标是否落在 {x,y,w,h}（单位：格）的区域内。 */
function pointInZone(worldX, worldY, zone) {
    if (!zone) return false;
    const x = worldX / TILE_SIZE;
    const y = worldY / TILE_SIZE;
    return x >= zone.x && x <= zone.x + zone.w && y >= zone.y && y <= zone.y + zone.h;
}

function normalizeBaseZones(raw) {
    const parseZone = (zone) => {
        if (!Array.isArray(zone) || zone.length < 4) return null;
        const [x, y, w, h] = zone.map(Number);
        if (![x, y, w, h].every((value) => Number.isFinite(value))) return null;
        if (w <= 0 || h <= 0) return null;
        return { x, y, w, h };
    };
    const read = (entry) => {
        if (!entry) return null;
        const spawn = parseZone(entry.spawn);
        const plant = parseZone(entry.plant);
        return spawn && plant ? { spawn, plant } : null;
    };
    const a = read(raw && raw.A);
    const b = read(raw && raw.B);
    return a && b ? { A: a, B: b } : null;
}

function blockWalkable(tileX, tileY, size) {
    for (let ty = tileY; ty < tileY + size; ty += 1) {
        for (let tx = tileX; tx < tileX + size; tx += 1) {
            const terrain = terrainAt(tx, ty);
            if (terrain === "wall" || terrain === "water") return false;
        }
    }
    return true;
}

/**
 * bases.json 缺图时的兜底：在离四个角最近的 5×5 全可走方块上开出生室，
 * 安置区向地图中心收一档，保证地图没有配置时仍能正常开局。
 */
function computeBaseZonesFallback() {
    const size = BOMB_RULES.plantZoneTiles;
    const spotFor = (targetX, targetY) => {
        let best = null;
        for (let ty = 1; ty + size < mapHeight - 1; ty += 2) {
            for (let tx = 1; tx + size < mapWidth - 1; tx += 2) {
                if (!blockWalkable(tx, ty, size)) continue;
                const cx = tx + size / 2;
                const cy = ty + size / 2;
                const d = (cx - targetX) ** 2 + (cy - targetY) ** 2;
                if (!best || d < best.d) best = { d, tx, ty };
            }
        }
        return best ? [best.tx, best.ty, size, size] : [1, 1, size, size];
    };
    return {
        A: { spawn: spotFor(4, 4), plant: spotFor(mapWidth * 0.3, mapHeight * 0.3) },
        B: { spawn: spotFor(mapWidth - 4, mapHeight - 4), plant: spotFor(mapWidth * 0.7, mapHeight * 0.7) },
    };
}

async function loadBaseZones(mapName) {
    try {
        const response = await fetch("/maps/bases.json", { cache: "no-cache" });
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const all = await response.json();
        const zones = normalizeBaseZones(all && all[mapName]);
        if (zones) return zones;
        log(`bomb：${mapName} 没有出生 / 安置区配置，使用地图四角兜底。`);
    } catch (error) {
        log("bomb：读取 /maps/bases.json 失败：" + (error && error.message ? error.message : String(error)));
    }
    return computeBaseZonesFallback();
}

function teamSpawnZone(team) {
    return bombState.zones ? bombState.zones[bombTeamOf(team)].spawn : null;
}

function teamPlantZone(team) {
    return bombState.zones ? bombState.zones[bombTeamOf(team)].plant : null;
}

/** 敌方的出生室（本地玩家不可进入）。 */
function enemySpawnZone() {
    return bombState.zones ? bombState.zones[otherSide(bombTeamOf(selfState.team))].spawn : null;
}

function inOwnSpawn() {
    return pointInZone(selfState.x, selfState.y, teamSpawnZone(selfState.team));
}

function inEnemyPlantZone(x = selfState.x, y = selfState.y) {
    if (!bombState.zones) return false;
    return pointInZone(x, y, bombState.zones[otherSide(bombTeamOf(selfState.team))].plant);
}

function startBombMatch() {
    if (!bombMode || bombState.finished) return;
    // 倒计时结束和收到对端 game_start 可能各触发一次，第二次必须复用原状态，
    // 否则炸弹会被重置回台座、对局时钟重新计时。
    if (bombState.match) return;
    if (!bombState.zones) bombState.zones = computeBaseZonesFallback();
    const zones = bombState.zones;
    const spawnA = zoneCenter(zones.A.spawn);
    const spawnB = zoneCenter(zones.B.spawn);
    bombState.match = createBombMatch({
        clock: battleClock,
        pedestals: { A: { ...spawnA }, B: { ...spawnB } },
    });
    bombState.ready = true;
    bombState.busy = false;
    bombState.finished = false;
    bombState.plant.active = false;
    bombState.plant.progress = 0;
    bombState.defuse.active = false;
    bombState.defuse.progress = 0;
    // 复活点跟着出生室走，避免用旧地图的 spawn 列表复活到基地外。
    for (const [id, player] of players) {
        skillCombat.spawns.set(String(id), player.team === "B" ? { ...spawnB } : { ...spawnA });
    }
    skillCombat.spawns.set(String(myId), selfState.team === "B" ? { ...spawnB } : { ...spawnA });
    const own = teamSpawnZone(selfState.team);
    if (own) {
        const center = zoneCenter(own);
        engine?.teleport(center.x, center.y);
    }
    renderBombHud();
    log(`Bomb mode ready on ${battlefield}.`);
}

function localBomb() {
    return bombState.match ? bombState.match.bombs[bombTeamOf(selfState.team)] : null;
}

/** 掉落点落进水域/墙里时，挪到最近的合法格（以掉落者位置为中心向外找）。 */
function bombDropSpot(worldX, worldY) {
    const tileX = Math.floor(worldX / TILE_SIZE);
    const tileY = Math.floor(worldY / TILE_SIZE);
    const walkable = (tx, ty) => {
        const terrain = terrainAt(tx, ty);
        return terrain !== "wall" && terrain !== "water";
    };
    if (walkable(tileX, tileY)) return { x: worldX, y: worldY };
    for (let radius = 1; radius <= 12; radius += 1) {
        for (let dy = -radius; dy <= radius; dy += 1) {
            for (let dx = -radius; dx <= radius; dx += 1) {
                if (Math.abs(dx) !== radius && Math.abs(dy) !== radius) continue;
                if (!walkable(tileX + dx, tileY + dy)) continue;
                return { x: (tileX + dx + 0.5) * TILE_SIZE, y: (tileY + dy + 0.5) * TILE_SIZE };
            }
        }
    }
    return { x: worldX, y: worldY };
}

function bombEvent(action, data = {}) {
    battleSend({ type: BOMB_MODE_MESSAGE_TYPE, action, ...data });
}

function nearbomb(bomb, rangeTiles) {
    return distance(selfState, bomb) <= TILE_SIZE * rangeTiles;
}

/** 拆除要求“与炸弹之间没有实墙”，沿连线每 8px 采样一次墙体。 */
function wallBetween(from, to) {
    const dx = to.x - from.x;
    const dy = to.y - from.y;
    const steps = Math.max(1, Math.ceil(Math.hypot(dx, dy) / 8));
    for (let i = 1; i < steps; i += 1) {
        const x = from.x + (dx * i) / steps;
        const y = from.y + (dy * i) / steps;
        if (getMapCellByWorld(x, y) === "B") return true;
    }
    return false;
}

function cancelBombInteraction() {
    bombState.plant.active = false;
    bombState.plant.progress = 0;
    bombState.defuse.active = false;
    bombState.defuse.progress = 0;
}

/** 携带者阵亡 / 断线（页面卸载）时把炸弹掉在脚边。 */
function dropCarriedBomb() {
    const match = bombState.match;
    if (!match) return;
    const bomb = localBomb();
    if (!bomb || bomb.state !== "carried" || String(bomb.carrierId) !== String(myId)) return;
    const spot = bombDropSpot(selfState.x, selfState.y);
    if (!dropBomb(match, bomb.side, spot.x, spot.y)) return;
    cancelBombInteraction();
    bombEvent("drop", { side: bomb.side, x: spot.x, y: spot.y });
}

/** 开始一次拆除读条（同一人连续 10s，移动/松手清零）。 */
function beginDefuse(enemyBomb) {
    bombState.defuse.active = true;
    bombState.defuse.progress = 0;
    bombState.defuse.targetSide = enemyBomb.side;
    bombState.defuse.anchorX = selfState.x;
    bombState.defuse.anchorY = selfState.y;
    setStatus("Defusing");
}

/** 炸弹在 1.6 格内、中间没有实墙，才算能拆。 */
function canDefuse(enemyBomb) {
    return (
        enemyBomb &&
        enemyBomb.state === "planted" &&
        nearbomb(enemyBomb, BOMB_RULES.defuseRangeTiles) &&
        !wallBetween(selfState, enemyBomb)
    );
}

/** F 按下：按优先级处理 拆除 / 放下 / 拾取 / 开始安置。 */
function bombInteractPress() {
    if (!bombMode || !bombState.match || bombState.match.over || bombState.busy) return false;
    const match = bombState.match;
    const myTeam = bombTeamOf(selfState.team);
    const bomb = match.bombs[myTeam];

    // 0. 规则页：携带自家炸弹的玩家同样可以拆弹。敌方炸弹在拆除范围内时
    //    优先进入拆除读条；只有不在拆除范围内才落到“安置 / 放下”。
    const enemyBombCarried = match.bombs[otherSide(myTeam)];
    if (
        bomb.state === "carried" &&
        String(bomb.carrierId) === String(myId) &&
        !inEnemyPlantZone() &&
        canDefuse(enemyBombCarried)
    ) {
        if (!bombState.defuse.active) beginDefuse(enemyBombCarried);
        return true;
    }

    // 1. 自己携带：在敌方安置区里就起手安置，否则放下。
    if (bomb.state === "carried" && String(bomb.carrierId) === String(myId)) {
        if (bombState.plant.active) return true;
        if (inEnemyPlantZone()) {
            if (!canPlantNow(match, battleClock)) {
                setBombBanner("加时可以拆弹，但不能重新开始安置", "info");
                return true;
            }
            bombState.plant.active = true;
            bombState.plant.progress = 0;
            bombState.plant.startedAt = battleClock;
            return true;
        }
        const spot = bombDropSpot(selfState.x, selfState.y);
        if (!dropBomb(match, myTeam, spot.x, spot.y)) return true;
        cancelBombInteraction();
        bombEvent("drop", { side: myTeam, x: spot.x, y: spot.y });
        setStatus("Bomb dropped");
        return true;
    }

    // 2. 台座上的本方炸弹 / 地上的掉落炸弹：拾取。
    if ((bomb.state === "home" || bomb.state === "dropped") && nearbomb(bomb, 1.6)) {
        if (!pickUp(match, myTeam, String(myId), bomb.x, bomb.y)) return true;
        bombEvent("pickup", { side: myTeam, playerId: String(myId), x: bomb.x, y: bomb.y });
        setStatus("Bomb picked up");
        return true;
    }

    // 3. 敌方已安置的炸弹：1.6 格内、中间无实墙，开始连续拆除。
    const enemyBomb = match.bombs[otherSide(myTeam)];
    if (canDefuse(enemyBomb)) {
        beginDefuse(enemyBomb);
        return true;
    }
    return false;
}

function updateBombState(dt) {
    if (!bombMode || !bombState.match) return;
    const match = bombState.match;
    updateLocalBombActions(dt);
    const activePlant =
        bombState.plant.active && localBomb() && localBomb().state === "carried" && canPlantNow(match, battleClock);
    const events = tickBombMatch(match, battleClock, activePlant);
    if (match.over && !bombState.finished) {
        finishBombMatch({ winner: match.winner, reason: match.reason });
    } else {
        for (const event of events) {
            if (event.type === "exploded") {
                log(`Bomb exploded: side ${event.side}`);
            } else if (event.type === "returned") {
                setBombBanner(`${teamName(event.side)}的炸弹已回到炸弹台`, "info");
            }
        }
    }
    renderBombHud();
}

/** 读条推进：安置 5s、拆除 10s；移动 / 松手 / 阵亡会打断并清零。 */
function updateLocalBombActions(dt) {
    const match = bombState.match;
    const myTeam = bombTeamOf(selfState.team);
    const bomb = match.bombs[myTeam];

    if (bombState.plant.active) {
        const ok =
            bomb.state === "carried" &&
            String(bomb.carrierId) === String(myId) &&
            inEnemyPlantZone() &&
            canPlantNow(match, battleClock) &&
            !selfState.downed &&
            !selfState.dead &&
            !match.over;
        if (!ok) {
            cancelBombInteraction();
        } else {
            bombState.plant.progress += dt;
            if (bombState.plant.progress >= BOMB_RULES.plantSeconds) {
                const plantElapsed = battleClock - bombState.plant.startedAt;
                const planted = plantBomb(
                    match,
                    myTeam,
                    String(myId),
                    selfState.x,
                    selfState.y,
                    battleClock,
                    bombState.plant.startedAt,
                );
                bombState.plant.active = false;
                bombState.plant.progress = 0;
                if (planted) {
                    bombEvent("plant", {
                        side: myTeam,
                        playerId: String(myId),
                        x: selfState.x,
                        y: selfState.y,
                        fuseSeconds: BOMB_RULES.fuseSeconds,
                        // 接收端用自己的时钟重放，只传“读条持续了多久”。
                        elapsed: plantElapsed,
                    });
                    setBombBanner(`${teamName(myTeam)}炸弹已安置，${BOMB_RULES.fuseSeconds}s 后引爆`, "danger");
                    setStatus("Bomb planted");
                }
            }
        }
    }

    if (bombState.defuse.active) {
        const targetSide = bombState.defuse.targetSide;
        const target = targetSide ? match.bombs[targetSide] : null;
        const ok =
            target &&
            target.state === "planted" &&
            nearbomb(target, BOMB_RULES.defuseRangeTiles) &&
            !wallBetween(selfState, target) &&
            !selfState.downed &&
            !selfState.dead &&
            !match.over;
        if (!ok) {
            cancelBombInteraction();
        } else {
            const moved = Math.hypot(
                selfState.x - (bombState.defuse.anchorX || selfState.x),
                selfState.y - (bombState.defuse.anchorY || selfState.y),
            );
            if (moved > 2) {
                cancelBombInteraction();
            } else {
                bombState.defuse.progress += dt;
                if (bombState.defuse.progress >= BOMB_RULES.defuseSeconds) {
                    const defused = defuseBomb(match, targetSide, battleClock);
                    cancelBombInteraction();
                    if (defused) {
                        bombEvent("defuse", { side: targetSide, by: String(myId) });
                        setBombBanner(`已拆除${teamName(targetSide)}炸弹`, "safe");
                        setStatus("Bomb defused");
                    }
                }
            }
        }
    }
}

function handleBombEvent(msg) {
    const match = bombState.match;
    if (!match || !msg) return;
    // 结算也要同步：各端时钟不同，先到引爆时刻的客户端把结果广播出去，
    // 其余端直接收尾，避免同一局在不同屏幕上显示不同胜负。
    if (msg.action === "end") {
        finishBombMatch({ winner: msg.winner, reason: msg.reason }, false);
        return;
    }
    if (!msg.side || !match.bombs[msg.side]) return;
    const side = msg.side;
    const bomb = match.bombs[side];

    if (msg.action === "pickup") {
        if (!msg.playerId) return;
        pickUp(match, side, String(msg.playerId), Number(msg.x) || bomb.x, Number(msg.y) || bomb.y);
        return;
    }
    if (msg.action === "drop") {
        const spot = bombDropSpot(Number(msg.x) || bomb.x, Number(msg.y) || bomb.y);
        if (!dropBomb(match, side, spot.x, spot.y)) return;
        if (spot.x !== msg.x || spot.y !== msg.y) relocateBomb(match, side, spot.x, spot.y);
        return;
    }
    if (msg.action === "plant") {
        if (!msg.playerId) return;
        const elapsed = Math.max(0, Number(msg.elapsed) || 0);
        const startedAt = battleClock - Math.min(elapsed, BOMB_RULES.plantSeconds);
        if (plantBomb(match, side, String(msg.playerId), Number(msg.x) || 0, Number(msg.y) || 0, battleClock, startedAt)) {
            setBombBanner(`${teamName(side)}炸弹已安置`, "danger");
        }
        return;
    }
    if (msg.action === "defuse") {
        if (bomb.state !== "planted") return;
        if (defuseBomb(match, side, battleClock)) {
            setBombBanner(`已拆除${teamName(side)}炸弹`, "safe");
        }
    }
}

function finishBombMatch(event = {}, broadcast = true) {
    if (bombState.finished) return;
    const match = bombState.match;
    if (!match) return;
    bombState.finished = true;
    bombState.busy = false;
    bombState.plant.active = false;
    bombState.plant.progress = 0;
    bombState.defuse.active = false;
    bombState.defuse.progress = 0;
    started = false;
    const winner = event.winner || match.winner;
    const reason = event.reason === "explode" ? "炸弹爆炸" : event.reason === "time" ? "时间到" : "对局结束";
    const title = !winner || winner === "draw" ? "平局" : `${teamName(winner)}获胜`;
    setBombBanner(`${title} · ${reason}`, winner === "draw" ? "info" : "danger", 0);
    setStatus(`${title} · ${reason}`);
    log(`Bomb match over: ${title} (${reason})`);
    if (dom.modeBar) dom.modeBar.classList.add("is-over");
    if (broadcast) bombEvent("end", { winner: winner || null, reason: event.reason || match.reason });
}

function formatClock(seconds) {
    const safe = Math.max(0, Math.ceil(seconds));
    const m = Math.floor(safe / 60);
    const s = safe % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
}

function setBombBanner(text, tone = "info", timeout = 4200) {
    if (!dom.bombBanner) return;
    dom.bombBanner.textContent = text;
    dom.bombBanner.dataset.tone = tone;
    dom.bombBanner.hidden = false;
    if (bombState.bannerTimer) clearTimeout(bombState.bannerTimer);
    bombState.bannerTimer = null;
    if (timeout > 0) {
        bombState.bannerTimer = setTimeout(() => {
            if (dom.bombBanner) dom.bombBanner.hidden = true;
            bombState.bannerTimer = null;
        }, timeout);
    }
}

function updateBombPrompt(text, progress) {
    if (!dom.bombPrompt) return;
    if (!text) {
        dom.bombPrompt.hidden = true;
        if (dom.bombPromptFill) dom.bombPromptFill.style.width = "0%";
        return;
    }
    dom.bombPrompt.hidden = false;
    if (dom.bombPromptText && dom.bombPromptText.textContent !== text) {
        dom.bombPromptText.textContent = text;
    }
    if (dom.bombPromptFill) {
        const ratio = progress == null ? 0 : Math.max(0, Math.min(1, progress));
        dom.bombPromptFill.style.width = `${Math.round(ratio * 100)}%`;
    }
}

function renderBombHud() {
    if (!bombMode || !bombState.match) return;
    const match = bombState.match;
    const myTeam = bombTeamOf(selfState.team);
    if (dom.modeBar) dom.modeBar.hidden = false;

    if (dom.modeClock) {
        const text = match.over
            ? "对局结束"
            : `${match.overtime ? "加时 " : ""}${formatClock(matchRemaining(match, battleClock))}`;
        if (dom.modeClock.textContent !== text) dom.modeClock.textContent = text;
        dom.modeClock.classList.toggle("is-overtime", !!match.overtime && !match.over);
    }

    for (const side of ["A", "B"]) {
        const bomb = match.bombs[side];
        const chip = side === "A" ? dom.modeBombA : dom.modeBombB;
        if (!chip) continue;
        const show = bomb.state !== "home";
        chip.hidden = !show;
        if (!show) continue;
        const fuse = fuseRemaining(match, side, battleClock);
        const text = bomb.state === "planted" ? `炸弹 ${Math.ceil(fuse)}s` : bombStateLabel(bomb);
        if (chip.textContent !== text) chip.textContent = text;
        chip.dataset.side = side;
        chip.classList.toggle("is-critical", bomb.state === "planted" && fuse <= 15);
    }

    if (dom.modeObjective) {
        const theirBomb = match.bombs[otherSide(myTeam)];
        const ourBomb = match.bombs[myTeam];
        let text = "把炸弹运到敌方安置区并安置";
        if (theirBomb.state === "planted") {
            text = ourBomb.state === "planted" ? "拆除敌方炸弹 · 保护我方炸弹" : "拆除敌方炸弹";
        } else if (ourBomb.state === "planted") {
            text = "保护我方炸弹";
        }
        if (dom.modeObjective.textContent !== text) dom.modeObjective.textContent = text;
    }

    if (bombState.plant.active) {
        updateBombPrompt(
            `安置中 ${Math.min(BOMB_RULES.plantSeconds, bombState.plant.progress).toFixed(1)} / ${BOMB_RULES.plantSeconds}s`,
            bombState.plant.progress / BOMB_RULES.plantSeconds,
        );
    } else if (bombState.defuse.active) {
        updateBombPrompt(
            `拆除中 ${Math.min(BOMB_RULES.defuseSeconds, bombState.defuse.progress).toFixed(1)} / ${BOMB_RULES.defuseSeconds}s`,
            bombState.defuse.progress / BOMB_RULES.defuseSeconds,
        );
    } else {
        const myBomb = match.bombs[myTeam];
        const enemyBomb = match.bombs[otherSide(myTeam)];
        if (myBomb.state === "carried" && String(myBomb.carrierId) === String(myId)) {
            updateBombPrompt(inEnemyPlantZone() ? "按住 F 安置炸弹" : "按 F 放下炸弹");
        } else if ((myBomb.state === "home" || myBomb.state === "dropped") && nearbomb(myBomb, 1.6)) {
            updateBombPrompt("按 F 拾取炸弹");
        } else if (enemyBomb.state === "planted" && nearbomb(enemyBomb, BOMB_RULES.defuseRangeTiles)) {
            updateBombPrompt("按住 F 拆除炸弹");
        } else {
            updateBombPrompt("");
        }
    }
}

/** 渲染层覆盖数据：已安置炸弹（带引信）与可见携带者。 */
function buildBombOverlay() {
    if (!bombMode || !bombState.match) return null;
    const match = bombState.match;
    const myTeam = bombTeamOf(selfState.team);
    const carriers = [];
    const planted = [];
    for (const side of ["A", "B"]) {
        const bomb = match.bombs[side];
        if (bomb.state === "planted") {
            planted.push({
                side,
                x: bomb.x,
                y: bomb.y,
                fuseLeft: fuseRemaining(match, side, battleClock),
            });
        }
        if (bomb.state === "carried" && bomb.carrierId) {
            const id = String(bomb.carrierId);
            const carrier = id === String(myId) ? selfState : players.get(id);
            if (!carrier) continue;
            // 队友始终可见；敌人只有当事人未被草丛隐藏时才显示携弹标记。
            if (side !== myTeam && hiddenPlayerIds.has(id)) continue;
            carriers.push({ id, x: Number(carrier.x) || 0, y: Number(carrier.y) || 0 });
        }
    }
    return { carriers, planted };
}

function respawnSeconds() {
    return bombMode ? BOMB_RULES.respawnSeconds : COMBAT_RESPAWN_SECONDS;
}

function markSlotCooling(slot, seconds) {
    if (!dom.inventory || !(seconds > 0)) return;
    const button = dom.inventory.querySelector(`.inventory-slot[data-slot="${slot}"]`);
    if (!button) return;
    button.classList.add("is-cooling");
    button.dataset.cooldown = `${Math.ceil(seconds)}s`;
    clearTimeout(cooldownTimers.get(slot));
    cooldownTimers.set(slot, setTimeout(() => {
        button.classList.remove("is-cooling");
        delete button.dataset.cooldown;
        cooldownTimers.delete(slot);
    }, seconds * 1000));
}

function getMapCell(tileX, tileY) {
    if (tileX < 0 || tileX >= mapWidth || tileY < 0 || tileY >= mapHeight) {
        return DEFAULT_TILE;
    }
    const row = mapRows[tileY] || "";
    return row[tileX] || DEFAULT_TILE;
}

function circleIntersectsTile(cx, cy, tileX, tileY) {
    const left = tileX * TILE_SIZE;
    const top = tileY * TILE_SIZE;
    const right = left + TILE_SIZE;
    const bottom = top + TILE_SIZE;

    const nearestX = clamp(cx, left, right);
    const nearestY = clamp(cy, top, bottom);
    const dx = cx - nearestX;
    const dy = cy - nearestY;

    return dx * dx + dy * dy <= PLAYER_HITBOX_RADIUS_SQUARED;
}

function setStatus(text) {
    dom.connectionState.textContent = text;
}

function log(text) {
    const message = `[${new Date().toLocaleTimeString()}] ${text}`;
    // Battle logs live in the ` shell panel (default tab) instead of a strip
    // at the bottom of the battle screen.
    const shell = window.shell;
    if (shell && typeof shell.write === "function") {
        shell.write("info", "default", [message]);
        return;
    }
    console.info("[battle]", message);
}

function clamp(value, min, max) {
    return Math.min(max, Math.max(min, value));
}

/**
 * A Set with a fixed capacity and FIFO eviction. The netcode dedupes packet
 * ids; at 50Hz an unbounded Set grows without limit for the whole match.
 */
function createBoundedSet(limit) {
    const values = new Set();
    const order = [];
    return {
        has: (value) => values.has(value),
        add(value) {
            if (values.has(value)) return;
            values.add(value);
            order.push(value);
            if (order.length > limit) values.delete(order.shift());
        },
        delete(value) {
            if (!values.delete(value)) return false;
            return true;
        },
        get size() {
            return values.size;
        },
    };
}

function hashCode(str) {
    let hash = 0;
    for (let i = 0; i < str.length; i++) {
        hash = (hash << 5) - hash + str.charCodeAt(i);
        hash |= 0;
    }
    return Math.abs(hash);
}

function sanitizeMapName(mapName) {
    if (typeof mapName !== "string") return DEFAULT_MAP;
    const trimmed = mapName.trim();
    if (!/^[A-Za-z0-9._-]+\.map$/.test(trimmed)) return DEFAULT_MAP;
    return trimmed;
}

// Expose the top-level bindings so the other classic-era modules, which
// read each other by bare name, keep resolving through the global object.
Object.assign(window, { BASIC_MOVE_SPEED, BATTLE_PROTOCOL, battleClock, castSkill, skillCombat, damageSelf, initCombatState, handleSkillCast, respawnSelf, reviveTeammate, BLOCK_TILE, DEFAULT_MAP, DEFAULT_TILE, DIAGONAL_SPEED_MULTIPLIER, GAMEPAD_DEADZONE, PLAYER_HITBOX_RADIUS, PLAYER_HITBOX_RADIUS_SQUARED, SEND_INTERVAL_MS, SelfUpdaateMessageCount, Speed_multifier, TILE_IMAGES, WATER_SPEED_MULTIPLIER, applyCredit, applyGameState, applyGamepadDeadzone, applyInitialPlayers, applyMovementResult, hideChampionPick, showChampionPick, startChampionBattle, battlePeerIds, battlePlayers, beginChampionPick, battleSend, beginAutomaticStart, bindEvents, bindGamepadEvents, bindInventoryEvents, buildGameState, buildMovementRoutes, cacheDom, circleIntersectsTile, championByPlayer, championPickState, bombState, clamp, countdownActive, countdownStartedAt, countdownTimer, debugState, decodePositionFrame, distance, dom, encodePositionFrame, finalizeMovementVote, findShortestRoute, finishNetHandoff, formatLatency, frameStats, gameLoop, gamepadButtonAxis, gamepadState, getGamepadButtonSlot, getGamepadInventorySlot, getInputDirection, getMapCell, getMapCellByWorld, handleInventoryKey, handleMessage, handlePositionFrame, hashCode, hudState, initResourceHud, indexPlayersByPeer, inventoryState, hiddenPlayerIds, isBlockedByTile, isTile, keys, lastFrameTime, lastSendTime, listGamepads, log, mapRows, movementResults, movementVoteThreshold, movementVotes, myId, netHandoffComplete, netStats, peerToPlayer, playerCredits, playerLatency, players, pollGamepad, readBattleSession, readPlayerPos, readStickAxes, receiveMovementVote, reconnectTimers, recordMovementVote, refreshGamepadPicker, relayBattleEnvelope, renderChampionPick, renderDebugRoutes, renderSkillSlots, routeLength, rtcExpectedPeerIds, rtcReady, sanitizeMapName, schedulePeerReconnect, seenBattleMessages, selectInventorySlot, sendBattleEnvelope, sendPositionFrame, sessionId, setStatus, showInventory, smoothRoute, started, terrainAt, tileKey, uniquePeerIds, updateVisibility, updateDebugOverlay, updateSelfMovement, updateSinglePlayer, validateRemoteMovement, validatedMoveMessages, webrtcReadyPeers, worldToTile });
Object.defineProperty(window, "TILE_SIZE", { get: () => TILE_SIZE, set: (value) => { TILE_SIZE = value; }, configurable: true });
Object.defineProperty(window, "mapWidth", { get: () => mapWidth, set: (value) => { mapWidth = value; }, configurable: true });
Object.defineProperty(window, "mapHeight", { get: () => mapHeight, set: (value) => { mapHeight = value; }, configurable: true });
Object.defineProperty(window, "selfState", { get: () => selfState, set: (value) => { selfState = value; }, configurable: true });
// Set from the URL in init(); a plain snapshot would keep reporting air.map.
Object.defineProperty(window, "battlefield", { get: () => battlefield, set: (value) => { battlefield = value; }, configurable: true });
// Reassigned in init(); a snapshot on `window` would keep reporting zeros.
Object.defineProperty(window, "battleRenderStats", { get: () => battleRenderStats, configurable: true });
