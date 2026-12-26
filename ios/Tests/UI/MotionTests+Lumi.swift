import XCTest

/** Little Lumi's autonomous glance, tap hop, triple-tap star-eye cheer, and hold-to-pet */
extension MotionTests {
    func testLumiMarkTouchAndIdle() throws {
        try open("empty")
        waitFor("Nothing to show yet")
        let lumi = app.otherElements["lumi-mark"].firstMatch
        XCTAssertTrue(lumi.waitForExistence(timeout: 10), "Lumi mark fixture target missing")

        func value() -> String { lumi.value as? String ?? "" }
        func waitValue(_ needle: String, timeout: TimeInterval = 4) {
            let pred = NSPredicate(format: "value CONTAINS %@", needle)
            let exp = XCTNSPredicateExpectation(predicate: pred, object: lumi)
            XCTAssertEqual(XCTWaiter.wait(for: [exp], timeout: timeout), .completed, "expected \(needle), got \(value())")
        }

        // Wait for an autonomous glance + blink
        Thread.sleep(forTimeInterval: 1.8)

        // Single tap hop, then wait well past the 1.4 s combo window so the triple tap starts fresh
        lumi.tap()
        waitValue("taps=1")
        XCTAssertTrue(value().contains("combos=0"), "single tap must not combo: \(value())")
        Thread.sleep(forTimeInterval: 1.5)

        // Triple-tap star-eye cheer in one event burst (separate tap() calls exceed the 1.4 s window in XCUITest)
        lumi.tap(withNumberOfTaps: 3, numberOfTouches: 1)
        waitValue("combos=1")
        Thread.sleep(forTimeInterval: 1.2)

        // Hold to pet (>= 0.40 s) and release for reward
        lumi.press(forDuration: 0.9)
        waitValue("pets=1")
        let finalValue = value()
        let draws = finalValue
            .split(separator: ",")
            .first { $0.hasPrefix("draws=") }
            .flatMap { Int($0.dropFirst("draws=".count)) } ?? 0
        XCTAssertGreaterThan(draws, 15, "Lumi Canvas must redraw live animation frames: \(finalValue)")
        Thread.sleep(forTimeInterval: 0.9)
    }

    func testLaunchCoverIntro() throws {
        try open("lumi-launch")
        let status = app.descendants(matching: .any)["LaunchIntroStatus"].firstMatch
        XCTAssertTrue(status.waitForExistence(timeout: 10), "LaunchIntroStatus missing")
        let pred = NSPredicate(format: "value CONTAINS %@", "done=1,covered=1")
        let exp = XCTNSPredicateExpectation(predicate: pred, object: status)
        XCTAssertEqual(XCTWaiter.wait(for: [exp], timeout: 8), .completed, "LaunchIntro did not finish: \(status.value ?? "")")
        let val = status.value as? String ?? ""
        let draws = val
            .split(separator: ",")
            .first { $0.hasPrefix("draws=") }
            .flatMap { Int($0.dropFirst("draws=".count)) } ?? 0
        XCTAssertGreaterThan(draws, 20, "LaunchIntro Canvas must redraw live frames: \(val)")
        XCTAssertTrue(app.otherElements["Starting"].firstMatch.waitForExistence(timeout: 5), "LaunchCover waiting view missing after intro")
        Thread.sleep(forTimeInterval: 0.6)
    }
}
