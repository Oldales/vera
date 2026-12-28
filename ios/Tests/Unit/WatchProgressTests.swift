import JavaScriptCore
import XCTest
@testable import Dxbi

/**
 * Verifies viewer-scoped watch-progress rules (`WatchProgress`, `PlayLane`, `PlaybackProgressSpec.lean`),
 * including end-to-end execution against the shipped `dxbi-tv.js` and `dxbi-engine.js` bundles inside
 * JavaScriptCore with independent Vera viewer and Core profile identities.
 */
final class WatchProgressTests: XCTestCase {

    // MARK: - Production bridge harness (shipped dxbi-tv.js + dxbi-engine.js in JavaScriptCore)

    private struct ProductionBridge {
        let context: JSContext
        private(set) var lastException: String?

        static func boot(
            initialViewer: String,
            initialCoreProfile: String,
            initialPendingClose: String = "",
            file: StaticString = #filePath,
            line: UInt = #line
        ) throws -> ProductionBridge {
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
            var _played = [], _controls = [], _dispatched = [], _replies = [];
            var _holdPlayerState = false, _heldResolvers = [];
            function releasePlayerState() { _holdPlayerState = false; var list = _heldResolvers.splice(0); list.forEach(function(r){ r(_state); }); }
            var _ios = window.__dxbiIos = { settings: {}, plugin: "", active: "", pendingClose: \(Json.quote(initialPendingClose)), utcOffset: 0 };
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
                return Promise.resolve(["#/player/ep1", "#/player/epA", "#/player/epB"].indexOf(link) >= 0 ? "allow" : "deny");
              },
              phone: { viewers: function(){ return { accent: "#E5A93C" }; } }
            };
            window.core = {
              getState: function(m){
                if (m === "player" && _holdPlayerState) return new Promise(function(r){ _heldResolvers.push(r); });
                return Promise.resolve(m === "player" ? _state : { profile: { settings: {} } });
              },
              dispatch: function(a){ _dispatched.push({ veraViewer: _viewer, coreProfile: _coreProfile, action: a }); }
            };
            window.DxbiTV = {
              pluginSource: function(){ return ""; },
              getSettings: function(){ return "{}"; },
              saveSetting: function(){},
              play: function(t, json){ _played.push(JSON.parse(json)); },
              activePlayback: function(){ return _ios.active || ""; },
              takePendingClose: function(){ var c = _ios.pendingClose; _ios.pendingClose = ""; return c || ""; },
              control: function(t, json){ _controls.push(JSON.parse(json)); },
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

            let bridge = ProductionBridge(context: ctx, lastException: caught)
            bridge.drain()
            return bridge
        }

        func eval(_ script: String) -> JSValue? {
            context.evaluateScript(script)
        }

        func drain() {
            for _ in 0..<8 {
                _ = context.evaluateScript("drainTimers();")
            }
        }

