import XCTest
@testable import Dxbi

/** Verifies MPVKit 1.1.1-av1 (mpv 0.42 + FFmpeg 9.1), avfoundation output, and real GnuTLS CA verification. */
final class MPVTests: XCTestCase {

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

        // Positive: real public HTTPS asset loads when verified against the bundled Mozilla CA roots.
        let ok = MPV.probeHTTPS(url: url, caFile: caPath, timeout: 25)
        XCTAssertTrue(ok.loaded, "HTTPS load with bundled cacert.pem failed: \(ok.error ?? "unknown")")

        // Negative: extract one unrelated valid root cert (NetLock Arany, Hungarian CA) from cacert.pem
        // so GnuTLS parses the trust file cleanly and rejects GitHub's certificate chain.
        let fullPem = try String(contentsOfFile: caPath, encoding: .utf8)
        let marker = try XCTUnwrap(fullPem.range(of: "NetLock Arany"), "Expected NetLock Arany root in cacert.pem")
        let begin = try XCTUnwrap(fullPem.range(of: "-----BEGIN CERTIFICATE-----", range: marker.upperBound..<fullPem.endIndex))
        let end = try XCTUnwrap(fullPem.range(of: "-----END CERTIFICATE-----", range: begin.upperBound..<fullPem.endIndex))
        let wrongCA = String(fullPem[begin.lowerBound..<end.upperBound]) + "\n"

        let wrongCAURL = FileManager.default.temporaryDirectory
            .appendingPathComponent("vera-wrong-ca-\(UUID().uuidString).pem")
        try wrongCA.write(to: wrongCAURL, atomically: true, encoding: .utf8)
        defer { try? FileManager.default.removeItem(at: wrongCAURL) }

        let bad = MPV.probeHTTPS(url: url, caFile: wrongCAURL.path, timeout: 25)
        XCTAssertFalse(bad.loaded, "HTTPS load must fail when verified against an unrelated CA")
        XCTAssertNotNil(bad.error)
    }
}
