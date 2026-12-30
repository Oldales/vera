import JavaScriptCore
import XCTest
@testable import Dxbi

/**
 * Verifies watch-progress flush and FIFO message ordering across both viewer switching (`veraChooseViewer`)
 * and signing out (`signOut`), running against the real shipped `dxbi-tv.js` and `dxbi-engine.js` bundles
 * in JavaScriptCore (`PlaybackProgressSpec.lean`: `flush_after_switch_depth_is_dropped`,
 * `flush_then_switch_preserves_outgoing_and_protects_incoming`).
 */
final class ProfileSwitchFlushTests: XCTestCase {

    private struct BridgeHarness {
        let context: JSContext

        static func boot(
            initialViewer: String,
            initialCoreProfile: String,
            file: StaticString = #filePath,
            line: UInt = #line
        ) throws -> BridgeHarness {
            let tvUrl = try XCTUnwrap(Bundle.main.url(forResource: "dxbi-tv.js", withExtension: nil), "dxbi-tv.js missing", file: file, line: line)
            let engUrl = try XCTUnwrap(Bundle.main.url(forResource: "dxbi-engine.js", withExtension: nil), "dxbi-engine.js missing", file: file, line: line)
            let tvJs = try String(contentsOf: tvUrl, encoding: .utf8)
            let engJs = try String(contentsOf: engUrl, encoding: .utf8)

            let ctx = try XCTUnwrap(JSContext(), file: file, line: line)
            var caught: String?
            ctx.exceptionHandler = { _, exc in caught = exc?.toString() }

            let setup = """
            var window = this, globalThis = this, self = this;
            var console = { log: function(){}, warn: function(){}, error: function(){} };
            function Event(t) { this.type = t; }
            function EventTarget() {}
            EventTarget.prototype.addEventListener = function(){};
            EventTarget.prototype.removeEventListener = function(){};
            EventTarget.prototype.dispatchEvent = function(){ return true; };
            var _timers = [], _tid = 1;
            function setTimeout(fn) { var id = _tid++; _timers.push({ id: id, fn: fn }); return id; }
            function clearTimeout(id) { _timers = _timers.filter(function(t){ return t.id !== id; }); }
            function setInterval(fn) { return setTimeout(fn); }
            function clearInterval(id) { clearTimeout(id); }
            function drainTimers(max) {
              var n = 0;
              while (_timers.length && n++ < (max || 50)) {
                var batch = _timers.splice(0, _timers.length);
                for (var i = 0; i < batch.length; i++) batch[i].fn();
              }
            }
            function URL(href) {
              var s = String(href || "");
              var hi = s.indexOf("#");
              this._base = hi >= 0 ? s.slice(0, hi) : s;
              this._hash = hi >= 0 ? s.slice(hi) : "";
              var m = /^(https?:\\/\\/[^\\/#?]+)/.exec(this._base);
              this.origin = m ? m[1] : "";
              this.host = this.origin.replace(/^https?:\\/\\//, "");
              Object.defineProperty(this, "hash", {
                get: function(){ return this._hash; },
                set: function(v){ v = String(v || ""); this._hash = v && v[0] !== "#" ? "#" + v : v; }
              });
              Object.defineProperty(this, "href", {
                get: function(){ return this._base + this._hash; }
              });
            }
            var _viewer = \(Json.quote(initialViewer));
            var _coreProfile = \(Json.quote(initialCoreProfile));
            var _entries = ["#/dxbi"];
            var _listeners = {};
            function addEventListener(type, fn) { (_listeners[type] = _listeners[type] || []).push(fn); }
            function _emit(type) { (_listeners[type] || []).forEach(function(fn){ fn(); }); }
            var location = {
              get hash(){ return _entries[_entries.length - 1]; },
              set hash(h){ if (h !== _entries[_entries.length - 1]) { _entries.push(h); setTimeout(function(){ _emit("hashchange"); }, 0); } },
              get href(){ return "https://vera-web-cxg.pages.dev/" + this.hash; },
              replace: function(h){ if (h !== _entries[_entries.length - 1]) { _entries[_entries.length - 1] = h; setTimeout(function(){ _emit("hashchange"); }, 0); } }
            };
            var history = { back: function(){ if (_entries.length > 1) { _entries.pop(); setTimeout(function(){ _emit("popstate"); }, 0); } } };
            var navigator = { onLine: true, userAgent: "dxbi-tv/1.0 dxbi-ios" };
            var document = {
              readyState: "complete",
              documentElement: { style: {} },
              head: { appendChild: function(){} },
              body: { appendChild: function(){} },
              getElementById: function(){ return null; },
              createElement: function(){ return { style: {}, setAttribute: function(){}, appendChild: function(){} }; },
              querySelectorAll: function(){ return []; },
              addEventListener: function(){}
            };
            var _played = [], _events = [], _replies = [];
            var _ios = window.__dxbiIos = { settings: {}, plugin: "", active: "", pendingClose: "", utcOffset: 0 };
            var _state = {
              selected: {
                stream: { url: "https://lab.invalid/file/video.mkv", name: "1080p" },
                metaRequest: { path: { type: "series", id: "tt99999911" } },
                streamRequest: { path: { id: "tt99999911:1:1" } }
              },
              stream: { type: "Ready", content: { url: "https://lab.invalid/file/video.mkv" } },
              metaItem: { type: "Ready", content: { id: "tt99999911", type: "series", name: "North Station", videos: [{ id: "tt99999911:1:1", season: 1, episode: 1 }] } },
              libraryItem: { state: { video_id: "tt99999911:1:1", timeOffset: 0 } },
              subtitles: []
            };
            window.__dxbi = {
              settings: {},
              veraViewer: function(){ return _viewer; },
              veraResumeGeneration: function(){ return 1; },
              veraPlayed: function(){ return null; },
              // Only the synthetic episodes in this harness have a clean verdict.
              veraLinkVerdict: function(link){
                return Promise.resolve(["#/player/ep1"].indexOf(link) >= 0 ? "allow" : "deny");
              },
              phone: {
                viewers: function(){ return { accent: "#E5A93C" }; },
                veraChooseViewer: function(id){
                  _events.push({ kind: "chooseViewer", from: _viewer, to: id });
                  _viewer = id;
                  _coreProfile = "p_" + id;
                  return { ok: true };
                },
                veraSignOut: function(){
                  _events.push({ kind: "veraSignOut", viewer: _viewer });
                  _viewer = "";
                  return { ok: true };
                }
              }
            };
            window.core = {
              getState: function(m){ return Promise.resolve(m === "player" ? _state : { profile: { settings: {} } }); },
              dispatch: function(a){
                _events.push({ kind: "dispatch", veraViewer: _viewer, coreProfile: _coreProfile, action: a });
                if (a && a.action === "Ctx" && a.args && a.args.action === "Logout") {
                  _coreProfile = "";
                }
              }
            };
            window.DxbiTV = {
              pluginSource: function(){ return ""; },
              getSettings: function(){ return "{}"; },
              saveSetting: function(){},
              play: function(t, json){ _played.push(JSON.parse(json)); },
              activePlayback: function(){ return _ios.active || ""; },
              takePendingClose: function(){ var c = _ios.pendingClose; _ios.pendingClose = ""; return c || ""; },
              control: function(){},
              openExternal: function(){},
              toast: function(){},
              engine: function(t, json){ _replies.push(JSON.parse(json)); },
              findServers: function(){},
              deviceInfo: function(){ return "{}"; },
              utcOffset: function(){ return 0; },
              isPhone: function(){ return true; },
              version: function(){ return "1.0.0"; }
            };
            """

            ctx.evaluateScript(setup)
            XCTAssertNil(caught, "harness setup threw: \(caught ?? "")", file: file, line: line)
            ctx.evaluateScript(tvJs)
            XCTAssertNil(caught, "dxbi-tv.js threw: \(caught ?? "")", file: file, line: line)
            ctx.evaluateScript(engJs)
            XCTAssertNil(caught, "dxbi-engine.js threw: \(caught ?? "")", file: file, line: line)

            let harness = BridgeHarness(context: ctx)
            harness.drain()
            return harness
        }

