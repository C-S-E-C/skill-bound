/* ============================================
   Battle Page Script (2D camera style)
   Layer 1: self (always screen center)
   Layer 2: map + other players
   ============================================ */

import { createBattleEngine } from "../battle/engine.js";

let TILE_SIZE = 32;
const DEFAULT_MAP = "air.map";
const DEFAULT_TILE = "A";
const BASIC_MOVE_SPEED = 200; // world units/sec
let Speed_multifier = 1;
let SEND_INTERVAL_MS = 32;
const DIAGONAL_SPEED_MULTIPLIER = 1 / Math.sqrt(2);
const WATER_SPEED_MULTIPLIER = 0.6;
const PLAYER_HITBOX_RADIUS = 14;
const PLAYER_HITBOX_RADIUS_SQUARED =
    PLAYER_HITBOX_RADIUS * PLAYER_HITBOX_RADIUS;
const BLOCK_TILE = "B";
const BATTLE_PROTOCOL = "skillbound.battle.v1";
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
const validatedMoveMessages = new Set();
const movementVotes = new Map();
const movementResults = new Set();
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
    inventoryPageButton: null,
    gamepadPicker: null,
};

const inventoryState = {
    page: 0,
    hideTimer: null,
    slotKeys: new Map([
        ["i", 1], ["o", 2], ["p", 3], ["l", 4],
        [",", 5], ["m", 6], ["n", 7], ["j", 8],
    ]),
};

const gamepadState = {
    leftX: 0,
    leftY: 0,
    rightSlot: null,
    pageButtonPressed: false,
    selectedIndex: null,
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
    dom.inventoryPageButton = document.getElementById("inventory-page-button");
    dom.gamepadPicker = document.getElementById("gamepad-picker");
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
        log("Controller selected.");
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
    if (!gamepads.length) {
        dom.gamepadPicker.add(new Option("No controller detected", ""));
        gamepadState.selectedIndex = null;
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
        : gamepads[0].index;
    gamepadState.selectedIndex = selected;
    dom.gamepadPicker.value = String(selected);
}

function bindInventoryEvents() {
    if (!dom.inventory) return;

    dom.inventoryPageButton?.addEventListener("click", () => cycleInventoryPage());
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
    if (key === "k") {
        event.preventDefault();
        cycleInventoryPage();
        return true;
    }
    const slot = inventoryState.slotKeys.get(key);
    if (!slot) return false;
    event.preventDefault();
    selectInventorySlot(slot);
    return true;
}

function cycleInventoryPage() {
    inventoryState.page = inventoryState.page === 0 ? 1 : 0;
    dom.inventory?.querySelectorAll(".inventory-page").forEach((page) => {
        page.classList.toggle("is-active", Number(page.dataset.page) === inventoryState.page);
    });
    const pageNumber = dom.inventoryPageButton?.querySelector(".inventory-page-number");
    if (pageNumber) pageNumber.textContent = String(inventoryState.page + 1);
    showInventory();
}

function selectInventorySlot(slotNumber, source = "Keyboard") {
    // Empty slots intentionally do nothing until item definitions are added.
    if (slotNumber < 1 || slotNumber > 8) return;
    dom.inventory?.querySelectorAll(".inventory-slot").forEach((slot) => {
        slot.classList.toggle(
            "is-gamepad-selected",
            Number(slot.dataset.slot) === slotNumber &&
            Number(slot.closest(".inventory-page")?.dataset.page) === inventoryState.page,
        );
    });
    showInventory();
}

function showInventory() {
    if (!dom.inventory) return;
    dom.inventory.classList.add("is-visible");
    dom.inventory.setAttribute("aria-hidden", "false");
    clearTimeout(inventoryState.hideTimer);
    inventoryState.hideTimer = setTimeout(() => {
        dom.inventory.classList.remove("is-visible");
        dom.inventory.setAttribute("aria-hidden", "true");
    }, 1800);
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
        setStatus("Ready. Starting...");
        applyInitialPlayers();
        beginAutomaticStart();
        return;
    }

    for (const peerId of outgoingPeerIds) {
        await rtc.connect(peerId, {
            autoDisconnectNet: false,
            sessionId: `${sessionId}:${Math.min(localPeerId, peerId)}:${Math.max(localPeerId, peerId)}`,
        });
    }
    const openPeerIds = rtc.status().openPeerIds.map(Number);
    openPeerIds.forEach((peerId) => {
        battleSend({ type: "webrtc_ready", peerId: localPeerId }, peerId);
        battleSend({ type: "match_joined", state: buildGameState() }, peerId);
    });
    setStatus(`WebRTC mesh ${outgoingPeerIds.length} outgoing / ${rtcExpectedPeerIds.length} peers`);
    finishNetHandoff();
    applyInitialPlayers();
}

