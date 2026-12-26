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

    func testPosterTitleFitRule() {
        let linear: (String, CGFloat) -> CGFloat = { word, size in CGFloat(word.count) * size * 0.6 }

        // Short words keep the preferred size unchanged
        let short = veraPosterTitleFit("Harbour Lights", maxWidth: 94, preferred: 15, minimum: 11, measure: linear)
        XCTAssertEqual(short, ArtTitleFit(text: "Harbour Lights", size: 15, cut: false))

        // A long word shrinks until it fits on one line, never below minimum
        let shrunk = veraPosterTitleFit("The Cartographers", maxWidth: 94, preferred: 15, minimum: 11, measure: linear)
        XCTAssertEqual(shrunk.text, "The Cartographers")
        XCTAssertFalse(shrunk.cut)
        XCTAssertGreaterThanOrEqual(shrunk.size, 11)
        XCTAssertLessThan(shrunk.size, 15)
        XCTAssertLessThanOrEqual(linear("Cartographers", shrunk.size), 94)
        XCTAssertGreaterThan(linear("Cartographers", shrunk.size + 0.26), 94)

        // A word still too wide at the readable minimum stops there and cuts with "…"
        let cut = veraPosterTitleFit("The Counterrevolutionaries Club", maxWidth: 94, preferred: 15, minimum: 11, measure: linear)
        XCTAssertEqual(cut.size, 11)
        XCTAssertTrue(cut.cut)
        let parts = cut.text.split(separator: " ").map(String.init)
        XCTAssertEqual(parts.count, 3)
        XCTAssertEqual(parts[0], "The")
        XCTAssertTrue(parts[1].hasSuffix("…"))
        XCTAssertLessThanOrEqual(linear(parts[1], 11), 94)
        XCTAssertEqual(parts[2], "Club")

        // Hyphens and CJK break naturally without needless shrinking or cutting
        let hyphenated = veraPosterTitleFit("All-American-Holiday-Special", maxWidth: 94, preferred: 15, minimum: 11, measure: linear)
        XCTAssertEqual(hyphenated, ArtTitleFit(text: "All-American-Holiday-Special", size: 15, cut: false))

        let cutHyphen = veraPosterTitleFit("Counterrevolutionaries-Club", maxWidth: 94, preferred: 15, minimum: 11, measure: linear)
        XCTAssertTrue(cutHyphen.cut)
        XCTAssertEqual(cutHyphen.size, 11)
        XCTAssertTrue(cutHyphen.text.hasSuffix(" Club"))
        for piece in cutHyphen.text.split(separator: " ") {
            XCTAssertLessThanOrEqual(linear(String(piece), 11), 94)
        }

        let cjk = veraPosterTitleFit("千と千尋の神隠し", maxWidth: 94, preferred: 15, minimum: 11, measure: linear)
        XCTAssertEqual(cjk, ArtTitleFit(text: "千と千尋の神隠し", size: 15, cut: false))

        // Degenerate inputs never crash or grow above preferred
        XCTAssertEqual(veraPosterTitleFit("", maxWidth: 94, preferred: 15, minimum: 11, measure: linear), ArtTitleFit(text: "", size: 15, cut: false))
        XCTAssertEqual(veraPosterTitleFit("Harbour", maxWidth: 0, preferred: 15, minimum: 11, measure: linear), ArtTitleFit(text: "Harbour", size: 15, cut: false))
        XCTAssertEqual(veraPosterTitleFit("Harbour", maxWidth: 94, preferred: 10, minimum: 11, measure: linear), ArtTitleFit(text: "Harbour", size: 10, cut: false))
    }

    func testPosterTitleFitWithCardFont() {
        let cardWidth: (String, CGFloat) -> CGFloat = { word, size in
            let attrs: [NSAttributedString.Key: Any] = [
                .font: VeraType.card.uiFont(size),
                .tracking: NSNumber(value: Double(VeraType.card.tracking(at: size))),
            ]
            return ceil(NSAttributedString(string: word, attributes: attrs).size().width)
        }

        // Gallery's long-word poster shrinks to fit cleanly on one line on small iPhone (88 pt) and standard iPhone (94 pt),
        // and also shrinks cleanly from the largest-text cap (editorial size) across phone and iPad (131 pt)
        for width in [CGFloat(88), 94] {
            let normal = veraPosterTitleFit("Winter Constellations", maxWidth: width, preferred: VeraType.card.size)
            XCTAssertEqual(normal.text, "Winter Constellations")
            XCTAssertFalse(normal.cut)
            XCTAssertGreaterThanOrEqual(normal.size, VeraType.micro.size)
            XCTAssertLessThan(normal.size, VeraType.card.size)
            XCTAssertLessThanOrEqual(cardWidth("Constellations", normal.size), width)

            let largest = veraPosterTitleFit("Winter Constellations", maxWidth: width, preferred: VeraType.editorial.size)
            XCTAssertEqual(largest.text, "Winter Constellations")
            XCTAssertFalse(largest.cut)
            XCTAssertLessThanOrEqual(cardWidth("Constellations", largest.size), width)
        }

        let ipadLargest = veraPosterTitleFit("Winter Constellations", maxWidth: 131, preferred: VeraType.editorial.size)
        XCTAssertEqual(ipadLargest.text, "Winter Constellations")
        XCTAssertFalse(ipadLargest.cut)
        XCTAssertLessThan(ipadLargest.size, VeraType.editorial.size)
        XCTAssertLessThanOrEqual(cardWidth("Constellations", ipadLargest.size), 131)

        // An impossibly long single word stops at the readable minimum and cuts with "…"
        let extreme = veraPosterTitleFit("Counterrevolutionaries", maxWidth: 94, preferred: VeraType.card.size)
        XCTAssertEqual(extreme.size, VeraType.micro.size)
        XCTAssertTrue(extreme.cut)
        XCTAssertTrue(extreme.text.hasSuffix("…"))
        XCTAssertLessThanOrEqual(cardWidth(extreme.text, extreme.size), 94)
    }

    func testUniqueKeysDeduplicatesAndSeparatesTypes() {
        XCTAssertTrue(veraUniqueKeys([String](), key: { $0 }).isEmpty)

        // First unique key stays verbatim; duplicates and adversarial keys get deterministic non-colliding suffixes
        let keyed = veraUniqueKeys(["a", "b", "a", "a\u{0}#1", "a", "", ""], key: { $0 })
        XCTAssertEqual(keyed.count, 7)
        XCTAssertEqual(Set(keyed.map(\.id)).count, 7)
        XCTAssertEqual(keyed[0].id, "a")
        XCTAssertEqual(keyed[1].id, "b")
        XCTAssertEqual(keyed[2].id, "a\u{0}#1")
        XCTAssertEqual(keyed[3].id, "a\u{0}#1\u{0}#1")
        XCTAssertEqual(keyed[4].id, "a\u{0}#2")
        XCTAssertNotEqual(keyed[5].id, keyed[6].id)

        // Same id across movie and series gets distinct keys; repeated same title gets distinct keys
        let film = Title(id: "tmdb:123", type: "movie", name: "Orbit")
        let show = Title(id: "tmdb:123", type: "series", name: "Orbit")
        let titles = veraUniqueTitles([film, show, film])
        XCTAssertEqual(titles.map(\.id), ["movie:tmdb:123", "series:tmdb:123", "movie:tmdb:123\u{0}#1"])
    }
}
