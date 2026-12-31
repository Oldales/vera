import CoreMedia
import Network
import XCTest
@testable import Dxbi

/** Verifies MPVKit 1.1.1-av1-vera1 (mpv 0.42 + FFmpeg 9.1), avfoundation output, HLS, and real GnuTLS CA verification. */
final class MPVTests: XCTestCase {

    private func makeWrongCAFile(from caPath: String) throws -> URL {
        // Extract one unrelated valid root cert (NetLock Arany, Hungarian CA) from cacert.pem
        // so GnuTLS parses the trust file cleanly and rejects GitHub's certificate chain.
        let fullPem = try String(contentsOfFile: caPath, encoding: .utf8)
        let marker = try XCTUnwrap(fullPem.range(of: "NetLock Arany"), "Expected NetLock Arany root in cacert.pem")
        let begin = try XCTUnwrap(fullPem.range(of: "-----BEGIN CERTIFICATE-----", range: marker.upperBound..<fullPem.endIndex))
        let end = try XCTUnwrap(fullPem.range(of: "-----END CERTIFICATE-----", range: begin.upperBound..<fullPem.endIndex))
        let wrongCA = String(fullPem[begin.lowerBound..<end.upperBound]) + "\n"

        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("vera-wrong-ca-\(UUID().uuidString).pem")
        try wrongCA.write(to: url, atomically: true, encoding: .utf8)
        return url
    }

    private func assertTLSFailure(_ result: MPV.HTTPSProbeResult, label: String) {
        XCTAssertFalse(result.loaded, "\(label): HTTPS load must fail when verified against an unrelated CA")
        XCTAssertNotNil(result.error, "\(label): expected error on wrong CA")
        let joined = result.logs.joined(separator: "\n").lowercased()
        let sawCertError = joined.contains("certificate") && (
            joined.contains("not trusted") || joined.contains("verif") || joined.contains("issuer") || joined.contains("invalid")
        )
        XCTAssertTrue(
            sawCertError,
            "\(label): expected GnuTLS certificate verification error in mpv logs, got: \(result.logs.joined(separator: " | ")) (error: \(result.error ?? "nil"))"
        )
    }

    private func assertNoSkippedSegments(_ result: MPV.HTTPSProbeResult, label: String) {
        let skipped = result.logs.filter { line in
            let lower = line.lowercased()
            return lower.contains("failed to open segment") || lower.contains("skipping")
        }
        XCTAssertTrue(skipped.isEmpty, "\(label): HLS skipped segments: \(skipped.joined(separator: " | "))")
    }

    /// Tiny loopback HTTP server serving a fixed body (used to serve an HTTP HLS manifest pointing at HTTPS segments).
    private func startLoopbackHTTP(body: String, contentType: String) throws -> (url: String, stop: () -> Void) {
        let listener = try NWListener(using: .tcp, on: .any)
        let queue = DispatchQueue(label: "dxbi.test.http")
        let payload = Data(body.utf8)
        let response = Data(
            "HTTP/1.1 200 OK\r\nContent-Type: \(contentType)\r\nContent-Length: \(payload.count)\r\nConnection: close\r\n\r\n".utf8
        ) + payload

        let ready = DispatchSemaphore(value: 0)
        var readyError: Error?
        listener.stateUpdateHandler = { state in
            switch state {
            case .ready:
                ready.signal()
            case .failed(let err):
                readyError = err
                ready.signal()
            default:
                break
            }
        }
        listener.newConnectionHandler = { conn in
            conn.start(queue: queue)
            conn.receive(minimumIncompleteLength: 1, maximumLength: 4096) { _, _, _, _ in
                conn.send(content: response, completion: .contentProcessed { _ in
                    conn.cancel()
                })
            }
        }
        listener.start(queue: queue)
        guard ready.wait(timeout: .now() + 5) == .success else {
            listener.cancel()
            throw NSError(domain: "MPVTests", code: 1, userInfo: [NSLocalizedDescriptionKey: "loopback listener timed out"])
        }
        if let readyError {
            listener.cancel()
            throw readyError
        }
        let port = try XCTUnwrap(listener.port?.rawValue)
        return ("http://127.0.0.1:\(port)/manifest.m3u8", { listener.cancel() })
    }

    func testBundledCACertPresentAndValid() throws {
        let path = try XCTUnwrap(MPV.caBundlePath, "cacert.pem must be bundled in Dxbi.app")
        let pem = try String(contentsOfFile: path, encoding: .utf8)
        XCTAssertGreaterThan(pem.utf8.count, 100_000, "cacert.pem looks truncated")
        XCTAssertTrue(pem.contains("-----BEGIN CERTIFICATE-----"))
        XCTAssertTrue(pem.contains("-----END CERTIFICATE-----"))
    }

