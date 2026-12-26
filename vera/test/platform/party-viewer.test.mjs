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
// (on every relay: nothing here repeats a hello that went out where nobody listened yet, as the half-second check does)
const connected = (d) => until(() => d.party.links.length > 0 && d.party.links.every((l) => l.up), "connected");
// (each says it's there until both know: the half-second check does that in the app)
const together = (a, b) => until(() => {
  if (a.party.peers.size === 1 && b.party.peers.size === 1) return true;
  a.party.sendPresence(true);
  b.party.sendPresence(true);
  return false;
}, "both in the party");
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
      await together(d, friend);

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
    const gone = { list: [VIEWERS.list[1]], current: "kim" };
    d.store.data.viewers.v = gone;
    await d.party.tick();
    assert.equal(d.phone.state().active, false);
    d.store.data.viewers.v = structuredClone(VIEWERS);
    const going = d.phone.join("ABCDEFGH2345", "Sam");
    d.store.data.viewers.v = gone;
    await going;
    assert.equal(d.phone.state().active, false, "nor does a join end in one");
    assert.equal(d.phone.state().connecting, false);
  });

  // (the real sync, with one answer from the account)
  const synced = async (d, list, removed) => {
    d.cloudSync.merge([{ k: "viewers", t: Date.now() + 1000, v: { list, removed } }]);
  };

  test("the viewer is deleted on another device while their party is being joined, also one with an age limit", async () => {
    for (const kids of [0, 7]) {
      const sam = { ...VIEWERS.list[0], ...(kids ? { kids } : {}) };
      for (const started of [false, true]) {
        const d = device({ viewers: { ...VIEWERS, list: [sam, VIEWERS.list[1]] } });
        const going = d.phone.join("ABCDEFGH2345", "Sam");
        if (started) await going;
        await synced(d, [VIEWERS.list[1]], ["sam"]);
        assert.equal(d.phone.state().active || d.phone.state().connecting, false, `kids ${kids}, started ${started}`);
        await going;
        assert.equal(d.phone.state().active, false);
        d.party.leave(true);
      }
    }
  });

  test("a new party's key goes to its viewer when Stremio's list gives them another id meanwhile, and never back after signing out", async () => {
    const d = device();
    const going = d.phone.start("Sam");
    d.cloudSync.rekey({ sam: "sam2" });
    d.store.data.viewers.v = { list: [{ id: "sam2", name: "Sam", colour: "#111" }, VIEWERS.list[1]], current: "sam2" };
    d.viewers.veraHere("sam2");
    await going;
    assert.equal(d.party.creator, true);
    assert.deepEqual(JSON.parse(d.local.get("dxParty.keys")).map((k) => k.viewer), ["sam2"]);
    for (const go of [() => d.phone.start("Sam"), () => d.phone.join("ABCDEFGH2345", "Sam")]) {
      const late = go();
      d.cloudSync.switchAccount({ signOut: true });
      await late;
      await settled();
      assert.equal(d.local.has("dxParty.keys"), false);
    }
  });

  test("a key or a short room's id from before doesn't make the next viewer someone else", async () => {
    const d = device();
    await d.phone.start("Sam");
    const room = d.phone.state().code;
    const keys = JSON.parse(d.local.get("dxParty.keys")).map(({ viewer, ...k }) => k);
    d.local.set("dxParty.keys", JSON.stringify(keys));
    d.viewers.select("kim");
    await d.phone.join(room, "Kim");
    assert.equal(d.party.creator, false);

    await d.phone.join("ABCDEFGH23", "Kim");
    const kim = d.party.me;
    await d.phone.join("ABCDEFGH23", "Kim");
    assert.equal(d.party.me, kim);
    d.viewers.select("sam");
    await d.phone.join("ABCDEFGH23", "Sam");
    assert.notEqual(d.party.me, kim);
    d.party.leave(true);
  });

  test("twelve parties of one viewer don't cost another their place as host", async () => {
    const d = device();
    await d.phone.start("Sam");
    const room = d.phone.state().code;
    d.viewers.select("kim");
    for (let i = 0; i < 13; i++) await d.phone.start("Kim");
    assert.equal(JSON.parse(d.local.get("dxParty.keys")).filter((k) => k.viewer === "kim").length, 12);
    d.viewers.select("sam");
    await d.phone.join(d.rejoinCode(), "Sam");
    assert.equal(d.phone.state().code, room);
    assert.equal(d.party.creator, true);
    d.party.leave(true);
  });

  test("a goodbye is signed by who said it, and doesn't take away someone who came back", async () => {
    const socket = relay();
    // (signing takes a moment here: by then the next one is in the party)
    const subtle = new Proxy(crypto.subtle, {
      get: (t, k) => (k === "sign" ? async (...a) => { await wait(150); return t.sign(...a); } : t[k].bind(t)),
    });
    const d = device({ socket, keys: { subtle, getRandomValues: (a) => crypto.getRandomValues(a) } });
    const friend = device({ socket });
    await friend.phone.start("Ana");
    await connected(friend);
    const room = friend.phone.state().code;
    await d.phone.join(room, "Sam");
    await together(d, friend);
    // Sam leaves and Kim is in the same party at once: Sam's goodbye still counts
    const sam = d.party.me;
    d.viewers.select("kim");
    await d.phone.join(room, "Kim");
    await until(() => !friend.party.peers.has(sam), "Sam is gone");
    // Kim is back in a new session when the goodbye of the last one arrives
    await until(() => { d.party.sendPresence(true); return friend.party.peers.has(d.party.me); }, "Kim is there");
    const kim = d.party.me;
    friend.party.handle({ type: "bye", from: kim, sid: "the last one" });
    assert.equal(friend.party.peers.has(kim), true);
    friend.party.handle({ type: "bye", from: kim, sid: d.party.sid });
    assert.equal(friend.party.peers.has(kim), false);
    d.party.leave(true);
    friend.party.leave(true);
  });

  test("Watch party turned off: out of the party, and a start on its way is called off", async () => {
    const d = device();
    await d.phone.start("Sam");
    d.settings.watchParty = false;
    d.watchParty.ensure();
    assert.equal(d.phone.state().active, false);
    const going = d.phone.start("Sam");
    d.watchParty.ensure();
    await going;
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
