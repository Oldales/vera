// Copies of one release (vera/patch.mjs section 26), in dx.bi's picker as built: of two copies of the
// release ranked first, the smaller is taken; different releases are ranked as before.
//   VERA_BUILD=<dx.bi checkout after vera/patch.mjs> node --test "vera/test/*.test.mjs"
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, test } from "node:test";
import vm from "node:vm";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

const root = (process.env.VERA_BUILD || _veraRepoRoot) ? resolve((process.env.VERA_BUILD || _veraRepoRoot)) : null;
const pluginPath = root && join(root, "dxbi.plugin.js");
const source = root && existsSync(pluginPath) ? readFileSync(pluginPath, "utf8") : "";
const skip = !root ? "VERA_BUILD not set" : false;
if (root) assert.ok(source.includes("this.compareHead(a, b, options)"), `VERA_BUILD has no unified section 26 comparator: ${pluginPath}`);

function plugin(settings) {
  const part = (from, to) => {
    const a = source.indexOf(from), b = source.indexOf(to, a);
    assert.ok(a > 0 && b > a, `dx.bi changed its plugin: ${from.trim()} not found`);
    return source.slice(a, b);
  };
  return vm.runInNewContext(`${part("  const FLAG_LANG = {", "  const streamTools = {")}\n${part("    function streamHints(stream) {", "    const local = {")}\n({ describeStream, veraPick, streamHints })`,
    { settings, window: {}, store: { get: (k, d) => d, set: () => {} }, viewers: { key: (k) => k }, quickPlay: { remember: () => {} } });
}

describe("copies of one release (picker)", { skip }, () => {
  const { describeStream, veraPick, streamHints } = skip ? {} : plugin({ veraMaxRate: "25", veraHdrScreen: "no" });
  // an AIOStreams-style stream: ready, 1080p, its size and bitrate in the description
  const mk = (filename, gb, mbps, { ready = true, res = "FHD", flags = "🇬🇧", codec = "AVC" } = {}) => {
    const st = {
      name: `${ready ? "⚡ " : ""}${res}\n⌜ᴡᴇʙ-ᴅʟ⌟`,
      description: `🎞️ ${codec}\n📦 ${gb} GB · ${mbps} ᴹᵇᵖˢ\n🛠️ [TB] Torrentio\n🔊 ${flags}`,
      behaviorHints: { filename },
    };
    return { st, torrent: false, d: describeStream(st.name, `${st.name}\n${st.description}`), hint: streamHints(st) };
  };
  const opts = { limit: Infinity, fallback: "best", torrents: true };

  test("two copies of the same release, both ready: the smaller", () => {
    const big = mk("Show.S01E02.1080p.AMZN.WEB-DL.DDP5.1.H.264-NTb.mkv", 6.3, 14.9);
    const small = mk("Show.S01E02.1080p.AMZN.WEB-DL.DDP5.1.H.264-NTb.mkv", 5.9, 13.9);
    assert.ok(big.d.size > small.d.size, "the sizes are read");
    assert.equal(veraPick.best([big, small]), small);
    assert.equal(veraPick.best([small, big]), small);
    assert.equal(veraPick.choose([big, small], null, opts).item, small);
  });

  test("different releases are ranked as before (the copy rule doesn't reach them)", () => {
    const a = mk("Show.S01E02.1080p.AMZN.WEB-DL.DDP5.1.H.264-NTb.mkv", 6.3, 14.9);
    const b = mk("Show.S01E02.1080p.NF.WEB-DL.DDP5.1.H.264-FLUX.mkv", 3.1, 7.4);
    const before = [a, b].sort((x, y) => veraPick.rank(y.d) - veraPick.rank(x.d))[0];
    assert.equal(veraPick.best([a, b]), before);
  });

  test("a smaller copy that isn't ready doesn't replace a ready one", () => {
    const ready = mk("Film.2024.1080p.AMZN.WEB-DL.H.264-NTb.mkv", 8, 10);
    const notReady = mk("Film.2024.1080p.AMZN.WEB-DL.H.264-NTb.mkv", 6, 8, { ready: false });
    assert.equal(veraPick.best([ready, notReady]), ready);
  });

  test("unwanted extra dub bloat loses to a clean copy, while wanted dual audio is kept", () => {
    const dual = mk("Film.2024.1080p.AMZN.WEB-DL.H.264-NTb.mkv", 8, 10, { flags: "🇬🇧 · 🇫🇷" });
    const single = mk("Film.2024.1080p.AMZN.WEB-DL.H.264-NTb.mkv", 7.5, 9.4, { flags: "🇬🇧" });
    assert.notDeepEqual([...dual.d.langs].sort(), [...single.d.langs].sort(), "the languages are read");
    // Default desired language is English: French dub adds bloat with no visual benefit, so clean single wins
    assert.equal(veraPick.best([dual, single]), single);
    // When French is desired too, dual is not penalized as bloat (and 10 > 9.4 keeps it competitive or ahead when bitrate differs)
    const jpDual = mk("Anime.S01E01.1080p.WEB-DL.H.264-SubsPlease.mkv", 1.4, 7.8, { flags: "🇯🇵 · 🇬🇧" });
    const enOnly = mk("Anime.S01E01.1080p.WEB-DL.H.264-Dub.mkv", 1.35, 7.6, { flags: "🇬🇧" });
    assert.equal(veraPick.best([jpDual, enOnly], { desiredLangs: ["Japanese"] }), jpDual);
  });

  test("a much smaller one (under 85%) is another encode, not a copy", () => {
    const a = mk("Film.2024.1080p.AMZN.WEB-DL.H.264-NTb.mkv", 8, 10);
    const b = mk("Film.2024.1080p.AMZN.WEB-DL.H.264-NTb.mkv", 6, 7.5);
    const top = [a, b].sort((x, y) => veraPick.rank(y.d) - veraPick.rank(x.d))[0];
    assert.equal(veraPick.best([a, b]), top);
  });

  test("uncached ones (torrents waiting on seeds): the order as before", () => {
    const a = mk("Film.2024.1080p.AMZN.WEB-DL.H.264-NTb.mkv", 8, 10, { ready: false });
    const b = mk("Film.2024.1080p.AMZN.WEB-DL.H.264-NTb.mkv", 7.5, 9.4, { ready: false });
    a.d.seeds = 300; b.d.seeds = 0;
    assert.equal(veraPick.best([a, b]), veraPick.best([b, a]));
    assert.equal(veraPick.best([b, a]).d.seeds, 300);
  });

  test("a file name with no release group: the order as before", () => {
    const a = mk("Film 2024 1080p.mkv", 8, 10);
    const b = mk("Film 2024 1080p.mkv", 6, 8);
    const before = [a, b].sort((x, y) => veraPick.rank(y.d) - veraPick.rank(x.d))[0];
    assert.equal(veraPick.best([a, b]), before);
  });
});
