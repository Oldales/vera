import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createPlaybackHandoff } from "../../bridge/playback.js";
import { createPlaybackSession } from "../../bridge/playback-session.js";
import { createPluginAdapter } from "../../bridge/plugin-adapter.js";
import { createSubtitleHelper } from "../../bridge/playback/subtitles.js";
import { createPayloadHelper } from "../../bridge/playback/payload.js";
import { stremioSwift as readStremioSwift } from "../ios.mjs";

const ROOT = path.resolve(import.meta.dirname, "../../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const tvJs = read("tv/app/src/main/assets/dxbi-tv.js");

function makeEmitter() {
  const listeners = new Map();
  const coreListeners = new Set();
  return {
    on(ev, fn) {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev).add(fn);
    },
    off(ev, fn) {
      listeners.get(ev)?.delete(fn);
    },
    onCoreEvent(fn) {
      coreListeners.add(fn);
      return () => { coreListeners.delete(fn); };
    },
    emit(ev, arg) {
      for (const fn of [...(listeners.get(ev) || [])]) fn(arg);
      for (const fn of [...coreListeners]) fn({ name: ev, args: arg });
    },
    count(ev) {
      return (listeners.get(ev)?.size || 0) + coreListeners.size;
    },
  };
}

describe("REV 101 playback TTFF improvements", () => {
  it("dxbi-tv.js skips streamingServerUp for URL streams, wakes on NewState, avoids blocking skips/accent, caps subs at 800ms, and pushes late metadata", async () => {
    const transport = makeEmitter();
    const played = [];
    const controls = [];
    let serverChecks = 0;
    let titleColourCalls = 0;
    let tmdbFetches = 0;

    let currentState = {
      selected: {
        stream: null,
        streamRequest: { path: { id: "tt12345" } },
        metaRequest: { path: { id: "tt12345", type: "movie" } },
      },
      metaItem: { type: "Loading", content: {} },
      libraryItem: { state: { video_id: "tt12345", timeOffset: 0 } },
      subtitles: [],
    };

    const cachedLangs = new Map([["m:tt12345", "ja"]]);
    const location = { hash: "#/player/s/m/m/movie/tt12345/tt12345", href: "https://vera.local/#/player/s/m/m/movie/tt12345/tt12345" };
    const win1 = {
      location,
      history: { back() {} },
      navigator: { onLine: true },
      document: { querySelectorAll: () => [] },
      addEventListener() {},
      __veraOnCoreEvent: transport.onCoreEvent,
      __dxbi: {
        veraLinkVerdict: async () => "allow",
        settings: { autoSkip: "off", tmdbKey: "k", upNext: "10" },
        phone: { viewers: () => ({ current: "v1", accent: "#E50914" }) },
        veraViewer: () => "v1",
        veraResolvedUrl: (u) => (u === "https://debrid.example/redir" ? "https://cdn.example/final.mkv" : ""),
        veraStreamMime: (u) => (u === "https://debrid.example/redir" ? "video/x-matroska" : ""),
        veraCachedLanguage: (id, type) => cachedLangs.get((type === "movie" ? "m:" : "s:") + id),
        veraLookupLanguage: async () => { tmdbFetches++; return null; },
        skipSegmentsCached: () => null,
        skipSegments: () => new Promise((r) => setTimeout(() => r([{ type: "credits", start: 6200, end: -1 }]), 30)),
        titleColourOf: async () => { titleColourCalls++; return "#123456"; },
        veraStreamChoices: () => [],
        veraStreamOrder: () => [],
        veraStreamTraits: () => ({}),
        veraStreamRates: () => ({}),
      },
    };
    const session = createPlaybackSession();
    const api = createPluginAdapter({ win: win1 });
    const payloadHelper = createPayloadHelper({
      api, native: {}, session, playerState: async () => currentState,
      pickSubtitles: async (l) => l, isPhone: true, loc: location, doc: win1.document, nav: win1.navigator, win: win1,
    });
    const tv = {};
    const host = {
      raw: {},
      capabilities: { phone: true },
      callbacks: { dismissTorrentPrompt() {} },
      native: {
        play(json) { played.push(JSON.parse(json)); },
        control(cmd) { controls.push(cmd); },
        openExternal() {},
      },
    };
    const hub = {
      core: () => ({
        getState: async (model) => {
          if (model === "streaming_server") { serverChecks++; return { settings: { type: "Err" } }; }
          if (model === "ctx") return { profile: { settings: { subtitlesLanguage: "en", secondarySubtitlesLanguage: "", audioLanguage: "en" } } };
          return currentState;
        },
        dispatch() {},
      }),
    };
    const handoffCtrl = createPlaybackHandoff({ host, hub, tv, readSettings: () => ({}), session, plugin: api, win: win1 });

    // 1. Original language cache hit avoids network fetch
    const origLang = await payloadHelper.veraOriginalLanguage({ id: "tt12345", type: "movie" }, null);
    assert.equal(origLang, "ja");
    assert.equal(tmdbFetches, 0);

    // 2. Start handoff waits via NewState (wake in ~15ms), does not call streamingServerUp or titleColourOf,
    //    doesn't wait for slow skipSegments, caps missing subtitle wait cleanly, and attaches resolvedUrl
    const t0 = Date.now();
    handoffCtrl.onRoute();
    setTimeout(() => {
      currentState = {
        ...currentState,
        selected: {
          ...currentState.selected,
          stream: { url: "https://debrid.example/redir", name: "4K REMUX" },
        },
        stream: { type: "Ready", content: { url: "https://debrid.example/redir" } },
        metaItem: { type: "Ready", content: { name: "Test Movie", id: "tt12345", type: "movie" } },
        subtitles: [{ url: "https://sub.example/en.srt", lang: "en", label: "English" }],
      };
      transport.emit("NewState");
    }, 15);
    for (let i = 0; i < 40 && played.length < 1; i++) await new Promise((r) => setTimeout(r, 10));
    const elapsed = Date.now() - t0;

    assert.equal(serverChecks, 0, "URL streams never stall on streamingServerUp()");
    assert.equal(titleColourCalls, 0, "Phone bypasses titleColourOf() completely");
    assert.equal(played.length, 1);
    assert.equal(played[0].url, "https://debrid.example/redir", "canonical URL preserved on playback.url");
    assert.equal(played[0].resolvedUrl, "https://cdn.example/final.mkv", "ephemeral resolvedUrl hint passed");
    assert.equal(played[0].mimeType, "video/x-matroska", "pre-probed mimeType hint passed");
    assert.equal(played[0].accent, "#E50914");
    assert.ok(elapsed < 400, `expected fast NewState wakeup + instant matching subtitle exit, took ${elapsed}ms`);

    // 3. Wait briefly for background skipSegments and late subtitle addon arrivals
    await new Promise((r) => setTimeout(r, 60));
    currentState = {
      ...currentState,
      subtitles: [
        ...currentState.subtitles,
        { url: "https://sub.example/es.srt", lang: "es", label: "Spanish" },
      ],
    };
    transport.emit("NewState");
    await new Promise((r) => setTimeout(r, 320));

    const skipsCmd = controls.find((c) => c.cmd === "skips");
    assert.ok(skipsCmd && skipsCmd.list.length === 1, "late skips pushed via native.control");
    assert.equal(skipsCmd.playbackId, played[0].playbackId, "late skips carry playbackId");
    assert.equal(session.getActive().creditsAt, 6200, "handoff.creditsAt updated from late skips");

    const subsCmd = controls.find((c) => c.cmd === "subtitles");
    assert.ok(subsCmd && subsCmd.list.some((s) => s.url === "https://sub.example/es.srt"), "late addon subtitles pushed via control");
    assert.equal(subsCmd.playbackId, played[0].playbackId, "late subtitles carry playbackId");
    assert.equal(subsCmd.list[0].start, false, "late subtitles never auto-flip start=true");

    // Navigating away and receiving NewState tears down the late-subtitle listener and timers
    location.hash = "#/detail/movie/tt12345";
    transport.emit("NewState", ["player"]);
    assert.equal(transport.count("NewState"), 0, "onSubState unsubscribes once leaving player route");
    tv.cancelHandoff();
  });

  it("NewState filtering ignores non-player arrays and wakes on player arrays or non-array events", async () => {
    const transport = makeEmitter();
    const played = [];
    let playerStateCalls = 0;
    let currentState = {
      selected: {
        stream: null,
        streamRequest: { path: { id: "tt99999" } },
        metaRequest: { path: { id: "tt99999", type: "movie" } },
      },
      metaItem: { type: "Loading", content: {} },
      libraryItem: { state: { video_id: "tt99999", timeOffset: 0 } },
      subtitles: [],
    };

    const location = { hash: "#/player/s/m/m/movie/tt99999/tt99999", href: "https://vera.local/#/player/s/m/m/movie/tt99999/tt99999" };
    const win2 = {
      location,
      history: { back() {} },
      navigator: { onLine: true },
      document: { querySelectorAll: () => [] },
      addEventListener() {},
      __veraOnCoreEvent: transport.onCoreEvent,
      __dxbi: {
        veraLinkVerdict: async () => "allow",
        settings: { autoSkip: "off", tmdbKey: "", upNext: "10" },
        phone: { viewers: () => ({ current: "v1", accent: "#E50914" }) },
        veraViewer: () => "v1",
        veraResolvedUrl: () => "",
        veraCachedLanguage: () => "en",
        skipSegmentsCached: () => [],
        veraStreamChoices: () => [],
        veraStreamOrder: () => [],
        veraStreamTraits: () => ({}),
        veraStreamRates: () => ({}),
      },
    };
    const tv = {};
    const host = {
      raw: {},
      capabilities: { phone: true },
      callbacks: { dismissTorrentPrompt() {} },
      native: {
        play(json) { played.push(JSON.parse(json)); },
        control() {},
        openExternal() {},
      },
    };
    const hub = {
      core: () => ({
        getState: async (model) => {
          if (model === "ctx") return { profile: { settings: { subtitlesLanguage: "en", secondarySubtitlesLanguage: "", audioLanguage: "en" } } };
          playerStateCalls++;
          return currentState;
        },
        dispatch() {},
      }),
    };
    const handoffCtrl = createPlaybackHandoff({ host, hub, tv, readSettings: () => ({}), win: win2 });

    const t0 = Date.now();
    handoffCtrl.onRoute();
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(playerStateCalls, 1);

    // Non-player NewState arrays must not wake waitState early
    transport.emit("NewState", ["board"]);
    transport.emit("NewState", ["meta_details", "library"]);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(playerStateCalls, 1, "non-player NewState arrays do not wake startHandoff");
    assert.equal(played.length, 0);

    // Array containing "player" wakes waitState immediately before the 250ms poll interval
    currentState = {
      ...currentState,
      selected: {
        ...currentState.selected,
        stream: { url: "https://cdn.example/video.mkv", name: "1080p" },
      },
      stream: { type: "Ready", content: { url: "https://cdn.example/video.mkv" } },
      metaItem: { type: "Ready", content: { name: "Filter Movie", id: "tt99999", type: "movie" } },
      subtitles: [{ url: "https://sub.example/en.srt", lang: "en", label: "English" }],
    };
    transport.emit("NewState", ["board", "player"]);
    for (let i = 0; i < 40 && played.length < 1; i++) await new Promise((r) => setTimeout(r, 5));
    const elapsed = Date.now() - t0;
    assert.equal(playerStateCalls, 2);
    assert.equal(played.length, 1);
    assert.ok(elapsed < 220, `expected player NewState to wake before 250ms poll, took ${elapsed}ms`);

    location.hash = "#/detail/movie/tt99999";
    transport.emit("NewState", ["player"]);
    assert.equal(transport.count("NewState"), 0);
    tv.cancelHandoff();

    // Also verify subtitlesSoon ignores non-player arrays and supports non-array NewState events
    let subCalls = 0;
    let subState = { subtitles: [] };
    const subTransport = makeEmitter();
    const { subtitlesSoon } = createSubtitleHelper({
      core: () => ({ getState: async () => ({}) }),
      api: createPluginAdapter({ win: {} }),
      playerState: async () => { subCalls++; return subState; },
      loc: { hash: "#/player/sub" },
      win: { __veraOnCoreEvent: subTransport.onCoreEvent },
    });

    const tSub = Date.now();
    const subPromise = subtitlesSoon({ subtitles: [] }, "en", "#/player/sub", 800);
    await new Promise((r) => setTimeout(r, 15));
    subTransport.emit("NewState", ["board"]);
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(subCalls, 1, "subtitlesSoon refreshes once and ignores the non-player NewState array");

    subState = { subtitles: [{ url: "https://sub.example/en.srt", lang: "en" }] };
    subTransport.emit("NewState", "player");
    const subRes = await subPromise;
    const subElapsed = Date.now() - tSub;
    assert.equal(subCalls, 2);
    assert.equal(subRes.subtitles[0].lang, "en");
    assert.ok(subElapsed < 220, `expected non-array NewState compat wakeup, took ${subElapsed}ms`);
  });

  it("subtitlesSoon exits immediately when off or already present, and caps waits at 800ms", async () => {
    const transport = makeEmitter();
    const { subtitlesSoon } = createSubtitleHelper({
      core: () => ({ getState: async () => ({}) }),
      api: createPluginAdapter({ win: {} }),
      playerState: async () => ({ subtitles: [] }),
      loc: { hash: "#/player/x" },
      win: { __veraOnCoreEvent: transport.onCoreEvent },
    });

    const tOff = Date.now();
    await subtitlesSoon({ subtitles: [] }, "", "#/player/x", 4000);
    assert.ok(Date.now() - tOff < 30, "no subtitle to wait for takes 0ms");

    const tHas = Date.now();
    await subtitlesSoon({ subtitles: [{ url: "https://a/en.srt", lang: "en" }] }, "en", "#/player/x", 4000);
    assert.ok(Date.now() - tHas < 30, "already present start subtitle takes 0ms");

    const tCap = Date.now();
    await subtitlesSoon({ subtitles: [] }, "en", "#/player/x", 4000);
    const waitElapsed = Date.now() - tCap;
    assert.ok(waitElapsed >= 750 && waitElapsed < 1100, `expected 800ms cap, got ${waitElapsed}ms`);
  });

  it("wires Android & iOS native probes, non-reloading late subtitles, seek guard, and concurrent direct play", () => {
    const pluginJs = read("dxbi.plugin.js");
    const veraHttpKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/diagnostics/VeraHttp.kt");
    const bridgeKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/Bridge.kt");
    const busKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/PlaybackBus.kt");
    const playerActivityKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/PlayerActivity.kt");
    const veraPlaybackKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/VeraPlayback.kt");
    const phoneControlsKt = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/PhoneControls.kt");
    const stremioKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/phone/Stremio.kt");
    const phoneAppKt = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/PhoneApp.kt");
    const detailKt = read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/phone/ui/DetailScreen.kt");
    const pageSwift = read("ios/Dxbi/Engine/Page.swift");
    const playbackSwift = read("ios/Dxbi/Player/Playback.swift");
    const stremioSwift = readStremioSwift();
    const titleSwift = read("ios/Dxbi/UI/Title/TitleView.swift");
    const routeHealthJs = read("vera/picker/route-health.js");

    // Plugin API & zero-debounce direct streams
    assert.match(pluginJs, /skipSegmentsCached\(videoId\)/);
    assert.match(pluginJs, /veraResolvedUrl\(url\)/);
    assert.match(pluginJs, /veraStreamMime\(url\)/);
    assert.match(pluginJs, /veraCachedLanguage\(id, type\)/);
    assert.match(pluginJs, /veraStreamPicker\.probeAhead\(choice\.item, veraDirect \? 0 : 250/);

    // Android probe + ResolvingDataSource + late subtitles without blind setMediaItem
    assert.match(veraHttpKt, /fun probeStream\(/);
    assert.match(veraHttpKt, /fun isLoopbackHost\(/);
    assert.match(veraHttpKt, /fun isSameOrigin\(/);
    assert.match(bridgeKt, /@JavascriptInterface\s+fun veraProbeStream\(/);
    assert.match(bridgeKt, /PlaybackBus\.dispatchControl\(json\)/);
    assert.match(busKt, /fun drainControls\(\)/);
    assert.match(playerActivityKt, /ResolvingDataSource\.Factory/);
    assert.match(playerActivityKt, /"subtitles" ->/);
    assert.match(playerActivityKt, /controls\.skipsUpdated\(valid\)/);
    assert.match(playerActivityKt, /controls\.lateSubtitlesUpdated\(lateSubtitles\)/);
    // (a seek for subtitles only where Vera doesn't serve them: HLS and DASH)
    assert.match(playerActivityKt, /if \(textSwitch != null\) \{\s+\/\/[^\n]*\s+\} else if \(text\.isNotEmpty\(\) && text != lastText\) \{\s+if \(skipNextTextSeek\) skipNextTextSeek = false\s+else if \(initialAutoTextPending \|\| !veraRendered\) initialAutoTextPending = false\s+\/\/[^\n]*\s+else if \(!controls\.tracks\.replayingSubtitles\) exo\.seekTo\(exo\.currentPosition\)/);
    assert.match(playerActivityKt, /refreshSubtitles = Runnable \{ if \(texts\.any \{ it\.needsSeek \}\)/);
    // (a subtitle picked by hand drops the one on its way, on a TV as on the phone)
    assert.match(playerActivityKt, /override fun userSubtitleAction\(\) \{[^}]*textSwitch\?\.cancel\(\)\s+\}/);
    assert.match(playerActivityKt, /\?: PlayerControls\([\s\S]{0,400}?onUserSubtitleAction = host::userSubtitleAction,/);
    assert.match(read("tv/app/src/mobile/java/com/notdxbi/dxbi/tv/PhonePlayer.kt"), /onUserSubtitleAction = host::userSubtitleAction,/);
    assert.match(veraPlaybackKt, /host\.consumeResolvedHint\(url\) != null/);
    assert.match(phoneControlsKt, /override fun lateSubtitlesUpdated\(/);
    const trackControllerKt = read("tv/app/src/main/java/com/notdxbi/dxbi/tv/playback/PlayerTrackController.kt");
    assert.match(trackControllerKt, /data class SubtitleChoice\(/);

    // Direct play concurrency + Kids safety
    assert.match(stremioKt, /fun isCanonicalMovieId\(type: String, id: String\)/);
    assert.match(stremioKt, /suspend fun streams\(immediate: Boolean = false(?:, fromStart: Boolean = false)?(?:, resuming: Boolean = false)?(?:, casting: Boolean = false)?\)/);
    assert.match(phoneAppKt, /stremio\.isCanonicalMovieId\(t\.type, t\.id\)/);
    assert.match(detailKt, /if \(veraViewer\?\.kids == true && details\?\.vera == null\) return/);
    assert.match(detailKt, /val kidsSafe = veraViewer != null && veraViewer\?\.kids == false/);

    // iOS probe + reactive controls + concurrent movie start
    assert.match(pageSwift, /veraProbeStream: \(t, id, url, headersJson, timeoutMs\) =>/);
    assert.match(pageSwift, /case "veraProbeStream":/);
    assert.match(pageSwift, /nonisolated static func probeStream\(/);
    assert.match(pageSwift, /resolvedUrl \?\? NSNull\(\)/);
    assert.match(pageSwift, /final class ProbeRedirectDelegate: NSObject, URLSessionTaskDelegate, @unchecked Sendable/);
    assert.match(playbackSwift, /case "skips":/);
    assert.match(playbackSwift, /case "subtitles":/);
    assert.match(playbackSwift, /Set\(subtitles\.map\(\\\.url\)\)/);
    assert.match(playbackSwift, /Subtitle\(\s+url: raw,\s+label:/);
    assert.match(playbackSwift, /pid != payload\.string\("playbackId"\)/);
    assert.match(tvJs, /cmd: "skips", playbackId: playback\.playbackId/);
    assert.match(tvJs, /cmd: "subtitles", playbackId: playback\.playbackId/);
    assert.match(playerActivityKt, /pid != veraPlaybackId/);
    assert.match(stremioSwift, /func streams\(immediate: Bool = false\)/);
    assert.match(titleSwift, /isCanonicalMovieId/);
    assert.match(titleSwift, /stremio\.viewer\?\.kids == false/);

    // Phase 2 review fixes: lifecycle/playbackId guards, DNS SSRF & ProbeResult fields,
    // iOS inet_pton/timeoutIntervalForResource, picker 416/cap, and open/stream deduplication
    assert.match(busKt, /!target\.isClosing &&\s+\(if \(cmd == "close" && pid\.isNotEmpty\(\)\) target\.playbackIdForBus\(\) == pid else target\.matchesPlaybackId\(pid\)\)/);
    assert.match(busKt, /!it\.isClosing && it\.matchesPlaybackId\(pid\)/);
    assert.match(playerActivityKt, /internal val isClosing: Boolean get\(\) = closed/);
    assert.match(playerActivityKt, /internal fun matchesPlaybackId\(pid: String\): Boolean/);

    assert.match(veraHttpKt, /if \(guarded && isLoopbackHost\(hostname\)\) throw UnknownHostException/);
    assert.match(veraHttpKt, /if \(guarded && addrs\.any\(::isThisDevice\)\) throw UnknownHostException/);
    assert.match(veraHttpKt, /address\.isLoopbackAddress \|\| address\.isAnyLocalAddress \|\| address\.isLinkLocalAddress/);
    // (names are guarded, and so are connections the player already has: VeraWarmProbeTest)
    assert.match(veraHttpKt, /val probeBaseClient: OkHttpClient by lazy \{\s+probeLoopbackClient\.newBuilder\(\)\s+\.dns\(StreamDns\(guarded = true\)\)\s+\.addNetworkInterceptor\(localGuard\)/);
    assert.match(veraHttpKt, /\.put\("total", total\)/);
    assert.match(veraHttpKt, /\.put\("type", type\)/);
    assert.match(veraHttpKt, /\.put\("start", start\)/);

    assert.match(pageSwift, /cfg\.timeoutIntervalForResource = 15/);
    assert.match(pageSwift, /inet_pton\(AF_INET, h, &v4\) == 1/);
    assert.match(pageSwift, /inet_pton\(AF_INET6, h, &v6\) == 1/);
    assert.match(pageSwift, /nonisolated static func resolvesToBlockedAddress\(_ host: String\) -> Bool/);
    assert.match(pageSwift, /getaddrinfo\(h, nil, &hints, &res\)/);
    assert.match(pageSwift, /nonisolated static func hostResolvesBlocked\(_ host: String\) async -> Bool/);
    assert.match(pageSwift, /if let pct = h\.firstIndex\(of: "%"\)/);
    assert.match(pageSwift, /if h\.contains\(":"\) \{ return true \}/);
    assert.match(pageSwift, /withTaskGroup\(of: String\?\.self\)/);
    assert.match(pageSwift, /"total": total/);
    assert.match(pageSwift, /"type": type/);
    assert.match(pageSwift, /"start": start/);

    assert.match(routeHealthJs, /if \(status === 416\) return "a short clip, not the file";/);
    assert.match(routeHealthJs, /if \(this\.known\.size > 200\) this\.known\.delete\(this\.known\.keys\(\)\.next\(\)\.value\);/);

    assert.match(detailKt, /var lastFetchedDetails by remember\(type, id\) \{ mutableStateOf<Details\?>\(null\) \}/);
    assert.match(detailKt, /val detailsChanged = d !== lastFetchedDetails/);
    assert.match(detailKt, /if \(!detailsChanged && !isDirect\) return@LaunchedEffect/);
    assert.match(detailKt, /lastFetchedDetails = d/);

    assert.match(titleSwift, /@State private var read = StreamsRead\(\)/);
    assert.match(titleSwift, /if !ref\.play, read\.stands\(key: key, for: pressed\) \{ return \}/);
    assert.match(titleSwift, /read = StreamsRead\(key: key, fromStart: fromStart\)/);

    assert.match(phoneAppKt, /composable\("library"\) \{ (?:e ->\s*val veraTab = [^\n]*\n\s*)?LibraryScreen\([^\n]*onPlay = \{ nav\.openTitle\(it, motion, play = true, stremio = stremio\) \}/);
    assert.match(stremioKt, /if \(!ok\) synchronized\(this@Stremio\) \{\s*if \(lastOpenKey == key\) \{\s*lastOpenKey = ""\s*lastOpenAt = 0L\s*\}\s*\}/);
  });
});