        func eval(_ script: String) -> JSValue? { context.evaluateScript(script) }

        func drain() {
            for _ in 0..<8 { _ = context.evaluateScript("drainTimers();") }
        }
    }

    /**
     * Profile switch (`veraChooseViewer`): flushing BEFORE `veraSwitchDepth += 1` enqueues `onProgress`
     * ahead of `phone.veraChooseViewer` on WKWebView's FIFO JS queue, saving outgoing viewer `v1`'s
     * position strictly before `v2` becomes active, while post-switch teardown leaves `v2` untouched.
     */
    func testProfileSwitchFlushSavesBeforeChooseViewerAndProtectsIncomingViewer() throws {
        let harness = try BridgeHarness.boot(initialViewer: "v1", initialCoreProfile: "p_v1")
        _ = harness.eval("window.__dxbiEngine.handle({ id: 1, op: 'play', args: { link: '#/player/ep1', viewer: 'v1', nextToken: 1 } });")
        harness.drain()
        XCTAssertEqual(harness.eval("_played.length")?.toInt32(), 1)
        let pid = try XCTUnwrap(harness.eval("_played[0].playbackId")?.toString())
        let owner = WatchProgress.Owner(playbackId: pid, viewerId: "v1", offline: false)

        // Swift gate: flush before veraSwitchDepth += 1 is allowed; after increment it is dropped
        XCTAssertTrue(WatchProgress.mayEmitProgress(owner: owner, activePlaybackId: pid, currentViewer: "v1", switching: false))
        XCTAssertFalse(WatchProgress.mayEmitProgress(owner: owner, activePlaybackId: pid, currentViewer: "v1", switching: true))

        // Message 1: flushPlaybackForSwitch() -> page.js(onProgress)
        let flushJs = "\(WatchProgress.jsViewerGuard(for: "v1"))window.__dxbiTv && window.__dxbiTv.onProgress(600000, 3600000, false, \(Json.quote(pid)), 0, true)"
        _ = harness.eval(flushJs)

        // Message 2: ask("dx", phone.veraChooseViewer("v2")) -> page.js(__dxbiEngine.handle)
        _ = harness.eval("window.__dxbiEngine.handle({ id: 2, op: 'dx', args: { method: 'phone.veraChooseViewer', args: ['v2', null] } });")
        harness.drain()

        // Message 3: veraOnViewerSwitch(to: v2) -> PlayLane.forget() -> closed(...) with switching/other-viewer plan
        let closePlan = WatchProgress.planClose(
            owner: owner, activePlaybackId: pid, currentViewer: "v2", switching: true,
            timeMs: 600_000, durationMs: 3_600_000, ended: false, next: false, atZero: false, hasError: false
        )
        let pending = try XCTUnwrap(closePlan.pendingClose)
        XCTAssertEqual(pending.timeMs, 0)
        XCTAssertEqual(pending.viewerId, "v1")
        let closeJson = Json.encode([
            "timeMs": pending.timeMs, "durationMs": pending.durationMs, "ended": pending.ended, "next": pending.next,
            "error": NSNull(), "hash": "#/player/ep1", "videoId": "tt99999911:1:1",
            "playbackId": pending.playbackId, "viewer": pending.viewerId ?? "",
        ] as JSON)
        _ = harness.eval("window.__dxbiIos.active = ''; window.__dxbiIos.pendingClose = \(Json.quote(closeJson)); window.__dxbiTv.playerClosed();")
        harness.drain()

        // Verify strict ordering: v1's Seek(600000) ran strictly BEFORE phone.veraChooseViewer
        let seekIdx = harness.eval("_events.findIndex(function(e){ return e.kind === 'dispatch' && e.coreProfile === 'p_v1' && e.action.action === 'Player' && e.action.args && e.action.args.args && e.action.args.args.time === 600000; })")?.toInt32() ?? -1
        let switchIdx = harness.eval("_events.findIndex(function(e){ return e.kind === 'chooseViewer' && e.to === 'v2'; })")?.toInt32() ?? -1
        XCTAssertGreaterThanOrEqual(seekIdx, 0, "outgoing viewer v1 must save flushed progress")
        XCTAssertGreaterThan(switchIdx, seekIdx, "progress save must complete before viewer switches")

        // Verify v2 received zero player dispatches and v1 was never overwritten with 0 on post-switch close
        let v2PlayerWrites = harness.eval("_events.filter(function(e){ return e.kind === 'dispatch' && e.coreProfile === 'p_v2' && e.action.action === 'Player'; }).length")?.toInt32() ?? -1
        XCTAssertEqual(v2PlayerWrites, 0)
        let v1RewindAfterSwitch = harness.eval("_events.slice(\(switchIdx)).filter(function(e){ return e.kind === 'dispatch' && e.action.action === 'Player' && e.action.args && e.action.args.args && e.action.args.args.time === 0; }).length")?.toInt32() ?? -1
        XCTAssertEqual(v1RewindAfterSwitch, 0)

        // Negative control: if chooseViewer ran BEFORE onProgress, v1's flushed progress is lost
        let reversed = try BridgeHarness.boot(initialViewer: "v1", initialCoreProfile: "p_v1")
        _ = reversed.eval("window.__dxbiEngine.handle({ id: 1, op: 'play', args: { link: '#/player/ep1', viewer: 'v1', nextToken: 1 } });")
        reversed.drain()
        XCTAssertEqual(reversed.eval("_played.length")?.toInt32(), 1)
        let revPid = try XCTUnwrap(reversed.eval("_played[0].playbackId")?.toString())
        _ = reversed.eval("window.__dxbiEngine.handle({ id: 2, op: 'dx', args: { method: 'phone.veraChooseViewer', args: ['v2', null] } });")
        reversed.drain()
        let lateFlushJs = "\(WatchProgress.jsViewerGuard(for: "v1"))window.__dxbiTv && window.__dxbiTv.onProgress(600000, 3600000, false, \(Json.quote(revPid)), 0, true)"
        _ = reversed.eval(lateFlushJs)
        let savedLate = reversed.eval("_events.filter(function(e){ return e.kind === 'dispatch' && e.action.action === 'Player' && e.action.args && e.action.args.args && e.action.args.args.time === 600000; }).length")?.toInt32() ?? -1
        XCTAssertEqual(savedLate, 0, "switching before flushing drops outgoing progress")
    }

