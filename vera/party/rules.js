// Pure Watch Party rules — 1:1 with vera/proofs/PartySpec.lean (REV 145).
// Directly importable as an ES module and synced into dxbi.plugin.js.

const clampRate = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

export const partyRules = {
  // Host, mods, or everyone if the host opened it up. With the host away the mods carry on; with
  // nobody left in charge the party's stand-in host keeps it going.
  mayControl({ id, owner, ownerHere, open, mods, online, host }) {
    if (id === owner || open || mods.includes(id)) return true;
    if (ownerHere) return false;
    return !online.some((other) => mods.includes(other)) && id === host;
  },
  // The host removes anyone; a mod removes viewers only
  mayRemove({ by, target, owner, mods }) {
    if (target === owner || by === target) return false;
    return by === owner || (mods.includes(by) && !mods.includes(target));
  },
  // Pretending to buffer would pause everybody, so a viewer gets a few waits
  mayWait(times, now) {
    return times.filter((t) => now - t < 300000).length < 3;
  },
  // (REV 145: the rules below are vera/proofs/PartySpec.lean's, one for one; vera/test/party-spec.test.mjs replays
  // the proof's cases against them)
  // The newest timeline: (rev ↑, author ↓, anchor ↑), a strict total order, so every peer keeps the same one in
  // whatever order the relays deliver (converge). Before, a re-anchor at the same position (a stall) didn't count,
  // and two peers could keep different timelines from the same two messages (doc_old_order_matters)
  newer(a, b) {
    if (!b) return true;
    if (a.rev !== b.rev) return a.rev > b.rev;
    if (a.by !== b.by) return a.by < b.by;
    return a.at > b.at;
  },
  // The stand-in host, the same on every device that sees the same people (host_agrees): the creator, else the
  // earliest mod (owned parties: mods), else the earliest member
  hostOf(members, mods) {
    const creator = members.find((m) => m.creator);
    if (creator) return creator.id;
    const all = [...members].sort((a, b) => a.joinedAt - b.joinedAt || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const mod = all.find((m) => mods.includes(m.id));
    return all.length ? (mod || all[0]).id : null;
  },
  // What a newer title from the host does here: nothing for the host, with Follow off or when it's already playing
  // here ("stay": no close and reopen, no_reopen_same); under a player that's open, the lookup holds it ("hold");
  // otherwise its title page opens ("detail")
  followPlan({ host, followOn, here, playerOpen, target }) {
    if (host || !followOn) return "stay";
    if (here === target) return "stay";
    return playerOpen ? "hold" : "detail";
  },
  // A follow that found nothing, timed out, failed or was overtaken: back to the player still open underneath
  // (party_never_closes_player), or the title page when nothing was playing
  missPlan(held) {
    return held ? "restore" : "detail";
  },
  // The host's waits for someone loading: pause, resume once everyone's ready, and carry on without them after 25 s
  // (wait_ends)
  waitStep({ playing, waiting, stalled, everyoneReady, since, now }) {
    if (stalled > 0 && playing) return "pause";
    if (waiting && !playing) return everyoneReady ? "resume" : now - since > 25000 ? "giveup" : "none";
    return "none";
  },
  // Drift is eased out at 0.9× to 1.1× (nudge_bounds), and any speed the party set is put back to 1× (nudge_resettable).
  // The ends count too: the native player reports 1.1 as 1.100000023841858
  nudge(diff) {
    return 1 - clampRate(diff, -1.25, 1.25) * 0.08;
  },
  ownRate(rate) {
    return rate !== 1 && rate >= 0.9 - 1e-6 && rate <= 1.1 + 1e-6;
  },
};
