// The next episode goes on in the language that was heard, also when its sound came from another copy than the video
// (BorrowAudioSpec.lean, keptLanguages). The plugin as built: what the player told at the close goes into the series' choice
// (veraLast.closed, quickPlay.remember), and the picker chooses the next episode with that (quickPlay.memory, selectStreams).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, test } from "node:test";
import vm from "node:vm";
import { VERA_AUDIO_NAMES } from "../../playback/borrow-audio.js";
import { endPlaybacks, pagePlayback } from "../page-playback.mjs";
import { repoRoot } from "../repo.mjs";

const source = readFileSync(join(repoRoot, "dxbi.plugin.js"), "utf8").replace(/\r\n/g, "\n");
const part = (from, to) => {
  const a = source.indexOf(from), b = source.indexOf(to, a + from.length);
  assert.ok(a >= 0 && b > a, `plugin block ${from.trim()}`);
  return source.slice(a, b);
};

const SHOW = "tt99999903";
const ENGLISH_4K = "Quiet.Harbour.S01E0N.2160p.WEB-DL.H265-AAA.mkv";
// (one whose name says so: to the picker, a name that gives no language may well have the viewer's own)
const SAYS_ENGLISH = "Quiet.Harbour.S01E0N.ENGLISH.2160p.WEB-DL.H265-AAA.mkv";
const FRENCH_1080 = "Quiet.Harbour.S01E0N.FRENCH.1080p.WEB-DL.H264-BBB.mkv";

function plugin({ viewer = "viewer1", memory = "series" } = {}) {
  const saved = new Map();
  const who = { id: viewer };
  const ctx = {
    settings: { veraMaxRate: "0", veraAdaptiveRate: false, veraHdrScreen: "yes", quickPlayMemory: memory },
    window: {},
    store: { get: (k, d) => (saved.has(k) ? JSON.parse(saved.get(k)) : d), set: (k, v) => saved.set(k, JSON.stringify(v)) },
    viewers: { key: (k) => `${who.id}.${k}`, current: () => who },
  };
  const api = vm.runInNewContext(`const quickPlay = {${part("    MEMORY_TTL_MS:", "    label: (d) =>")}};\n${part("  const FLAG_LANG = {", "  const streamTools = {")}
    ({ quickPlay, veraLast, veraStreamPicker, describeStream })`, ctx);
  const item = (file, episode) => {
    const filename = file.replace("0N", `0${episode}`);
    const st = { name: "[TB+] Addon", description: filename, url: `https://files.test/${filename}`, behaviorHints: { filename }, deepLinks: { player: `#/player/${filename}` } };
    return { st, addon: "Addon", torrent: false, hint: { filename, infoHash: null, bingeGroup: `addon|${/\d+p/.exec(filename)[0]}` }, d: api.describeStream(st.name, `${st.name}\n${filename}`) };
  };
  return {
    ...api, who, item, saved: () => JSON.parse(saved.get(`${who.id}.quickPlay`)),
    memory: () => api.quickPlay.memory(SHOW),
    /** Episode 1, tapped in the list, closed after a while as the page tells it */
    watched(file, opts) {
      api.veraLast.track(`${SHOW}:1:1`, SHOW, false, item(file, 1), true);
      return api.veraLast.closed(true, false, ...(opts ? [opts] : []));
    },
    nextEpisode(desiredLangs, english = ENGLISH_4K) {
      const items = [item(english, 2), item(FRENCH_1080, 2)];
      return api.veraStreamPicker.selectStreams({
        items, videoId: `${SHOW}:1:2`, metaId: SHOW, isMovie: false, options: { torrents: true, desiredLangs },
        memory: api.quickPlay.memory(SHOW), hints: { useLastStream: true },
      }).item.hint.filename;
    },
  };
}
const EN2 = ENGLISH_4K.replace("0N", "02"), FR2 = FRENCH_1080.replace("0N", "02");

