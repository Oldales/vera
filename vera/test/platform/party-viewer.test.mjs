// A watch party belongs to the viewer who joined it (vera/proofs/PartySpec.lean section 7). The plugin's own party,
// viewers and Stremio profile code runs here on one or two made-up devices over a made-up relay: real keys, real
// messages, no network.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, test } from "node:test";
import { repoRoot, runWithApiKeys } from "../repo.mjs";

const source = readFileSync(resolve(repoRoot, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
const fixture = JSON.parse(readFileSync(resolve(repoRoot, "vera/test/fixtures/party-spec.json"), "utf8"));
const pick = (from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a);
  assert.ok(a > 0 && b > a, from);
  return source.slice(a, b);
};
const code = [
  pick("  const watchParty = (() => {", "\n  // ---------------------------------------------------------------------------\n  // Main loop"),
  pick("  const DATA_FILE", "\n  // ---------------------------------------------------------------------------\n  // Viewers on every device"),
  pick("  const SYNC_ENDPOINT", "  const syncMerge = {"),
  pick("  const syncMerge = {", "  const cloudSync = {"),
  pick("  const cloudSync = {", "\n  // ---------------------------------------------------------------------------\n  // Viewers"),
  pick("  const viewers = {", "/* VERA:END vera/profiles/stremio.js */"),
].join("\n");

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(what, label) {
  for (let i = 0; i < 300; i++) {
    if (what()) return;
    await wait(10);
  }
  assert.fail(`never: ${label}`);
}

// A relay that speaks just enough MQTT for MqttLink
function relay() {
  const rooms = new Map();
  return class {
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      setTimeout(() => { this.readyState = 1; this.onopen?.(); }, 0);
    }
    hear(bytes) { setTimeout(() => { if (this.readyState === 1) this.onmessage?.({ data: Uint8Array.from(bytes).buffer }); }, 0); }
    send(raw) {
      const bytes = new Uint8Array(raw);
      const type = bytes[0] >> 4;
      let at = 1;
      while (bytes[at++] & 128) { /* the length */ }
      const topicAt = (i) => `${this.url} ${new TextDecoder().decode(bytes.slice(i + 2, i + 2 + ((bytes[i] << 8) | bytes[i + 1])))}`;
      if (type === 1) this.hear([0x20, 2, 0, 0]);
      else if (type === 8) {
        this.room = topicAt(at + 2);
        if (!rooms.has(this.room)) rooms.set(this.room, new Set());
        rooms.get(this.room).add(this);
        this.hear([0x90, 3, 0, 1, 0]);
      } else if (type === 3) for (const other of rooms.get(topicAt(at)) || []) if (other !== this) other.hear(bytes);
    }
    close() {
      this.readyState = 3;
      rooms.get(this.room)?.delete(this);
    }
  };
}

const PROFILES = [{ _id: "sam", name: "Sam", isMaster: true, selected: true }, { _id: "kim", name: "Kim" }];
const VIEWERS = { list: [{ id: "sam", name: "Sam", colour: "#111" }, { id: "kim", name: "Kim", colour: "#222" }], current: "sam" };

function device({ socket = relay(), viewers = VIEWERS, before = {}, keys = crypto } = {}) {
  const local = new Map(Object.entries({
    profile: JSON.stringify({ auth: { key: "key-u1", user: { _id: "u1" } } }), "dxbi.syncAccount": "u1", ...before,
  }));
  const noop = () => {};
  const said = [];
  const localStorage = {
    getItem: (k) => (local.has(k) ? local.get(k) : null),
    setItem: (k, v) => local.set(k, String(v)),
    removeItem: (k) => local.delete(k),
    key: (i) => [...local.keys()][i] ?? null,
    get length() { return local.size; },
  };
  const ctx = {
    __VERA_TARGET__: "mobile",
    __VERA_SYNC_ENDPOINT__: "https://sync.example.test/sync",
    PLUGIN_KEY: "dxbi",
    IN_TV: true,
    settings: { profileSync: false, watchParty: true },
    window: { __dxbiTv: { partyVideo: true, partyToast: (text) => said.push(text) } },
    localStorage,
    viewerLibrary: { switched: noop, forget: noop, refresh: noop },
    whoIsWatching: { el: null, render: noop },
    hero: { reset: noop },
    restrict: { apply: noop, unlocked: false },
    stats: { load: noop, flush: noop, last: 0 },
    playback: { applied: null },
    sharedSettings: { apply: noop, switched: noop },
    core: () => ({ getState: async () => null, dispatch: () => false }),
    VIEWER_COLOURS: ["#111", "#222", "#333"],
    fetch: async () => { throw new Error("offline"); },
    WebSocket: socket,
    AbortSignal, JSON, Object, Array, Map, Set, Number, String, Math, Promise, RegExp, Error, Date,
    Uint8Array, TextEncoder, TextDecoder, crypto: keys, atob, btoa,
    setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref(); return t; },
    clearTimeout, setInterval: () => 0, clearInterval: noop,
    currentRoute: () => ({ name: "board", params: [] }),
    log: noop, scheduleSync: noop, applyAccent: noop,
  };
  runWithApiKeys(`${code}\nObject.assign(this, { watchParty, store, cloudSync, viewers, veraStremio });`, ctx);
  ctx.store.data.viewers = { t: 1, v: structuredClone(viewers) };
  const { party, phone } = ctx.watchParty;
  return { ...ctx, party, phone, local, said, rejoinCode: () => phone.state().lastCode };
}
const connected = (d) => until(() => d.phone.state().connected, "connected");
// (long enough for a start still on its way to finish: it makes a key and derives the room)
const settled = () => wait(400);

