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
    championSkillIconUrl,
    loadChampionCatalog,
} from "../battle/champions.js";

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
}

/** The local player is drawn by PixiJS now; the DOM label is optional. */
function setSelfName(name) {
    if (dom.selfName) dom.selfName.textContent = name;
}

function bindEvents() {
    bindInventoryEvents();
    bindGamepadEvents();

    window.addEventListener("keydown", (e) => {
        if (handleInventoryKey(e)) return;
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
        const record = {
            id: String(p.id || p.userId || ""),
            name: String(p.name || p.playerName || p.id || "PLAYER"),
            team: p.team || "A",
            x: pos.x,
            y: pos.y,
            hp: p.hp,
            maxHp: p.max_hp,
            isDead: !!(p.is_dead || p.isDead),
            champion: p.champion || championByPlayer.get(String(p.id || p.userId || "")) || null,
        };

        if (!record.id) return;
        next.set(record.id, record);

        if (record.champion) setPlayerChampion(record.id, record.champion);
        if (record.id === String(myId)) {
            // The server can echo slightly stale self positions; throttle correction so local movement stays responsive.
            if (SelfUpdaateMessageCount % 10 === 0) {
                selfState = { ...selfState, ...record };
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
    engine?.render(dt, selfState);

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
    const dir = getInputDirection();
    const moving = dir.dx !== 0 || dir.dy !== 0;
    const directionChanged =
        dir.dx !== lastSentDirection.dx || dir.dy !== lastSentDirection.dy;

    // Rapier's character controller owns collision: it slides along walls and
    // runs at a fixed 60Hz regardless of the render frame rate. selfState is
    // just the mirror the netcode reads.
    const position = engine.stepPlayer(
        dt,
        dir.dx,
        dir.dy,
        BASIC_MOVE_SPEED * Speed_multifier,
    );
    selfState.x = position.x;
    selfState.y = position.y;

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
Object.assign(window, { BASIC_MOVE_SPEED, BATTLE_PROTOCOL, BLOCK_TILE, DEFAULT_MAP, DEFAULT_TILE, DIAGONAL_SPEED_MULTIPLIER, GAMEPAD_DEADZONE, PLAYER_HITBOX_RADIUS, PLAYER_HITBOX_RADIUS_SQUARED, SEND_INTERVAL_MS, SelfUpdaateMessageCount, Speed_multifier, TILE_IMAGES, WATER_SPEED_MULTIPLIER, applyCredit, applyGameState, applyGamepadDeadzone, applyInitialPlayers, applyMovementResult, hideChampionPick, showChampionPick, startChampionBattle, battlePeerIds, battlePlayers, beginChampionPick, battleSend, beginAutomaticStart, bindEvents, bindGamepadEvents, bindInventoryEvents, buildGameState, buildMovementRoutes, cacheDom, circleIntersectsTile, championByPlayer, championPickState, clamp, countdownActive, countdownStartedAt, countdownTimer, debugState, decodePositionFrame, distance, dom, encodePositionFrame, finalizeMovementVote, findShortestRoute, finishNetHandoff, formatLatency, frameStats, gameLoop, gamepadButtonAxis, gamepadState, getGamepadButtonSlot, getGamepadInventorySlot, getInputDirection, getMapCell, getMapCellByWorld, handleInventoryKey, handleMessage, handlePositionFrame, hashCode, indexPlayersByPeer, inventoryState, isBlockedByTile, isTile, keys, lastFrameTime, lastSendTime, listGamepads, log, mapRows, movementResults, movementVoteThreshold, movementVotes, myId, netHandoffComplete, netStats, peerToPlayer, playerCredits, playerLatency, players, pollGamepad, readBattleSession, readPlayerPos, readStickAxes, receiveMovementVote, reconnectTimers, recordMovementVote, refreshGamepadPicker, relayBattleEnvelope, renderChampionPick, renderDebugRoutes, renderSkillSlots, routeLength, rtcExpectedPeerIds, rtcReady, sanitizeMapName, schedulePeerReconnect, seenBattleMessages, selectInventorySlot, sendBattleEnvelope, sendPositionFrame, sessionId, setStatus, showInventory, smoothRoute, started, tileKey, uniquePeerIds, updateDebugOverlay, updateSelfMovement, updateSinglePlayer, validateRemoteMovement, validatedMoveMessages, webrtcReadyPeers, worldToTile });
Object.defineProperty(window, "TILE_SIZE", { get: () => TILE_SIZE, set: (value) => { TILE_SIZE = value; }, configurable: true });
Object.defineProperty(window, "mapWidth", { get: () => mapWidth, set: (value) => { mapWidth = value; }, configurable: true });
Object.defineProperty(window, "mapHeight", { get: () => mapHeight, set: (value) => { mapHeight = value; }, configurable: true });
Object.defineProperty(window, "selfState", { get: () => selfState, set: (value) => { selfState = value; }, configurable: true });
// Set from the URL in init(); a plain snapshot would keep reporting air.map.
Object.defineProperty(window, "battlefield", { get: () => battlefield, set: (value) => { battlefield = value; }, configurable: true });
// Reassigned in init(); a snapshot on `window` would keep reporting zeros.
Object.defineProperty(window, "battleRenderStats", { get: () => battleRenderStats, configurable: true });
