import XCTest
@testable import Dxbi

/** What the player shows until the first picture, and when it goes (UI/Lumi/PlayerCurtain.swift) */
@MainActor
final class PlayerCurtainTests: XCTestCase {
    private typealias Rules = PlayerCurtainRules

    func testThePictureTakesTheCurtainAway() {
        XCTAssertEqual(Rules.pictureCame(.up, calm: false, inBackground: false), .leaving)
        XCTAssertEqual(Rules.pictureCame(.up, calm: true, inBackground: false), .gone, "no goodbye with Reduce Motion")
        XCTAssertEqual(Rules.pictureCame(.up, calm: false, inBackground: true), .gone, "nor while nobody looks: no frames would come to end it")
        // It never comes back over a picture, whatever is said again.
        for calm in [false, true] {
            for background in [false, true] {
                XCTAssertEqual(Rules.pictureCame(.gone, calm: calm, inBackground: background), .gone)
                XCTAssertEqual(Rules.pictureCame(.leaving, calm: calm, inBackground: background), .leaving)
            }
        }
    }

    func testControlsWaitForThePicture() {
        for paused in [false, true] {
            XCTAssertTrue(Rules.controlsShow(pictureShown: true, visible: true, paused: paused))
            XCTAssertFalse(Rules.controlsShow(pictureShown: true, visible: false, paused: paused))
        }
        XCTAssertFalse(Rules.controlsShow(pictureShown: false, visible: true, paused: false))
        // Paused before the picture there's no other way on, also when the controls had gone by then.
        XCTAssertTrue(Rules.controlsShow(pictureShown: false, visible: false, paused: true))
    }

    func testWordsAndBackdrop() {
        XCTAssertEqual(Rules.status(episode: ""), "Starting stream…")
        XCTAssertEqual(Rules.status(episode: "S1 · E3 · The Signal"), "S1 · E3 · The Signal")
        XCTAssertNil(Rules.backdrop(background: nil, poster: nil))
        XCTAssertEqual(Rules.backdrop(background: "/kept/wide.jpg", poster: "/kept/poster.jpg")?.isFileURL, true, "a download's is on the phone")
        XCTAssertEqual(Rules.backdrop(background: nil, poster: "/kept/poster.jpg")?.lastPathComponent, "poster.jpg")
    }

    func testEveryLoadingScreenIsCinemaOrAStage() {
        for (style, _) in VeraLumiLook.startScreenStyles {
            XCTAssertEqual(Rules.isLumi(style), style != "cinema")
            if Rules.isLumi(style) { XCTAssertTrue(LumiStagePhysics.forStyle(style).matchesStyle(style)) }
        }
        XCTAssertFalse(Rules.isLumi(VeraLumiLook.cleanStartScreenStyle("something old")))
    }

    func testTheGoodbyeTakes180Milliseconds() {
        let clock = LumiExitClock()
        XCTAssertEqual(clock.share(at: 50), 0, "no goodbye before the picture")
        clock.start(at: 100)
        XCTAssertEqual(clock.share(at: 100), 0)
        XCTAssertEqual(clock.share(at: 100.09), 0.5, accuracy: 0.001)
        XCTAssertEqual(clock.share(at: 100.18), 1, accuracy: 0.001)
        XCTAssertEqual(clock.share(at: 101), 1)
    }
}