const SWITCHES = [
  ["Vera's own viewers", VIEWERS, (d, id) => d.viewers.select(id)],
  ["Stremio's profiles", { list: PROFILES.map((p) => ({ id: p._id, name: p.name, colour: "#111", stremioId: p._id })), current: "sam" },
    (d, id) => d.veraStremio.reconcile(PROFILES.map((p) => ({ ...p, selected: p._id === id })))],
];

for (const [name, viewers, choose] of SWITCHES) {
  describe(`${name}: a party stays with the viewer who joined it`, () => {
    test("another viewer isn't in it, the friends see them go, and only its own viewer is offered to rejoin", async () => {
      const socket = relay();
      const d = device({ viewers, socket });
      const friend = device({ socket });
      await d.phone.start("Sam");
      await connected(d);
      const room = d.phone.state().code;
      await friend.phone.join(room, "Ana");
      await until(() => friend.party.peers.size === 1 && d.party.peers.size === 1, "both in the party");

      d.phone.say("hello");
      assert.equal(d.phone.state().chat.length, 1);

      choose(d, "kim");
      assert.equal(d.viewers.current().id, "kim");
      assert.equal(d.phone.state().active, false, "Kim isn't in Sam's party");
      assert.equal(d.rejoinCode(), null, "Kim isn't offered Sam's code");
      assert.equal(d.local.get("dxParty.name"), "Kim");
      assert.deepEqual(d.said.slice(-1), ["You left the watch party when you switched profiles"]);
      await until(() => friend.party.peers.size === 0, "the friend sees Sam leave at once, not after 20 s");

      assert.equal(d.phone.state().chat.length, 0, "nor what was said there");

      choose(d, "sam");
      assert.equal(d.phone.state().active, false);
      assert.equal(d.rejoinCode(), room, "Sam can go back");
      friend.party.leave(true);
    });

    test("another viewer who joins the same party is themselves there, and its host comes back as the host", async () => {
      const d = device({ viewers });
      await d.phone.start("Sam");
      const room = d.phone.state().code;
      const sam = d.party.me;
      choose(d, "kim");
      await d.phone.join(room, "Kim");
      assert.equal(d.party.creator, false);
      assert.notEqual(d.party.me, sam);
      choose(d, "sam");
      await d.phone.join(room, "Sam");
      assert.equal(d.party.creator, true);
      assert.equal(d.party.me, sam);
      d.party.leave(true);
    });

    test("choosing the same viewer again keeps the party", async () => {
      const d = device({ viewers });
      await d.phone.start("Sam");
      await connected(d);
      const room = d.phone.state().code;
      choose(d, "sam");
      d.viewers.veraHere("sam");
      assert.equal(d.phone.state().code, room);
      assert.equal(d.phone.state().connected, true);
      d.party.leave(true);
    });

    test("a start or a join still on its way doesn't put the next viewer in a party", async () => {
      for (const go of [(d) => d.phone.start("Sam"), (d) => d.phone.join("ABCDEFGH2345", "Sam")]) {
        const d = device({ viewers });
        const going = go(d);
        assert.equal(d.phone.state().connecting, true);
        choose(d, "kim");
        assert.equal(d.phone.state().connecting, false);
        await going;
        await settled();
        assert.equal(d.phone.state().active, false);
        assert.equal(d.rejoinCode(), null);
        assert.equal(d.local.get("dxParty.name"), "Kim");
        // (and Kim's own party isn't disturbed by the one called off)
        const late = go(d);
        choose(d, "sam");
        await d.phone.start("Sam");
        await late;
        await connected(d);
        assert.equal(d.party.creator, true);
        assert.equal(d.party.self.id, d.party.me);
        d.party.leave(true);
      }
    });
  });
}

