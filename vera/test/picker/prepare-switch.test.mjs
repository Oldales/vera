import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  PREPARED_SWITCH_MS,
  veraUrlHost,
  veraSourceKey,
  veraCompareSource,
  rankSourceCandidates,
  preparedSwitchUsable,
  prepareSwitchCandidate,
} from "../../picker/route-health.js";
import { veraOfferOf } from "../../bridge/playback-session.js";

function item(id, url, { res = 1080, rate = 12, addon = "AddonA", infoHash = "", offTitle = false } = {}) {
  return {
    addon,
    hint: infoHash ? { infoHash, filename: `${id}.mkv` } : {},
    st: { url, deepLinks: { player: `#/player/${id}` } },
    d: { res, rate, instant: true, offTitle },
  };
}

describe("A2 source key and ranking", () => {
  it("extracts lowercase hostnames safely", () => {
    assert.equal(veraUrlHost("https://CDN-1.Example.COM/video.mkv"), "cdn-1.example.com");
    assert.equal(veraUrlHost("not-a-url"), "");
  });

  it("ranks Tier 1 (resolved host) > Tier 2 (initial host) > Tier 3 (proxy addon only on zero bytes)", () => {
    const cur = item("cur", "https://proxy.example/a/cur.mkv", { addon: "AddonA" });
    const sameProxyDiffAddon = item("t3", "https://proxy.example/b/t3.mkv", { addon: "AddonB" });
    const diffInitHost = item("t2", "https://host2.example/t2.mkv", { addon: "AddonA" });
    const diffResolved = item("t1", "https://proxy.example/c/t1.mkv", { addon: "AddonA" });
    const resolvedMap = {
      "https://proxy.example/a/cur.mkv": "https://cdn-a.example/file.mkv",
      "https://proxy.example/b/t3.mkv": "https://cdn-a.example/file.mkv",
      "https://proxy.example/c/t1.mkv": "https://cdn-b.example/file.mkv",
    };

    assert.equal(veraCompareSource(cur, resolvedMap[cur.st.url], diffResolved, resolvedMap[diffResolved.st.url], false), 1);
    assert.equal(veraCompareSource(cur, resolvedMap[cur.st.url], diffInitHost, "", false), 2);
    assert.equal(veraCompareSource(cur, resolvedMap[cur.st.url], sameProxyDiffAddon, resolvedMap[sameProxyDiffAddon.st.url], false), 0);
    assert.equal(veraCompareSource(cur, resolvedMap[cur.st.url], sameProxyDiffAddon, resolvedMap[sameProxyDiffAddon.st.url], true), 3);

    const ranked = rankSourceCandidates([sameProxyDiffAddon, diffInitHost, diffResolved], cur, {
      resolvedOf: (u) => resolvedMap[u] || "",
      allowSameProxy: true,
    });
    assert.deepEqual(ranked.map((x) => x.st.deepLinks.player), ["#/player/t1", "#/player/t2", "#/player/t3"]);

    const rankedNoProxy = rankSourceCandidates([sameProxyDiffAddon, diffInitHost, diffResolved], cur, {
      resolvedOf: (u) => resolvedMap[u] || "",
      allowSameProxy: false,
    });
    assert.deepEqual(rankedNoProxy.map((x) => x.st.deepLinks.player), ["#/player/t1", "#/player/t2"]);
  });

  it("puts E2 same-file mirrors first and excludes current, tried, and offTitle", () => {
    const cur = item("cur", "https://h1.example/cur.mkv", { infoHash: "abc", rate: 12 });
    const tried = item("tried", "https://h2.example/tried.mkv", { infoHash: "abc", rate: 12 });
    const mirror = item("mir", "https://h3.example/mir.mkv", { infoHash: "abc", rate: 12 });
    const otherSameRes = item("other", "https://h4.example/other.mkv", { infoHash: "xyz", rate: 12 });
    const offTitle = item("off", "https://h5.example/off.mkv", { infoHash: "abc", offTitle: true });
    const wildRate = item("wild", "https://h6.example/wild.mkv", { infoHash: "zzz", rate: 30 });
    const nearRate = item("near", "https://h7.example/near.mkv", { infoHash: "qqq", rate: 11 });

    const ranked = rankSourceCandidates([wildRate, offTitle, nearRate, otherSameRes, tried, mirror, cur], cur, {
      tried: ["#/player/tried"],
      mirrorKeyOf: (x) => x.hint?.infoHash || "",
    });
    assert.deepEqual(ranked.map((x) => x.st.deepLinks.player), [
      "#/player/mir",
      "#/player/near",
      "#/player/other",
      "#/player/wild",
    ]);
  });

  it("keeps veraSourceKey fields consistent", () => {
    const k = veraSourceKey(item("x", "https://init.example/x.mkv", { addon: "MyAddon" }), "https://cdn.example/x.mkv");
    assert.deepEqual(k, { finalHost: "cdn.example", initHost: "init.example", host: "cdn.example", addon: "myaddon" });
  });
});

