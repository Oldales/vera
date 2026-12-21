// Formerly vera/test/rev64.test.mjs (REV 64)
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createRetryCloseController } from "../../bridge/playback/retry-close.js";
import { repoRoot as _veraRepoRoot } from "../repo.mjs";

// REV 64, a review of REV 63 (dx.bi 2.38.4's "Open in another app" offer on a format error). Android only: reads
// the apps vera/mobile.mjs built.
const root = (process.env.VERA_ANDROID_BUILD || _veraRepoRoot);
const read = (name) => readFileSync(join(root, "tv/app/src", name), "utf8").replaceAll("\r\n", "\n");
const block = (source, start, end) => {
    const from = source.indexOf(start);
    assert.ok(from >= 0, "missing " + start);
    const to = source.indexOf(end, from + start.length);
    assert.ok(to > from, "missing " + end);
    return source.slice(from, to);
};

// The page's player close: a format error with spares that all fail their link check
function closing(veraFailed, { torrent = false, answers = () => null } = {}) {
    const handoff = { hash: "#/player/A", playbackId: "p1", viewer: "", videoId: "tt1", url: "https://media.example/a.mkv", title: "Film",
        torrent, veraRelease: "Film 2160p DV HEVC", veraNext: ["#/player/A", "#/player/B", "#/player/C"], veraTried: [] };
    const calls = [];
    const win = { __dxbi: { veraViewer: () => "", note() {}, veraQualityLink: async (link) => answers(link) }, __dxbiEngine: undefined };
    const native = { veraOfferOtherApp: (json, reason) => calls.push(["offer", JSON.parse(json), reason]), control() {} };
    const session = createPlaybackSession();
    session.promotePlaying(handoff);
    const api = createPluginAdapter({ win });
    const loc = { hash: handoff.hash, replace: (link) => calls.push(["replace", link]) };
    const tv = { playHash: (link) => link, onProgress() {} };
    const { closeHandoff } = createRetryCloseController({
        tv, native, api, session,
        core: () => ({ dispatch() {} }),
        dispatch() {},
        playerState: async () => ({}),
        note() {},
        toast: (text) => calls.push(["toast", text]),
        isPhone: true,
        stopPartyPoll() {},
        discardNextRoute() { session.discardLaunch(); },
        startHandoff() {},
        nextLink: () => null,
        isAiredNext: () => false,
        loc,
        hist: { back: () => calls.push(["back"]) },
        nav: { onLine: true },
        win,
    });
    const done = closeHandoff(4000, 3600000, false, "this phone can't decode its picture or sound", false, null, null, handoff.hash, "p1", veraFailed, false, null, 0);
    return { done, calls };
}

// (the player skipped dx.bi's offer while Vera had untried streams: when none of them answered, playback just ended)
test("no spare answers after a format error: the page asks for the other-app offer once, for the failed stream", { skip: !root }, async () => {
    const { done, calls } = closing("ERROR_CODE_DECODING_FAILED");
    await done;
    const offers = calls.filter(([what]) => what === "offer");
    assert.equal(offers.length, 1);
    assert.equal(offers[0][1].url, "https://media.example/a.mkv", "the stream that failed");
    assert.equal(offers[0][2], "this phone can't decode its picture or sound");
    assert.ok(!calls.some(([what]) => what === "replace"), "nothing to go on to");
});

test("a spare that answers plays instead: no offer", { skip: !root }, async () => {
    const { done, calls } = closing("ERROR_CODE_DECODING_FAILED", { answers: (link) => (link === "#/player/B" ? link : null) });
    await done;
    assert.deepEqual(calls.filter(([what]) => what === "replace"), [["replace", "#/player/B"]]);
    assert.ok(!calls.some(([what]) => what === "offer"));
});