describe("the next episode goes on in the language that was heard", () => {
  for (const [whose, desired, english] of [
    ["a viewer whose language is French", ["fra"], SAYS_ENGLISH],
    ["one whose language is English", ["eng"], SAYS_ENGLISH],
    ["one whose language is English, and a file that gives none", ["eng"], ENGLISH_4K],
  ]) {
    test(`French from another copy under an English 4K file, for ${whose}: a French copy next`, () => {
      const p = plugin();
      p.watched(english, { heard: "French" });
      assert.deepEqual([...p.memory().langs], ["French"]);
      assert.equal(p.nextEpisode(desired, english), FR2);
    });
  }

  test("no French copy of the next episode: keep French in memory and pick the same English release", () => {
    const p = plugin();
    p.watched(ENGLISH_4K, { heard: "French" });
    const items = [p.item(ENGLISH_4K, 2), p.item(ENGLISH_4K.replace("2160p", "720p"), 2)];
    assert.deepEqual([...p.memory().langs], ["French"]);
    const got = p.veraStreamPicker.selectStreams({ items, videoId: `${SHOW}:1:2`, metaId: SHOW, options: { torrents: true, desiredLangs: ["fra"] }, memory: p.memory(), hints: { useLastStream: true } });
    assert.equal(got.item.hint.filename, EN2);
  });

  test("nothing told (the video's own sound, a lost or switched off one, the iPhone, Windows): what the file's name says", () => {
    for (const opts of [undefined, {}, { heard: "" }, { heard: null }, { heard: " " }, { heard: ["French"] }]) {
      const p = plugin();
      p.watched(ENGLISH_4K, opts);
      const plain = p.item(ENGLISH_4K, 1).d.langs;
      assert.deepEqual([...p.memory().langs], [...plain], JSON.stringify(opts));
      assert.equal(p.nextEpisode(["eng"]), EN2);
    }
    const french = plugin();
    french.watched(FRENCH_1080);
    assert.deepEqual([...french.memory().langs], ["French"]);
    assert.equal(french.nextEpisode(["eng"]), FR2);
  });

  // (BorrowAudioSpec.lean, choiceAfter)
  test("sound picked under an episode that started by itself counts too, and only the language changes", () => {
    const auto = (p, opts) => {
      p.veraLast.track(`${SHOW}:1:1`, SHOW, false, p.item(ENGLISH_4K, 1), false);
      p.veraLast.closed(true, false, ...(opts ? [opts] : []));
    };
    const p = plugin();
    p.watched(SAYS_ENGLISH);
    const { t: _, ...chosen } = p.memory();
    auto(p);
    assert.deepEqual([...p.memory().langs], ["English"]);
    auto(p, { heard: "French" });
    const { t: _t, ...now } = p.memory();
    assert.deepEqual(JSON.parse(JSON.stringify(now)), { ...JSON.parse(JSON.stringify(chosen)), langs: ["French"] });
    assert.equal(p.nextEpisode(["eng"], SAYS_ENGLISH), FR2);
    // (nothing chosen for this series yet)
    const fresh = plugin();
    auto(fresh);
    assert.equal(fresh.memory(), null);
    auto(fresh, { heard: "French" });
    assert.equal(fresh.nextEpisode(["eng"], SAYS_ENGLISH), FR2);
    // (someone else's by the time it closes)
    fresh.veraLast.track(`${SHOW}:1:1`, SHOW, false, fresh.item(ENGLISH_4K, 1), false);
    fresh.who.id = "viewer2";
    fresh.veraLast.closed(true, false, { heard: "French" });
    assert.equal(fresh.memory(), null);
  });

  test("with one choice for everything, another show's file isn't saved under this one", () => {
    const p = plugin({ memory: "global" }), other = "tt99999904";
    p.watched(SAYS_ENGLISH);
    p.veraLast.track(`${other}:1:1`, other, false, p.item(ENGLISH_4K, 1), false);
    p.veraLast.closed(true, false, { heard: "French" });
    const { global, series } = p.saved();
    assert.deepEqual({ ...series[other], t: 0 }, { langs: ["French"], t: 0 });
    assert.deepEqual([series[SHOW].langs, global.langs, global.filename], [["English"], ["French"], SAYS_ENGLISH.replace("0N", "01")]);
  });

  test("another viewer by the time it closes: nothing is written for either", () => {
    const p = plugin();
    p.veraLast.track(`${SHOW}:1:1`, SHOW, false, p.item(ENGLISH_4K, 1), true);
    p.who.id = "viewer2";
    p.veraLast.closed(true, false, { heard: "French" });
    assert.equal(p.memory(), null);
    p.who.id = "viewer1";
    assert.equal(p.memory(), null);
  });

  test("every language the player can borrow is one the picker reads in a file's name", () => {
    const { veraStreamPicker } = plugin();
    const known = part("  const FLAG_LANG = {", "  const streamTools = {");
    for (const name of Object.keys(VERA_AUDIO_NAMES)) {
      assert.ok(known.includes(`"${name}"`) || known.includes(` ${name}:`), name);
      assert.equal(veraStreamPicker.pick.langMatch(name, name), true);
    }
  });

  test("Indian languages are read from a copy's name, and its subtitles aren't", () => {
    const p = plugin();
    const says = (name) => [...p.item(name, 1).d.langs].filter((l) => VERA_AUDIO_NAMES[l]);
    assert.deepEqual(says("Show.S01E0N.1080p.WEB-DL.[Tamil + Telugu + Hindi + Malayalam + Kannada].x264-AAA.mkv").sort(), ["Hindi", "Kannada", "Malayalam", "Tamil", "Telugu"]);
    assert.deepEqual(says("Show.S01E0N.1080p.WEB-DL.English.Urdu.Subs.Bengali.ESub.x264-AAA.mkv"), ["English"]);
  });
});