    /**
     * Sign-out (`Stremio.signOut`): flushing at the top of `signOut()` enqueues `onProgress` ahead of
     * `PlayLane.forget()`'s `playerClosed(timeMs: 0)` and `veraFinishSignOut()`'s `phone.veraSignOut` / `signOut`,
     * preserving outgoing watch progress without overwriting it or leaking after logout.
     */
    func testSignOutFlushSavesBeforeCloseAndLogout() throws {
        let harness = try BridgeHarness.boot(initialViewer: "v1", initialCoreProfile: "p_v1")
        _ = harness.eval("window.__dxbiEngine.handle({ id: 1, op: 'play', args: { link: '#/player/ep1', viewer: 'v1', nextToken: 1 } });")
        harness.drain()
        XCTAssertEqual(harness.eval("_played.length")?.toInt32(), 1)
        let pid = try XCTUnwrap(harness.eval("_played[0].playbackId")?.toString())
        let owner = WatchProgress.Owner(playbackId: pid, viewerId: "v1", offline: false)

        // Message 1: flushPlaybackForSwitch() runs before veraClearAccountState clears viewer
        XCTAssertTrue(WatchProgress.mayEmitProgress(owner: owner, activePlaybackId: pid, currentViewer: "v1", switching: false))
        let flushJs = "\(WatchProgress.jsViewerGuard(for: "v1"))window.__dxbiTv && window.__dxbiTv.onProgress(750000, 3600000, false, \(Json.quote(pid)), 0, true)"
        _ = harness.eval(flushJs)

        // Message 2: veraClearAccountState(signingOut: true) -> viewer = nil -> PlayLane.forget() -> closed(timeMs: 0)
        XCTAssertFalse(WatchProgress.mayEmitProgress(owner: owner, activePlaybackId: pid, currentViewer: nil, switching: false))
        let closePlan = WatchProgress.planClose(
            owner: owner, activePlaybackId: pid, currentViewer: nil, switching: false,
            timeMs: 750_000, durationMs: 3_600_000, ended: false, next: false, atZero: false, hasError: false
        )
        let pending = try XCTUnwrap(closePlan.pendingClose)
        XCTAssertEqual(pending.timeMs, 0)
        XCTAssertEqual(pending.viewerId, "v1")
        let closeJson = Json.encode([
            "timeMs": pending.timeMs, "durationMs": pending.durationMs, "ended": pending.ended, "next": pending.next,
            "error": NSNull(), "hash": "#/player/ep1", "videoId": "tt99999911:1:1",
            "playbackId": pending.playbackId, "viewer": pending.viewerId ?? "",
        ] as JSON)
        _ = harness.eval("window.__dxbiIos.active = ''; window.__dxbiIos.pendingClose = \(Json.quote(closeJson)); window.__dxbiTv.playerClosed();")

        // Messages 3 & 4: veraFinishSignOut() -> phone.veraSignOut + signOut (Ctx.Logout)
        _ = harness.eval("window.__dxbiEngine.handle({ id: 2, op: 'dx', args: { method: 'phone.veraSignOut', args: [] } });")
        _ = harness.eval("window.__dxbiEngine.handle({ id: 3, op: 'signOut', args: {} });")
        harness.drain()

        let seekIdx = harness.eval("_events.findIndex(function(e){ return e.kind === 'dispatch' && e.coreProfile === 'p_v1' && e.action.action === 'Player' && e.action.args && e.action.args.args && e.action.args.args.time === 750000; })")?.toInt32() ?? -1
        let veraSignOutIdx = harness.eval("_events.findIndex(function(e){ return e.kind === 'veraSignOut'; })")?.toInt32() ?? -1
        let logoutIdx = harness.eval("_events.findIndex(function(e){ return e.kind === 'dispatch' && e.action.action === 'Ctx' && e.action.args && e.action.args.action === 'Logout'; })")?.toInt32() ?? -1

        XCTAssertGreaterThanOrEqual(seekIdx, 0, "sign-out must flush progress before clearing account")
        XCTAssertGreaterThan(veraSignOutIdx, seekIdx, "progress save must run before phone.veraSignOut")
        XCTAssertGreaterThan(logoutIdx, veraSignOutIdx, "progress save must run before Core Logout")

        // Post-flush playerClosed(timeMs: 0) must not emit Seek(0) after 750000
        let zeroSeeksAfterFlush = harness.eval("_events.slice(\(seekIdx + 1)).filter(function(e){ return e.kind === 'dispatch' && e.action.action === 'Player' && e.action.args && e.action.args.args && e.action.args.args.time === 0; }).length")?.toInt32() ?? -1
        XCTAssertEqual(zeroSeeksAfterFlush, 0)
    }