        func progressWrites(forCoreProfile profile: String, atTimeMs ms: Int) -> Int32 {
            eval("""
            _dispatched.filter(function(d){
              return d.coreProfile === \(Json.quote(profile))
                && d.action && d.action.action === "Player"
                && d.action.args && d.action.args.args
                && d.action.args.args.time === \(ms);
            }).length
            """)?.toInt32() ?? -1
        }
    }

    // MARK: - Ownership capture

    func testOwnerPrefersPayloadViewerAndFallsBackToStartingViewer() {
        let fromPayload = WatchProgress.Owner(
            payload: ["playbackId": "p1", "viewer": "v1"],
            startingViewer: "v2"
        )
        XCTAssertEqual(fromPayload.playbackId, "p1")
        XCTAssertEqual(fromPayload.viewerId, "v1")
        XCTAssertFalse(fromPayload.offline)

        let fromFallback = WatchProgress.Owner(
            payload: ["playbackId": "p2", "viewer": ""],
            startingViewer: "v1"
        )
        XCTAssertEqual(fromFallback.viewerId, "v1")

        let offline = WatchProgress.Owner(
            payload: ["offline": "dl-1", "viewer": "v1"],
            startingViewer: "v1"
        )
        XCTAssertTrue(offline.offline)
        XCTAssertEqual(offline.playbackId, "")
    }

    // MARK: - Play start, tokens & adult fallback

    func testPlayStartRejectsViewerSwitchMidSwitchForgetAndAnonymousMismatch() {
        XCTAssertTrue(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v1", requestSeq: 3, currentSeq: 3, switching: false
        ))
        XCTAssertFalse(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v2", requestSeq: 3, currentSeq: 3, switching: false
        ))
        XCTAssertFalse(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v1", requestSeq: 3, currentSeq: 3, switching: true
        ))
        // Switched v1 -> v2 -> v1 while PlayLane.forget() advanced requestSeq
        XCTAssertFalse(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v1", requestSeq: 3, currentSeq: 4, switching: false
        ))
        // Wire viewer always produces explicit string (never nil/omitted on the bridge)
        XCTAssertEqual(WatchProgress.wireViewer(nil), "")
        XCTAssertEqual(WatchProgress.wireViewer(""), "")
        XCTAssertEqual(WatchProgress.wireViewer("v1"), "v1")
    }

    func testAdultAllowedStaysBoundToRequestingViewer() {
        XCTAssertTrue(WatchProgress.adultAllowed(
            requestViewer: "v1", currentViewer: "v1", rulesViewer: "v1",
            kids: false, kidsAge: 0, adultContent: true
        ))
        XCTAssertFalse(WatchProgress.adultAllowed(
            requestViewer: "v1", currentViewer: "v2", rulesViewer: "v2",
            kids: false, kidsAge: 0, adultContent: true
        ))
        XCTAssertFalse(WatchProgress.adultAllowed(
            requestViewer: "v1", currentViewer: "v1", rulesViewer: "v2",
            kids: false, kidsAge: 0, adultContent: true
        ))
        XCTAssertFalse(WatchProgress.adultAllowed(
            requestViewer: "v1", currentViewer: "v1", rulesViewer: "v1",
            kids: true, kidsAge: 0, adultContent: true
        ))
        XCTAssertFalse(WatchProgress.adultAllowed(
            requestViewer: "v1", currentViewer: "v1", rulesViewer: "v1",
            kids: false, kidsAge: 10, adultContent: true
        ))
        XCTAssertFalse(WatchProgress.adultAllowed(
            requestViewer: nil, currentViewer: nil, rulesViewer: nil,
            kids: false, kidsAge: 0, adultContent: true
        ))
    }

    func testHandoffRejectsOtherViewerSignOutMidSwitchTimedOutAndOutOfOrderTokens() {
        XCTAssertTrue(WatchProgress.acceptHandoff(payloadViewer: "v1", currentViewer: "v1", switching: false, payloadToken: 2, pendingSeq: 2))
        XCTAssertTrue(WatchProgress.acceptHandoff(payloadViewer: "v1", currentViewer: "v1", switching: false, payloadToken: 0, pendingSeq: 2))
        XCTAssertTrue(WatchProgress.acceptHandoff(payloadViewer: nil, currentViewer: nil, switching: false, payloadToken: 0, pendingSeq: nil))

        // Out-of-order request A (token 1) arriving after request B (pendingSeq 2) for the SAME viewer -> rejected!
        XCTAssertFalse(WatchProgress.acceptHandoff(payloadViewer: "v1", currentViewer: "v1", switching: false, payloadToken: 1, pendingSeq: 2))
        // Timed-out, cleared, or already-consumed request (pendingSeq == nil) with nonzero token -> rejected!
        XCTAssertFalse(WatchProgress.acceptHandoff(payloadViewer: "v1", currentViewer: "v1", switching: false, payloadToken: 2, pendingSeq: nil))
        // Switch-back v1 -> v2 -> v1 after PlayLane.forget() cleared pendingSeq -> rejected!
        XCTAssertFalse(WatchProgress.acceptHandoff(payloadViewer: "v1", currentViewer: "v1", switching: false, payloadToken: 3, pendingSeq: nil))
        // Other viewer, sign-out, guest -> signed-in, mid-switch -> rejected!
        XCTAssertFalse(WatchProgress.acceptHandoff(payloadViewer: "v1", currentViewer: "v2", switching: false, payloadToken: 0, pendingSeq: nil))
        XCTAssertFalse(WatchProgress.acceptHandoff(payloadViewer: "v1", currentViewer: nil, switching: false, payloadToken: 0, pendingSeq: nil))
        XCTAssertFalse(WatchProgress.acceptHandoff(payloadViewer: nil, currentViewer: "v1", switching: false, payloadToken: 0, pendingSeq: nil))
        XCTAssertFalse(WatchProgress.acceptHandoff(payloadViewer: "v1", currentViewer: "v1", switching: true, payloadToken: 2, pendingSeq: 2))
    }

    // MARK: - Production bridge tests (real shipped dxbi-tv.js + dxbi-engine.js)

    func testProductionBridgePlayRejectsMismatchedAndAnonymousViewerWhileLegacyLeaks() throws {
        // Counterexample of today's bug: omitting "viewer" leaks v1's play into v2 on the real bridge
        let legacy = try ProductionBridge.boot(initialViewer: "v2", initialCoreProfile: "p2")
        _ = legacy.eval("window.__dxbiEngine.handle({ id: 1, op: 'play', args: { link: '#/player/ep1' } });")
        legacy.drain()
        XCTAssertEqual(legacy.eval("_played.length")?.toInt32(), 1)
        XCTAssertEqual(legacy.eval("_played[0].viewer")?.toString(), "v2")

        // Fixed play() sends explicit wireViewer ("v1") + nextToken -> rejected after switch to v2
        let fixed = try ProductionBridge.boot(initialViewer: "v2", initialCoreProfile: "p2")
        _ = fixed.eval("window.__dxbiEngine.handle({ id: 1, op: 'play', args: { link: '#/player/ep1', viewer: \(Json.quote(WatchProgress.wireViewer("v1"))), nextToken: 1 } });")
        fixed.drain()
        XCTAssertEqual(fixed.eval("_played.length")?.toInt32(), 0)
        XCTAssertEqual(fixed.eval("_replies[_replies.length - 1].data")?.toBool(), false)

        // Fixed anonymous play() sends explicit "" (never omitted) -> rejected when page is already on v2
        _ = fixed.eval("window.__dxbiEngine.handle({ id: 2, op: 'play', args: { link: '#/player/ep1', viewer: \(Json.quote(WatchProgress.wireViewer(nil))), nextToken: 2 } });")
        fixed.drain()
        XCTAssertEqual(fixed.eval("_played.length")?.toInt32(), 0)
        XCTAssertEqual(fixed.eval("_replies[_replies.length - 1].data")?.toBool(), false)
    }

    func testProductionBridgeProgressGuardWritesToOwnerAndDropsAfterInFlightSwitch() throws {
        let bridge = try ProductionBridge.boot(initialViewer: "v1", initialCoreProfile: "p1")
        _ = bridge.eval("window.__dxbiEngine.handle({ id: 1, op: 'play', args: { link: '#/player/ep1', viewer: 'v1', nextToken: 1 } });")
        bridge.drain()
        XCTAssertEqual(bridge.eval("_played.length")?.toInt32(), 1)
        let pid = try XCTUnwrap(bridge.eval("_played[0].playbackId")?.toString())
        XCTAssertEqual(bridge.eval("_played[0].viewer")?.toString(), "v1")
        XCTAssertEqual(bridge.eval("_played[0].nextToken")?.toInt32(), 1)

        // Exact JS queued by Stremio.progress(...) for viewer v1
        let saveAt600 = "\(WatchProgress.jsViewerGuard(for: "v1"))window.__dxbiTv && window.__dxbiTv.onProgress(600000, 3600000, false, \(Json.quote(pid)), 0, false)"
        _ = bridge.eval(saveAt600)
        XCTAssertEqual(bridge.progressWrites(forCoreProfile: "p1", atTimeMs: 600_000), 1)
        XCTAssertEqual(bridge.progressWrites(forCoreProfile: "p2", atTimeMs: 600_000), 0)

        // Viewer & Core switch to v2/p2 while another v1 save is in flight -> dropped, p2 stays untouched!
        _ = bridge.eval("_viewer = 'v2'; _coreProfile = 'p2';")
        let saveAt900 = "\(WatchProgress.jsViewerGuard(for: "v1"))window.__dxbiTv && window.__dxbiTv.onProgress(900000, 3600000, true, \(Json.quote(pid)), 0, true)"
        _ = bridge.eval(saveAt900)
        XCTAssertEqual(bridge.progressWrites(forCoreProfile: "p1", atTimeMs: 600_000), 1)
        XCTAssertEqual(bridge.progressWrites(forCoreProfile: "p2", atTimeMs: 900_000), 0)
    }

    func testProductionBridgeRejectHandoffAfterPriorStreamDoesNotRelaunchUnderIncomingViewer() throws {
        let bridge = try ProductionBridge.boot(initialViewer: "v1", initialCoreProfile: "p1")

        // 1. Start stream A through the real bridge so history holds ["#/dxbi", "#/player/epA"]
        _ = bridge.eval("window.__dxbiEngine.handle({ id: 1, op: 'play', args: { link: '#/player/epA', viewer: 'v1', nextToken: 1 } });")
        bridge.drain()
        XCTAssertEqual(bridge.eval("_played.length")?.toInt32(), 1)
        let pidA = try XCTUnwrap(bridge.eval("_played[0].playbackId")?.toString())
        _ = bridge.eval("window.__dxbiIos.active = JSON.stringify(_played[0]); window.__dxbiIos.pendingClose = JSON.stringify({ playbackId: 'pPrev', viewer: 'v1' });")

        // 2. Start stream B through the real bridge so history holds ["#/dxbi", "#/player/epA", "#/player/epB"]
        _ = bridge.eval("window.__dxbiEngine.handle({ id: 2, op: 'play', args: { link: '#/player/epB', viewer: 'v1', nextToken: 2 } });")
        bridge.drain()
        XCTAssertEqual(bridge.eval("_played.length")?.toInt32(), 2)
        let pidB = try XCTUnwrap(bridge.eval("_played[1].playbackId")?.toString())
        XCTAssertEqual(bridge.eval("location.hash")?.toString(), "#/player/epB")

        // 3. Viewer switches to v2/p2 before Swift receives & rejects B
        _ = bridge.eval("_viewer = 'v2'; _coreProfile = 'p2';")
        let payloadB: JSON = ["playbackId": pidB, "viewer": "v1", "hash": "#/player/epB", "videoId": "tt99999911:1:1"]
        let ownerB = WatchProgress.Owner(payload: payloadB, startingViewer: "v1")
        let cleanupJs = WatchProgress.jsRejectHandoff(payload: payloadB, owner: ownerB)
        XCTAssertFalse(cleanupJs.isEmpty)
        _ = bridge.eval(cleanupJs)
        bridge.drain()

        // Must park on #/dxbi without calling history.back() onto #/player/epA (which would relaunch A under v2 with token 0!)
        XCTAssertEqual(bridge.eval("_played.length")?.toInt32(), 2)
        XCTAssertEqual(bridge.eval("location.hash")?.toString(), "#/dxbi")
        XCTAssertEqual(bridge.eval("JSON.parse(window.__dxbiIos.active).playbackId")?.toString(), pidA)
        XCTAssertEqual(bridge.eval("JSON.parse(window.__dxbiIos.pendingClose).playbackId")?.toString(), "pPrev")
        XCTAssertEqual(bridge.eval("_controls.length")?.toInt32(), 0)
        XCTAssertEqual(bridge.eval("_dispatched.filter(function(d){ return d.veraViewer === 'v2'; }).length")?.toInt32(), 0)
    }

    func testProductionBridgeRejectHandoffSparesNewerPreparingRequestOnSameRoute() throws {
        let bridge = try ProductionBridge.boot(initialViewer: "v1", initialCoreProfile: "p1")

        // 1. Handoff B (token 2) finishes preparing on #/player/epB (sets tv.partyVideo to B)
        _ = bridge.eval("window.__dxbiEngine.handle({ id: 1, op: 'play', args: { link: '#/player/epB', viewer: 'v1', nextToken: 2 } });")
        bridge.drain()
        XCTAssertEqual(bridge.eval("_played.length")?.toInt32(), 1)
        let pidB = try XCTUnwrap(bridge.eval("_played[0].playbackId")?.toString())

        // 2. Request C (token 3) begins preparing on the SAME route #/player/epB (tv.partyVideo still points to B!)
        _ = bridge.eval("_holdPlayerState = true; window.__dxbiEngine.handle({ id: 2, op: 'play', args: { link: '#/player/epB', viewer: 'v1', nextToken: 3 } });")

        // 3. Swift rejects stale B while C is still preparing -> must NOT park #/dxbi or cancel C!
        let payloadB: JSON = ["playbackId": pidB, "viewer": "v1", "hash": "#/player/epB", "videoId": "tt99999911:1:1"]
        let ownerB = WatchProgress.Owner(payload: payloadB, startingViewer: "v1")
        _ = bridge.eval(WatchProgress.jsRejectHandoff(payload: payloadB, owner: ownerB))
        bridge.drain()

        // 4. Let C finish preparing -> C reaches native with nextToken 3!
        _ = bridge.eval("releasePlayerState();")
        bridge.drain()
        XCTAssertEqual(bridge.eval("_played.length")?.toInt32(), 2)
        XCTAssertEqual(bridge.eval("_played[1].nextToken")?.toInt32(), 3)
        XCTAssertEqual(bridge.eval("location.hash")?.toString(), "#/player/epB")
    }

    func testProductionBridgeWebViewRestartRecoveryRequiresViewerInPendingClose() throws {
        // 1. Legacy close JSON (missing "viewer"): real dxbi-tv.js resumePlayback() drops v1's progress!
        let legacyCloseJson = Json.encode([
            "timeMs": 900_000, "durationMs": 3_600_000, "ended": false, "next": false,
            "error": NSNull(), "hash": "#/player/ep1", "videoId": "tt99999911:1:1", "playbackId": "p1",
        ] as JSON)
        let legacyBoot = try ProductionBridge.boot(initialViewer: "v1", initialCoreProfile: "p1", initialPendingClose: legacyCloseJson)
        XCTAssertEqual(legacyBoot.progressWrites(forCoreProfile: "p1", atTimeMs: 900_000), 0)

        // 2. Fixed close JSON built from WatchProgress.planClose (carries "viewer": "v1"):
        let owner = WatchProgress.Owner(playbackId: "p1", viewerId: "v1", offline: false)
        let plan = WatchProgress.planClose(
            owner: owner, activePlaybackId: "p1", currentViewer: "v1", switching: false,
            timeMs: 900_000, durationMs: 3_600_000, ended: false, next: false, atZero: false, hasError: false
        )
        let pending = try XCTUnwrap(plan.pendingClose)
        let fixedCloseJson = Json.encode([
            "timeMs": pending.timeMs, "durationMs": pending.durationMs, "ended": pending.ended, "next": pending.next,
            "error": NSNull(), "hash": "#/player/ep1", "videoId": "tt99999911:1:1",
            "playbackId": pending.playbackId, "viewer": pending.viewerId ?? "",
        ] as JSON)

        // Same viewer (v1/p1) recovers 900_000 ms on real dxbi-tv.js resumePlayback()
        let starterBoot = try ProductionBridge.boot(initialViewer: "v1", initialCoreProfile: "p1", initialPendingClose: fixedCloseJson)
        XCTAssertEqual(starterBoot.progressWrites(forCoreProfile: "p1", atTimeMs: 900_000), 1)

        // Another viewer (v2/p2) never receives v1's progress on restart
        let otherBoot = try ProductionBridge.boot(initialViewer: "v2", initialCoreProfile: "p2", initialPendingClose: fixedCloseJson)
        XCTAssertEqual(otherBoot.progressWrites(forCoreProfile: "p2", atTimeMs: 900_000), 0)
    }

    // MARK: - Progress, close & external player unit rules

    func testProgressEmitsOnlyForActiveOwnerAndCurrentViewer() {
        let ownerA = WatchProgress.Owner(playbackId: "pA", viewerId: "v1", offline: false)
        XCTAssertTrue(WatchProgress.mayEmitProgress(owner: ownerA, activePlaybackId: "pA", currentViewer: "v1", switching: false))
        XCTAssertFalse(WatchProgress.mayEmitProgress(owner: ownerA, activePlaybackId: "pA", currentViewer: "v2", switching: false))
        // Flush after veraSwitchDepth > 0 is dropped (must flush before switching)
        XCTAssertFalse(WatchProgress.mayEmitProgress(owner: ownerA, activePlaybackId: "pA", currentViewer: "v1", switching: true))
        XCTAssertFalse(WatchProgress.mayEmitProgress(owner: ownerA, activePlaybackId: "pB", currentViewer: "v1", switching: false))
        let offline = WatchProgress.Owner(playbackId: "pOff", viewerId: "v1", offline: true)
        XCTAssertFalse(WatchProgress.mayEmitProgress(owner: offline, activePlaybackId: "pOff", currentViewer: "v1", switching: false))
        let empty = WatchProgress.Owner(playbackId: "", viewerId: "v1", offline: false)
        XCTAssertFalse(WatchProgress.mayEmitProgress(owner: empty, activePlaybackId: "", currentViewer: "v1", switching: false))
    }

    func testJsViewerGuardHandlesMissingBridgeEmptyViewerAndSpecialCharacters() throws {
        let context = try XCTUnwrap(JSContext())
        var jsException: String?
        context.exceptionHandler = { _, exc in jsException = exc?.toString() }

        context.evaluateScript("var window = this; var called = 0;")
        context.evaluateScript("\(WatchProgress.jsViewerGuard(for: "v1"))(called += 1)")
        XCTAssertNil(jsException)
        XCTAssertEqual(context.evaluateScript("called")?.toInt32(), 0)

        context.evaluateScript("\(WatchProgress.jsViewerGuard(for: nil))(called += 1)")
        XCTAssertNil(jsException)
        XCTAssertEqual(context.evaluateScript("called")?.toInt32(), 1)

        let tricky = "v\"1\\'\n"
        context.evaluateScript("window.__dxbi = { veraViewer: function () { return \(Json.quote(tricky)); } };")
        context.evaluateScript("\(WatchProgress.jsViewerGuard(for: tricky))(called += 1)")
        XCTAssertNil(jsException)
        XCTAssertEqual(context.evaluateScript("called")?.toInt32(), 2)
    }

    func testJsErrorLogDropsQueuedLogAfterViewerSwitch() throws {
        let context = try XCTUnwrap(JSContext())
        var jsException: String?
        context.exceptionHandler = { _, exc in jsException = exc?.toString() }

        context.evaluateScript("""
        var window = this;
        var currentViewer = "v1";
        var logged = [];
        window.__dxbi = { veraViewer: function () { return currentViewer; } };
        window.veraLog = { add: function (kind, where) { logged.push({ viewer: currentViewer, kind: kind, where: where }); } };
        """)

        let queued = WatchProgress.jsErrorLog(for: "v1")
        context.evaluateScript(queued)
        XCTAssertNil(jsException)
        XCTAssertEqual(context.evaluateScript("logged.length")?.toInt32(), 1)
        XCTAssertEqual(context.evaluateScript("logged[0].viewer")?.toString(), "v1")

        // Viewer switches before queued error log runs -> dropped, never attributed to v2
        context.evaluateScript("currentViewer = 'v2';")
        context.evaluateScript(queued)
        XCTAssertNil(jsException)
        XCTAssertEqual(context.evaluateScript("logged.length")?.toInt32(), 1)
    }

    func testCloseAfterSwitchSuppressesProgressNextAtZeroAndErrorToast() {
        let owner = WatchProgress.Owner(playbackId: "p1", viewerId: "v1", offline: false)
        let plan = WatchProgress.planClose(
            owner: owner, activePlaybackId: "p1", currentViewer: "v2", switching: false,
            timeMs: 900_000, durationMs: 3_600_000, ended: true, next: true, atZero: true, hasError: true
        )
        XCTAssertTrue(plan.clearNativePlayback)
        XCTAssertTrue(plan.clearJsActive)
        XCTAssertFalse(plan.sameViewer)
        XCTAssertFalse(plan.showErrorToast)
        XCTAssertEqual(
            plan.pendingClose,
            WatchProgress.ClosePayload(
                playbackId: "p1", viewerId: "v1", timeMs: 0, durationMs: 0,
                ended: false, next: false, atZero: false
            )
        )
    }

    func testStaleCloseSparesNewerPlaybackAndHandoffCloseClearsJsActive() {
        let staleOwner = WatchProgress.Owner(playbackId: "pA", viewerId: "v1", offline: false)
        let stalePlan = WatchProgress.planClose(
            owner: staleOwner, activePlaybackId: "pB", currentViewer: "v2", switching: false,
            timeMs: 120_000, durationMs: 3_600_000, ended: false, next: true, atZero: false, hasError: true
        )
        XCTAssertFalse(stalePlan.clearNativePlayback)
        XCTAssertFalse(stalePlan.clearJsActive)
        XCTAssertNil(stalePlan.pendingClose)
        XCTAssertFalse(stalePlan.showErrorToast)

        let downloadOwner = WatchProgress.Owner(playbackId: "pDL", viewerId: "v1", offline: false)
        let dlPlan = WatchProgress.planClose(
            owner: downloadOwner, activePlaybackId: nil, currentViewer: "v1", switching: false,
            timeMs: 0, durationMs: 0, ended: false, next: false, atZero: false, hasError: false
        )
        XCTAssertFalse(dlPlan.clearNativePlayback)
        XCTAssertTrue(dlPlan.clearJsActive)
        XCTAssertEqual(dlPlan.pendingClose?.viewerId, "v1")
    }

    func testExternalLaunchRequiresActiveOwnerAndMatchingViewer() {
        let owner = WatchProgress.Owner(playbackId: "p1", viewerId: "v1", offline: false)
        XCTAssertTrue(WatchProgress.mayLaunchExternalPlayer(owner: owner, activePlaybackId: "p1", currentViewer: "v1", switching: false))
        // Stale Playback view after replacement cannot launch external player or mark watched
        XCTAssertFalse(WatchProgress.mayLaunchExternalPlayer(owner: owner, activePlaybackId: "p2", currentViewer: "v1", switching: false))
        XCTAssertFalse(WatchProgress.mayLaunchExternalPlayer(owner: owner, activePlaybackId: nil, currentViewer: "v1", switching: false))
        XCTAssertFalse(WatchProgress.mayLaunchExternalPlayer(owner: owner, activePlaybackId: "p1", currentViewer: "v2", switching: false))
        XCTAssertFalse(WatchProgress.mayLaunchExternalPlayer(owner: owner, activePlaybackId: "p1", currentViewer: "v1", switching: true))

        XCTAssertTrue(WatchProgress.mayMarkWatchedElsewhere(owner: owner, currentViewer: "v1", switching: false))
        XCTAssertFalse(WatchProgress.mayMarkWatchedElsewhere(owner: owner, currentViewer: "v2", switching: false))
        XCTAssertFalse(WatchProgress.mayMarkWatchedElsewhere(owner: owner, currentViewer: "v1", switching: true))
    }

    // MARK: - PlayLane lifecycle & out-of-order requests

    @MainActor
    private final class ActivePlaybackSpy: PlayLaneActive {
        var stopCount = 0
        func stopForViewerSwitch() { stopCount += 1 }
    }

    @MainActor
    func testPlayLaneLifecycleTearsDownActivePlaybackAndMatchesTokens() {
        let lane = PlayLane()
        let spy = ActivePlaybackSpy()
        lane.track(spy)

        // Two same-viewer requests A (player) and B (download) completing out of order:
        let seqA = lane.beginRequest(viewer: "v1", target: .player)
        let seqB = lane.beginRequest(viewer: "v1", target: .download)
        XCTAssertEqual(seqA, 1)
        XCTAssertEqual(seqB, 2)

        // A's token (1) cannot consume B's .download target, and autonomous token 0 cannot either!
        XCTAssertEqual(lane.takeTarget(for: "v1", token: seqA), .player)
        XCTAssertEqual(lane.takeTarget(for: "v1", token: 0), .player)
        XCTAssertEqual(lane.pendingRequest?.seq, seqB)

        // Wrong viewer with B's token cannot consume B's target either
        XCTAssertEqual(lane.takeTarget(for: "v2", token: seqB), .player)
        XCTAssertEqual(lane.pendingRequest?.seq, seqB)

        // B's token with matching viewer consumes .download once
        XCTAssertEqual(lane.takeTarget(for: "v1", token: seqB), .download)
        XCTAssertNil(lane.pendingRequest)
        XCTAssertEqual(lane.takeTarget(for: "v1", token: seqB), .player)

        // Failed launch clears matching pending request cleanly
        let seqC = lane.beginRequest(viewer: "v1", target: .otherApp)
        lane.clearPending(ifSeq: seqC)
        XCTAssertNil(lane.pendingRequest)

        // forget() tears down active playback, clears pending request, and invalidates prior seq even after switch-back
        let seqD = lane.beginRequest(viewer: "v1", target: .download)
        lane.forget()
        XCTAssertEqual(spy.stopCount, 1)
        XCTAssertNil(lane.activePlayback)
        XCTAssertNil(lane.pendingRequest)
        XCTAssertGreaterThan(lane.requestSeq, seqD)
        XCTAssertFalse(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v1", requestSeq: seqD, currentSeq: lane.requestSeq, switching: false
        ))
        // Second forget() does not double-stop
        lane.forget()
        XCTAssertEqual(spy.stopCount, 1)
    }
}