test("no offer for a server's refusal or a torrent: another app wouldn't help", { skip: !root }, async () => {
    for (const [code, opts] of [["ERROR_CODE_IO_BAD_HTTP_STATUS", {}], ["ERROR_CODE_DECODING_FAILED", { torrent: true }]]) {
        const { done, calls } = closing(code, opts);
        await done;
        assert.ok(!calls.some(([what]) => what === "offer"), code);
    }
});

test("the page offers for the same formats the player hands to another app", { skip: !root }, () => {
    const player = read("main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt");
    const kotlin = [...block(player, "private fun cantHandle(error: PlaybackException): Boolean", "\n    )").matchAll(/PlaybackException\.(ERROR_CODE_\w+)/g)].map((m) => m[1]).sort();
    const page = JSON.parse("[" + /const VERA_OFFER_ELSEWHERE = new Set\(\[([\s\S]*?)\]\)/.exec(read("main/assets/dxbi-tv.js"))[1] + "]").sort();
    assert.ok(kotlin.length >= 8);
    assert.deepEqual(page, kotlin);
    const bridge = read("main/java/com/notdxbi/dxbi/tv/Bridge.kt");
    assert.match(bridge, /fun veraOfferOtherApp\(token: String, streamJson: String, reason: String\) \{\n\s+if \(!allowed\(token\)\) return/);
    assert.match(bridge, /if \(!activity\.isFinishing && !activity\.isDestroyed\) Phone\.offerOtherApp\(activity, stream, reason\) \{ \}/);
});

// (the offer sent a download's old online address to the other app, and its close at 0 was saved as the download's place)
test("a download gets no other-app offer: it plays here only, its place kept", { skip: !root }, () => {
    const phone = read("mobile/java/com/notdxbi/dxbi/tv/Phone.kt");
    const offer = block(phone, "    fun offerOtherApp(", "\n    }\n");
    const guard = offer.indexOf('if (stream.optString("offline").isNotEmpty() || (veraUrl.isNotEmpty() && Downloads.items.value.any { it.done && it.stream.optString("url") == veraUrl })) return false');
    assert.ok(guard > 0, "the download check");
    assert.ok(guard < offer.indexOf("ExternalPlayer.chooser(stream)"), "before any chooser is made");
    // (the same downloads the player's own Open in another app refuses)
    const player = read("mobile/java/com/notdxbi/dxbi/tv/PhonePlayer.kt");
    assert.match(player, /veraSavedId = if \(offlineId != null\) null else stream\.optString\("url"\)\.takeIf \{ it\.isNotEmpty\(\) \}\?\.let \{ u -> Downloads\.items\.value\.firstOrNull \{ it\.done && it\.stream\.optString\("url"\) == u \}\?\.id \}/);
    assert.match(player, /if \(offlineId != null \|\| veraSavedId != null\) return host\.flash\("Downloads play here only", 1500\)/);
});

// (the progress ticks went on while the offer's dialog was open: a player that failed before reaching a Resume's
// place reported 0, saved as where the viewer got to)
test("a player that failed reports no more progress", { skip: !root }, () => {
    const player = read("main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt");
    const onError = block(player, "override fun onPlayerError(error: PlaybackException) {", "override fun onVideoSizeChanged");
    const stop = onError.indexOf("handler.removeCallbacks(reportProgress)");
    assert.ok(stop > 0, "the ticks stop");
    assert.ok(stop < onError.indexOf("Phone.offerOtherApp("), "before the offer can open");
    assert.match(player, /private val reportProgress = object : Runnable \{\n\s+override fun run\(\) \{\n\s+report\(\)\n\s+handler\.postDelayed\(this, PROGRESS_INTERVAL_MS\)/);
});

test("the player's log line says what kind of stream, not its server", { skip: !root }, () => {
    const describe = block(read("main/assets/dxbi-tv.js"), "function describeStream(", "\n}\n");
    assert.doesNotMatch(describe, /`host \$\{host\}`/);
    assert.match(describe, /torrent \? "torrent" : \/\^\(127\\\.0\\\.0\\\.1\|localhost\)\/\.test\(host\) \? "local" : "http"/);
});
