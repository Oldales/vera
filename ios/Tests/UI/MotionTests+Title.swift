import XCTest

/** The title page's moves, filmed by lab.sh */
extension MotionTests {
    func testFromEpisodesToTheTabBesideThem() throws {
        try open("title-rich", title: "series/tt99999911")
        waitFor("Resume S2, E3")
        let first = element("Season 1")
        for _ in 0..<5 where !(first.exists && first.isHittable) { app.swipeUp(velocity: .slow) }
        first.tap()
        waitFor("Platform Nine")
        app.swipeUp(velocity: .slow)
        app.swipeUp(velocity: .slow)
        Thread.sleep(forTimeInterval: 1)
        let right = app.coordinate(withNormalizedOffset: CGVector(dx: 0.9, dy: 0.6)), left = app.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.6))
        right.press(forDuration: 0.05, thenDragTo: left, withVelocity: .slow, thenHoldForDuration: 0.1)
        waitFor("Inspector Hall")
        Thread.sleep(forTimeInterval: 1)
        app.buttons["Episodes"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 1.5)
    }
}