    @MainActor
    private final class ActivePlaybackSpy: PlayLaneActive {
        var stopCount = 0
        func stopForViewerSwitch() { stopCount += 1 }
    }

    private final class SharedAccountSpy: SharedEngine, @unchecked Sendable {
        let isHere = true
        private let lock = NSLock()
        private(set) var told: [(name: String, args: String)] = []

        func ask(_ name: String, _ args: String) async -> String? { nil }
        func listen(_ name: String, _ args: String) -> AsyncStream<String> { AsyncStream { $0.finish() } }
        func tell(_ name: String, _ args: String) {
            lock.withLock { told.append((name, args)) }
        }
    }

    /** Real `Stremio` lifecycle: `signOut()` tears down active playback & bumps sequences; `veraChooseViewer` balances `veraSwitchDepth` */
    @MainActor
    func testStremioSignOutAndChooseViewerLifecycle() async {
        let defaults = UserDefaults.standard
        let priorSigningOut = defaults.object(forKey: "signingOut")
        let priorGuest = defaults.object(forKey: "guest")
        defer {
            if let priorSigningOut { defaults.set(priorSigningOut, forKey: "signingOut") } else { defaults.removeObject(forKey: "signingOut") }
            if let priorGuest { defaults.set(priorGuest, forKey: "guest") } else { defaults.removeObject(forKey: "guest") }
        }

        let stremio = Stremio()
        stremio.viewer = Viewer(id: "v1", name: "Sam")
        let spy = ActivePlaybackSpy()
        stremio.playLane.track(spy)
        let seqBefore = stremio.veraSignOutSeq
        let genBefore = stremio.profilesLane.generation

        // (what they picked in the player goes with them; the phone's gestures stay)
        let picked = PlayerControlsModel.Prefs(viewer: "vera-test-viewer", title: "tt99999911")
        picked.speed = 1.5
        picked.subtitleChoice = "off"
        let priorSeek = PlayerControlsModel.Prefs.gestureOn("seek")
        PlayerControlsModel.Prefs.setGesture("seek", on: !priorSeek)
        defer {
            PlayerControlsModel.Prefs.setGesture("seek", on: priorSeek)
            picked.speed = nil
            picked.subtitleChoice = nil
        }

        // veraChooseViewer balances veraSwitchDepth back to 0 even when fixture returns nil
        _ = await stremio.veraChooseViewer("v2", pin: nil)
        XCTAssertEqual(stremio.veraSwitchDepth, 0)
        XCTAssertEqual(picked.speed, 1.5, "another viewer of the same account takes nothing away")

        // signOut() flushes, tears down active playback via PlayLane.forget(), clears viewer, and increments counters
        stremio.signOut()
        XCTAssertEqual(spy.stopCount, 1)
        XCTAssertNil(stremio.viewer)
        XCTAssertGreaterThan(stremio.veraSignOutSeq, seqBefore)
        XCTAssertGreaterThan(stremio.profilesLane.generation, genBefore)
        XCTAssertNil(picked.speed)
        XCTAssertNil(picked.subtitleChoice)
        XCTAssertEqual(PlayerControlsModel.Prefs.gestureOn("seek"), !priorSeek)
    }