describe("the other ways a viewer changes", () => {
  test("the viewer in the party is deleted here", async () => {
    const d = device();
    await d.phone.start("Sam");
    d.viewers.remove("sam");
    assert.equal(d.viewers.current().id, "kim");
    assert.equal(d.phone.state().active, false);
    assert.doesNotMatch(`${d.local.get("dxParty.lastCodes")}${d.local.get("dxParty.keys")}`, /sam/);
  });

  test("the viewer in the party is deleted on another device: the next look at the party ends it", async () => {
    const d = device();
    await d.phone.start("Sam");
    d.store.data.viewers.v = { list: [VIEWERS.list[1]], current: "kim" };
    await d.party.tick();
    assert.equal(d.phone.state().active, false);
  });

  test("sync gives the same person another id: the party and the code stay theirs", async () => {
    const d = device();
    await d.phone.start("Sam");
    const room = d.phone.state().code;
    d.cloudSync.rekey({ sam: "sam2" });
    d.store.data.viewers.v = { list: [{ id: "sam2", name: "Sam", colour: "#111" }, VIEWERS.list[1]], current: "sam2" };
    d.viewers.veraHere("sam2");
    assert.equal(d.phone.state().code, room);
    assert.equal(d.rejoinCode(), room);
    d.party.leave(true);
    await d.phone.join(room, "Sam");
    assert.equal(d.party.creator, true, "still the host");
    d.party.leave(true);
  });

  test("another account, or signing out: out of the party, and no code is left", async () => {
    const d = device();
    await d.phone.start("Sam");
    d.cloudSync.switchAccount({ signOut: true });
    assert.equal(d.phone.state().active, false);
    assert.equal(d.rejoinCode(), null);
    assert.equal(d.local.has("dxParty.lastCodes"), false);
    const going = d.phone.start("Sam");
    d.cloudSync.switchAccount();
    await going;
    await settled();
    assert.equal(d.phone.state().active, false);
    assert.equal(d.rejoinCode(), null);
  });

  test("the code saved before codes were kept per viewer is let go: nobody knows whose it was", () => {
    const d = device({ before: { "dxParty.lastCode": "ABCDEFGH2345" } });
    assert.equal(d.rejoinCode(), null);
    assert.equal(d.local.has("dxParty.lastCode"), false);
  });

  test("a start that fails says so and doesn't stay on its way", async () => {
    let broken = true;
    const subtle = new Proxy(crypto.subtle, {
      get: (t, k) => (k === "generateKey" && broken ? async () => { throw new Error("no keys"); } : t[k].bind(t)),
    });
    const d = device({ keys: { subtle, getRandomValues: (a) => crypto.getRandomValues(a) } });
    await assert.rejects(d.phone.start("Sam"), /no keys/);
    assert.equal(d.phone.state().connecting, false);
    await assert.rejects(d.phone.join("ABCDEFGH2345", "Sam"), /no keys/);
    assert.equal(d.phone.state().connecting, false);
    broken = false;
    await d.phone.start("Sam");
    await connected(d);
    d.party.leave(true);
  });
});

test("Join says how it went, and the party's video goes by its id", async () => {
  const d = device();
  assert.equal(await d.phone.rejoin(), "nothing");
  await d.phone.start("Sam");
  d.party.state = { rev: 1, by: "x", at: 0, t: 0, playing: false, media: { type: "movie", metaId: "tt99999901", videoId: "tt99999901", title: "" } };
  assert.equal(d.phone.state().media.videoId, "tt99999901");
  // (there is no page here to look for a stream on)
  assert.equal(await d.phone.rejoin(), "failed");
  Object.assign(d.restrict, { kidsAge: () => 7, decide: async () => false });
  assert.equal(await d.phone.rejoin(), "notAllowed");
  d.party.leave(true);
});

test("PartySpec.lean's cases: whatever order viewers, starts and leaves come in", async () => {
  assert.ok(fixture.viewer.length >= 300);
  // (the room's key takes 150,000 rounds on purpose; one is enough here)
  const subtle = new Proxy(crypto.subtle, {
    get: (t, k) => (k === "deriveBits" ? (how, ...rest) => t.deriveBits({ ...how, iterations: 1 }, ...rest) : t[k].bind(t)),
  });
  const d = device({ keys: { subtle, getRandomValues: (a) => crypto.getRandomValues(a) } });
  for (const c of fixture.viewer) {
    d.party.leave(true);
    d.viewers.select("sam");
    d.local.delete("dxParty.lastCodes");
    const codes = [];
    let going = [];
    const id = (n) => (n === 1 ? "sam" : "kim");
    for (const ev of c.events) {
      if (ev === "choose1" || ev === "choose2") d.viewers.select(id(Number(ev.slice(-1))));
      else if (ev === "leave") d.phone.leave();
      else if (ev === "begin") {
        codes.push(`ABCDEFGH${["2345", "2346", "2347", "2348", "2349"][codes.length]}`);
        going.push(d.phone.join(codes.at(-1), "Someone"));
      } else {
        await Promise.all(going);
        going = [];
      }
    }
    const label = JSON.stringify(c);
    assert.equal(d.party.active, c.party !== null, label);
    if (c.party !== null) assert.equal(d.party.viewer, id(c.party), label);
    assert.equal(d.viewers.current().id, id(c.current), label);
    const saved = JSON.parse(d.local.get("dxParty.lastCodes") || "{}");
    for (const n of [1, 2]) assert.equal(saved[id(n)] ?? null, c.last[n - 1] === null ? null : codes[c.last[n - 1]], label);
    await Promise.all(going);
  }
});
