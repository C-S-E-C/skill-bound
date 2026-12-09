/* Node self-test for src/battle/champion-pick.js (no DOM, no network).
 *
 * Run: node scripts/selftest-champion-pick.mjs
 */
import assert from "node:assert/strict";
import { createChampionPick } from "../src/battle/champion-pick.js";

const checks = [];
function check(name, run) {
    try {
        run();
        checks.push({ name, ok: true });
    } catch (error) {
        checks.push({ name, ok: false, error: error.message });
    }
}

/** Deliver every queued pick from `from` into `to` (and the reverse). */
function exchange(left, right, leftId, rightId) {
    const leftPicks = left.snapshot().picks;
    const rightPicks = right.snapshot().picks;
    // Feeds in a deliberately different order than the picks were made.
    Object.entries(leftPicks)
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .forEach(([peerId, championId]) => right.applyRemotePick(peerId, championId));
    Object.entries(rightPicks)
        .sort((a, b) => Number(a[0]) - Number(b[0]))
        .forEach(([peerId, championId]) => left.applyRemotePick(peerId, championId));
    left.snapshot().confirmed.forEach((peerId) => right.applyConfirm(peerId));
    right.snapshot().confirmed.forEach((peerId) => left.applyConfirm(peerId));
}

check("a lone player must pick and confirm before the phase completes", () => {
    const pick = createChampionPick({ localPeerId: 1, peerIds: [1] });
    assert.equal(pick.isComplete(), false);
    assert.equal(pick.selectLocal("fire_swordsman").ok, true);
    assert.equal(pick.isComplete(), false);
    assert.equal(pick.confirmLocal().ok, true);
    assert.equal(pick.isComplete(), true);
});

check("confirmed pick cannot be stolen by another player", () => {
    const one = createChampionPick({ localPeerId: 1, peerIds: [1, 2] });
    one.selectLocal("ice_scepter");
    one.confirmLocal();
    const two = createChampionPick({ localPeerId: 2, peerIds: [1, 2] });
    two.applyRemotePick(1, "ice_scepter");
    two.applyConfirm(1);
    assert.equal(two.selectLocal("ice_scepter").reason, "taken");
    assert.equal(two.selectLocal("wind_archer").ok, true);
});

check("an unconfirmed pick is taken by the smaller peerId", () => {
    const two = createChampionPick({ localPeerId: 2, peerIds: [1, 2] });
    two.selectLocal("rock_guardian");
    two.applyRemotePick(1, "rock_guardian");
    assert.equal(two.ownerOf("rock_guardian"), 1);
    assert.equal(two.localPick, null, "peer 2 lost the champion and must pick again");
    assert.equal(two.selectLocal("rock_guardian").reason, "taken");
});

check("a same-champion race resolves to the smaller peerId on both sides", () => {
    const one = createChampionPick({ localPeerId: 1, peerIds: [1, 2] });
    const two = createChampionPick({ localPeerId: 2, peerIds: [1, 2] });
    one.selectLocal("lightning_hammer");
    two.selectLocal("lightning_hammer");
    exchange(one, two, 1, 2);
    assert.equal(one.ownerOf("lightning_hammer"), 1);
    assert.equal(two.ownerOf("lightning_hammer"), 1);
    assert.equal(one.localPick, "lightning_hammer");
    assert.equal(two.localPick, null, "the larger peerId must pick again");
    assert.ok(two.takeNotices().some((notice) => notice.includes("重新选择")));
});

check("snapshot merge is independent of entry order", () => {
    const one = createChampionPick({ localPeerId: 1, peerIds: [1, 2, 3] });
    one.selectLocal("sand_wanderer");
    const two = createChampionPick({ localPeerId: 2, peerIds: [1, 2, 3] });
    // The snapshot also carries peer 1's entry; a client never overwrites its
    // own pick from a snapshot, so `one` keeps its local record.
    one.applySnapshot({ picks: { 3: "gold_maul", 1: "sand_wanderer" }, confirmed: [1, 3] });
    two.applySnapshot({ picks: { 1: "sand_wanderer", 3: "gold_maul" }, confirmed: [3, 1] });
    assert.deepEqual(one.snapshot().picks, { 1: "sand_wanderer", 3: "gold_maul" });
    assert.deepEqual(two.snapshot().picks, { 1: "sand_wanderer", 3: "gold_maul" });
    assert.deepEqual(new Set(two.snapshot().confirmed), new Set([1, 3]));
});

check("confirmation is only counted for a player that owns a champion", () => {
    const pick = createChampionPick({ localPeerId: 1, peerIds: [1, 2] });
    pick.applyConfirm(2);
    assert.equal(pick.snapshot().confirmed.length, 0);
    pick.applyRemotePick(2, "time_warden");
    pick.applyConfirm(2);
    assert.deepEqual(pick.snapshot().confirmed, [2]);
});

check("a finished phase ignores late packets", () => {
    const pick = createChampionPick({ localPeerId: 1, peerIds: [1] });
    pick.selectLocal("soul_lantern");
    pick.confirmLocal();
    pick.finish();
    pick.applyRemotePick(2, "rock_guardian");
    pick.applyConfirm(2);
    assert.deepEqual(pick.snapshot().picks, { 1: "soul_lantern" });
    assert.equal(pick.snapshot().confirmed.length, 1);
});

check("re-picking clears the local confirmation", () => {
    const pick = createChampionPick({ localPeerId: 1, peerIds: [1] });
    pick.selectLocal("poison_alchemist");
    pick.confirmLocal();
    assert.equal(pick.isComplete(), true);
    assert.equal(pick.selectLocal("forest_sage").ok, true);
    assert.equal(pick.isComplete(), false);
    assert.equal(pick.localPick, "forest_sage");
});

let failed = 0;
checks.forEach((item) => {
    console.log(`${item.ok ? "PASS" : "FAIL"}  ${item.name}`);
    if (!item.ok) failed += 1;
});
console.log(`\n${checks.length - failed}/${checks.length} checks passed`);
if (failed) process.exit(1);