    /**
     * Sign-out and account switch (`veraClearAccountState`) must wipe every account- and viewer-scoped
     * cache and preference across Library, Title, Home, Search, and Party so nothing leaks into the next account.
     */
    @MainActor
    func testClearAccountStateWipesLibraryAndLaneCaches() {
        let defaults = UserDefaults.standard
        let trackedKeys = [
            "partyName", "x.billboardSeconds", "x.fresh", "x.moods", "x.homeLimits", "x.homeRules", "x.adultMarked",
            "x.billboard", "x.layout", "recentSearches.main", "recentSearches.first.main:0", "state.ctx",
            "library.items.acct-a.main:0", "library.choice.acct-a.main",
            "title.epFilter.main:tt99999911", "title.epOrder.main:tt99999911",
        ]
        let saved = Dictionary(uniqueKeysWithValues: trackedKeys.map { ($0, defaults.object(forKey: $0)) })
        defer {
            for key in trackedKeys {
                if let value = saved[key] ?? nil { defaults.set(value, forKey: key) } else { defaults.removeObject(forKey: key) }
            }
        }

        let stremio = Stremio()
        let sampleItem = LibraryItem(id: "tt99999901", type: "movie", name: "Harbour Lights")
        let customChoice = LibraryChoice(sort: .name, down: true, filters: [.watched: 1], showTitles: true, group: .status)

        func seed() {
            stremio.viewer = Viewer(id: "main", name: "Sam")
            stremio.libraryLane.all = [sampleItem]
            stremio.libraryLane.categories = [LibraryCategory(id: "c1", name: "Rainy days", ids: ["tt99999901"])]
            LibraryLane.saveCached([sampleItem], account: "acct-a", viewerTag: "main:0", defaults: defaults)
            customChoice.save(account: "acct-a", viewer: "main", defaults: defaults)
            stremio.titleLane.keepEpisodePrefs(viewer: "main", titleId: "tt99999911", filter: .notWatched, order: .lastToFirst)
            stremio.homeLane.billboardSeconds = 0
            defaults.set(0, forKey: "x.billboardSeconds")
            defaults.set("{}", forKey: "x.fresh")
            defaults.set("{}", forKey: "x.moods")
            defaults.set("{}", forKey: "x.homeLimits")
            defaults.set("{}", forKey: "x.homeRules")
            defaults.set("{}", forKey: "x.adultMarked")
            defaults.set("[]", forKey: "x.billboard")
            defaults.set("{}", forKey: "x.layout")
            defaults.set("[{\"q\":\"orbit\"}]", forKey: "recentSearches.main")
            defaults.set("{\"moods\":[]}", forKey: "recentSearches.first.main:0")
            defaults.set("Sam", forKey: "partyName")
            defaults.set("{\"signedIn\":true}", forKey: "state.ctx")
        }

        func assertCleared(signingOut: Bool) {
            XCTAssertNil(LibraryLane.readCached(account: "acct-a", viewerTag: "main:0", defaults: defaults))
            XCTAssertEqual(LibraryChoice.load(account: "acct-a", viewer: "main", defaults: defaults), LibraryChoice())
            XCTAssertNil(stremio.libraryLane.all)
            XCTAssertTrue(stremio.libraryLane.categories.isEmpty)

            let ep = stremio.titleLane.episodePrefs(viewer: "main", titleId: "tt99999911")
            XCTAssertEqual(ep.0, .all)
            XCTAssertEqual(ep.1, .firstToLast)

            XCTAssertEqual(stremio.homeLane.billboardSeconds, 9)
            XCTAssertNil(defaults.object(forKey: "x.billboardSeconds"))
            XCTAssertNil(defaults.object(forKey: "x.fresh"))
            XCTAssertNil(defaults.object(forKey: "x.moods"))
            XCTAssertNil(defaults.object(forKey: "x.homeLimits"))
            XCTAssertNil(defaults.object(forKey: "x.homeRules"))
            XCTAssertNil(defaults.object(forKey: "x.adultMarked"))
            XCTAssertNil(defaults.object(forKey: "x.billboard"))
            XCTAssertNil(defaults.object(forKey: "x.layout"))
            XCTAssertNil(defaults.object(forKey: "recentSearches.main"))
            XCTAssertNil(defaults.object(forKey: "recentSearches.first.main:0"))
            XCTAssertNil(defaults.object(forKey: "partyName"))
            if signingOut {
                XCTAssertNil(defaults.object(forKey: "state.ctx"))
            }
        }

        // Account switch (signingOut: false)
        let spy = SharedAccountSpy()
        let shared = VeraShared(spy)
        seed()
        stremio.veraClearAccountState(signingOut: false, shared: shared)
        assertCleared(signingOut: false)
        XCTAssertTrue(spy.told.isEmpty)

        // Sign-out (signingOut: true) — also notifies VeraShared immediately for offline sign-out
        seed()
        stremio.veraClearAccountState(signingOut: true, shared: shared)
        assertCleared(signingOut: true)
        XCTAssertEqual(spy.told.last?.name, "account")
        XCTAssertTrue(spy.told.last?.args.contains("\"key\":\"\"") == true)
    }
}
