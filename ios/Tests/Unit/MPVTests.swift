import XCTest
@testable import Dxbi

/** Verifies MPVKit 1.1.1-av1 (mpv 0.42 + FFmpeg 9.1), avfoundation output, HLS, and real GnuTLS CA verification. */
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
        let sawTLS = joined.contains("certificate") || joined.contains("tls") || joined.contains("gnutls")
            || joined.contains("verify") || joined.contains("trust") || joined.contains("issuer")
        XCTAssertTrue(
            sawTLS,
            "\(label): expected a TLS/certificate failure in mpv logs, got: \(result.logs.joined(separator: " | ")) (error: \(result.error ?? "nil"))"
        )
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
        XCTAssertTrue(version.contains("0.42"), "Expected mpv 0.42.x from MPVKit 1.1.1-av1, got: \(version)")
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
        let hlsURL = "https://raw.githubusercontent.com/streamyfin/MPVKit/1.1.1-av1/Checks/media/hls/main.m3u8"

        // Positive: play through all 20 HLS segments to EOF (verifies both manifest and segment HTTPS requests).
        let ok = MPV.probeHTTPS(url: hlsURL, caFile: caPath, waitForEOF: true, timeout: 30)
        XCTAssertTrue(ok.reachedEOF, "HTTPS HLS playback to EOF failed: \(ok.error ?? "unknown") | \(ok.logs.joined(separator: " "))")

        // Negative: unrelated CA must fail with a TLS/certificate error.
        let wrongCAURL = try makeWrongCAFile(from: caPath)
        defer { try? FileManager.default.removeItem(at: wrongCAURL) }

        let bad = MPV.probeHTTPS(url: hlsURL, caFile: wrongCAURL.path, waitForEOF: false, timeout: 25)
        assertTLSFailure(bad, label: "HTTPS HLS")
    }
}
