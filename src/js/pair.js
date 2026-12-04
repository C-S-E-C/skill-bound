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
        return Math.max(1, Math.min(4, Number(this.mode) || 1));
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
        this.setStatus("Public pairing active. Searching for players on the room server...");
        this.syncObservedPeers();
    }

    /** Create the room on demand; this is the only path that calls /findperson. */
    async ensureRoom() {
        if (net.status().connected && net.status().room) return;
        const pairEls = await this.getPairEls();
        // The select stores 1..4 but the API wants "1vs1".."4vs4".
        const players = Number(pairEls.screen1.mode) || 2;
        await net.findPerson({
            mode: `${players}vs${players}`,
            teamMode: pairEls.screen1.teamMode,
            battlefield: pairEls.screen1.battlefield,
            name: displayName(),
        });
    }

    async privatePair() {
        await this.startPairing(true);
        await this.setStatus("Connecting to the room server...");
        await this.ensureRoom();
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
        await net.join(String(rawCode).trim().toUpperCase(), { name: displayName() });
        await this.connectET();

        this.mode = pairEls.screen1.mode;
        this.teamMode = pairEls.screen1.teamMode;
        this.battlefield = pairEls.screen1.battlefield;
        this.RoomID = makeRoomId();
        this.isPrivate = true;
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
        // Lowest peer id leads. Ordering the list by id makes both sides pick
        // the same leader; with "whoever merged first" both public players
        // considered themselves leader and ignored each other's updates.
        const mergedPeerList = uniqueNumbers([
            ...this.peerList,
            ...incomingPeerList,
            peerId,
            this.localPeerId(),
        ]).sort((left, right) => left - right);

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
        this.battlefield = snapshot.battlefield || this.battlefield;
        this.teamMode = snapshot.teamMode || this.teamMode;
        this.peerList = uniqueNumbers(snapshot.peerList || this.peerList);
        if (!this.peerList.includes(this.localPeerId())) {
            this.peerList.push(this.localPeerId());
        }
        // Same rule as handlePairRequest: sorted ids, so everyone agrees on
        // who `peerList[0]` is. Stable leadership is what lets the START vote
        // reach a quorum instead of two "leaders" ignoring each other.
        this.peerList.sort((left, right) => left - right);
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
            leaderPeerId: this.leaderPeerId,
            peerList: this.peerList,
            startVotes: this.startVotes,
            players: this.players,
        };
    }

    broadcastRoomUpdate() {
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
            this.players.push(
                normalizePlayer({ peerId, name: peer.name, team: peer.team }),
            );
            known.add(peerId);
        });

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
            if (!roster.has(peerId)) roster.set(peerId, { peerId, name: peer.name || "Player" });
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
        const teamA = this.players.filter((player) => player.team === "A");
        const teamB = this.players.filter((player) => player.team === "B");

        this.renderTeam(pairEls.screen3.ourTeam, teamA, "A");
        this.renderTeam(pairEls.screen3.opponentTeam, teamB, "B");

        const startVotesRequired = this.requiredStartVotes();
        const localVoted = this.startVotes.includes(localPeerId);
        this.syncRosterFromServer();
        const roomPlayerCount = Math.max(this.players.length, this.peerList.length);
        pairEls.screen3.statusText.innerText =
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
            `&battlefield=${encodeURIComponent(snapshot.battlefield || "air.map")}`;
        // Direct navigation. window.open(..., "_self") can be blocked by popup
        // heuristics and silently does nothing, which looked like "START does
        // nothing".
        window.location.assign(url);
    }

    handleStartBattle(fromPeerId, data) {
        if (data?.startNow) {
            if (Number(fromPeerId) !== Number(this.peerList[0])) return;
            this.startBattle(data);
            return;
        }
        const voterPeerId = Number(data?.peerId || fromPeerId || this.localPeerId());
        if (!this.peerList.includes(voterPeerId)) return;
        if (Math.max(this.players.length, this.peerList.length) < 2) return;
        if (!this.startVotes.includes(voterPeerId)) {
            this.startVotes.push(voterPeerId);
        }
        if (!this.isLeader()) {
            this.sendPairMessage(this.peerList[0], PACKET_TYPES.StartBattle, {
                peerId: voterPeerId,
            });
            this.showTeamScreen();
            return;
        }
        if (this.startVotes.length >= this.requiredStartVotes()) {
            const snapshot = { ...this.roomSnapshot(), startNow: true };
            this.peerList.forEach((peerId) => {
                this.sendPairMessage(peerId, PACKET_TYPES.StartBattle, snapshot);
            });
            this.startBattle(snapshot);
            return;
        }
        this.broadcastRoomUpdate();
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
        startButton(startFightBtn, "Connecting...", () => pairingHandler.publicPair()),
    );
    newRoomBtn?.addEventListener("click", () =>
        startButton(newRoomBtn, "Connecting...", () => pairingHandler.privatePair()),
    );
    joinRoomBtn?.addEventListener("click", () =>
        startButton(joinRoomBtn, "Connecting...", () =>
            pairingHandler.joinPrivateRoom(roomCodeInput.value),
        ),
    );
    roomCodeInput?.addEventListener("keydown", (event) => {
        if (event.key === "Enter") {
            startButton(joinRoomBtn, "Connecting...", () =>
                pairingHandler.joinPrivateRoom(roomCodeInput.value),
            );
        }
    });
    startBattleBtn?.addEventListener("click", () =>
        pairingHandler.hostStartBattle(),
    );
});

pairingHandler.connectET().catch((error) => {
    console.error("Failed to connect to the room server:", error);
});


// Expose the top-level bindings so the other classic-era modules, which
// read each other by bare name, keep resolving through the global object.
Object.assign(window, { PACKET_TYPES, PAIR_PROTOCOL, PEER_SYNC_INTERVAL_MS, PUBLIC_SCAN_RADIUS, PUBLIC_VERIFY_CODE, PairingHandlerClass, assignRandomTeams, audio, encodePairPacket, fillTeams, formatRoomCode, makeRoomId, mergeNewPlayers, mergePlayers, normalizePlayer, pairingHandler, parsePairPayload, sleep, uniqueNumbers });
