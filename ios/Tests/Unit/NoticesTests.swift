import SwiftUI
import XCTest
@testable import Dxbi

/** The small screens' rules: what a release is, and what is told of it (Engine/Updates.swift, UI/Notices) */
@MainActor
final class NoticesTests: XCTestCase {
    private func answer(_ asset: JSON, page: String = "https://github.com/Oldales/vera/releases/tag/v2.39.0") -> JSON {
        ["tag_name": "v2.39.0", "html_url": page, "body": "## What's new\n\n### All devices\n- **One** — First.", "assets": [asset]]
    }

    func testAReleaseIsOfferedOnlyWithItsFile() throws {
        let release = try XCTUnwrap(Updates.release(from: answer(["name": "Vera-iOS.ipa", "state": "uploaded", "size": 48_024_781])))
        XCTAssertEqual(release.version, "2.39.0")
        XCTAssertEqual(release.size, 48_024_781)
        XCTAssertEqual(release.notes, "- **One** — First.")
        XCTAssertNil(Updates.release(from: answer(["name": "Vera-iOS.ipa", "state": "starter"])), "still uploading")
        XCTAssertNil(Updates.release(from: answer(["name": "Vera-Android.apk"])), "another device's")
        XCTAssertNil(Updates.release(from: answer(["name": "Vera-iOS.ipa"], page: "https://github.com.example/x")), "not GitHub's page")
        XCTAssertEqual(Updates.release(from: answer(["name": "Vera-iOS.ipa"]))?.size, 0)
    }

    func testSizeAsAndroidWritesIt() {
        XCTAssertEqual(Updates.sizeText(48_024_781), "45.8 MB")
        XCTAssertEqual(Updates.sizeText(500_000), "488 KB")
        XCTAssertEqual(Updates.sizeText(0), "")
        XCTAssertEqual(Updates.sizeText(-1), "")
    }

    /** Profile's line: gone once it's installed or skipped */
    func testNewerVersionToTellAbout() {
        XCTAssertEqual(Updates.stillNewer("2.39.0", current: "2.38.631", skipped: nil), "2.39.0")
        XCTAssertEqual(Updates.stillNewer("2.39.0", current: "2.38.631", skipped: "2.38.700"), "2.39.0")
        XCTAssertNil(Updates.stillNewer("2.39.0", current: "2.38.631", skipped: "2.39.0"))
        XCTAssertNil(Updates.stillNewer("2.39.0", current: "2.39.0", skipped: nil))
        XCTAssertNil(Updates.stillNewer(nil, current: "2.38.631", skipped: nil))
    }

    /** No screen shows it yet (Home, Search and the title page will): its picture is taken here */
    func testReachFailurePicture() throws {
        guard let folder = ProcessInfo.processInfo.environment["VERA_SHOTS"] else { return }
        let view = ReachFailure(text: "None of them answered. Check your connection and try again. Downloads still play.", second: .init {}) {}
            .frame(width: 393)
            .frame(minHeight: 852)
            .font(VeraType.body.font)
            .foregroundStyle(Dx.text)
            .background(Dx.ground)
            .environment(\.colorScheme, .dark)
        for (tag, size) in [("", DynamicTypeSize.large), ("-largest", .accessibility5)] {
            let renderer = ImageRenderer(content: view.dynamicTypeSize(size))
            renderer.scale = 3
            let png = try XCTUnwrap(renderer.uiImage?.pngData())
            try png.write(to: URL(fileURLWithPath: folder).appendingPathComponent("reach-failure\(tag).png"))
        }
    }
}
