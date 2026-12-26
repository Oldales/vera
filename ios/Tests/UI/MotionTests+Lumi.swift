import XCTest

/** Little Lumi's autonomous glance, tap hop, triple-tap star-eye cheer, and hold-to-pet */
extension MotionTests {
    func testLumiMarkTouchAndIdle() throws {
        try open("empty")
        waitFor("Nothing to show yet")
        // Wait for an autonomous glance + blink
        Thread.sleep(forTimeInterval: 2.6)
        // Tap Lumi just above the "Nothing to show yet" headline
        let heading = element("Nothing to show yet")
        let lumiCenter = heading.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: -2.0))
        lumiCenter.tap()
        Thread.sleep(forTimeInterval: 1.1)
        // Triple-tap cheer
        lumiCenter.tap()
        Thread.sleep(forTimeInterval: 0.22)
        lumiCenter.tap()
        Thread.sleep(forTimeInterval: 0.22)
        lumiCenter.tap()
        Thread.sleep(forTimeInterval: 1.6)
        // Hold to pet and release for reward
        lumiCenter.press(forDuration: 0.9)
        Thread.sleep(forTimeInterval: 1.2)
    }
}
