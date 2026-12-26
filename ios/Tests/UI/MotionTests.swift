import XCTest

/** Slow, plain moves for lab.sh to film: what a still picture can't show */
final class MotionTests: FixtureCase {
    override var still: Bool { false }

    func testPosterToTitleAndBack() throws {
        try open("home")
        waitFor("Continue Watching")
        Thread.sleep(forTimeInterval: 1)
        app.swipeUp(velocity: .slow)
        Thread.sleep(forTimeInterval: 1)
        app.swipeDown(velocity: .slow)
        // The Continue Watching card, by its episode
        element("S2, E3").tap()
        waitFor("The night shift")
        Thread.sleep(forTimeInterval: 1.5)
    }
}
