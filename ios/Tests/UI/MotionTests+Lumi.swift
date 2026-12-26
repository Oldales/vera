import XCTest

/** Little Lumi's autonomous glance, tap hop, triple-tap star-eye cheer, and hold-to-pet */
extension MotionTests {
    func testLumiMarkTouchAndIdle() throws {
        try open("empty")
        waitFor("Nothing to show yet")
        let lumi = app.otherElements["lumi-mark"].firstMatch
        XCTAssertTrue(lumi.waitForExistence(timeout: 10), "Lumi mark fixture target missing")
        let center = lumi.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))

        func value() -> String { lumi.value as? String ?? "" }
        func waitValue(_ needle: String, timeout: TimeInterval = 3) {
            let pred = NSPredicate(format: "value CONTAINS %@", needle)
            let exp = XCTNSPredicateExpectation(predicate: pred, object: lumi)
            XCTAssertEqual(XCTWaiter.wait(for: [exp], timeout: timeout), .completed, "expected \(needle), got \(value())")
        }

        // Wait for an autonomous glance + blink
        Thread.sleep(forTimeInterval: 2.4)

        // Single tap hop, then wait well past the 1.4 s combo window so the triple tap starts fresh
        center.tap()
        waitValue("taps=1")
        XCTAssertTrue(value().contains("combos=0"), "single tap must not combo: \(value())")
        Thread.sleep(forTimeInterval: 1.8)

        // Triple-tap star-eye cheer
        center.tap()
        Thread.sleep(forTimeInterval: 0.18)
        center.tap()
        Thread.sleep(forTimeInterval: 0.18)
        center.tap()
        waitValue("combos=1")
        Thread.sleep(forTimeInterval: 1.5)

        // Hold to pet (>= 0.40 s) and release for reward
        center.press(forDuration: 0.9)
        waitValue("pets=1")
        Thread.sleep(forTimeInterval: 1.1)
    }
}
