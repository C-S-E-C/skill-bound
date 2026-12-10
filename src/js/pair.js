/* ============================================
   Pair/Battle Page Script
   ============================================ */

const audio = window.audioHandler;
if (localStorage.getItem("musicEnabled") !== "false") {
    audio?.play();
}

const PAIR_PROTOCOL = "skillbound.pairing.v2";
const PUBLIC_VERIFY_CODE = 0;
const PEER_SYNC_INTERVAL_MS = 2500;
const PUBLIC_SCAN_RADIUS = 256;
const PACKET_TYPES = {
    RequestPair: 0,
    RefusePair: 1,
    AcceptPair: 2,
    RedirectPair: 3,
    UpdatePair: 4,
    StartBattle: 5,
    SyncPair: 6,
    TeamChange: 7,
};

fetch("/maps/index.json")
    .then((response) => response.json())
    .then((maps) => {
        const mapSelect = document.getElementById("map-choice");
        maps.forEach((map) => {
            const option = document.createElement("option");
            option.value = map;
            option.textContent = map.toUpperCase().replace(".MAP", "");
            mapSelect.appendChild(option);
        });
    })
    .catch((error) => console.error("Failed to load maps:", error));

/** The display name other players see. */
function displayName() {
    return (
        localStorage.getItem("username") ||
        localStorage.getItem("userid") ||
        sessionStorage.getItem("username") ||
        "Player"
    );
}

/** Everything the room/battle flow leaves behind in sessionStorage. */
const ROOM_STORAGE_KEYS = [
    "cfToken",
    "matchId",
    "sessionId",
    "groupId",
    "battlefield",
    "battlePeers",
    "battlePlayers",
    "inviteCode",
];

/** A previous match we could jump back into (written when START navigates). */
function previousMatchInfo() {
    const matchId =
        sessionStorage.getItem("matchId") ||
        sessionStorage.getItem("sessionId") ||
        sessionStorage.getItem("groupId");
    if (!matchId) return null;
    return {
        matchId,
        battlefield: sessionStorage.getItem("battlefield") || "air.map",
    };
}

/**
 * Start from a clean slate. The remembered `cfToken`/room makes /findperson
 * resume the previous room (`ensureRoom()` returns early on it), which made
 * "NEW ROOM" and "JOIN" land in the old match.
 */
