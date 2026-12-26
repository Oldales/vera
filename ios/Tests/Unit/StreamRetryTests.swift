import JavaScriptCore
import XCTest
@testable import Dxbi

/**
 * Verifies PR 2 stream replacement, failure classification, inline reconnect/offline-wait rules,
 * transition-cover token safety (`StreamRetry`, `StreamRetrySpec.lean`), and `veraAdultVerdict`
 * native decisions (`PlayAnswer`, `AdultSafetySpec.lean`), including end-to-end execution against
 * the shipped `dxbi-tv.js` and `dxbi-engine.js` bundles inside JavaScriptCore.
 */
final class StreamRetryTests: XCTestCase {

    // MARK: - Production bridge harness (shipped dxbi-tv.js + dxbi-engine.js in JavaScriptCore)

    private struct RetryBridge {
        let context: JSContext

        static func boot(
            initialViewer: String = "v1",
            streamNext: [String] = [],
            traitsByLink: [String: [String]] = [:],
            allowedLinks: Set<String>? = nil,
            quickPlaySpare: String? = nil,
            file: StaticString = #filePath,
            line: UInt = #line
        ) throws -> RetryBridge {
            let tvUrl = try XCTUnwrap(Bundle.main.url(forResource: "dxbi-tv.js", withExtension: nil), "dxbi-tv.js missing", file: file, line: line)
            let engUrl = try XCTUnwrap(Bundle.main.url(forResource: "dxbi-engine.js", withExtension: nil), "dxbi-engine.js missing", file: file, line: line)
            let tvJs = try String(contentsOf: tvUrl, encoding: .utf8)
            let engJs = try String(contentsOf: engUrl, encoding: .utf8)

            let ctx = try XCTUnwrap(JSContext(), file: file, line: line)
            var caught: String?
            ctx.exceptionHandler = { _, exc in caught = exc?.toString() }

            let nextJson = Json.encode(streamNext)
            let traitsJson = Json.encode(traitsByLink)
            let allowedJson = allowedLinks.map { Json.encode(Array($0)) } ?? "null"
            let spareJson = quickPlaySpare.map(Json.quote) ?? "null"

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
              while (_timers.length && n++ < (max || 60)) {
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
            var _played = [], _controls = [], _toasts = [], _qualityChecks = [], _playNotes = [], _retried = [], _quickPlayCalls = 0, _endedTokens = [];
            var _streamNext = \(nextJson);
            var _traitsByLink = \(traitsJson);
            var _allowedLinks = \(allowedJson);
            var _quickPlaySpare = \(spareJson);
            var _releaseByHash = {};
            var _ios = window.__dxbiIos = { settings: {}, plugin: "", active: "", pendingClose: "", utcOffset: 0 };
            function _stateForHash(h) {
              var name = _releaseByHash[h] || "1080p H264";
              return {
                selected: {
                  stream: { url: "https://lab.invalid/file/" + encodeURIComponent(h) + ".mkv", name: name },
                  metaRequest: { path: { type: "series", id: "tt99999911" } },
                  streamRequest: { path: { id: "tt99999911:1:1" } }
                },
                stream: { type: "Ready", content: { url: "https://lab.invalid/file/" + encodeURIComponent(h) + ".mkv" } },
                metaItem: { type: "Ready", content: { id: "tt99999911", type: "series", name: "North Station", videos: [{ id: "tt99999911:1:1", season: 1, episode: 1 }] } },
                libraryItem: { state: { video_id: "tt99999911:1:1", timeOffset: 0 } },
                subtitles: []
              };
            }
            window.__dxbi = {
              settings: {},
              veraViewer: function(){ return _viewer; },
              veraResumeGeneration: function(){ return 1; },
              veraStreamOrder: function(){ return _streamNext.slice(); },
              veraStreamChoices: function(){ return []; },
              veraStreamTraits: function(){ return _traitsByLink; },
              veraTraitsOfLabel: function(label){
                var out = [];
                var s = String(label || "");
                if (/2160p/i.test(s)) out.push("2160p");
                if (/\\bDV\\b|Dolby Vision/i.test(s)) out.push("dv");
                if (/HEVC/i.test(s)) out.push("hevc");
                return out;
              },
              veraPlayNote: function(label, failed){ _playNotes.push({ label: label, failed: !!failed }); },
              veraRetried: function(link){ _retried.push(link); },
              veraPlayed: function(){ return { manual: false, videoId: "tt99999911:1:1" }; },
              veraQualityLink: function(link){
                _qualityChecks.push(link);
                if (_allowedLinks === null) return Promise.resolve(link);
                return Promise.resolve(_allowedLinks.indexOf(link) >= 0 ? link : null);
              },
              veraLinkVerdict: function(link){
                if (_allowedLinks === null) return Promise.resolve("allow");
                return Promise.resolve(_allowedLinks.indexOf(link) >= 0 ? "allow" : "deny");
              },
              veraQuickPlayNext: function(vid, hash, opts){
                if (!_quickPlaySpare) return Promise.resolve("");
                _quickPlayCalls++;
                var spare = _quickPlaySpare;
                _quickPlaySpare = null;
                if (opts && typeof opts.replaceWith === "function") {
                  return Promise.resolve(opts.replaceWith(spare) ? "1080p Spare" : "");
                }
                return Promise.resolve("1080p Spare");
              },
              phone: {
                viewers: function(){ return { accent: "#E5A93C" }; },
                veraCalledOff: function(){ _quickPlaySpare = null; }
              }
            };
            window.core = {
              getState: function(m){
                if (m === "player") return Promise.resolve(_stateForHash(location.hash));
                return Promise.resolve({ profile: { settings: {} } });
              },
              dispatch: function(){}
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
              toast: function(t, text){ _toasts.push(text); },
              engine: function(){},
              findServers: function(){},
              deviceInfo: function(){ return "{}"; },
              utcOffset: function(){ return 0; },
              isPhone: function(){ return true; },
              version: function(){ return "1.0.0"; },
              veraNextEnd: function(t, tok){ _endedTokens.push(tok); }
            };
            """

            ctx.evaluateScript(setup)
            XCTAssertNil(caught, "harness setup threw: \(caught ?? "")", file: file, line: line)
            ctx.evaluateScript(tvJs)
            XCTAssertNil(caught, "dxbi-tv.js threw: \(caught ?? "")", file: file, line: line)
            ctx.evaluateScript(engJs)
            XCTAssertNil(caught, "dxbi-engine.js threw: \(caught ?? "")", file: file, line: line)

            let bridge = RetryBridge(context: ctx)
            bridge.drain()
            return bridge
        }

        func eval(_ script: String) -> JSValue? {
            context.evaluateScript(script)
        }

        func drain() {
            for _ in 0..<12 {
                _ = context.evaluateScript("drainTimers();")
            }
        }

        func launch(hash: String, token: Int, viewer: String = "v1") -> JSON? {
            let msg: JSON = [
                "id": token,
                "op": "play",
                "args": [
                    "link": hash,
                    "viewer": viewer,
                    "nextToken": token,
                ] as JSON,
            ]
            _ = eval("window.__dxbiEngine.handle(\(Json.encode(msg)));")
            drain()
            guard let json = eval("_played.length ? JSON.stringify(_played[_played.length - 1]) : ''")?.toString(),
                  !json.isEmpty else { return nil }
            return Json.decode(json) as? JSON
        }

        func dispatchPendingClose(_ close: JSON) {
            _ = eval("""
            window.__dxbiIos.active = '';
            window.__dxbiIos.pendingClose = \(Json.quote(Json.encode(close)));
            window.__dxbiTv.playerClosed();
            """)
            drain()
        }
    }

    // MARK: - PlayAnswer (AdultSafetySpec.lean & VeraPlayAnswerTest parity)

    func testPlayAnswerReadsThreeAnswersApart() {
        XCTAssertEqual(PlayAnswer.read("#/player/x"), .link("#/player/x"))
        XCTAssertEqual(
            PlayAnswer.read(["veraDenied": "deny", "message": "That isn't available on this profile."]),
            .denied(unavailable: false, message: PlayAnswer.deniedMessage)
        )
        XCTAssertEqual(
            PlayAnswer.read(["veraDenied": "unavailable"]),
            .denied(unavailable: true, message: PlayAnswer.unavailableMessage)
        )
        XCTAssertEqual(PlayAnswer.read(nil), .missing)
        XCTAssertEqual(PlayAnswer.read(""), .missing)
        XCTAssertEqual(PlayAnswer.read(["error": "x"]), .missing)
        XCTAssertEqual(PlayAnswer.read("https://lab.invalid/x.mkv", playerLinksOnly: true), .missing)
        XCTAssertEqual(PlayAnswer.read(["link": "#/player/x", "veraAdult": "clean"], playerLinksOnly: true), .link("#/player/x"))
        XCTAssertEqual(PlayAnswer.read(["link": "https://lab.invalid/x.mkv", "veraAdult": "clean"], playerLinksOnly: true), .missing)
    }

    func testPlayAnswerNeverFallsBackOnDenialOrUnavailable() {
        let option = "#/player/option"
        let deny = PlayAnswer.read(["veraDenied": "deny"])
        let unavailable = PlayAnswer.read(["veraDenied": "unavailable"])
        XCTAssertNotEqual(deny, unavailable, "denial and failed check must remain distinct")

        for adultOn in [true, false] {
            XCTAssertNil(PlayAnswer.nativeLink(adultOn: adultOn, optionPlay: option, answer: deny))
            XCTAssertNil(PlayAnswer.nativeLink(adultOn: adultOn, optionPlay: option, answer: unavailable))
            XCTAssertEqual(
                PlayAnswer.nativeLink(adultOn: adultOn, optionPlay: option, answer: .link("#/player/page")),
                "#/player/page"
            )
        }
        // Missing answer falls back ONLY with 18+ on.
        XCTAssertEqual(PlayAnswer.nativeLink(adultOn: true, optionPlay: option, answer: .missing), option)
        XCTAssertNil(PlayAnswer.nativeLink(adultOn: false, optionPlay: option, answer: .missing))
        XCTAssertEqual(PlayAnswer.messageOf(deny), PlayAnswer.deniedMessage)
        XCTAssertEqual(PlayAnswer.messageOf(unavailable), PlayAnswer.unavailableMessage)
        XCTAssertEqual(PlayAnswer.messageOf(.missing), PlayAnswer.unavailableMessage)
    }

    func testPlayAnswerDirectLinkCheckFollowsAdultSafetySpec() {
        let link = "#/player/ep1"
        XCTAssertEqual(PlayAnswer.readLinkCheck(NSNumber(value: false), link: link), .link(link))
        XCTAssertEqual(PlayAnswer.readLinkCheck("settings", link: link), .denied(unavailable: false, message: PlayAnswer.deniedMessage))
        XCTAssertEqual(PlayAnswer.readLinkCheck("transient", link: link), .denied(unavailable: true, message: PlayAnswer.unavailableMessage))
        XCTAssertEqual(PlayAnswer.readLinkCheck(NSNumber(value: true), link: link), .denied(unavailable: true, message: PlayAnswer.unavailableMessage))
        XCTAssertEqual(PlayAnswer.readLinkCheck(nil, link: link), .missing)
        XCTAssertEqual(PlayAnswer.readLinkCheck(NSNumber(value: false), link: "https://lab.invalid/x.mkv"), .denied(unavailable: true, message: PlayAnswer.unavailableMessage))

        // With 18+ off, only explicit `false` (allowed) plays; denial and failed check both return nil with distinct messages.
        XCTAssertEqual(PlayAnswer.resolveDirectLink(adultOn: false, link: link, checkResult: NSNumber(value: false)), link)
        XCTAssertNil(PlayAnswer.resolveDirectLink(adultOn: false, link: link, checkResult: "settings"))
        XCTAssertNil(PlayAnswer.resolveDirectLink(adultOn: false, link: link, checkResult: "transient"))
        XCTAssertNil(PlayAnswer.resolveDirectLink(adultOn: false, link: link, checkResult: nil))
        // Even with 18+ on, explicit denial or transient failure never plays; only missing falls back.
        XCTAssertNil(PlayAnswer.resolveDirectLink(adultOn: true, link: link, checkResult: "settings"))
        XCTAssertNil(PlayAnswer.resolveDirectLink(adultOn: true, link: link, checkResult: "transient"))
        XCTAssertEqual(PlayAnswer.resolveDirectLink(adultOn: true, link: link, checkResult: nil), link)
    }

    func testPlayAnswerSavedOutcomeAndReclassification() {
        let link = PlayAnswer.link("#/player/saved")
        let deny = PlayAnswer.denied(unavailable: false, message: PlayAnswer.deniedMessage)
        let unavailable = PlayAnswer.denied(unavailable: true, message: PlayAnswer.unavailableMessage)

        for adultOn in [true, false] {
            for stored in PlayAnswer.Stored.allCases {
                XCTAssertEqual(PlayAnswer.savedOutcome(adultOn: adultOn, stored: stored, answer: link), .playOnline("#/player/saved"))
                XCTAssertEqual(PlayAnswer.savedOutcome(adultOn: adultOn, stored: stored, answer: deny), .block(PlayAnswer.deniedMessage))
            }
        }
        for failed in [unavailable, .missing] {
            XCTAssertEqual(PlayAnswer.savedOutcome(adultOn: false, stored: .clean, answer: failed), .playOffline)
            XCTAssertEqual(PlayAnswer.savedOutcome(adultOn: false, stored: .adult, answer: failed), .block(PlayAnswer.deniedMessage))
            XCTAssertEqual(PlayAnswer.savedOutcome(adultOn: false, stored: .legacy, answer: failed), .verify)
            for stored in PlayAnswer.Stored.allCases {
                XCTAssertEqual(PlayAnswer.savedOutcome(adultOn: true, stored: stored, answer: failed), .playOffline)
            }
        }

        // foundOf ignores unavailable answers; only legacy downloads reclassify.
        XCTAssertNil(PlayAnswer.foundOf(["veraAdult": "clean", "veraDenied": "unavailable"]))
        XCTAssertEqual(PlayAnswer.foundOf(["veraAdult": "clean", "link": "#/player/x"]), .clean)
        XCTAssertEqual(PlayAnswer.reclassify(stored: .legacy, found: .clean), .clean)
        XCTAssertEqual(PlayAnswer.reclassify(stored: .legacy, found: .adult), .adult)
        XCTAssertEqual(PlayAnswer.reclassify(stored: .adult, found: .clean), .adult)
        XCTAssertEqual(PlayAnswer.reclassify(stored: .clean, found: .adult), .clean)

        // adultOn requires matching viewer, no age cap, and not a kids profile.
        XCTAssertTrue(PlayAnswer.adultOn(viewerId: "a", rulesViewerId: "a", rulesAdult: true, kidsAge: 0, kids: false))
        XCTAssertFalse(PlayAnswer.adultOn(viewerId: "a", rulesViewerId: "b", rulesAdult: true, kidsAge: 0, kids: false))
        XCTAssertFalse(PlayAnswer.adultOn(viewerId: "k", rulesViewerId: "k", rulesAdult: true, kidsAge: 0, kids: true))
        XCTAssertFalse(PlayAnswer.adultOn(viewerId: "a", rulesViewerId: "a", rulesAdult: true, kidsAge: 12, kids: false))
        XCTAssertFalse(PlayAnswer.adultOn(viewerId: nil, rulesViewerId: nil, rulesAdult: true, kidsAge: 0, kids: false))
    }

    // MARK: - StreamRetry pure classification & rules (StreamRetrySpec.lean parity)

    func testSanitizeLogLineStripsUrlsAndTokens() {
        let raw = "[ffmpeg] https: HTTP error 403 Forbidden opening https://cdn.lab.invalid/stream/secret-key?token=abc123"
        let clean = StreamRetry.sanitizeLogLine(raw)
        XCTAssertFalse(clean.contains("secret-key"))
        XCTAssertFalse(clean.contains("token=abc123"))
        XCTAssertTrue(clean.contains("HTTP error 403 Forbidden"))
    }

    func testClassifyHttpAndContainerAndDecoderFailures() {
        // HTTP 404 -> IO_BAD_HTTP_STATUS (gone, not transient, not decoder).
        let kind404 = StreamRetry.inferFailureKind(
            mpvErrorCode: StreamRetry.MpvError.loadingFailed,
            mpvErrorString: "loading failed",
            logs: ["[ffmpeg] https: HTTP error 404 Not Found"]
        )
        XCTAssertEqual(kind404, .httpStatus(404))
        let f404 = StreamRetry.classify(kind: kind404, online: true, hasSpare: true)
        XCTAssertEqual(f404.retryCode, .ioBadHttpStatus)
        XCTAssertEqual(f404.message, "the server refused it (HTTP 404)")
        XCTAssertFalse(f404.isTransient)

        // HTTP 503 -> IO_BAD_HTTP_STATUS and transient.
        let kind503 = StreamRetry.inferFailureKind(
            mpvErrorCode: StreamRetry.MpvError.loadingFailed,
            mpvErrorString: "loading failed",
            logs: ["[ffmpeg] https: Server returned 503 Service Unavailable"]
        )
        let f503 = StreamRetry.classify(kind: kind503, online: true, hasSpare: true)
        XCTAssertEqual(f503.retryCode, .ioBadHttpStatus)
        XCTAssertTrue(f503.isTransient)

        // Harmless VideoToolbox software fallback followed by HTTP 404 must NEVER classify as a decoder failure.
        let fallbackThen404 = StreamRetry.inferFailureKind(
            mpvErrorCode: StreamRetry.MpvError.loadingFailed,
            mpvErrorString: "loading failed",
            logs: [
                "[vd] Hardware decoding failed, falling back to software decoding.",
                "[ffmpeg] https: HTTP error 404 Not Found",
            ]
        )
        XCTAssertEqual(fallbackThen404, .httpStatus(404))

        // Harmless VideoToolbox software fallback WITHOUT an HTTP status must STILL never classify as a decoder failure.
        let fallbackWithLoadFail = StreamRetry.inferFailureKind(
            mpvErrorCode: StreamRetry.MpvError.loadingFailed,
            mpvErrorString: "loading failed",
            logs: ["[vd] Hardware decoding failed, falling back to software decoding."]
        )
        XCTAssertEqual(fallbackWithLoadFail, .networkConnectionFailed)
        XCTAssertNil(StreamRetry.classify(kind: fallbackWithLoadFail, online: true, hasSpare: true).retryCode)

        let fallbackAlone = StreamRetry.inferFailureKind(
            mpvErrorCode: 0,
            mpvErrorString: nil,
            logs: ["[vd] VideoToolbox failed, falling back to software decoding."]
        )
        XCTAssertEqual(fallbackAlone, .unknown)
        XCTAssertNil(StreamRetry.classify(kind: fallbackAlone, online: true, hasSpare: true).retryCode)

        // MPV_ERROR_VO_INIT_FAILED (-15 in pinned MPVKit client.h) is a display/output init failure, NEVER a container/codec defect.
        XCTAssertEqual(StreamRetry.MpvError.voInitFailed, -15)
        let voInit = StreamRetry.inferFailureKind(
            mpvErrorCode: StreamRetry.MpvError.voInitFailed,
            mpvErrorString: "error initializing video output",
            logs: ["[vo/avfoundation] Failed to initialize display layer"]
        )
        XCTAssertEqual(voInit, .videoOutputInitFailed)
        let fVo = StreamRetry.classify(kind: voInit, online: true, hasSpare: true)
        XCTAssertNil(fVo.retryCode, "VO init failure must never emit ERROR_CODE_DECODING_FAILED or PARSING_CONTAINER_UNSUPPORTED")
        XCTAssertFalse(fVo.isTransient)
        XCTAssertFalse(StreamRetry.shouldOfferOtherApp(
            veraFailed: fVo.retryCode?.rawValue, offline: false, torrent: false, hasSpare: false, kids: false, hasExternalApp: true
        ))

        // MPV_ERROR_AO_INIT_FAILED (-14 in pinned MPVKit client.h) maps to audioTrackFailed, NOT containerMalformed.
        XCTAssertEqual(StreamRetry.MpvError.aoInitFailed, -14)
        let aoInit = StreamRetry.inferFailureKind(
            mpvErrorCode: StreamRetry.MpvError.aoInitFailed,
            mpvErrorString: "audio output initialization failed",
            logs: []
        )
        XCTAssertEqual(aoInit, .audioTrackFailed)
        XCTAssertEqual(StreamRetry.classify(kind: aoInit, online: true, hasSpare: true).retryCode, .audioTrackInitFailed)

        // Genuine codec failure maps to DECODING_FORMAT_UNSUPPORTED.
        let genuineCodec = StreamRetry.inferFailureKind(
            mpvErrorCode: StreamRetry.MpvError.generic,
            mpvErrorString: "generic error",
            logs: ["[vd] Could not open codec vc1"]
        )
        XCTAssertEqual(genuineCodec, .videoFormatUnsupported)
        XCTAssertEqual(StreamRetry.classify(kind: genuineCodec, online: true, hasSpare: true).retryCode, .decodingFormatUnsupported)

        // Unrecognized container (MPV_ERROR_UNKNOWN_FORMAT = -17) -> PARSING_CONTAINER_UNSUPPORTED (cantHandle, not decoder).
        XCTAssertEqual(StreamRetry.MpvError.unknownFormat, -17)
        let kindFormat = StreamRetry.inferFailureKind(
            mpvErrorCode: StreamRetry.MpvError.unknownFormat,
            mpvErrorString: "unrecognized file format",
            logs: []
        )
        let fFormat = StreamRetry.classify(kind: kindFormat, online: true, hasSpare: false)
        XCTAssertEqual(fFormat.retryCode, .parsingContainerUnsupported)
        XCTAssertTrue(StreamRetry.cantHandle(fFormat.retryCode?.rawValue))

        // Offline NEVER produces a veraFailed retry code.
        let offline404 = StreamRetry.classify(kind: .httpStatus(404), online: false, hasSpare: true)
        XCTAssertNil(offline404.retryCode)

        // Bandwidth stall requires an untried spare.
        XCTAssertEqual(StreamRetry.classify(kind: .bandwidthStall, online: true, hasSpare: true).retryCode, .ioVeraBandwidth)
        XCTAssertNil(StreamRetry.classify(kind: .bandwidthStall, online: true, hasSpare: false).retryCode)
    }

    func testRecoveryAndOfferOtherAppRules() {
        // Startup online failure gives up immediately so spare replacement runs.
        XCTAssertEqual(
            StreamRetry.decideRecovery(streaming: true, rendered: false, online: true, reopened: false, isTransient: true, offlineElapsedMs: 0),
            .giveUp
        )
        // Mid-playback online transient drop reopens once, then gives up inside cooldown.
        XCTAssertEqual(
            StreamRetry.decideRecovery(streaming: true, rendered: true, online: true, reopened: false, isTransient: true, offlineElapsedMs: 0),
            .reopenNow
        )
        XCTAssertEqual(
            StreamRetry.decideRecovery(streaming: true, rendered: true, online: true, reopened: true, isTransient: true, offlineElapsedMs: 0),
            .giveUp
        )
        // Offline waits within 120 s and gives up past 120 s — EVEN after a prior reopen OR an in-flight HLS segment error.
        XCTAssertEqual(
            StreamRetry.decideRecovery(streaming: true, rendered: true, online: false, reopened: false, isTransient: true, offlineElapsedMs: 30_000),
            .waitOffline(remainingMs: 90_000)
        )
        XCTAssertEqual(
            StreamRetry.decideRecovery(streaming: true, rendered: true, online: false, reopened: true, isTransient: true, offlineElapsedMs: 30_000),
            .waitOffline(remainingMs: 90_000),
            "in-flight load error after inline reopen + network drop must stay in the 120 s offline wait"
        )
        let hlsOffline = StreamRetry.classify(
            kind: StreamRetry.inferFailureKind(mpvErrorCode: StreamRetry.MpvError.loadingFailed, mpvErrorString: "loading failed", logs: ["[hls] Failed to open segment 42"]),
            online: false,
            hasSpare: true
        )
        XCTAssertTrue(hlsOffline.isTransient, "HLS segment open error while offline must stay transient")
        XCTAssertNil(hlsOffline.retryCode)
        XCTAssertEqual(
            StreamRetry.decideRecovery(
                streaming: true, rendered: true, online: false, reopened: true, waitingForNetwork: true,
                isTransient: false, offlineElapsedMs: 25_000
            ),
            .waitOffline(remainingMs: 95_000),
            "active offline wait must be preserved even if an in-flight load reports a non-transient error"
        )
        XCTAssertEqual(
            StreamRetry.decideRecovery(
                streaming: true, rendered: true, online: false, reopened: true, waitingForNetwork: true,
                isTransient: true, offlineElapsedMs: 120_000
            ),
            .giveUp
        )

        // External app offer: untried spares beat external app; kids/torrent/offline never offered.
        let decodeCode = StreamRetry.RetryCode.decodingFailed.rawValue
        XCTAssertTrue(StreamRetry.shouldOfferOtherApp(veraFailed: decodeCode, offline: false, torrent: false, hasSpare: false, kids: false, hasExternalApp: true))
        XCTAssertFalse(StreamRetry.shouldOfferOtherApp(veraFailed: decodeCode, offline: false, torrent: false, hasSpare: true, kids: false, hasExternalApp: true))
        XCTAssertFalse(StreamRetry.shouldOfferOtherApp(veraFailed: decodeCode, offline: false, torrent: false, hasSpare: false, kids: true, hasExternalApp: true))
        XCTAssertFalse(StreamRetry.shouldOfferOtherApp(veraFailed: decodeCode, offline: false, torrent: true, hasSpare: false, kids: false, hasExternalApp: true))
        XCTAssertFalse(StreamRetry.shouldOfferOtherApp(veraFailed: decodeCode, offline: true, torrent: false, hasSpare: false, kids: false, hasExternalApp: true))
        XCTAssertFalse(StreamRetry.shouldOfferOtherApp(veraFailed: StreamRetry.RetryCode.ioBadHttpStatus.rawValue, offline: false, torrent: false, hasSpare: false, kids: false, hasExternalApp: true))
    }

    func testHasVeraSpareAndTransitionPlanningSafety() {
        let payloadWithSpare: JSON = [
            "hash": "#/player/s1?x=1",
            "veraNext": ["#/player/s1?x=2", "#/player/s2"],
            "veraTried": ["#/player/s1"],
        ]
        XCTAssertTrue(StreamRetry.hasVeraSpare(in: payloadWithSpare))

        let payloadExhausted: JSON = [
            "hash": "#/player/s2",
            "veraNext": ["#/player/s1", "#/player/s2"],
            "veraTried": ["#/player/s1"],
        ]
        XCTAssertFalse(StreamRetry.hasVeraSpare(in: payloadExhausted))

        // Cross-viewer or mid-switch close NEVER starts a retry/switch/next transition or emits veraFailed.
        let crossViewer = StreamRetry.planCloseTransition(
            sameViewer: false, switching: false, offline: false, online: true,
            guestInParty: false, hasError: true, ended: false, next: false,
            switchLink: "#/player/q2", switchLabel: "720p", nextTitle: "E2",
            classifiedFailure: StreamRetry.RetryCode.ioBadHttpStatus.rawValue
        )
        XCTAssertNil(crossViewer.kind)
        XCTAssertNil(crossViewer.emitVeraFailed)
        XCTAssertNil(crossViewer.emitSwitch)
        XCTAssertFalse(crossViewer.allocateToken)

        // Offline error NEVER emits veraFailed or allocates a retry transition.
        let offlineError = StreamRetry.planCloseTransition(
            sameViewer: true, switching: false, offline: false, online: false,
            guestInParty: false, hasError: true, ended: false, next: false,
            switchLink: nil, switchLabel: nil, nextTitle: nil,
            classifiedFailure: StreamRetry.RetryCode.ioBadHttpStatus.rawValue
        )
        XCTAssertFalse(offlineError.allocateToken)
        XCTAssertNil(offlineError.emitVeraFailed)

        // Watch party guest NEVER starts a Play Next transition.
        let guestNext = StreamRetry.planCloseTransition(
            sameViewer: true, switching: false, offline: false, online: true,
            guestInParty: true, hasError: false, ended: true, next: true,
            switchLink: nil, switchLabel: nil, nextTitle: "E2",
            classifiedFailure: nil
        )
        XCTAssertNil(guestNext.kind)
        XCTAssertFalse(guestNext.allocateToken)
    }

    func testReconnectPreservesBackwardSeekAndPendingSeekTarget() {
        // Started at 10:00 (600 s), sought back to 02:00 (120 s) -> reconnect must resume at 120 s, NEVER 600 s.
        XCTAssertEqual(
            StreamRetry.reconnectStartSeconds(started: true, position: 120, pendingSeekTarget: nil, initialStartMs: 600_000),
            120
        )
        // Pending seek target (e.g. seek in flight to 01:35) always wins over stale settled position.
        XCTAssertEqual(
            StreamRetry.reconnectStartSeconds(started: true, position: 600, pendingSeekTarget: 95, initialStartMs: 600_000),
            95
        )
        // Saved offline seek target survives after live 5 s pendingSeek expires during a long offline wait,
        // AND stays preserved across a second network drop before the reopen renders.
        let keptDuringReopen = StreamRetry.savedSeekAfterReopenStart(pendingSeekTarget: nil, savedOfflineSeekTarget: 120)
        XCTAssertEqual(keptDuringReopen, 120)
        XCTAssertEqual(
            StreamRetry.reconnectStartSeconds(
                started: true, position: 600, pendingSeekTarget: nil, savedOfflineSeekTarget: keptDuringReopen, initialStartMs: 600_000
            ),
            120
        )
        // Rewound all the way to 0:00 after starting -> preserves 0:00.
        XCTAssertEqual(
            StreamRetry.reconnectStartSeconds(started: true, position: 0, pendingSeekTarget: nil, initialStartMs: 600_000),
            0
        )
        // Before playback has started -> keeps initial startMs.
        XCTAssertEqual(
            StreamRetry.reconnectStartSeconds(started: false, position: 0, pendingSeekTarget: nil, initialStartMs: 600_000),
            600
        )
    }

    func testReopenRenderGateAndPrematureEofRules() {
        // Stale vo-configured before FILE_LOADED or while a newer loadfile hasn't emitted START_FILE never disarms watchdogs.
        XCTAssertFalse(StreamRetry.hasRenderedCurrentLoad(
            pendingLoads: 1, fileLoaded: true, voConfigured: true, coreIdle: false, buffering: false, hasFreshTimePos: true
        ))
        XCTAssertFalse(StreamRetry.hasRenderedCurrentLoad(
            pendingLoads: 0, fileLoaded: false, voConfigured: true, coreIdle: false, buffering: false, hasFreshTimePos: true
        ))
        // Even after FILE_LOADED, vo-configured while core-idle/buffering stays stalled must NOT mark rendered.
        XCTAssertFalse(StreamRetry.hasRenderedCurrentLoad(
            pendingLoads: 0, fileLoaded: true, voConfigured: true, coreIdle: true, buffering: true, hasFreshTimePos: false
        ))
        XCTAssertFalse(StreamRetry.hasRenderedCurrentLoad(
            pendingLoads: 0, fileLoaded: true, voConfigured: true, coreIdle: true, buffering: false, hasFreshTimePos: false
        ))
        // Genuine active frame delivery after FILE_LOADED disarms the watchdog.
        XCTAssertTrue(StreamRetry.hasRenderedCurrentLoad(
            pendingLoads: 0, fileLoaded: true, voConfigured: true, coreIdle: false, buffering: false, hasFreshTimePos: false
        ))
        XCTAssertTrue(StreamRetry.hasRenderedCurrentLoad(
            pendingLoads: 0, fileLoaded: true, voConfigured: false, coreIdle: false, buffering: true, hasFreshTimePos: true
        ))

        // Premature EOF: offline drop, unrendered startup EOF, error logs, or mid-episode truncation NEVER mark completed.
        XCTAssertTrue(StreamRetry.isPrematureEof(
            streaming: true, offlineDownload: false, online: false, rendered: true, hasErrorLog: false,
            positionMs: 2_690_000, durationMs: 2_700_000
        ))
        XCTAssertTrue(StreamRetry.isPrematureEof(
            streaming: true, offlineDownload: false, online: true, rendered: false, hasErrorLog: false,
            positionMs: 0, durationMs: 0
        ))
        XCTAssertTrue(StreamRetry.isPrematureEof(
            streaming: true, offlineDownload: false, online: true, rendered: true, hasErrorLog: true,
            positionMs: 2_690_000, durationMs: 2_700_000
        ))
        XCTAssertTrue(StreamRetry.isPrematureEof(
            streaming: true, offlineDownload: false, online: true, rendered: true, hasErrorLog: false,
            positionMs: 600_000, durationMs: 2_700_000
        ))
        // A no-frame EOF on a near-end reopen (currentLoad rendered == false) MUST be premature and never mark watched.
        XCTAssertTrue(StreamRetry.isPrematureEof(
            streaming: true, offlineDownload: false, online: true, rendered: false, hasErrorLog: false,
            positionMs: 2_690_000, durationMs: 2_700_000
        ))

        // Regression tests exercising libmpv v0.42.0's ACTUAL priority delivery order
        // (queued events like END_FILE -> PROPERTY_CHANGE -> buffered LOG_MESSAGE -> NONE):
        //
        // Case 1: Truncated near-end stream where libmpv delivers END_FILE(EOF) BEFORE time-pos and LOG_MESSAGE(HTTP 403).
        var truncatedTracker = StreamRetry.MpvLogTracker()
        XCTAssertFalse(truncatedTracker.onStartFile())
        truncatedTracker.onFileLoaded()
        truncatedTracker.onCoreIdle(false)
        truncatedTracker.onTimePos(2680.0)
        XCTAssertTrue(truncatedTracker.finishDrain(now: 10.0).isEmpty)
        truncatedTracker.onTimePos(2685.0)
        XCTAssertTrue(truncatedTracker.finishDrain(now: 15.0).isEmpty)
        // Priority order in the terminal drain: END_FILE(EOF) first, then time-pos, then buffered HTTP 403 log, then NONE.
        truncatedTracker.onEnd(ended: true, code: 0, error: nil)
        truncatedTracker.onTimePos(2685.2)
        truncatedTracker.onLog(prefix: "ffmpeg", text: "HTTP error 403 Forbidden", now: 15.2)
        let truncatedActions = truncatedTracker.finishDrain(now: 15.2)
        XCTAssertEqual(truncatedActions, [.end(StreamRetry.DrainedEnd(ended: true, code: 0, error: nil, logs: ["[ffmpeg] HTTP error 403 Forbidden"]))])
        let truncatedInferred = StreamRetry.inferFailureKind(mpvErrorCode: 0, mpvErrorString: nil, logs: ["[ffmpeg] HTTP error 403 Forbidden"])
        XCTAssertEqual(truncatedInferred, .httpStatus(403))
        XCTAssertTrue(StreamRetry.isPrematureEof(
            streaming: true, offlineDownload: false, online: true, rendered: true,
            hasErrorLog: truncatedInferred != .unknown,
            positionMs: 2_685_200, durationMs: 2_700_000
        ))

        // Case 2: Recovered HLS warning where libmpv delivers time-pos BEFORE the buffered HLS warning in the same drain,
        // followed by a subsequent warning-free progress drain, then genuine EOF within 4 s.
        var recoveredTracker = StreamRetry.MpvLogTracker()
        XCTAssertFalse(recoveredTracker.onStartFile())
        recoveredTracker.onFileLoaded()
        recoveredTracker.onCoreIdle(false)
        recoveredTracker.onTimePos(2690.0)
        XCTAssertTrue(recoveredTracker.finishDrain(now: 100.0).isEmpty)
        // Drain A: property change delivered BEFORE buffered HLS warning (libmpv priority order).
        recoveredTracker.onTimePos(2692.0)
        recoveredTracker.onLog(prefix: "hls", text: "Failed to open segment 42", now: 101.0)
        XCTAssertTrue(recoveredTracker.finishDrain(now: 101.0).isEmpty)
        // Drain B: warning-free clean progress clears Drain A's recovered warning.
        recoveredTracker.onTimePos(2695.0)
        XCTAssertTrue(recoveredTracker.finishDrain(now: 102.0).isEmpty)
        // Drain C: genuine completion within 4 s of the old warning.
        recoveredTracker.onEnd(ended: true, code: 0, error: nil)
        let recoveredActions = recoveredTracker.finishDrain(now: 103.0)
        XCTAssertEqual(recoveredActions, [.end(StreamRetry.DrainedEnd(ended: true, code: 0, error: nil, logs: []))])
        XCTAssertFalse(StreamRetry.isPrematureEof(
            streaming: true, offlineDownload: false, online: true, rendered: true,
            hasErrorLog: false,
            positionMs: 2_695_000, durationMs: 2_700_000
        ))

        // Case 3: Same-drain time-pos BEFORE buffered HLS warning with NO subsequent clean drain before EOF
        // MUST NOT falsely clear the warning.
        var unrecoveredTracker = StreamRetry.MpvLogTracker()
        XCTAssertFalse(unrecoveredTracker.onStartFile())
        unrecoveredTracker.onFileLoaded()
        unrecoveredTracker.onCoreIdle(false)
        unrecoveredTracker.onTimePos(2690.0)
        XCTAssertTrue(unrecoveredTracker.finishDrain(now: 200.0).isEmpty)
        unrecoveredTracker.onTimePos(2692.0)
        unrecoveredTracker.onLog(prefix: "hls", text: "Failed to open segment 42", now: 201.0)
        XCTAssertTrue(unrecoveredTracker.finishDrain(now: 201.0).isEmpty)
        unrecoveredTracker.onEnd(ended: true, code: 0, error: nil)
        let unrecoveredActions = unrecoveredTracker.finishDrain(now: 201.5)
        XCTAssertEqual(unrecoveredActions, [.end(StreamRetry.DrainedEnd(ended: true, code: 0, error: nil, logs: ["[hls] Failed to open segment 42"]))])
        XCTAssertTrue(StreamRetry.isPrematureEof(
            streaming: true, offlineDownload: false, online: true, rendered: true,
            hasErrorLog: true,
            positionMs: 2_692_000, durationMs: 2_700_000
        ))

        // Case 4: Playlist advancement order [END_FILE(EOF A), START_FILE(B), LOG_MESSAGE(HTTP 403), NONE]
        // Because libmpv logs carry no playlist entry ID, START_FILE(B) is an attribution boundary: the ambiguous
        // current-drain 403 MUST NOT turn A's genuine EOF into a retry, .startFile MUST run strictly after A's EOF,
        // and the ring MUST be wiped afterward so the 403 never leaks into B's END_FILE(ERROR) in the next drain.
        var playlistTracker = StreamRetry.MpvLogTracker()
        XCTAssertFalse(playlistTracker.onStartFile())
        playlistTracker.onFileLoaded()
        playlistTracker.onCoreIdle(false)
        playlistTracker.onTimePos(2680.0)
        XCTAssertTrue(playlistTracker.finishDrain(now: 300.0).isEmpty)
        playlistTracker.onTimePos(2685.0)
        XCTAssertTrue(playlistTracker.finishDrain(now: 305.0).isEmpty)
        playlistTracker.onEnd(ended: true, code: 0, error: nil)
        XCTAssertTrue(playlistTracker.onStartFile(), "START_FILE after END_FILE in same drain must defer main-thread reset")
        playlistTracker.onLog(prefix: "ffmpeg", text: "HTTP error 403 Forbidden", now: 305.5)
        let playlistActions = playlistTracker.finishDrain(now: 305.5)
        XCTAssertEqual(playlistActions, [
            .end(StreamRetry.DrainedEnd(ended: true, code: 0, error: nil, logs: [])),
            .startFile,
        ])
        // Successor immediately fails with MPV_ERROR_UNKNOWN_FORMAT (-17) and no HTTP logs: old 403 must NOT leak!
        playlistTracker.onEnd(ended: false, code: StreamRetry.MpvError.unknownFormat, error: "unrecognized file format")
        let successorActions = playlistTracker.finishDrain(now: 306.0)
        XCTAssertEqual(successorActions, [
            .end(StreamRetry.DrainedEnd(ended: false, code: StreamRetry.MpvError.unknownFormat, error: "unrecognized file format", logs: []))
        ])
        XCTAssertEqual(
            StreamRetry.inferFailureKind(mpvErrorCode: StreamRetry.MpvError.unknownFormat, mpvErrorString: "unrecognized file format", logs: []),
            .containerUnsupported,
            "previous drain's HTTP 403 must never leak into successor's failure classification"
        )

        // Case 4b: Two END_FILE events in ONE drain WITH a trailing HTTP 403 log:
        // EOF(A) -> START_FILE(B) -> ERROR(B, unknownFormat) -> LOG_MESSAGE(HTTP 403) -> NONE.
        // Because libmpv log messages carry no playlist entry ID, an ambiguous current-drain warning in a multi-end
        // drain MUST NOT contaminate EITHER file (A's genuine EOF stays genuine, and B's unknownFormat is not overridden).
        var doubleEndTracker = StreamRetry.MpvLogTracker()
        XCTAssertFalse(doubleEndTracker.onStartFile())
        doubleEndTracker.onFileLoaded()
        doubleEndTracker.onCoreIdle(false)
        doubleEndTracker.onTimePos(2680.0)
        XCTAssertTrue(doubleEndTracker.finishDrain(now: 340.0).isEmpty)
        doubleEndTracker.onLog(prefix: "ffmpeg", text: "HTTP error 403 Forbidden", now: 341.0)
        XCTAssertTrue(doubleEndTracker.finishDrain(now: 341.0).isEmpty)
        doubleEndTracker.onTimePos(2695.0)
        XCTAssertTrue(doubleEndTracker.finishDrain(now: 342.0).isEmpty)
        doubleEndTracker.onEnd(ended: true, code: 0, error: nil)
        XCTAssertTrue(doubleEndTracker.onStartFile())
        doubleEndTracker.onEnd(ended: false, code: StreamRetry.MpvError.unknownFormat, error: "unrecognized file format")
        doubleEndTracker.onLog(prefix: "ffmpeg", text: "HTTP error 403 Forbidden", now: 343.0)
        let doubleEndActions = doubleEndTracker.finishDrain(now: 343.0)
        XCTAssertEqual(doubleEndActions, [
            .end(StreamRetry.DrainedEnd(ended: true, code: 0, error: nil, logs: [])),
            .startFile,
            .end(StreamRetry.DrainedEnd(ended: false, code: StreamRetry.MpvError.unknownFormat, error: "unrecognized file format", logs: [])),
        ])
        XCTAssertEqual(
            StreamRetry.inferFailureKind(mpvErrorCode: StreamRetry.MpvError.unknownFormat, mpvErrorString: "unrecognized file format", logs: []),
            .containerUnsupported
        )

        // Case 5: Burst of 40 unrelated warnings after a recognized HTTP 403 in the same drain
        // MUST NOT evict the terminal 403 from EOF classification.
        var burstTracker = StreamRetry.MpvLogTracker()
        XCTAssertFalse(burstTracker.onStartFile())
        burstTracker.onFileLoaded()
        burstTracker.onCoreIdle(false)
        burstTracker.onTimePos(2680.0)
        XCTAssertTrue(burstTracker.finishDrain(now: 400.0).isEmpty)
        burstTracker.onTimePos(2685.0)
        XCTAssertTrue(burstTracker.finishDrain(now: 405.0).isEmpty)
        burstTracker.onEnd(ended: true, code: 0, error: nil)
        burstTracker.onLog(prefix: "ffmpeg", text: "HTTP error 403 Forbidden", now: 405.2)
        for i in 0..<40 {
            burstTracker.onLog(prefix: "ao", text: "benign audio drift notice \(i)", now: 405.3)
        }
        let burstActions = burstTracker.finishDrain(now: 405.4)
        guard case .end(let burstEnd)? = burstActions.first else {
            return XCTFail("expected DrainedEnd for burst case")
        }
        let burstInferred = StreamRetry.inferFailureKind(mpvErrorCode: 0, mpvErrorString: nil, logs: burstEnd.logs)
        XCTAssertEqual(burstInferred, .httpStatus(403))
        XCTAssertTrue(StreamRetry.isPrematureEof(
            streaming: true, offlineDownload: false, online: true, rendered: true,
            hasErrorLog: burstInferred != .unknown,
            positionMs: 2_685_000, durationMs: 2_700_000
        ))

        // Genuine completion: near end of episode, past 90%, short clip, or offline local download (with no terminal error log).
        XCTAssertFalse(StreamRetry.isPrematureEof(
            streaming: true, offlineDownload: false, online: true, rendered: true, hasErrorLog: false,
            positionMs: 2_680_000, durationMs: 2_700_000
        ))
        XCTAssertFalse(StreamRetry.isPrematureEof(
            streaming: true, offlineDownload: false, online: true, rendered: true, hasErrorLog: false,
            positionMs: 2_500_000, durationMs: 2_700_000
        ))
        XCTAssertFalse(StreamRetry.isPrematureEof(
            streaming: true, offlineDownload: false, online: true, rendered: true, hasErrorLog: false,
            positionMs: 25_000, durationMs: 30_000
        ))
        XCTAssertFalse(StreamRetry.isPrematureEof(
            streaming: false, offlineDownload: true, online: false, rendered: true, hasErrorLog: false,
            positionMs: 100_000, durationMs: 2_700_000
        ))
    }

    func testLaunchBoundaryLinkVerdictBlocksAnyAdultToggleRace() {
        let link = "#/player/adult-title"
        // Explicit "allow" launches regardless of 18+ flag.
        XCTAssertEqual(PlayAnswer.readLinkVerdict("allow", link: link), .link(link))
        XCTAssertEqual(PlayAnswer.resolveLaunchLink(adultOn: false, link: link, verdict: "allow"), link)
        // Explicit "deny" and "unavailable" stay distinct and NEVER launch regardless of 18+ flag.
        let denied = PlayAnswer.readLinkVerdict("deny", link: link)
        let unavailable = PlayAnswer.readLinkVerdict("unavailable", link: link)
        XCTAssertEqual(denied, .denied(unavailable: false, message: PlayAnswer.deniedMessage))
        XCTAssertEqual(unavailable, .denied(unavailable: true, message: PlayAnswer.unavailableMessage))
        XCTAssertNotEqual(denied, unavailable)
        XCTAssertNil(PlayAnswer.resolveLaunchLink(adultOn: false, link: link, verdict: "deny"))
        XCTAssertNil(PlayAnswer.resolveLaunchLink(adultOn: true, link: link, verdict: "deny"))
        XCTAssertNil(PlayAnswer.resolveLaunchLink(adultOn: false, link: link, verdict: "unavailable"))
        XCTAssertNil(PlayAnswer.resolveLaunchLink(adultOn: true, link: link, verdict: "unavailable"))
        // Missing verdict NEVER falls back with 18+ off; falls back only when 18+ is explicitly on.
        XCTAssertEqual(PlayAnswer.readLinkVerdict(nil, link: link), .missing)
        XCTAssertNil(PlayAnswer.resolveLaunchLink(adultOn: false, link: link, verdict: nil))
        XCTAssertEqual(PlayAnswer.resolveLaunchLink(adultOn: true, link: link, verdict: nil), link)
        // Invalid non-player link is always rejected.
        XCTAssertNil(PlayAnswer.resolveLaunchLink(adultOn: true, link: "https://example.invalid/x", verdict: "allow"))
    }

    @MainActor
    func testPlayLaneTransitionTokenLifecycleSupersedeAndForget() {
        let lane = PlayLane()
        var cancelledTokens: [Int] = []
        let tok = lane.beginTransition(kind: .retry, label: "Trying another stream…", viewer: "v1") {
            cancelledTokens.append($0)
        }
        XCTAssertGreaterThan(tok, 0)
        XCTAssertEqual(lane.transition?.token, tok)
        XCTAssertFalse(StreamRetry.shouldHideHost(hasPlayback: false, hasTransition: lane.transition != nil))
        XCTAssertTrue(WatchProgress.acceptHandoff(
            payloadViewer: "v1", currentViewer: "v1", switching: false,
            payloadToken: tok, pendingSeq: lane.pendingRequest?.seq
        ))
        XCTAssertFalse(WatchProgress.acceptHandoff(
            payloadViewer: "v2", currentViewer: "v1", switching: false,
            payloadToken: tok, pendingSeq: lane.pendingRequest?.seq
        ))

        // Superseding an active transition with a new request clears the transition, notifies cancelNext,
        // and leaves the host eligible to hide if the new request returns unavailable/denied (no stranded black screen).
        let req2 = lane.beginRequest(viewer: "v1", target: .player)
        XCTAssertEqual(cancelledTokens, [tok])
        XCTAssertNil(lane.transition)
        XCTAssertTrue(StreamRetry.shouldHideHost(hasPlayback: false, hasTransition: lane.transition != nil))
        lane.clearPending(ifSeq: req2)
        XCTAssertNil(lane.pendingRequest)

        // Viewer switch forgets a fresh transition, notifies cancellation, and rejects late handoffs.
        let tok3 = lane.beginTransition(kind: .retry, label: "Trying another stream…", viewer: "v1") {
            cancelledTokens.append($0)
        }
        lane.forget()
        XCTAssertNil(lane.transition)
        XCTAssertNil(lane.pendingRequest)
        XCTAssertEqual(cancelledTokens, [tok, tok3])
        XCTAssertTrue(StreamRetry.shouldHideHost(hasPlayback: false, hasTransition: lane.transition != nil))
        XCTAssertFalse(WatchProgress.acceptHandoff(
            payloadViewer: "v1", currentViewer: "v1", switching: false,
            payloadToken: tok3, pendingSeq: lane.pendingRequest?.seq
        ))
    }

    /** An episode picked in the player: the cover stays up while its stream is asked for and handed over */
    @MainActor
    func testTheCoversOwnRequestKeepsItAndCancelStopsThatRequest() {
        let lane = PlayLane()
        let cover = lane.beginTransition(kind: .nextEpisode, label: "Loading S1 · E4…", viewer: "v1")
        let request = lane.beginRequest(viewer: "v1", target: .player, carrying: cover)
        XCTAssertGreaterThan(request, cover)
        XCTAssertEqual(lane.transition?.token, request)
        XCTAssertEqual(lane.transition?.label, "Loading S1 · E4…")
        XCTAssertFalse(StreamRetry.shouldHideHost(hasPlayback: false, hasTransition: lane.transition != nil))
        XCTAssertTrue(WatchProgress.acceptHandoff(
            payloadViewer: "v1", currentViewer: "v1", switching: false,
            payloadToken: request, pendingSeq: lane.pendingRequest?.seq
        ))

        // Cancel on the cover: nothing that is still being asked may start.
        _ = lane.clearTransition(ifToken: request)
        lane.stopRequest(request)
        XCTAssertNil(lane.pendingRequest)
        XCTAssertFalse(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v1", requestSeq: request, currentSeq: lane.requestSeq, switching: false
        ))

        // A cover that has gone, or another one's number, carries nothing.
        let late = lane.beginRequest(viewer: "v1", target: .player, carrying: cover)
        XCTAssertNil(lane.transition)
        XCTAssertEqual(lane.pendingRequest?.seq, late)
        lane.beginTransition(kind: .retry, label: "Trying another stream…", viewer: "v1")
        lane.beginRequest(viewer: "v1", target: .player, carrying: cover)
        XCTAssertNil(lane.transition)
    }

    @MainActor
    private final class StubActivePlayback: PlayLaneActive {
        var stopCount = 0
        func stopForViewerSwitch() { stopCount += 1 }
    }

    @MainActor
    func testCancelPendingPlayBeforeAnswerBetweenAnswerAndLaunchAndOlderNumber() throws {
        // 1. Called off before the answer arrives: raises requestSeq, clears pendingRequest, returns same viewer,
        //    so when phone.play resolves later (link, denial, or missing), mayStartPlay is false (no launch, no message).
        let lane = PlayLane()
        let req1 = lane.beginRequest(viewer: "v1", target: .player)
        XCTAssertEqual(req1, 1)
        XCTAssertEqual(lane.pendingRequest?.seq, req1)

        let cancelled1 = lane.cancelPendingRequest(req1)
        XCTAssertEqual(cancelled1, PlayLane.PendingRequest(seq: req1, viewerId: "v1", target: .player))
        XCTAssertEqual(WatchProgress.wireViewer(cancelled1?.viewerId), "v1")
        XCTAssertEqual(lane.requestSeq, req1 + 1)
        XCTAssertNil(lane.pendingRequest)
        XCTAssertFalse(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v1",
            requestSeq: req1, currentSeq: lane.requestSeq, switching: false
        ), "play called off before phone.play answers must abort without launching or showing a message")

        // Calling off the same token a second time is a no-op and does not bump requestSeq again.
        let seqAfterCancel1 = lane.requestSeq
        XCTAssertNil(lane.cancelPendingRequest(req1))
        XCTAssertEqual(lane.requestSeq, seqAfterCancel1)

        // 2. Called off between the answer and the launch:
        //    (a) After phone.play answered with a link but before ask("play") / during veraLinkVerdict -> mayStartPlay is false.
        //    (b) Even if ask("play") already ran and dxbi-tv.js delivers handOver with nextToken == req2 -> acceptHandoff rejects it.
        let req2 = lane.beginRequest(viewer: "v1", target: .player)
        let answer2 = PlayAnswer.read("#/player/s1", playerLinksOnly: true)
        XCTAssertEqual(answer2, .link("#/player/s1"))
        let cancelled2 = lane.cancelPendingRequest(req2)
        XCTAssertEqual(cancelled2?.seq, req2)
        XCTAssertEqual(cancelled2?.viewerId, "v1")
        XCTAssertNil(lane.pendingRequest)
        XCTAssertFalse(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v1",
            requestSeq: req2, currentSeq: lane.requestSeq, switching: false
        ), "play called off between answer and launch must not proceed to ask(\"play\")")
        XCTAssertFalse(WatchProgress.acceptHandoff(
            payloadViewer: "v1", currentViewer: "v1", switching: false,
            payloadToken: req2, pendingSeq: lane.pendingRequest?.seq
        ), "late handOver arriving after cancelPendingPlay must be rejected")

        // Also verify against the real shipped bridge: tv.cancelNext(token) + cleared pendingSeq stops the late launch.
        let bridge = try RetryBridge.boot(initialViewer: "v1")
        _ = bridge.eval("window.__dxbiTv.cancelNext(\(req2));")
        let latePayload = bridge.launch(hash: "#/player/s1", token: req2, viewer: "v1")
        if let latePayload {
            XCTAssertFalse(WatchProgress.acceptHandoff(
                payloadViewer: latePayload.text("viewer"), currentViewer: "v1", switching: false,
                payloadToken: latePayload.int("nextToken"), pendingSeq: lane.pendingRequest?.seq
            ))
        }

        // 3. An older request number, 0, an already-playing video, or an active transition cover does nothing.
        let reqA = lane.beginRequest(viewer: "v1", target: .player)
        let reqB = lane.beginRequest(viewer: "v1", target: .otherApp)
        let seqAtB = lane.requestSeq
        XCTAssertNil(lane.cancelPendingRequest(0))
        XCTAssertNil(lane.cancelPendingRequest(reqA), "leaving page A must never cancel newer play reqB started elsewhere")
        XCTAssertEqual(lane.requestSeq, seqAtB)
        XCTAssertEqual(lane.pendingRequest, PlayLane.PendingRequest(seq: reqB, viewerId: "v1", target: .otherApp))
        XCTAssertTrue(WatchProgress.mayStartPlay(
            requestViewer: "v1", currentViewer: "v1",
            requestSeq: reqB, currentSeq: lane.requestSeq, switching: false
        ))

        // Once reqB launches (takeTarget clears pendingRequest and activePlayback is tracked), cancelling reqB touches nothing.
        let active = StubActivePlayback()
        XCTAssertEqual(lane.takeTarget(for: "v1", token: reqB), .otherApp)
        lane.track(active)
        XCTAssertNil(lane.cancelPendingRequest(reqB), "calling off an already-launched request must never touch active playback")
        XCTAssertEqual(active.stopCount, 0)
        XCTAssertTrue(lane.activePlayback === active)
        XCTAssertEqual(lane.requestSeq, seqAtB)

        // An active transition cover (retry / quality switch / next episode) is NEVER touched by cancelPendingRequest.
        var transitionCancelled: [Int] = []
        let transTok = lane.beginTransition(kind: .retry, label: "Trying another stream…", viewer: "v1") {
            transitionCancelled.append($0)
        }
        let seqAtTrans = lane.requestSeq
        XCTAssertNil(lane.cancelPendingRequest(transTok), "cancelPendingRequest must never touch an active transition cover")
        XCTAssertEqual(lane.transition?.token, transTok)
        XCTAssertEqual(lane.pendingRequest?.seq, transTok)
        XCTAssertEqual(lane.requestSeq, seqAtTrans)
        XCTAssertTrue(transitionCancelled.isEmpty)
        XCTAssertEqual(active.stopCount, 0)
    }

    func testPlayAnswerLaunchParsesRefusalsAndPendingClosePreservesManualFalseAndStartMsZero() {
        // PlayAnswer.launch handles booleans, NSNumber booleans, and refusal dictionaries cleanly.
        XCTAssertEqual(PlayAnswer.launch(true), .started)
        XCTAssertEqual(PlayAnswer.launch(NSNumber(value: true)), .started)
        XCTAssertEqual(PlayAnswer.launch(false), .notStarted)
        XCTAssertEqual(PlayAnswer.launch(NSNumber(value: false)), .notStarted)
        XCTAssertEqual(PlayAnswer.launch(NSNumber(value: 1)), .notStarted, "numeric 1 must not be treated as boolean true")
        // (nor a 0 as "not hidden": that would let an 18+ link through)
        XCTAssertEqual(PlayAnswer.readLinkCheck(false, link: "#/player/made-up"), .link("#/player/made-up"))
        XCTAssertEqual(
            PlayAnswer.readLinkCheck(NSNumber(value: 0), link: "#/player/made-up"),
            .denied(unavailable: true, message: PlayAnswer.unavailableMessage)
        )
        XCTAssertEqual(PlayAnswer.launch(nil), .notStarted)
        XCTAssertEqual(
            PlayAnswer.launch(["veraDenied": "deny", "message": "That isn't available on this profile."]),
            .refused(message: PlayAnswer.deniedMessage)
        )
        XCTAssertEqual(
            PlayAnswer.launch(["veraDenied": "unavailable"]),
            .refused(message: PlayAnswer.unavailableMessage)
        )

        // enrichPendingClose preserves explicit veraManual = false and startMs = 0 (and true / positive), and omits when absent.
        let plan = StreamRetry.planCloseTransition(
            sameViewer: true, switching: false, offline: false, online: true,
            guestInParty: false, hasError: true, ended: false, next: false,
            switchLink: nil, switchLabel: nil, nextTitle: nil,
            classifiedFailure: StreamRetry.RetryCode.ioBadHttpStatus.rawValue
        )
        var closeExplicitZero: JSON = [:]
        StreamRetry.enrichPendingClose(
            &closeExplicitZero,
            active: ["veraManual": false, "startMs": 0, "veraFromZero": false],
            plan: plan,
            context: StreamRetry.CloseContext(veraFailed: StreamRetry.RetryCode.ioBadHttpStatus.rawValue, veraRendered: false, online: true),
            nextToken: 4,
            sameViewer: true
        )
        XCTAssertEqual(closeExplicitZero["veraManual"] as? Bool, false)
        XCTAssertEqual((closeExplicitZero["startMs"] as? NSNumber)?.doubleValue, 0.0)
        XCTAssertEqual(closeExplicitZero["veraFromZero"] as? Bool, false)

        var closeExplicitTrue: JSON = [:]
        StreamRetry.enrichPendingClose(
            &closeExplicitTrue,
            active: ["veraManual": true, "startMs": 42_500, "veraFromZero": true],
            plan: plan,
            context: StreamRetry.CloseContext(veraFailed: StreamRetry.RetryCode.ioBadHttpStatus.rawValue, veraRendered: false, online: true),
            nextToken: 5,
            sameViewer: true
        )
        XCTAssertEqual(closeExplicitTrue["veraManual"] as? Bool, true)
        XCTAssertEqual((closeExplicitTrue["startMs"] as? NSNumber)?.doubleValue, 42_500.0)
        XCTAssertEqual(closeExplicitTrue["veraFromZero"] as? Bool, true)

        var closeAbsent: JSON = [:]
        StreamRetry.enrichPendingClose(
            &closeAbsent,
            active: ["veraRelease": "1080p"],
            plan: plan,
            context: StreamRetry.CloseContext(veraFailed: nil, veraRendered: true, online: true),
            nextToken: 0,
            sameViewer: true
        )
        XCTAssertNil(closeAbsent["veraManual"])
        XCTAssertNil(closeAbsent["startMs"])
        XCTAssertNil(closeAbsent["veraFromZero"])
    }

    @MainActor
    func testSignInClearingTemporaryEventListenerDoesNotStopPermanentPageEvents() {
        let stremio = Stremio()
        var receivedPickFailed: [String] = []
        stremio.onVeraPickFailed = { receivedPickFailed.append($0) }

        // Simulate signIn() attaching its temporary onEvent listener, receiving UserAuthenticated, and clearing onEvent = nil.
        var tempEvents: [String] = []
        stremio.page.onEvent = { event, _ in
            tempEvents.append(event)
            if event == "UserAuthenticated" {
                stremio.page.onEvent = nil
            }
        }
        stremio.page.dispatchEvent("UserAuthenticated", args: nil)
        XCTAssertEqual(tempEvents, ["UserAuthenticated"])
        XCTAssertNil(stremio.page.onEvent)

        // Later page events must still reach Stremio's permanent listener and forward VeraPickFailed(videoId) to TitleLane.
        stremio.page.dispatchEvent("VeraPickFailed", args: ["videoId": "tt99999911:1:3"])
        XCTAssertEqual(receivedPickFailed, ["tt99999911:1:3"])
        XCTAssertEqual(stremio.titleLane.pickFailed, PickFailed(videoId: "tt99999911:1:3", count: 1))
        XCTAssertEqual(tempEvents, ["UserAuthenticated"], "cleared temporary listener must not receive later events")

        // Repeated failure on the same episode bumps count so TitleView's onChange fires again.
        stremio.page.dispatchEvent("VeraPickFailed", args: ["videoId": "tt99999911:1:3"])
        XCTAssertEqual(receivedPickFailed, ["tt99999911:1:3", "tt99999911:1:3"])
        XCTAssertEqual(stremio.titleLane.pickFailed, PickFailed(videoId: "tt99999911:1:3", count: 2))

        // Empty or missing videoId is ignored.
        stremio.page.dispatchEvent("VeraPickFailed", args: ["videoId": ""])
        stremio.page.dispatchEvent("VeraPickFailed", args: nil)
        XCTAssertEqual(receivedPickFailed, ["tt99999911:1:3", "tt99999911:1:3"])
        XCTAssertEqual(stremio.titleLane.pickFailed, PickFailed(videoId: "tt99999911:1:3", count: 2))
    }

    // MARK: - End-to-end ProductionBridge tests (real shipped dxbi-tv.js + dxbi-engine.js)

    @MainActor
    func testProductionBridgeLegacyCloseNeverReplacesWhileEnrichedCloseReplacesDeadStream() throws {
        // 1. Legacy close (without veraFailed / nextToken) leaves a dead HTTP 404 stream unreplaced.
        let legacy = try RetryBridge.boot(
            initialViewer: "v1",
            streamNext: ["#/player/s1", "#/player/s2"]
        )
        let firstLegacy = try XCTUnwrap(legacy.launch(hash: "#/player/s1", token: 1))
        legacy.dispatchPendingClose([
            "timeMs": 0,
            "durationMs": 0,
            "ended": false,
            "next": false,
            "error": "loading failed",
            "hash": firstLegacy.string("hash"),
            "videoId": firstLegacy.string("videoId"),
            "playbackId": firstLegacy.string("playbackId"),
            "viewer": "v1",
        ])
        XCTAssertEqual(legacy.eval("_played.length")?.toInt32(), 1, "legacy close without veraFailed/nextToken never replaced the dead stream")

        // 2. PR 2 enriched close replaces the dead stream automatically and matches PlayLane's transition token.
        let fixed = try RetryBridge.boot(
            initialViewer: "v1",
            streamNext: ["#/player/s1", "#/player/s2"]
        )
        let lane = PlayLane()
        let req1 = lane.beginRequest(viewer: "v1", target: .player)
        let first = try XCTUnwrap(fixed.launch(hash: "#/player/s1", token: req1))
        XCTAssertTrue(WatchProgress.acceptHandoff(
            payloadViewer: first.text("viewer"), currentViewer: "v1", switching: false,
            payloadToken: first.int("nextToken"), pendingSeq: lane.pendingRequest?.seq
        ))
        _ = lane.takeTarget(for: "v1", token: first.int("nextToken"))

        let kind = StreamRetry.inferFailureKind(
            mpvErrorCode: StreamRetry.MpvError.loadingFailed,
            mpvErrorString: "loading failed",
            logs: ["[ffmpeg] https: HTTP error 404 Not Found"]
        )
        let classified = StreamRetry.classify(kind: kind, online: true, hasSpare: StreamRetry.hasVeraSpare(in: first))
        let tPlan = StreamRetry.planCloseTransition(
            sameViewer: true, switching: false, offline: false, online: true,
            guestInParty: false, hasError: true, ended: false, next: false,
            switchLink: nil, switchLabel: nil, nextTitle: nil,
            classifiedFailure: classified.retryCode?.rawValue
        )
        let retryTok = lane.beginTransition(kind: tPlan.kind!, label: tPlan.label!, viewer: "v1")
        var close: JSON = [
            "timeMs": 0,
            "durationMs": 0,
            "ended": false,
            "next": false,
            "error": classified.message,
            "hash": first.string("hash"),
            "videoId": first.string("videoId"),
            "playbackId": first.string("playbackId"),
            "viewer": "v1",
        ]
        StreamRetry.enrichPendingClose(
            &close,
            active: first,
            plan: tPlan,
            context: StreamRetry.CloseContext(veraFailed: classified.retryCode?.rawValue, veraRendered: false, online: true),
            nextToken: retryTok,
            sameViewer: true
        )
        fixed.dispatchPendingClose(close)

        XCTAssertEqual(fixed.eval("_played.length")?.toInt32(), 2, "dead HTTP 404 stream must be replaced with spare #2")
        let replacementJson = try XCTUnwrap(fixed.eval("JSON.stringify(_played[1])")?.toString())
        let replacement = try XCTUnwrap(Json.decode(replacementJson) as? JSON)
        XCTAssertEqual(replacement.string("hash"), "#/player/s2")
        XCTAssertEqual(replacement.int("nextToken"), retryTok)
        XCTAssertTrue(
            WatchProgress.acceptHandoff(
                payloadViewer: replacement.text("viewer"),
                currentViewer: "v1",
                switching: false,
                payloadToken: replacement.int("nextToken"),
                pendingSeq: lane.pendingRequest?.seq
            ),
            "PlayLane transition token must accept the replacement handoff"
        )
        // HTTP 404 must never poison codec traits via veraPlayNote(..., true).
        XCTAssertEqual(fixed.eval("_playNotes.filter(function(n){ return n.failed; }).length")?.toInt32(), 0)
    }

    func testProductionBridgeDecoderFailurePrefersDifferentTraitsAndRecordsCodecNote() throws {
        let bridge = try RetryBridge.boot(
            initialViewer: "v1",
            streamNext: ["#/player/dv1", "#/player/dv2", "#/player/sdr"],
            traitsByLink: [
                "#/player/dv1": ["2160p", "dv", "hevc"],
                "#/player/dv2": ["2160p", "dv", "hevc"],
                "#/player/sdr": ["1080p", "h264"],
            ]
        )
        _ = bridge.eval("_releaseByHash['#/player/dv1'] = '2160p DV HEVC'; _releaseByHash['#/player/sdr'] = '1080p H264';")
        let first = try XCTUnwrap(bridge.launch(hash: "#/player/dv1", token: 1))

        let classified = StreamRetry.classify(kind: .videoDecoderFailed, online: true, hasSpare: true)
        let tPlan = StreamRetry.planCloseTransition(
            sameViewer: true, switching: false, offline: false, online: true,
            guestInParty: false, hasError: true, ended: false, next: false,
            switchLink: nil, switchLabel: nil, nextTitle: nil,
            classifiedFailure: classified.retryCode?.rawValue
        )
        var close: JSON = [
            "timeMs": 0, "durationMs": 0, "ended": false, "next": false,
            "error": classified.message,
            "hash": first.string("hash"), "videoId": first.string("videoId"),
            "playbackId": first.string("playbackId"), "viewer": "v1",
        ]
        StreamRetry.enrichPendingClose(
            &close,
            active: first,
            plan: tPlan,
            context: StreamRetry.CloseContext(veraFailed: classified.retryCode?.rawValue, veraRendered: false, online: true),
            nextToken: 2,
            sameViewer: true
        )
        bridge.dispatchPendingClose(close)

        XCTAssertEqual(bridge.eval("_played.length")?.toInt32(), 2)
        XCTAssertEqual(bridge.eval("_played[1].hash")?.toString(), "#/player/sdr", "decoder failure must try non-DV 1080p spare before another 2160p DV HEVC spare")
        XCTAssertEqual(bridge.eval("_playNotes.filter(function(n){ return n.failed; }).length")?.toInt32(), 1)
    }

    func testProductionBridgeRetryRespectsAdultVerdictAndSkipsDeniedSpare() throws {
        // Stream #1 and spare #3 are allowed; spare #2 is denied by veraLinkVerdict/veraQualityLink (#121).
        let bridge = try RetryBridge.boot(
            initialViewer: "v1",
            streamNext: ["#/player/s1", "#/player/denied", "#/player/allowed"],
            allowedLinks: ["#/player/s1", "#/player/allowed"]
        )
        // Direct launch of a denied link is refused by the play RPC with veraDenied ("deny") before handoff.
        XCTAssertNil(bridge.launch(hash: "#/player/denied", token: 1))
        let first = try XCTUnwrap(bridge.launch(hash: "#/player/s1", token: 2))
        let classified = StreamRetry.classify(kind: .httpStatus(404), online: true, hasSpare: true)
        let tPlan = StreamRetry.planCloseTransition(
            sameViewer: true, switching: false, offline: false, online: true,
            guestInParty: false, hasError: true, ended: false, next: false,
            switchLink: nil, switchLabel: nil, nextTitle: nil,
            classifiedFailure: classified.retryCode?.rawValue
        )
        var close: JSON = [
            "timeMs": 0, "durationMs": 0, "ended": false, "next": false,
            "error": classified.message,
            "hash": first.string("hash"), "videoId": first.string("videoId"),
            "playbackId": first.string("playbackId"), "viewer": "v1",
        ]
        StreamRetry.enrichPendingClose(
            &close,
            active: first,
            plan: tPlan,
            context: StreamRetry.CloseContext(veraFailed: classified.retryCode?.rawValue, veraRendered: false, online: true),
            nextToken: 3,
            sameViewer: true
        )
        bridge.dispatchPendingClose(close)

        XCTAssertEqual(bridge.eval("_played.length")?.toInt32(), 2)
        XCTAssertEqual(bridge.eval("_played[1].hash")?.toString(), "#/player/allowed", "retry must skip denied spare and play only the allowed spare")
    }

    func testProductionBridgeOfflineNeverBurnsSparesWhileOnlineTimeoutUsesQuickPlaySpare() throws {
        // Offline close: veraFailed nil, nextToken 0 -> zero quality checks and zero quickPlayNext calls.
        let offlineBridge = try RetryBridge.boot(
            initialViewer: "v1",
            streamNext: ["#/player/s1", "#/player/s2"],
            quickPlaySpare: "#/player/spare"
        )
        let firstOff = try XCTUnwrap(offlineBridge.launch(hash: "#/player/s1", token: 1))
        let offPlan = StreamRetry.planCloseTransition(
            sameViewer: true, switching: false, offline: false, online: false,
            guestInParty: false, hasError: true, ended: false, next: false,
            switchLink: nil, switchLabel: nil, nextTitle: nil,
            classifiedFailure: nil
        )
        var offClose: JSON = [
            "timeMs": 0, "durationMs": 0, "ended": false, "next": false,
            "error": "the connection failed",
            "hash": firstOff.string("hash"), "videoId": firstOff.string("videoId"),
            "playbackId": firstOff.string("playbackId"), "viewer": "v1",
        ]
        StreamRetry.enrichPendingClose(
            &offClose,
            active: firstOff,
            plan: offPlan,
            context: StreamRetry.CloseContext(veraFailed: nil, veraRendered: false, online: false),
            nextToken: 0,
            sameViewer: true
        )
        _ = offlineBridge.eval("navigator.onLine = false;")
        XCTAssertTrue(StreamRetry.shouldClearPageSparesOnClose(
            sameViewer: true, switching: false, offlineDownload: false, online: false, hasError: true
        ))
        // Prepend the exact Swift-generated offline spare cleanup before playerClosed(), then switch viewer to v2
        // while timers drain: viewer A's offline spare must NEVER fire or cross over to viewer B.
        let clearSpares = StreamRetry.jsClearPageSpares(for: "v1")
        _ = offlineBridge.eval("""
        \(clearSpares)window.__dxbiIos.active = '';
        window.__dxbiIos.pendingClose = \(Json.quote(Json.encode(offClose)));
        window.__dxbiTv.playerClosed();
        _viewer = "v2";
        """)
        offlineBridge.drain()
        XCTAssertEqual(offlineBridge.eval("_qualityChecks.length")?.toInt32(), 0)
        XCTAssertEqual(offlineBridge.eval("_quickPlayCalls")?.toInt32(), 0, "offline close must clear spares before playerClosed so quickPlayNext never runs or leaks across viewers")
        XCTAssertEqual(offlineBridge.eval("_played.length")?.toInt32(), 1, "offline close must not burn spares or hand off to incoming viewer")

        // Online startup timeout: veraFailed nil (not in VERA_TRY_NEXT), nextToken > 0 -> scoped quickPlayNext tries spare.
        let onlineBridge = try RetryBridge.boot(
            initialViewer: "v1",
            streamNext: ["#/player/s1"],
            quickPlaySpare: "#/player/spare"
        )
        let firstOn = try XCTUnwrap(onlineBridge.launch(hash: "#/player/s1", token: 1))
        let onPlan = StreamRetry.planCloseTransition(
            sameViewer: true, switching: false, offline: false, online: true,
            guestInParty: false, hasError: true, ended: false, next: false,
            switchLink: nil, switchLabel: nil, nextTitle: nil,
            classifiedFailure: nil
        )
        var onClose: JSON = [
            "timeMs": 0, "durationMs": 0, "ended": false, "next": false,
            "error": "the connection failed",
            "hash": firstOn.string("hash"), "videoId": firstOn.string("videoId"),
            "playbackId": firstOn.string("playbackId"), "viewer": "v1",
        ]
        StreamRetry.enrichPendingClose(
            &onClose,
            active: firstOn,
            plan: onPlan,
            context: StreamRetry.CloseContext(veraFailed: nil, veraRendered: false, online: true),
            nextToken: 2,
            sameViewer: true
        )
        onlineBridge.dispatchPendingClose(onClose)
        XCTAssertEqual(onlineBridge.eval("_quickPlayCalls")?.toInt32(), 1)
        XCTAssertEqual(onlineBridge.eval("_played.length")?.toInt32(), 2)
        XCTAssertEqual(onlineBridge.eval("_played[1].hash")?.toString(), "#/player/spare")
        XCTAssertEqual(onlineBridge.eval("_played[1].nextToken")?.toInt32(), 2)
    }

    func testProductionBridgeQualitySwitchAndCancelNext() throws {
        // 1. Quality switch resumes at the saved position with the transition token.
        let switchBridge = try RetryBridge.boot(initialViewer: "v1")
        let first = try XCTUnwrap(switchBridge.launch(hash: "#/player/1080", token: 1))
        let swPlan = StreamRetry.planCloseTransition(
            sameViewer: true, switching: false, offline: false, online: true,
            guestInParty: false, hasError: false, ended: false, next: false,
            switchLink: "#/player/720", switchLabel: "720p", nextTitle: nil,
            classifiedFailure: nil
        )
        var swClose: JSON = [
            "timeMs": 420_000, "durationMs": 1_800_000, "ended": false, "next": false,
            "error": NSNull(),
            "hash": first.string("hash"), "videoId": first.string("videoId"),
            "playbackId": first.string("playbackId"), "viewer": "v1",
        ]
        StreamRetry.enrichPendingClose(
            &swClose,
            active: first,
            plan: swPlan,
            context: StreamRetry.CloseContext(veraRendered: true, veraSwitch: "#/player/720", veraSwitchLabel: "720p", online: true),
            nextToken: 2,
            sameViewer: true
        )
        switchBridge.dispatchPendingClose(swClose)
        XCTAssertEqual(switchBridge.eval("_played.length")?.toInt32(), 2)
        XCTAssertEqual(switchBridge.eval("_played[1].hash")?.toString(), "#/player/720")
        XCTAssertEqual(switchBridge.eval("_played[1].startMs")?.toInt32(), 420_000)
        XCTAssertEqual(switchBridge.eval("_played[1].nextToken")?.toInt32(), 2)

        // 2. Cancelling a transition via tv.cancelNext aborts replacement so no spare launches.
        let cancelBridge = try RetryBridge.boot(
            initialViewer: "v1",
            streamNext: ["#/player/s1", "#/player/s2"]
        )
        let cFirst = try XCTUnwrap(cancelBridge.launch(hash: "#/player/s1", token: 1))
        _ = cancelBridge.eval("window.__dxbiTv.cancelNext(5);")
        let cPlan = StreamRetry.planCloseTransition(
            sameViewer: true, switching: false, offline: false, online: true,
            guestInParty: false, hasError: true, ended: false, next: false,
            switchLink: nil, switchLabel: nil, nextTitle: nil,
            classifiedFailure: StreamRetry.RetryCode.ioBadHttpStatus.rawValue
        )
        var cClose: JSON = [
            "timeMs": 0, "durationMs": 0, "ended": false, "next": false,
            "error": "the server refused it (HTTP 404)",
            "hash": cFirst.string("hash"), "videoId": cFirst.string("videoId"),
            "playbackId": cFirst.string("playbackId"), "viewer": "v1",
        ]
        StreamRetry.enrichPendingClose(
            &cClose,
            active: cFirst,
            plan: cPlan,
            context: StreamRetry.CloseContext(veraFailed: StreamRetry.RetryCode.ioBadHttpStatus.rawValue, veraRendered: false, online: true),
            nextToken: 5,
            sameViewer: true
        )
        cancelBridge.dispatchPendingClose(cClose)
        XCTAssertEqual(cancelBridge.eval("_played.length")?.toInt32(), 1, "cancelled transition token must abort spare replacement")
    }
}
