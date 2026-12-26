import XCTest

/** Downloads motion clip: switching Downloads <-> Settings tabs, pausing an item, and opening Storage */
extension MotionTests {
    func testDownloadsTabsAndStorage() throws {
        try open("downloads-active")
        waitFor("Library")
        tab("Library")
        app.buttons["Downloads"].firstMatch.tap()
        waitFor("North Station")
        Thread.sleep(forTimeInterval: 0.8)

        app.buttons["More for S2 E1 · Cold Line"].firstMatch.tap()
        let pauseBtn = app.buttons["Pause"].firstMatch
        XCTAssertTrue(pauseBtn.waitForExistence(timeout: 5))
        pauseBtn.tap()
        waitFor("Paused · 42%")
        Thread.sleep(forTimeInterval: 0.7)

        let storageBtn = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Storage,")).firstMatch
        storageBtn.tap()
        waitFor("used by Vera")
        Thread.sleep(forTimeInterval: 0.8)
        app.buttons["Done"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 0.7)

        app.buttons["Settings"].firstMatch.tap()
        waitFor("Download on Wi-Fi only")
        Thread.sleep(forTimeInterval: 1.0)
    }
}