async function resetRoomSession() {
    if (typeof net !== "undefined" && (net.status().connected || net.status().room)) {
        await net.leave().catch(() => {});
    }
    ROOM_STORAGE_KEYS.forEach((key) => sessionStorage.removeItem(key));
    document.getElementById("return-match")?.setAttribute("hidden", "");
    pairingHandler.players = [];
    pairingHandler.peerList = [];
    pairingHandler.startVotes = [];
    pairingHandler.hostPeerId = null;
    pairingHandler.isRoomHost = false;
    pairingHandler.pairingActive = false;
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function uniqueNumbers(values) {
    return Array.from(new Set(values.map(Number))).filter(
        (value) =>
            Number.isInteger(value) &&
            value > 0 &&
            value <= 0xffffffff,
    );
}

function parsePairPayload(packet) {
    if (
        packet.encrypted ||
        (packet.type !== net.PacketType.RPC_REQUEST &&
            packet.type !== net.PacketType.RPC_RESPONSE)
    ) {
        return null;
    }

    try {
        const message = JSON.parse(new TextDecoder().decode(packet.payload));
        if (message && message.protocol === PAIR_PROTOCOL) return message;
    } catch (_) {
        return null;
    }
    return null;
}

/**
 * Wire format of the current transport (`net.send`): the packet type is the
 * first byte and the JSON body is everything after it. The old EasyTier API
 * took `(type, payload, peerId)` as separate arguments; `net.send` takes
 * `(bytes, peerId)`, so callers must encode here.
 */
function encodePairPacket(type, message) {
    const payload = new TextEncoder().encode(JSON.stringify(message));
    const packet = new Uint8Array(payload.length + 1);
    packet[0] = type;
    packet.set(payload, 1);
    return packet;
}

function makeRoomId() {
    if (typeof generateRandomBase32Secret === "function") {
        return generateRandomBase32Secret(12).replace(/=+$/g, "");
    }
    return Math.random().toString(36).slice(2, 14).toUpperCase();
}

function formatRoomCode(peerId, verifyCode) {
    return `0x${Number(peerId).toString(16).padStart(8, "0")}${Number(verifyCode).toString(16).padStart(2, "0")}`.toUpperCase();
}

function normalizePlayer(player) {
    return {
        name: String(player?.name || "Player").slice(0, 24),
        id: String(player?.id || player?.name || "Player").slice(0, 64),
        peerId: Number(player?.peerId || 0),
        team: player?.team === "B" ? "B" : "A",
    };
}

function mergePlayers(left, right) {
    const merged = new Map();
    [...left, ...right].forEach((player) => {
        const normalized = normalizePlayer(player);
        if (normalized.peerId) merged.set(normalized.peerId, normalized);
    });
    return Array.from(merged.values());
}

function mergeNewPlayers(existingPlayers, incomingPlayers) {
    const merged = new Map();
    existingPlayers.forEach((player) => {
        const normalized = normalizePlayer(player);
        if (normalized.peerId) merged.set(normalized.peerId, normalized);
    });
    incomingPlayers.forEach((player) => {
        const normalized = normalizePlayer(player);
        if (normalized.peerId && !merged.has(normalized.peerId)) {
            merged.set(normalized.peerId, normalized);
        }
    });
    return Array.from(merged.values());
}

function assignRandomTeams(players, teamSize) {
    const shuffled = [...players].sort(() => Math.random() - 0.5);
    const assignments = new Map();
    shuffled.forEach((player, index) => {
        assignments.set(player.peerId, index < teamSize ? "A" : "B");
    });
    return players.map((player) => ({
        ...player,
        team: assignments.get(player.peerId) || "A",
    }));
}

function fillTeams(players, teamSize) {
    let teamACount = 0;
    let teamBCount = 0;
    return players.map((player) => {
        const preferredTeam = player.team === "B" ? "B" : "A";
        const next = { ...player };
        if (preferredTeam === "A" && teamACount < teamSize) {
            teamACount++;
            next.team = "A";
            return next;
        }
        if (preferredTeam === "B" && teamBCount < teamSize) {
            teamBCount++;
            next.team = "B";
            return next;
        }
        if (teamACount <= teamBCount && teamACount < teamSize) {
            teamACount++;
            next.team = "A";
        } else {
            teamBCount++;
            next.team = "B";
        }
        return next;
    });
}

class PairingHandlerClass {
    constructor() {
        this.Stats = {
            ETloading: 0,
            PrivateRoom: 1,
            OpenToPublic: 2,
            InRoom: 3,
        };
        this.CurStat = this.Stats.ETloading;
        this.RoomID = "";
        this.etconnected = false;
        this.players = [];
        this.peerList = [];
        this.startVotes = [];
        this.mode = 1;
        this.teamMode = "random";
        this.battlefield = "air.map";
        this.leaderPeerId = null;
        // The room's *creator* owns the map/team setup, independent of who leads
        // the START vote. Both are synced over the pairing packets.
        this.isRoomHost = false;
        this.hostPeerId = null;
        this.isPrivate = false;
        this.pairingActive = false;
        this.verifyCode = PUBLIC_VERIFY_CODE;
        this.packetUnsubscribe = null;
        this.peerSyncTimer = null;
        this.publicScanBusy = false;
        this.connectingPromise = null;
        this.pairingPromise = null;
    }

    async connectET() {
        while (typeof net === "undefined") await sleep(50);

        const finishConnection = () => {
            this.etconnected = true;
            if (!this.packetUnsubscribe) {
                this.packetUnsubscribe = net.on("packet", (packet) =>
                    this.handlePacket(packet),
                );
                net.on("peer-observed", () => this.syncObservedPeers());
                net.on("peer-join", () => this.renderPlayers());
                if (window.rtc) {
                    rtc.on("open", () => this.renderPlayers());
                    rtc.on("close", () => this.renderPlayers());
                }
                net.on("peer-leave", () => this.renderPlayers());
            }
        };

        if (net.status().connected) {
            finishConnection();
            return;
        }

        if (!this.connectingPromise) {
            this.connectingPromise = (async () => {
                try {
                    // The Worker owns the address; nothing here to configure.
                    // It resolves once the socket said hello, so there is no
                    // follow-up poll: waiting 9s for a session that was never
                    // requested made "NEW ROOM" look frozen.
                    await net.connect();
                } catch (error) {
                    if (!net.status().connected) throw error;
                }
            })().finally(() => {
                this.connectingPromise = null;
            });
        }

        await this.connectingPromise;
        // No session yet is a valid state: the player has not pressed "create"
        // or "join" on this page load.
        if (net.status().connected) finishConnection();
    }

    async getPairEls() {
        return {
            screen1: {
                self: document.getElementById("screen1"),
                mode: parseInt(document.getElementById("mode-choice").value, 10),
                teamMode: document.getElementById("team-mode-choice").value,
                battlefield: document.getElementById("map-choice").value,
            },
            screen2: {
                self: document.getElementById("screen2"),
                PlayerList: document.getElementById("connected-players"),
                statusText: document.getElementById("status-text-screen2"),
            },
            screen3: {
                self: document.getElementById("screen3"),
                ourTeam: document.getElementById("our-team"),
                opponentTeam: document.getElementById("opponent-team"),
                statusText: document.getElementById("status-text-screen3"),
                startBattle: document.getElementById("start-battle"),
                createRoom: document.getElementById("create-room"),
            },
        };
    }

    localPeerId() {
        return net.status().localPeerId;
    }

    selfPlayer() {
        const userId = localStorage.getItem("userid") || "Player";
        return normalizePlayer({
            name: userId,
            id: userId,
            peerId: this.localPeerId(),
        });
    }

    teamSize() {
        // 5 人一队用于“5v5 双向爆破”；4v4 选项仍保留但默认不显示。
        return Math.max(1, Math.min(5, Number(this.mode) || 1));
    }

    maxPlayers() {
        return this.teamSize() * 2;
    }

    requiredStartVotes() {
        return Math.ceil((Math.max(this.players.length, this.peerList.length) * 2) / 3);
    }

    isLeader() {
        return this.peerList[0] === this.localPeerId();
    }

    resetLeaderList() {
        this.peerList = [this.localPeerId()];
        this.leaderPeerId = this.localPeerId();
    }

    sendPairMessage(peerId, type, data, response = false) {
        if (!peerId || peerId === this.localPeerId()) return;
        // `net.send(bytes, peerId)`: type byte first, JSON body after it. The
        // three-argument EasyTier call this replaced was silently a no-op with
        // the current transport (peerId became NaN and nothing was written).
        net.send(
            encodePairPacket(
                response
                    ? net.PacketType.RPC_RESPONSE
                    : net.PacketType.RPC_REQUEST,
                {
                    protocol: PAIR_PROTOCOL,
                    type,
                    roomId: this.RoomID,
                    data,
                },
            ),
            peerId,
        );
    }

    async startPairing(isPrivate) {
        if (this.pairingPromise) return this.pairingPromise;
        this.pairingPromise = this.startPairingInternal(isPrivate).finally(() => {
            this.pairingPromise = null;
        });
        return this.pairingPromise;
    }

    async startPairingInternal(isPrivate) {
        const pairEls = await this.getPairEls();
        await this.connectET();

        this.mode = pairEls.screen1.mode;
        this.teamMode = pairEls.screen1.teamMode;
        this.battlefield = pairEls.screen1.battlefield;
        this.RoomID = makeRoomId();
        this.isPrivate = isPrivate;
        this.isRoomHost = Boolean(net.status().host);
        this.hostPeerId = this.isRoomHost ? this.localPeerId() : this.hostPeerId;
        this.pairingActive = true;
        this.verifyCode = PUBLIC_VERIFY_CODE;
        this.CurStat = isPrivate ? this.Stats.PrivateRoom : this.Stats.OpenToPublic;
        this.resetLeaderList();
        this.players = [this.selfPlayer()];
        this.startVotes = [];
        this.startPeerSync();

        pairEls.screen1.self.style.display = "none";
        pairEls.screen2.self.style.display = "flex";
        await this.renderPlayers();
    }

    async publicPair() {
        // Joining the public pool creates the room this page pairs inside. The
        // page used to skip /findperson entirely, so on a fresh tab there was
        // no socket, no peers and therefore nothing that could ever pair.
        await this.ensureRoom();
        await this.startPairing(false);
        this.refreshHostInfo();
        this.setStatus("Public pairing active. Searching for players on the room server...");
        this.syncObservedPeers();
    }

    /** Create the room on demand; this is the only path that calls /findperson. */
    async ensureRoom({ create = false } = {}) {
        if (net.status().connected && net.status().room) return;
        const pairEls = await this.getPairEls();
        // The select stores 1..4 but the API wants "1vs1".."4vs4".
        const players = Number(pairEls.screen1.mode) || 2;
        // The room server only pairs: map/team mode/name are sent to the peers
        // over the pairing packets once the DataChannel is open.
        await net.findPerson({ mode: `${players}vs${players}`, create });
        if (create && !net.status().host) {
            // `create` is not part of the server contract yet: /findperson
            // matched us into someone else's room instead of creating one.
            console.warn(
                "[pair] create=true was ignored; joined an existing room. " +
                "The room server needs create-only support for NEW ROOM.",
            );
        }
    }

    /**
     * The room's creator owns the map/team setup. The server knows who that is
     * (`host` flag); a joining client learns it from the join code / peer list.
     */
    refreshHostInfo() {
        this.isRoomHost = Boolean(net.status().host);
        if (this.isRoomHost) {
            this.hostPeerId = this.localPeerId();
        } else if (!this.hostPeerId) {
            const hostPeer = net.listPeers().find((peer) => peer.host);
            this.hostPeerId = hostPeer ? Number(hostPeer.peerId) : null;
        }
        return this.hostPeerId;
    }

    async privatePair() {
        await this.startPairing(true);
        await this.setStatus("Connecting to the room server...");
        // NEW ROOM must be *our* room: ask the server to create one instead of
        // matching us into an existing room of the same mode.
        await this.ensureRoom({ create: true });
        this.refreshHostInfo();
        // startPairing() ran while still disconnected, so finishConnection() never
        // installed the event subscriptions. Do it now that the socket is live.
        await this.connectET();
        await this.renderPlayers();
        // The room code comes from the server now — it is the only code another
        // player can actually join with.
        const roomCode = net.status().room?.code;
        // The last two hex digits of the join code are this room's verify code;
        // the host must learn its own, or it refuses the very guests that typed
        // the code it displayed ("Verification code mismatch").
        if (roomCode) {
            this.verifyCode = Number.parseInt(String(roomCode).slice(-2), 16) || 0;
        }
        // room.code is this member's own invite code. Only the host advertises it;
        // a joiner showing its own code would point friends at a different room.
        if (roomCode && net.status().host) {
            sessionStorage.setItem("inviteCode", roomCode);
            await this.showJoinCode(roomCode);
            return;
        }
        this.setStatus(
            roomCode
                ? `Join code: ${roomCode}`
                : "Private room could not be created. Check your connection.",
        );
    }

    async joinPrivateRoom(rawCode) {
        const pairEls = await this.getPairEls();
        const parsed = this.parseRoomCode(rawCode);
        if (!parsed) {
            pairEls.screen1.self.querySelector("#room-code").focus();
            return;
        }

        // Join the host's room through the server. Calling connectET() first
        // would create a *new* room for the guest and the two would never meet.
        await this.setStatus("Connecting to the room server...");
        await net.join(String(rawCode).trim().toUpperCase());
        await this.connectET();

        this.mode = pairEls.screen1.mode;
        this.teamMode = pairEls.screen1.teamMode;
        this.battlefield = pairEls.screen1.battlefield;
        this.RoomID = makeRoomId();
        this.isPrivate = true;
        // The join code encodes the host's peer id; the host owns the map.
        this.isRoomHost = false;
        this.hostPeerId = parsed.peerId;
        this.pairingActive = true;
        this.verifyCode = parsed.verifyCode;
        this.CurStat = this.Stats.InRoom;
        this.players = [this.selfPlayer()];
        this.peerList = [parsed.peerId];
        this.leaderPeerId = parsed.peerId;
        this.startPeerSync();

        pairEls.screen1.self.style.display = "none";
        pairEls.screen2.self.style.display = "flex";
        pairEls.screen2.statusText.innerText = "Joined. Waiting for the host...";
        this.renderPlayers();
        this.sendRequestPair(parsed.peerId);
    }

    parseRoomCode(rawCode) {
        const cleaned = String(rawCode || "")
            .trim()
            .replace(/^0x/i, "")
            .replace(/\s+/g, "");
        if (!/^[0-9a-fA-F]{10}$/.test(cleaned)) {
            this.setStatus("Invalid room code.");
            return null;
        }

        const peerId = parseInt(cleaned.slice(0, 8), 16);
        const verifyCode = parseInt(cleaned.slice(8), 16);
        if (!peerId) {
            this.setStatus("Invalid room code.");
            return null;
        }
        return { peerId, verifyCode };
    }

    startPeerSync() {
        if (this.peerSyncTimer) clearInterval(this.peerSyncTimer);
        this.peerSyncTimer = setInterval(() => this.syncObservedPeers(), PEER_SYNC_INTERVAL_MS);
        this.syncObservedPeers();
    }

    syncObservedPeers() {
        if (!this.etconnected || !this.RoomID) return;
        const observed = net.listPeers().map((peer) => peer.peerId);
        if (!observed.length) {
            this.scanNearbyPublicPeers();
            this.updateRoomStatus();
            return;
        }
        uniqueNumbers([...observed, ...this.peerList]).forEach((peerId) => {
            if (peerId === this.localPeerId()) return;
            if (this.isLeader()) {
                this.sendRequestPair(peerId);
            } else {
                this.sendPairMessage(peerId, PACKET_TYPES.SyncPair, this.roomSnapshot());
            }
        });
        this.updateRoomStatus();
    }

    async scanNearbyPublicPeers() {
        if (this.isPrivate || this.publicScanBusy || !this.isLeader()) return;
        this.publicScanBusy = true;
        const localPeerId = this.localPeerId();
        const start = Math.max(1, localPeerId - PUBLIC_SCAN_RADIUS);
        const end = Math.min(0xffffffff, localPeerId + PUBLIC_SCAN_RADIUS);
        try {
            // `net.scanPeerIds()` resolves to bare peer ids (numbers); the old
            // EasyTier one resolved to peer objects. Accept both.
            const peers = await net.scanPeerIds({
                start,
                end,
                timeoutMs: 1200,
                maxCount: PUBLIC_SCAN_RADIUS * 2 + 1,
            });
            uniqueNumbers(peers.map((peer) => Number(peer?.peerId ?? peer))).forEach(
                (peerId) => this.sendRequestPair(peerId),
            );
        } catch (error) {
            console.warn("Public peer scan failed:", error);
        } finally {
            this.publicScanBusy = false;
        }
    }

    sendRequestPair(peerId) {
        this.sendPairMessage(peerId, PACKET_TYPES.RequestPair, {
            verifyCode: this.isPrivate ? this.verifyCode : PUBLIC_VERIFY_CODE,
            room: this.roomSnapshot(),
            player: this.selfPlayer(),
        });
    }

    handlePacket(packet) {
        const message = parsePairPayload(packet);
        if (!message) return;
        // `net` reports the sender as `from` (with `peerId` as an alias). The
        // old transport used `fromPeerId`, so every handler below used to get
        // `undefined` and could not send a reply, which stalled the handshake.
        const fromPeerId = Number(packet.from ?? packet.peerId);
        if (!fromPeerId) return;

        switch (message.type) {
            case PACKET_TYPES.RequestPair:
                this.handlePairRequest(fromPeerId, message.data);
                break;
            case PACKET_TYPES.RefusePair:
                this.setStatus(message.data?.reason || "Pair request refused.");
                break;
            case PACKET_TYPES.AcceptPair:
                this.acceptRoom(message.data, fromPeerId);
                break;
            case PACKET_TYPES.RedirectPair:
                this.handleRedirect(message.data);
                break;
            case PACKET_TYPES.UpdatePair:
            case PACKET_TYPES.SyncPair:
                this.syncRoom(message.data, fromPeerId);
                break;
            case PACKET_TYPES.TeamChange:
                this.handleTeamChange(message.data);
                break;
            case PACKET_TYPES.StartBattle:
                this.handleStartBattle(fromPeerId, message.data);
                break;
        }
    }

    handlePairRequest(peerId, data) {
        if (!this.RoomID) {
            return;
        }
        const incomingRoom = data?.room || {};
        const incomingPlayers = Array.isArray(incomingRoom.players)
            ? incomingRoom.players.map(normalizePlayer)
            : [];
        const incomingPeerList = uniqueNumbers(incomingRoom.peerList || []);

        if (!this.isLeader()) {
            this.sendPairMessage(peerId, PACKET_TYPES.RedirectPair, {
                leaderPeerId: this.peerList[0] || this.leaderPeerId,
                room: this.roomSnapshot(),
            });
            return;
        }

        if (this.isPrivate && Number(data?.verifyCode) !== this.verifyCode) {
            this.sendPairMessage(
                peerId,
                PACKET_TYPES.RefusePair,
                { reason: "Verification code mismatch." },
                true,
            );
            return;
        }

        const mergedPlayers = mergePlayers(
            this.players,
            mergePlayers(incomingPlayers, [data.player]),
        );
        // Public rooms: lowest peer id leads, so both sides pick the same
        // leader. Private rooms keep insertion order: `peerList[0]` must stay
        // the room creator, otherwise a guest with a smaller id would take
        // over and its map/mode choices would win.
        const mergedPeerList = uniqueNumbers([
            ...this.peerList,
            ...incomingPeerList,
            peerId,
            this.localPeerId(),
        ]);
        if (!this.isPrivate) {
            mergedPeerList.sort((left, right) => left - right);
        }

        if (mergedPlayers.length > this.maxPlayers()) {
            this.sendPairMessage(
                peerId,
                PACKET_TYPES.RefusePair,
                { reason: "Room is full for this mode." },
                true,
            );
            return;
        }

        this.peerList = mergedPeerList;
        this.leaderPeerId = this.peerList[0];
        this.players = fillTeams(mergedPlayers, this.teamSize());
        this.startVotes = this.startVotes.filter((peerId) =>
            this.players.some((player) => player.peerId === peerId),
        );
        // Send the host's *current* map choice, not what it captured when
        // pairing started, so the joiner adopts the real room map immediately.
        if (this.isRoomHost) this.syncBattlefieldFromSelect();
        this.sendPairMessage(peerId, PACKET_TYPES.AcceptPair, this.roomSnapshot(), true);
        this.broadcastRoomUpdate();
        this.showTeamScreen();
    }

    acceptRoom(snapshot, fromPeerId) {
        this.syncRoom(snapshot, fromPeerId);
        this.showTeamScreen();
    }

    handleRedirect(data) {
        const leaderPeerId = Number(data?.leaderPeerId);
        this.syncRoom(data?.room, leaderPeerId);
        if (leaderPeerId && leaderPeerId !== this.localPeerId()) {
            this.sendRequestPair(leaderPeerId);
        }
    }

    syncRoom(snapshot, fromPeerId = null) {
        if (!snapshot) return;

        // The room *creator* owns the map. Learn who that is and accept its
        // battlefield before the leader guards below: in a public room the
        // START leader can be a joiner, and a leader snapshot must not move the
        // map. A joiner's select is corrected to match the host's.
        const snapshotHostId = Number(snapshot.hostPeerId) || 0;
        if (snapshotHostId && !this.hostPeerId) this.hostPeerId = snapshotHostId;
        const senderIsHost = Boolean(this.hostPeerId) &&
            Number(fromPeerId) === Number(this.hostPeerId);
        if (
            senderIsHost &&
            !this.isRoomHost &&
            snapshot.battlefield &&
            snapshot.battlefield !== this.battlefield
        ) {
            this.applyRoomBattlefield(snapshot.battlefield);
        }

        if (Number(snapshot.mode) !== this.mode) return;

        const snapshotLeaderId = Number(snapshot.leaderPeerId || snapshot.peerList?.[0]);
        const senderPeerId = Number(fromPeerId || snapshotLeaderId);
        if (this.isLeader() && senderPeerId !== this.localPeerId()) return;
        if (
            !this.isLeader() &&
            this.leaderPeerId &&
            senderPeerId !== Number(this.leaderPeerId)
        ) {
            return;
        }
        if (
            this.isPrivate &&
            this.isLeader() &&
            Array.isArray(snapshot.peerList) &&
            !snapshot.peerList.includes(this.localPeerId())
        ) {
            return;
        }

        this.RoomID = snapshot.roomId || this.RoomID;
        this.teamMode = snapshot.teamMode || this.teamMode;
        this.peerList = uniqueNumbers(snapshot.peerList || this.peerList);
        if (!this.peerList.includes(this.localPeerId())) {
            this.peerList.push(this.localPeerId());
        }
        // Same rule as handlePairRequest: public rooms sort by id so everyone
        // agrees on `peerList[0]`; private rooms keep the creator first.
        if (!this.isPrivate) {
            this.peerList.sort((left, right) => left - right);
        }
        this.leaderPeerId = this.peerList[0] || this.leaderPeerId;
        const snapshotPlayers = Array.isArray(snapshot.players)
            ? snapshot.players.map(normalizePlayer)
            : [];
        const mergedPlayers = this.isLeader()
            ? mergeNewPlayers(this.players, snapshotPlayers)
            : mergePlayers(this.players, snapshotPlayers);
        this.players = fillTeams(mergedPlayers, this.teamSize()).slice(0, this.maxPlayers());
        this.startVotes = uniqueNumbers(snapshot.startVotes || this.startVotes).filter(
            (peerId) => this.players.some((player) => player.peerId === peerId),
        );
        this.CurStat = this.Stats.InRoom;
        this.renderPlayers();
        this.showTeamScreen();
    }

    applyTeamPolicy(players) {
        if (this.teamMode === "random") {
            return assignRandomTeams(players, this.teamSize());
        }
        return fillTeams(players, this.teamSize());
    }

    roomSnapshot() {
        return {
            roomId: this.RoomID,
            mode: this.mode,
            teamMode: this.teamMode,
            battlefield: this.battlefield,
            hostPeerId: this.hostPeerId,
            leaderPeerId: this.leaderPeerId,
            peerList: this.peerList,
            startVotes: this.startVotes,
            players: this.players,
        };
    }

    broadcastRoomUpdate() {
        if (this.isRoomHost) this.syncBattlefieldFromSelect();
        const snapshot = this.roomSnapshot();
        this.peerList.forEach((peerId) => {
            this.sendPairMessage(peerId, PACKET_TYPES.UpdatePair, snapshot);
        });
    }

    async showTeamScreen() {
        const pairEls = await this.getPairEls();
        pairEls.screen2.self.style.display = "none";
        pairEls.screen3.self.style.display = "flex";
        this.renderTeams(pairEls);
    }

    /**
     * Pull the server's room roster into `this.players`.
     *
     * `this.players` was only ever filled by the pairing packets, so a member that
     * joined without completing that handshake was invisible to every consumer:
     * the list, the team screen and the start votes. The roster is authoritative.
     */
    syncRosterFromServer() {
        const localId = Number(this.localPeerId());

        // Collapse duplicates first: the local player was pushed before the
        // connection existed (no peerId) and would be pushed again once known,
        // which is how a 2-player room reported 3/2.
        const byPeer = new Map();
        this.players.forEach((player) => {
            const peerId = Number(player.peerId);
            if (peerId) {
                byPeer.set(peerId, { ...player, peerId });
            } else if (localId) {
                byPeer.set(localId, { ...player, peerId: localId });
            }
        });
        this.players = Array.from(byPeer.values());

        const known = new Set(this.players.map((player) => Number(player.peerId)));
        if (localId && !known.has(localId)) {
            this.players.push({ ...this.selfPlayer(), peerId: localId });
            known.add(localId);
        }

        net.listPeers().forEach((peer) => {
            const peerId = Number(peer.peerId);
            if (!peerId || known.has(peerId)) return;
            // The room server no longer sends names (always "Player"); the real
            // one arrives in the pairing packet and replaces this placeholder.
            this.players.push(normalizePlayer({ peerId, team: peer.team }));
            known.add(peerId);
            // Keep the peer list in step with the authoritative roster: if the
            // pairing handshake missed this member, its START vote would be
            // rejected as "unknown peer" and the room would sit at 1/2 forever.
            if (!this.peerList.includes(peerId)) {
                this.peerList.push(peerId);
                if (!this.isPrivate) this.peerList.sort((left, right) => left - right);
            }
        });

        // A private room's host must stay first: `peerList[0]` is the leader,
        // and a roster-only member must not take that role (both sides would
        // start the match on their own roomId).
        if (this.isPrivate && this.hostPeerId) {
            const hostId = Number(this.hostPeerId);
            if (this.peerList.includes(hostId) && this.peerList[0] !== hostId) {
                this.peerList = [hostId, ...this.peerList.filter((peerId) => peerId !== hostId)];
            }
        }

        return this.players;
    }

    async renderPlayers() {
        this.syncRosterFromServer();
        const pairEls = await this.getPairEls();
        // A member is "ready" once its DataChannel is open; until then the row is
        // dimmed so it is obvious the connection is still being negotiated.
        const openPeerIds = new Set((window.rtc?.status().openPeerIds || []).map(Number));
        const localId = Number(this.localPeerId());

        // Union of what the pairing packets know and what the server reports:
        // either can arrive first, and the roster is authoritative for "is in
        // this room".
        const roster = new Map();
        this.players.forEach((player) => {
            const peerId = Number(player.peerId);
            if (peerId) roster.set(peerId, { peerId, name: player.name || "Player" });
        });
        net.listPeers().forEach((peer) => {
            const peerId = Number(peer.peerId);
            if (!peerId) return;
            // Names are not part of the room server contract any more.
            if (!roster.has(peerId)) roster.set(peerId, { peerId, name: "Player" });
        });
        // The local row shows the player's own name; the tag on the right already
        // says "you", so the label does not need to repeat it.
        if (localId) {
            roster.set(localId, { peerId: localId, name: displayName() });
        }

        pairEls.screen2.PlayerList.innerHTML = "";
        Array.from(roster.values()).forEach((player) => {
            const peerId = Number(player.peerId);
            const connected = peerId === localId || openPeerIds.has(peerId);

            const row = document.createElement("div");
            row.className = "player-row";
            row.style.opacity = connected ? "1" : "0.55";

            const status = document.createElement("span");
            status.className = "player-status";
            status.style.background = connected ? "var(--ui-ok)" : "var(--ui-muted)";

            const name = document.createElement("span");
            name.className = "player-name";
            name.textContent = player.name;

            const conn = document.createElement("span");
            conn.textContent = peerId === localId ? "you" : connected ? "ready" : "connecting";
            conn.style.marginLeft = "auto";
            conn.style.fontSize = "11px";
            conn.style.letterSpacing = "0.12em";
            conn.style.textTransform = "uppercase";
            conn.style.color = connected ? "var(--ui-ok)" : "var(--ui-muted)";

            row.append(status, name, conn);
            pairEls.screen2.PlayerList.appendChild(row);
        });

        // A full room has nothing left to wait for. The pairing handshake
        // normally moves to the team screen; this is the fallback for when its
        // packet is lost, and it never fires early enough to hide a join code.
        if (
            this.pairingActive &&
            roster.size >= this.maxPlayers() &&
            pairEls.screen2.self.style.display !== "none"
        ) {
            this.showTeamScreen();
        }
    }

    renderTeams(pairEls) {
        const localPeerId = this.localPeerId();
        // Merge/dedupe the roster *before* drawing the slots: a stale record
        // used to render the same player twice (same peer, "two of me").
        this.syncRosterFromServer();
        const teamA = this.players.filter((player) => player.team === "A");
        const teamB = this.players.filter((player) => player.team === "B");

        this.renderTeam(pairEls.screen3.ourTeam, teamA, "A");
        this.renderTeam(pairEls.screen3.opponentTeam, teamB, "B");

        // The host's select is the room's map. Re-reading it here means a pick
        // made after pairing started (or after the map list finished loading)
        // is still honoured, and the screen shows the truth.
        if (this.isRoomHost) this.syncBattlefieldFromSelect();

        const startVotesRequired = this.requiredStartVotes();
        const localVoted = this.startVotes.includes(localPeerId);
        const roomPlayerCount = Math.max(this.players.length, this.peerList.length);
        pairEls.screen3.statusText.innerText =
            `Map ${this.battlefield || "-"} | ` +
            `Players ${roomPlayerCount}/${this.maxPlayers()} ` +
            `Start ${this.startVotes.length}/${startVotesRequired}`;
        pairEls.screen3.startBattle.disabled = localVoted || roomPlayerCount < 2;
        pairEls.screen3.startBattle.innerText = localVoted ? "READY" : "START";
        pairEls.screen3.createRoom.disabled = true;
    }

    renderTeam(container, players, team) {
        container.innerHTML = "";
        container.classList.remove("layout-1", "layout-2", "layout-3", "layout-4");
        container.classList.add(`layout-${Math.max(1, Math.min(4, players.length))}`);
        container.onclick = () => this.requestTeamChange(team);

        players.forEach((player) => {
            const slot = document.createElement("div");
            slot.className = "player-slot";
            slot.title = player.name;
            slot.textContent = player.name.slice(0, 2).toUpperCase();
            container.appendChild(slot);
        });
        for (let index = players.length; index < this.teamSize(); index++) {
            const slot = document.createElement("div");
            slot.className = "player-slot empty-slot";
            slot.title = "Empty slot";
            slot.textContent = "+";
            container.appendChild(slot);
        }
    }

    requestTeamChange(team) {
        const localPeerId = this.localPeerId();
        if (this.isLeader()) {
            this.handleTeamChange({ peerId: localPeerId, team });
            return;
        }
        this.sendPairMessage(this.peerList[0], PACKET_TYPES.TeamChange, {
            peerId: localPeerId,
            team,
        });
    }

    handleTeamChange(data) {
        if (!this.isLeader()) return;
        const peerId = Number(data?.peerId);
        const team = data?.team === "B" ? "B" : "A";
        const player = this.players.find((item) => item.peerId === peerId);
        if (!player || player.team === team) return;

        const targetCount = this.players.filter((player) => player.team === team).length;
        const currentTeam = player.team === "B" ? "B" : "A";
        let swapPeerId = null;
        if (targetCount >= this.teamSize()) {
            const swapPlayer = this.players.find(
                (item) => item.team === team && item.peerId !== peerId,
            );
            if (!swapPlayer) return;
            swapPeerId = swapPlayer.peerId;
        }

        this.players = this.players.map((item) =>
            item.peerId === peerId
                ? { ...item, team }
                : item.peerId === swapPeerId
                  ? { ...item, team: currentTeam }
                  : item,
        );
        this.startVotes = [];
        this.broadcastRoomUpdate();
        this.showTeamScreen();
    }

    startBattle(data) {
        const snapshot = data || this.roomSnapshot();
        sessionStorage.setItem("sessionId", snapshot.roomId);
        sessionStorage.setItem("matchId", snapshot.roomId);
        sessionStorage.setItem("battlefield", snapshot.battlefield || "air.map");
        sessionStorage.setItem("groupId", snapshot.roomId);
        sessionStorage.setItem("battlePeers", JSON.stringify(snapshot.peerList || []));
        sessionStorage.setItem("battlePlayers", JSON.stringify(snapshot.players || []));
        const url =
            `/battle.html?matchId=${encodeURIComponent(snapshot.roomId)}` +
            `&battlefield=${encodeURIComponent(snapshot.battlefield || "air.map")}` +
            // 5v5 队列固定进入双向爆破；其他人数保持原来的自由对局。
            (this.teamSize() >= 5 ? "&mode=bomb" : "");
        // Direct navigation. window.open(..., "_self") can be blocked by popup
        // heuristics and silently does nothing, which looked like "START does
        // nothing".
        window.location.assign(url);
    }

    /**
     * Re-read the battlefield select when the match actually starts. The value
     * captured by `startPairing()` can be empty if the map list had not finished
     * loading yet, which silently turned every match into the air.map default.
     */
    syncBattlefieldFromSelect() {
        const value = document.getElementById("map-choice")?.value;
        if (value) this.battlefield = value;
        return this.battlefield;
    }

    /** Adopt the leader's map and keep the select in sync with it. */
    applyRoomBattlefield(map) {
        if (!map) return this.battlefield;
        this.battlefield = map;
        const select = document.getElementById("map-choice");
        const hasOption = !!select && Array.from(select.options || []).some(
            (option) => option.value === map,
        );
        if (hasOption) select.value = map;
        return this.battlefield;
    }

    handleStartBattle(fromPeerId, data) {
        if (data?.startNow) {
            // Accept the leader's start packet even if our peer list order
            // differs; membership (not list position) is what matters here.
            if (!this.peerList.includes(Number(fromPeerId))) return;
            this.startBattle(data);
            return;
        }

        const localPeerId = this.localPeerId();
        const voterPeerId = Number(data?.peerId || fromPeerId || localPeerId);
        const knownVoter =
            this.peerList.includes(voterPeerId) ||
            this.players.some((player) => Number(player.peerId) === voterPeerId);
        if (!knownVoter) return;
        if (Math.max(this.players.length, this.peerList.length) < 2) return;
        if (!this.peerList.includes(voterPeerId)) {
            // The roster knew this peer before the pairing packet did.
            this.peerList.push(voterPeerId);
            if (!this.isPrivate) this.peerList.sort((left, right) => left - right);
        }

        const isLocalVote = Number(fromPeerId) === Number(localPeerId);
        if (!this.startVotes.includes(voterPeerId)) {
            this.startVotes.push(voterPeerId);
        }

        // Send our own vote to every peer, not just `peerList[0]`. If the two
        // sides disagree about who leads, a single "send to the leader" can be
        // swallowed; every client seeing every vote removes that failure mode.
        // Re-sending on every click also makes a lost vote retryable.
        if (isLocalVote) {
            this.peerList.forEach((peerId) => {
                if (peerId === localPeerId) return;
                this.sendPairMessage(peerId, PACKET_TYPES.StartBattle, {
                    peerId: voterPeerId,
                });
            });
            this.broadcastRoomUpdate();
        }

        if (!this.isLeader()) {
            this.showTeamScreen();
            return;
        }
        if (this.startVotes.length >= this.requiredStartVotes()) {
            if (this.isRoomHost) this.syncBattlefieldFromSelect();
            const snapshot = { ...this.roomSnapshot(), startNow: true };
            this.peerList.forEach((peerId) => {
                this.sendPairMessage(peerId, PACKET_TYPES.StartBattle, snapshot);
            });
            this.startBattle(snapshot);
            return;
        }
        this.showTeamScreen();
    }

    hostStartBattle() {
        const localPeerId = this.localPeerId();
        this.handleStartBattle(localPeerId, { peerId: localPeerId });
    }

    /** Show the join code; clicking it copies. */
    async showJoinCode(code) {
        const pairEls = await this.getPairEls();
        const el = pairEls.screen2.statusText;
        const label = "Join code: " + code + "  (click to copy)";
        el.innerText = label;
        el.style.cursor = "copy";
        el.onclick = () => {
            navigator.clipboard?.writeText(code).catch(() => {});
            el.innerText = "Copied " + code;
            setTimeout(() => {
                el.innerText = label;
            }, 1200);
        };
    }

    async setStatus(text) {
        const pairEls = await this.getPairEls();
        pairEls.screen2.statusText.innerText = text;
        pairEls.screen3.statusText.innerText = text;
    }

    async updateRoomStatus() {
        const pairEls = await this.getPairEls();
        const observedCount = net.listPeers().length;
        const text = this.isPrivate && this.isLeader()
            ? `Join code: ${formatRoomCode(this.localPeerId(), this.verifyCode)}. ` +
              `Players ${this.players.length}/${this.maxPlayers()}.`
            : `Public pairing, observed ${observedCount}. ` +
              `Players ${this.players.length}/${this.maxPlayers()}.`;
        if (pairEls.screen2.self.style.display !== "none") {
            pairEls.screen2.statusText.innerText = text;
        }
    }
}

const pairingHandler = new PairingHandlerClass();

document.addEventListener("DOMContentLoaded", function () {
    const startFightBtn = document.getElementById("start-fight");
    const newRoomBtn = document.getElementById("new-room");
    const joinRoomBtn = document.getElementById("join-room");
    const roomCodeInput = document.getElementById("room-code");
    const startBattleBtn = document.getElementById("start-battle");

    function reportPairingError(error) {
        console.error("Pairing failed:", error);
        pairingHandler.setStatus(error?.message || "Pairing failed.");
    }

    // Synchronous feedback: the label flips before any network work starts, so the
    // click never looks ignored during the 2-3s /findperson round trip.
    function startButton(button, label, task) {
        if (!button) return;
        button.dataset.busy = "1";
        button.dataset.busyLabel = label;
        button.disabled = true;
        button.setAttribute("aria-busy", "true");

        Promise.resolve()
            .then(task)
            .catch(reportPairingError)
            .finally(() => {
                delete button.dataset.busy;
                delete button.dataset.busyLabel;
                button.removeAttribute("aria-busy");
                button.disabled = false;
            });
    }

    startFightBtn?.addEventListener("click", () =>
        startButton(startFightBtn, "Connecting...", async () => {
            await resetRoomSession();
            await pairingHandler.publicPair();
        }),
    );
    newRoomBtn?.addEventListener("click", () =>
        startButton(newRoomBtn, "Connecting...", async () => {
            await resetRoomSession();
            await pairingHandler.privatePair();
        }),
    );
    joinRoomBtn?.addEventListener("click", () =>
        startButton(joinRoomBtn, "Connecting...", async () => {
            await resetRoomSession();
            await pairingHandler.joinPrivateRoom(roomCodeInput.value);
        }),
    );
    roomCodeInput?.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            startButton(joinRoomBtn, "Connecting...", async () => {
                await resetRoomSession();
                await pairingHandler.joinPrivateRoom(roomCodeInput.value);
            });
        }
    });
    startBattleBtn?.addEventListener("click", () =>
        pairingHandler.hostStartBattle(),
    );

    // sessionStorage still remembers the previous match (token, match id,
    // players): offer a way back instead of silently resuming it.
    const returnMatchBtn = document.getElementById("return-match");
    const previous = previousMatchInfo();
    if (returnMatchBtn && previous) {
        returnMatchBtn.hidden = false;
        returnMatchBtn.addEventListener("click", () => {
            window.location.assign(
                `/battle.html?matchId=${encodeURIComponent(previous.matchId)}` +
                `&battlefield=${encodeURIComponent(previous.battlefield)}`,
            );
        });
    }
});

// Do not auto-resume the previous room here: a player landing on this page may
// want a fresh match, and a remembered token made /findperson reuse the old
// room. "Return to match" is an explicit button instead.


// Expose the top-level bindings so the other classic-era modules, which
// read each other by bare name, keep resolving through the global object.
Object.assign(window, { PACKET_TYPES, PAIR_PROTOCOL, PEER_SYNC_INTERVAL_MS, PUBLIC_SCAN_RADIUS, PUBLIC_VERIFY_CODE, PairingHandlerClass, assignRandomTeams, audio, encodePairPacket, fillTeams, formatRoomCode, makeRoomId, mergeNewPlayers, mergePlayers, normalizePlayer, pairingHandler, parsePairPayload, sleep, uniqueNumbers });