describe("A2 prepared switch usability and probing", () => {
  it("enforces 60 s TTL, viewer, 18+ state, playbackId, and own", () => {
    const entry = { playbackId: "p1", viewer: "v1", adultOn: false, at: 1000 };
    assert.equal(PREPARED_SWITCH_MS, 60000);
    assert.equal(preparedSwitchUsable(entry, { playbackId: "p1", viewer: "v1", adultOn: false, own: true, clock: 1000 + 59999 }), true);
    assert.equal(preparedSwitchUsable(entry, { playbackId: "p1", viewer: "v1", adultOn: false, own: true, clock: 1000 + 60000 }), false);
    assert.equal(preparedSwitchUsable(entry, { playbackId: "p1", viewer: "v2", adultOn: false, own: true, clock: 2000 }), false);
    assert.equal(preparedSwitchUsable(entry, { playbackId: "p1", viewer: "v1", adultOn: true, own: true, clock: 2000 }), false);
    assert.equal(preparedSwitchUsable(entry, { playbackId: "p2", viewer: "v1", adultOn: false, own: true, clock: 2000 }), false);
    assert.equal(preparedSwitchUsable(entry, { playbackId: "p1", viewer: "v1", adultOn: false, own: false, clock: 2000 }), false);
  });

  it("probes sequentially (no parallel hedge), caps at 3 per offer and 6 per playback, and returns null when all dead", async () => {
    let active = 0;
    let maxActive = 0;
    const seen = [];
    const cands = [1, 2, 3, 4, 5].map((i) => item(`c${i}`, `https://h${i}.example/v.mkv`));
    const prober = {
      known: new Map(),
      resolved: () => "",
      prime: async (x) => {
        active++;
        maxActive = Math.max(maxActive, active);
        seen.push(x.st.url);
        await new Promise((r) => setTimeout(r, 10));
        active--;
        return "dead (HTTP 404)";
      },
    };
    const r1 = await prepareSwitchCandidate({ candidates: cands, prober, playbackProbesUsed: 0 });
    assert.equal(r1.picked, null);
    assert.equal(r1.probesUsed, 3);
    assert.equal(maxActive, 1);
    assert.equal(seen.length, 3);

    const r2 = await prepareSwitchCandidate({ candidates: cands, prober, playbackProbesUsed: 5 });
    assert.equal(r2.picked, null);
    assert.equal(r2.probesUsed, 1);
    assert.equal(seen.length, 4);

    const r3 = await prepareSwitchCandidate({ candidates: cands, prober, playbackProbesUsed: 6 });
    assert.equal(r3.picked, null);
    assert.equal(r3.probesUsed, 0);
  });

  it("reuses <60 s known cache without spending a probe and skips disallowed 18+ candidates", async () => {
    let t = 10_000;
    const denied = item("adult", "https://h1.example/adult.mkv");
    const cached = item("ok", "https://h2.example/ok.mkv");
    let probedUrls = [];
    const prober = {
      known: new Map([[cached.st.url, { at: t - 59_000, answer: Promise.resolve("") }]]),
      resolved: (u) => (u === cached.st.url ? "https://cdn.example/ok.mkv" : ""),
      prime: async (x) => {
        probedUrls.push(x.st.url);
        return "";
      },
    };
    const r = await prepareSwitchCandidate({
      candidates: [denied, cached],
      prober,
      now: () => t,
      checkAllowed: (x) => (x === denied ? "deny" : "allow"),
    });
    assert.equal(r.picked, cached);
    assert.equal(r.probesUsed, 0);
    assert.equal(r.cached, true);
    assert.equal(r.resolvedUrl, "https://cdn.example/ok.mkv");
    assert.deepEqual(probedUrls, []);
  });

  it("drops a candidate if 18+ turns off while probing", async () => {
    let adultOn = true;
    const c = item("c1", "https://h1.example/c1.mkv");
    const prober = {
      known: new Map(),
      resolved: () => "",
      prime: async () => {
        adultOn = false;
        return "";
      },
    };
    const r = await prepareSwitchCandidate({
      candidates: [c],
      prober,
      checkAllowed: () => (adultOn ? "allow" : "deny"),
    });
    assert.equal(r.picked, null);
    assert.equal(r.probesUsed, 1);
  });

  it("leaves non-A2 veraOfferOf calls unchanged (iPhone/Windows/web TV/Quality picks)", () => {
    assert.equal(veraOfferOf({ veraSwitch: "#/player/next" }), null);
    assert.equal(veraOfferOf({ veraSwitch: "" , veraSwitchSource: true }), null);
    assert.deepEqual(veraOfferOf({ veraSwitch: "#/player/alt", veraSwitchSource: true, veraSwitchExact: true }), {
      maxMbps: 0,
      slowStart: false,
      source: true,
      exact: true,
    });
    assert.deepEqual(veraOfferOf({ veraSwitch: "#/player/light", veraSwitchMaxMbps: 8, veraSwitchSlowStart: true }), {
      maxMbps: 8,
      slowStart: true,
    });
  });
});
