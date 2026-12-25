import SwiftUI
import XCTest
@testable import Dxbi

/** The base's rules (UI/Base) */
@MainActor
final class BaseTests: XCTestCase {
    /** A font that isn't in the app, or is named wrong, quietly becomes Apple's own */
    func testEveryStyleHasItsFont() {
        for type in VeraType.allCases {
            XCTAssertNotNil(UIFont(name: type.name, size: type.size), "\(type.name) isn't in the app")
        }
    }

    func testWordsReadOnAnyColour() {
        XCTAssertTrue(Dx.inkIsBlack(on: 0xE5A93C))
        XCTAssertTrue(Dx.inkIsBlack(on: 0xFFFFFF))
        XCTAssertFalse(Dx.inkIsBlack(on: 0x000000))
        XCTAssertFalse(Dx.inkIsBlack(on: 0x1E3A8A))
    }

    func testColoursFromThePage() {
        XCTAssertEqual(veraHex("#3f7a68"), 0x3F7A68)
        XCTAssertNil(veraHex("3f7a68"))
        XCTAssertNil(veraHex("#fff"))
        XCTAssertNil(veraHex("#zzzzzz"))
        XCTAssertNil(veraHex(nil))
    }

    func testPostersAcross() {
        XCTAssertEqual([375, 600, 601, 900, 901, 1200, 1201].map { VeraSize.columns($0) }, [3, 3, 5, 5, 6, 6, 7])
        // A row's posters are as wide as a grid's, and never tiny
        XCTAssertEqual(VeraSize.poster(393), 112)
        XCTAssertEqual(VeraSize.poster(320), 100)
    }

    func testViewerFromThePage() {
        let sam = Viewer(["id": "a", "name": "sam", "kids": true, "colour": "#3f7a68"])
        XCTAssertEqual(sam.rgb, 0x3F7A68)
        XCTAssertEqual(sam.mark, "S")
        XCTAssertTrue(sam.kids)
        XCTAssertNil(sam.picture)
        XCTAssertEqual(Viewer(["id": "b", "name": "Robin", "icon": "🦊"]).mark, "🦊")
    }

    /** What the shared parts can undo stays longer on screen */
    func testMessagesWithUndoStayLonger() {
        XCTAssertGreaterThan(Toast(text: "Removed", undo: {}).seconds, Toast(text: "Saved").seconds)
    }
}