describe("the page passes on what the player heard", () => {
  afterEach(endPlaybacks);
  const HOUR = 3600000;
  const page = () => {
    const played = [];
    const h = pagePlayback({ type: "series", dx: { veraPlayed: (...args) => { played.push(args); return { manual: true }; } } });
    // (as long as it takes for a stream to count as played)
    const watched = async (hash) => {
      const a = await h.play(hash);
      Object.assign(h.session.getActive(), { veraPlayedMs: 60000 });
      return a;
    };
    return { h, played, watched };
  };

  test("told with a close that counts as played, and left out when the app says nothing", async () => {
    for (const [fields, opts] of [
      [{ veraHeard: "French" }, [{ heard: "French" }]],
      [{}, []],
      [{ veraHeard: "" }, []],
      [{ veraHeard: 7 }, []],
    ]) {
      const { h, played, watched } = page();
      const a = await watched("#/player/a");
      await h.close(a, { timeMs: 600000, veraRendered: true, ...fields });
      assert.equal(JSON.stringify(played), JSON.stringify([[true, false, ...opts]]), JSON.stringify(fields));
    }
  });

  test("the native close passes the language to Play Next even for an automatic pick", async () => {
    let heard;
    const h = pagePlayback({ type: "series", dx: { phone: {
      veraNextPeek: (_id, opts) => { heard = opts.heard; return { hash: "#/player/next" }; },
      veraNextCommit: () => "#/player/next",
    } } });
    const a = await h.play("#/player/a");
    await h.close(a, { timeMs: 600000, veraRendered: true, next: true, veraHeard: "French" });
    assert.equal(heard, "French");
  });

  test("a stream that failed tells no language", async () => {
    const { h, played, watched } = page();
    const a = await watched("#/player/a");
    await h.close(a, { timeMs: 600000, veraRendered: true, veraHeard: "French", error: "the server refused it (HTTP 404)", veraFailed: "ERROR_CODE_IO_BAD_HTTP_STATUS" });
    assert.equal(JSON.stringify(played), JSON.stringify([[false, true, { kind: "gone" }]]));
  });

  test("Stremio's core on someone else's profile by then: nothing is told", async () => {
    const { h, played, watched } = page();
    const a = await watched("#/player/a");
    h.switchCore("p2", { vera: "v2" });
    await h.close(a, { timeMs: 600000, durationMs: HOUR, veraRendered: true, veraHeard: "French" });
    assert.deepEqual(played, []);
  });
});
