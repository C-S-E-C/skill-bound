/* ============================================
   Champion pick phase state machine.

   Runs between the pair/WebRTC handoff and the battle countdown. Every player
   picks one champion; a champion can only be held by one player. Each client
   keeps the same table and reconciles duplicates deterministically so a lost
   or reordered packet cannot leave two players on the same champion:

     - a pick for a champion already owned by another player is rejected;
     - if two players pick the same champion before hearing from each other,
       the smaller peerId keeps it and the larger one is cleared and must pick
       again (both clients apply the same rule, no host needed).

   The machine is transport agnostic. The caller broadcasts every returned
   action and feeds incoming actions back in.
   ============================================ */

export const PICK_MESSAGE_TYPES = {
    pick: "champion_pick",
    confirm: "champion_confirm",
    sync: "champion_sync",
    start: "champion_start",
};

const EMPTY = { ok: false, reason: "empty" };

/**
 * @param {{ localPeerId:number, peerIds:number[], onChange?:(snapshot:object)=>void }} options
 */
export function createChampionPick({ localPeerId, peerIds = [], onChange = null }) {
    const local = Number(localPeerId);
    const peers = Array.from(new Set(
        [...peerIds.map(Number), local].filter((peerId) => Number.isFinite(peerId) && peerId > 0),
    )).sort((left, right) => left - right);

    /** peerId -> championId */
    const picks = new Map();
    /** peerIds that locked their pick in. */
    const confirmed = new Set();
    /** Human-readable notices, drained by the caller (`takeNotices`). */
    const notices = [];
    let localPick = null;
    let finished = false;

    function ownerOf(championId) {
        for (const [peerId, pickedChampion] of picks) {
            if (pickedChampion === championId) return peerId;
        }
        return null;
    }

    function isComplete() {
        if (!peers.length || picks.size < peers.length) return false;
        return peers.every((peerId) => picks.has(peerId) && confirmed.has(peerId));
    }

    function snapshot() {
        return {
            localPeerId: local,
            localPick,
            peers: peers.slice(),
            picks: Object.fromEntries(picks),
            confirmed: Array.from(confirmed),
            complete: isComplete(),
        };
    }

    function emit() {
        if (onChange) onChange(snapshot());
    }

    function notify(text) {
        if (text) notices.push(text);
    }

    /** Take (and clear) the notices accumulated since the last call. */
    function takeNotices() {
        const list = notices.slice();
        notices.length = 0;
        return list;
    }

    /**
     * Pick locally. A champion held by another (unconfirmed) player is
     * reported as taken; the UI turns that into "choose another one".
     */
    function selectLocal(championId) {
        if (!championId || finished) return { ok: false, reason: "finished" };
        if (localPick === championId) return { ok: true, champion: championId, unchanged: true };
        const owner = ownerOf(championId);
        if (owner !== null && owner !== local) return { ok: false, reason: "taken", owner };
        picks.set(local, championId);
        confirmed.delete(local);
        localPick = championId;
        emit();
        return { ok: true, champion: championId };
    }

    /** Lock the local pick in. Only possible after selecting a champion. */
    function confirmLocal() {
        if (!localPick || finished) return { ok: false, reason: "no-pick" };
        if (confirmed.has(local)) return { ok: true, champion: localPick, unchanged: true };
        confirmed.add(local);
        emit();
        return { ok: true, champion: localPick };
    }

    /** Clear the local pick (it was stolen, or the player wants to change). */
    function dropLocal() {
        if (!picks.has(local)) return;
        picks.delete(local);
        confirmed.delete(local);
        localPick = null;
        emit();
    }

    /** Apply a remote pick, resolving duplicates by smaller-peerId-wins. */
    function applyRemotePick(peerIdRaw, championId) {
        const peerId = Number(peerIdRaw);
        if (finished || !championId) return;
        if (!peers.includes(peerId) || peerId === local) return;
        // A confirmed player is locked: their pick is final.
        if (confirmed.has(peerId)) return;
        const owner = ownerOf(championId);
        if (owner === peerId) return;
        if (owner !== null) {
            if (owner === local && confirmed.has(local)) return;
            if (peerId > owner) return;
            picks.delete(owner);
            confirmed.delete(owner);
            if (owner === local) {
                localPick = null;
                notify("你的角色被对方先选了，请重新选择");
            }
        }
        picks.set(peerId, championId);
        emit();
    }

    /** A peer locked their pick in; only valid when they own a champion. */
    function applyConfirm(peerIdRaw) {
        const peerId = Number(peerIdRaw);
        if (finished || !peers.includes(peerId) || peerId === local) return;
        if (!picks.has(peerId) || confirmed.has(peerId)) return;
        confirmed.add(peerId);
        emit();
    }

    /**
     * Merge a full snapshot (used for late joiners / reconnects). Entries are
     * applied in ascending peer order so a duplicate resolves to the smaller
     * peerId no matter which side receives the snapshot first.
     */
    function applySnapshot(snapshotFromPeer) {
        if (!snapshotFromPeer || finished) return;
        const picked = snapshotFromPeer.picks && typeof snapshotFromPeer.picks === "object"
            ? snapshotFromPeer.picks
            : {};
        Object.entries(picked)
            .map(([peerId, championId]) => [Number(peerId), championId])
            .filter(([peerId]) => peers.includes(peerId) && peerId !== local)
            .sort((left, right) => left[0] - right[0])
            .forEach(([peerId, championId]) => applyRemotePick(peerId, championId));
        (Array.isArray(snapshotFromPeer.confirmed) ? snapshotFromPeer.confirmed : [])
            .map(Number)
            .forEach((peerId) => applyConfirm(peerId));
    }

    /** Mark the phase done; late packets are ignored from here on. */
    function finish() {
        finished = true;
    }

    return {
        localPeerId: local,
        peers,
        selectLocal,
        confirmLocal,
        dropLocal,
        applyRemotePick,
        applyConfirm,
        applySnapshot,
        finish,
        isComplete,
        ownerOf,
        snapshot,
        takeNotices,
        get localPick() {
            return localPick;
        },
        get finished() {
            return finished;
        },
    };
}