    func testMPVInitializesWith042AVFoundationAndTLS() throws {
        let caPath = try XCTUnwrap(MPV.caBundlePath)
        let player = MPV()
        defer { player.quit() }

        XCTAssertEqual(player.initOptionErrors, [], "mpv rejected startup options: \(player.initOptionErrors)")
        let version = try XCTUnwrap(player.optionValue("mpv-version"))
        XCTAssertTrue(version.contains("0.42"), "Expected mpv 0.42.x from MPVKit 1.1.1-av1-vera1, got: \(version)")
        XCTAssertEqual(player.optionValue("vo"), "avfoundation")
        XCTAssertEqual(player.optionValue("tls-verify"), "yes")
        XCTAssertEqual(player.optionValue("tls-ca-file"), caPath)
    }

    func testMPVHTTPSVerifiesWithBundledCAAndRejectsWrongCA() throws {
        let caPath = try XCTUnwrap(MPV.caBundlePath)
        let url = "https://raw.githubusercontent.com/streamyfin/MPVKit/1.1.1-av1/Checks/media/tone.flac"

        let ok = MPV.probeHTTPS(url: url, caFile: caPath, timeout: 25)
        XCTAssertTrue(ok.loaded, "HTTPS load with bundled cacert.pem failed: \(ok.error ?? "unknown") | \(ok.logs.joined(separator: " "))")

        let wrongCAURL = try makeWrongCAFile(from: caPath)
        defer { try? FileManager.default.removeItem(at: wrongCAURL) }

        let bad = MPV.probeHTTPS(url: url, caFile: wrongCAURL.path, timeout: 25)
        assertTLSFailure(bad, label: "progressive HTTPS")
    }

    func testMPVHTTPSHLSPlaysSegmentsWithBundledCAAndRejectsWrongCA() throws {
        let caPath = try XCTUnwrap(MPV.caBundlePath)
        let base = "https://raw.githubusercontent.com/streamyfin/MPVKit/1.1.1-av1/Checks/media/hls"
        let hlsURL = "\(base)/main.m3u8"

        // Positive: full HTTPS HLS playlist plays all 20 segments to EOF with zero skipped segments.
        let ok = MPV.probeHTTPS(url: hlsURL, caFile: caPath, waitForEOF: true, timeout: 30)
        XCTAssertTrue(ok.reachedEOF, "HTTPS HLS playback to EOF failed: \(ok.error ?? "unknown") | \(ok.logs.joined(separator: " "))")
        assertNoSkippedSegments(ok, label: "HTTPS HLS")

        let wrongCAURL = try makeWrongCAFile(from: caPath)
        defer { try? FileManager.default.removeItem(at: wrongCAURL) }

        // Negative (manifest): HTTPS manifest must be rejected with a GnuTLS certificate error.
        let badManifest = MPV.probeHTTPS(url: hlsURL, caFile: wrongCAURL.path, waitForEOF: false, timeout: 25)
        assertTLSFailure(badManifest, label: "HTTPS HLS manifest")

        // Segment-specific TLS check: serve the playlist over plain loopback HTTP while segments stay HTTPS,
        // so the manifest succeeds without TLS and ONLY segment requests exercise GnuTLS verification.
        let playlist = """
        #EXTM3U
        #EXT-X-VERSION:3
        #EXT-X-TARGETDURATION:1
        #EXT-X-MEDIA-SEQUENCE:0
        #EXT-X-PLAYLIST-TYPE:VOD
        #EXTINF:1.000000,
        \(base)/main0.ts
        #EXTINF:1.000000,
        \(base)/main1.ts
        #EXT-X-ENDLIST
        """
        let server = try startLoopbackHTTP(body: playlist, contentType: "application/vnd.apple.mpegurl")
        defer { server.stop() }

        let okSeg = MPV.probeHTTPS(url: server.url, caFile: caPath, waitForEOF: true, timeout: 25)
        XCTAssertTrue(okSeg.reachedEOF, "HTTP-manifest/HTTPS-segments failed with bundled CA: \(okSeg.error ?? "unknown") | \(okSeg.logs.joined(separator: " "))")
        assertNoSkippedSegments(okSeg, label: "HTTPS HLS segments")

        let badSeg = MPV.probeHTTPS(url: server.url, caFile: wrongCAURL.path, waitForEOF: false, timeout: 25)
        assertTLSFailure(badSeg, label: "HTTPS HLS segments")
    }

    // MARK: - The layer's clock and the black bars

    /** mpv stamps its frames with the layer's clock: it runs from the start, whatever plays */
    func testTheLayersClockRuns() throws {
        let player = MPV()
        defer { player.quit() }
        let timebase = try XCTUnwrap(player.layer.controlTimebase)
        XCTAssertEqual(CMTimebaseGetRate(timebase), 1)
        let before = player.clock
        XCTAssertGreaterThanOrEqual(before, PiPClock.start)
        Thread.sleep(forTimeInterval: 0.2)
        XCTAssertGreaterThan(player.clock - before, 0.15)
    }

