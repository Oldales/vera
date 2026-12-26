import XCTest

/** Downloads: empty state, active/paused/waiting/failed list, pause/resume, settings, and storage view */
extension ScreenTests {
    private func openDownloads(_ fixture: String, text: TextSize = .normal) throws {
        try open(fixture, text: text)
        waitFor("Library")
        tab("Library")
        let button = app.buttons["Downloads"].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 15))
        button.tap()
    }

    func testDownloadsEmptyAndSettings() throws {
        for size in sizes {
            try openDownloads("downloads-empty", text: size)
            waitFor("Nothing downloaded yet.")
            XCTAssertTrue(app.navigationBars["Downloads"].waitForExistence(timeout: 5))
            XCTAssertTrue(lumiMarks(matching: "depth=1,visible=1").firstMatch.waitForExistence(timeout: 5), "LumiMark missing on empty Downloads")
            shot("downloads")

            app.buttons["Settings"].firstMatch.tap()
            waitFor("Download on Wi-Fi only")
            shot("downloads-settings")
        }
    }

    func testDownloadsStatesAndStorage() throws {
        for size in sizes {
            try openDownloads("downloads-active", text: size)
            waitFor("Harbour Lights")
            waitFor("North Station")
            waitFor("Paused · 41%")
            waitFor("Waiting…")
            waitFor("Try again")
            shot("downloads-active")

            if size == .normal {
                // Pause the active download via the row menu -> turns into Paused
                let moreBtn = app.buttons["More for S2 E1 · Cold Line"].firstMatch
                XCTAssertTrue(moreBtn.waitForExistence(timeout: 5))
                moreBtn.tap()
                let pauseBtn = app.buttons["Pause"].firstMatch
                XCTAssertTrue(pauseBtn.waitForExistence(timeout: 5))
                pauseBtn.tap()
                waitFor("Paused · 42%")
                shot("downloads-paused")

                // Open Storage sheet from summary bar
                let storageBtn = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Storage,")).firstMatch
                XCTAssertTrue(storageBtn.waitForExistence(timeout: 5))
                storageBtn.tap()
                waitFor("used by Vera")
                waitFor("By title")
                shot("downloads-storage")
                app.buttons["Done"].firstMatch.tap()
            }
        }
    }

    func testDownloadsWaitingForWifi() throws {
        try openDownloads("downloads-waiting", text: .normal)
        waitFor("Waiting for Wi-Fi · 32%")
        shot("downloads-wifi-waiting")
    }
}