function beginAutomaticStart() {
    if (started || countdownActive) return;
    countdownActive = true;
    countdownStartedAt = performance.now();
    let step = 3;
    setStatus("All players connected. Starting in 3...");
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
    beginAutomaticStart();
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
}

function applyInitialPlayers() {
    if (!battlePlayers.length) return;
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

const seenBattleMessages = new Set();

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

function relayBattleEnvelope(envelope, fromPeerId) {
    if (!envelope.messageId || seenBattleMessages.has(envelope.messageId)) return;
    seenBattleMessages.add(envelope.messageId);
    rtc.status().openPeerIds.forEach((peerId) => {
        if (peerId !== fromPeerId) sendBattleEnvelope(envelope, peerId);
    });
}

function buildGameState() {
    const statePlayers = {};
    players.forEach((player, id) => {
        statePlayers[id] = player;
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
            log("WebRTC confirmed by " + peerId + ".");
            finishNetHandoff();
        }
        return;
    }

    if (msg.type === "game_start") {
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
        };

        if (!record.id) return;
        next.set(record.id, record);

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

function validateRemoteMovement(id, previous, next, messageId) {
    if (!messageId || validatedMoveMessages.has(messageId)) return;
    validatedMoveMessages.add(messageId);
    const route = buildMovementRoutes(previous, next);
    recordDebugRoute(id, route);
    const directDistance = distance(previous, next);
    const shortestDistance = route.shortest.length > 1
        ? routeLength(route.shortest)
        : directDistance;
    const allowedDistance = BASIC_MOVE_SPEED * Speed_multifier * (SEND_INTERVAL_MS / 1000) * 1.5;
    const valid = directDistance <= allowedDistance &&
        (shortestDistance <= allowedDistance + TILE_SIZE * 1.5 || directDistance <= TILE_SIZE);
    updateDebugOverlay();
    renderDebugRoutes();
    if (valid) return;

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
    const dir = getInputDirection();
    const moving = dir.dx !== 0 || dir.dy !== 0;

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

    if (!moving) return;
    if (now - lastSendTime >= SEND_INTERVAL_MS) {
        lastSendTime = now;
        const update = {
            type: "player_update",
            action: "move",
            player: {
                ...selfState,
                x: Math.round(selfState.x),
                y: Math.round(selfState.y),
            },
            direction: { x: dir.dx, y: dir.dy },
            x: Math.round(selfState.x),
            y: Math.round(selfState.y),
        };
        battleSend(update);
        updateDebugOverlay();
        renderDebugRoutes();
    }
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
    if (gamepadState.selectedIndex == null && available.length) {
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

    const pageButtonPressed = isGamepadPageButtonPressed(gamepad);
    if (pageButtonPressed && !gamepadState.pageButtonPressed) {
        cycleInventoryPage();
    }
    gamepadState.pageButtonPressed = pageButtonPressed;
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

function isGamepadPageButtonPressed(gamepad) {
    // Standard gamepad R3 is button 11. Also accept common RC auxiliary buttons.
    return [11, 10, 6, 7].some((button) => gamepad.buttons?.[button]?.pressed);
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

function findShortestRoute(start, end) {
    const startTile = worldToTile(start);
    const endTile = worldToTile(end);
    const queue = [startTile];
    const cameFrom = new Map([[tileKey(startTile), null]]);
    const directions = [[1, 0], [-1, 0], [0, 1], [0, -1]];
    while (queue.length) {
        const current = queue.shift();
        if (current.x === endTile.x && current.y === endTile.y) break;
        directions.forEach(([dx, dy]) => {
            const candidate = { x: current.x + dx, y: current.y + dy };
            const key = tileKey(candidate);
            if (
                candidate.x < 0 ||
                candidate.y < 0 ||
                candidate.x >= mapWidth ||
                candidate.y >= mapHeight ||
                cameFrom.has(key) ||
                isBlockedByTile(
                    candidate.x * TILE_SIZE + TILE_SIZE / 2,
                    candidate.y * TILE_SIZE + TILE_SIZE / 2,
                )
            ) return;
            cameFrom.set(key, current);
            queue.push(candidate);
        });
    }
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
        `Self: (${Math.round(selfState.x)}, ${Math.round(selfState.y)})`,
        ...entries,
    ].join("\n");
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
Object.assign(window, { BASIC_MOVE_SPEED, BATTLE_PROTOCOL, BLOCK_TILE, DEFAULT_MAP, DEFAULT_TILE, DIAGONAL_SPEED_MULTIPLIER, GAMEPAD_DEADZONE, PLAYER_HITBOX_RADIUS, PLAYER_HITBOX_RADIUS_SQUARED, SEND_INTERVAL_MS, SelfUpdaateMessageCount, Speed_multifier, TILE_IMAGES, WATER_SPEED_MULTIPLIER, applyCredit, applyGameState, applyGamepadDeadzone, applyInitialPlayers, applyMovementResult, battlePeerIds, battlePlayers, battleSend, beginAutomaticStart, bindEvents, bindGamepadEvents, bindInventoryEvents, buildGameState, buildMovementRoutes, cacheDom, circleIntersectsTile, clamp, countdownActive, countdownStartedAt, countdownTimer, cycleInventoryPage, debugState, distance, dom, netHandoffComplete, finalizeMovementVote, findShortestRoute, finishNetHandoff, frameStats, gameLoop, gamepadButtonAxis, gamepadState, getGamepadButtonSlot, getGamepadInventorySlot, getInputDirection, getMapCell, getMapCellByWorld, handleInventoryKey, handleMessage, hashCode, inventoryState, isBlockedByTile, isGamepadPageButtonPressed, isTile, keys, lastFrameTime, lastSendTime, listGamepads, log, mapRows, movementResults, movementVoteThreshold, movementVotes, myId, playerCredits, players, pollGamepad, readBattleSession, readPlayerPos, readStickAxes, receiveMovementVote, reconnectTimers, recordMovementVote, refreshGamepadPicker, relayBattleEnvelope, renderDebugRoutes, routeLength, rtcExpectedPeerIds, rtcReady, sanitizeMapName, schedulePeerReconnect, seenBattleMessages, selectInventorySlot, sendBattleEnvelope, sessionId, setStatus, showInventory, smoothRoute, started, tileKey, uniquePeerIds, updateDebugOverlay, updateSelfMovement, updateSinglePlayer, validateRemoteMovement, validatedMoveMessages, webrtcReadyPeers, worldToTile });
Object.defineProperty(window, "TILE_SIZE", { get: () => TILE_SIZE, set: (value) => { TILE_SIZE = value; }, configurable: true });
Object.defineProperty(window, "mapWidth", { get: () => mapWidth, set: (value) => { mapWidth = value; }, configurable: true });
Object.defineProperty(window, "mapHeight", { get: () => mapHeight, set: (value) => { mapHeight = value; }, configurable: true });
Object.defineProperty(window, "selfState", { get: () => selfState, set: (value) => { selfState = value; }, configurable: true });
// Set from the URL in init(); a plain snapshot would keep reporting air.map.
Object.defineProperty(window, "battlefield", { get: () => battlefield, set: (value) => { battlefield = value; }, configurable: true });
// Reassigned in init(); a snapshot on `window` would keep reporting zeros.
Object.defineProperty(window, "battleRenderStats", { get: () => battleRenderStats, configurable: true });