    func testThisBuildOfMpvMeasuresBlackBars() {
        let player = MPV()
        defer { player.quit() }
        XCTAssertTrue(player.canMeasureBars, "Remove black bars needs Vera's build of MPVKit (avfoundation-measure-bars)")
        XCTAssertEqual(player.optionValue("avfoundation-measure-bars"), "no")
        for on in [true, false] {
            player.measureBars(on)
            for _ in 0..<100 where player.optionValue("avfoundation-measure-bars") != (on ? "yes" : "no") { Thread.sleep(forTimeInterval: 0.02) }
            XCTAssertEqual(player.optionValue("avfoundation-measure-bars"), on ? "yes" : "no")
        }
    }

    /** Borrowed sound may say nothing for a whole pause, so mpv opens it without its time limit, and only that */
    func testBorrowedSoundIsOpenedWithoutATimeLimit() throws {
        // a server that takes the call and says nothing
        let listener = try NWListener(using: .tcp, on: .any)
        let line = DispatchQueue(label: "dxbi.test.silent")
        let ready = DispatchSemaphore(value: 0), asked = DispatchSemaphore(value: 0)
        var held: [NWConnection] = []
        listener.stateUpdateHandler = { if case .ready = $0 { ready.signal() } }
        listener.newConnectionHandler = { held.append($0); $0.start(queue: line); asked.signal() }
        listener.start(queue: line)
        XCTAssertEqual(ready.wait(timeout: .now() + 5), .success)
        let port = try XCTUnwrap(listener.port?.rawValue)
        let file = try tone()
        defer { try? FileManager.default.removeItem(at: file) }

        let player = MPV()
        defer { player.quit() }
        func limit() -> Double? { player.optionValue("network-timeout").flatMap(Double.init) }
        func wait(_ seconds: Double, for done: () -> Bool) {
            for _ in 0..<Int(seconds * 50) where !done() { Thread.sleep(forTimeInterval: 0.02) }
        }
        XCTAssertEqual(limit(), 30)
        player.pause()
        player.load(file.path, start: 0, headers: [:], audioLanguage: nil)
        wait(10) { player.optionValue("duration") != nil }
        XCTAssertNotNil(player.optionValue("duration"), "the tone never opened")
        player.addAudio("http://127.0.0.1:\(port)/a.mka", title: "Borrowed", lang: "es")
        XCTAssertEqual(asked.wait(timeout: .now() + 10), .success, "mpv never asked for the sound")
        XCTAssertEqual(limit(), 0)
        listener.cancel()
        line.sync { held.forEach { $0.cancel() } }
        wait(20) { limit() == 30 }
        XCTAssertEqual(limit(), 30, "the video's own streams need the limit back")
    }

    // MARK: - Sound modes

    /** A second of a quiet tone, as a WAV file */
    private func tone() throws -> URL {
        let rate = 48_000
        var samples = Data()
        for i in 0..<rate {
            let value = Int16(3000 * sin(2 * Double.pi * 440 * Double(i) / Double(rate)))
            for _ in 0..<2 { withUnsafeBytes(of: value.littleEndian) { samples.append(contentsOf: $0) } }
        }
        func number<T: FixedWidthInteger>(_ value: T) -> Data { withUnsafeBytes(of: value.littleEndian) { Data($0) } }
        var file = Data("RIFF".utf8) + number(UInt32(36 + samples.count)) + Data("WAVEfmt ".utf8)
        file += number(UInt32(16)) + number(UInt16(1)) + number(UInt16(2)) + number(UInt32(rate))
        file += number(UInt32(rate * 4)) + number(UInt16(4)) + number(UInt16(16))
        file += Data("data".utf8) + number(UInt32(samples.count)) + samples
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("vera-tone-\(UUID().uuidString).wav")
        try file.write(to: url)
        return url
    }

    /** MPVKit's FFmpeg has only some filters, and mpv takes any filter's name until it has to play through it */
    func testEverySoundModePlaysInThisBuildOfMpv() throws {
        let caPath = try XCTUnwrap(MPV.caBundlePath)
        let file = try tone()
        defer { try? FileManager.default.removeItem(at: file) }
        func complaints(_ filter: String) -> [String] {
            let result = MPV.probeHTTPS(url: file.path, caFile: caPath, waitForEOF: true, extra: [("speed", "1"), ("af", filter)], timeout: 15)
            var found = result.logs.filter { line in
                let lower = line.lowercased()
                return lower.contains("filter") || lower.contains("lavfi") || lower.contains("option")
            }
            if !result.reachedEOF { found.append("it didn't play: \(result.error ?? "no reason")") }
            return found
        }
        for mode in PlayerControlsModel.SoundMode.allCases {
            XCTAssertEqual(complaints(mode.mpvAudioFilter), [], mode.label)
        }
        // (and it would say so: this one isn't in the build)
        XCTAssertNotEqual(complaints("lavfi=[dynaudnorm]"), [], "dynaudnorm is here now: this needs another that isn't")
    }
}
