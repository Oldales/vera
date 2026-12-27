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

            let settings = app.buttons["Settings"].firstMatch
            slide(to: settings)
            settings.tap()
            waitFor("Download preferences")
            // (with the largest text on a small iPhone it's further down)
            scroll(to: element("Download on Wi-Fi only"))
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

                // Mark finished film as not watched via its row menu
                let filmMore = app.buttons["More for Harbour Lights"].firstMatch
                XCTAssertTrue(filmMore.waitForExistence(timeout: 5))
                filmMore.tap()
                let unwatch = app.buttons["Mark as not watched"].firstMatch
                XCTAssertTrue(unwatch.waitForExistence(timeout: 5))
                unwatch.tap()
                let deleteWatched = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Delete watched")).firstMatch
                for _ in 0..<15 where deleteWatched.exists { Thread.sleep(forTimeInterval: 0.2) }
                XCTAssertFalse(deleteWatched.exists)

                // Remove failed download via its row menu and confirmation alert
                let failedMore = app.buttons["More for S2 E4 · Blackout"].firstMatch
                for _ in 0..<3 where !failedMore.isHittable { app.swipeUp() }
                XCTAssertTrue(failedMore.waitForExistence(timeout: 5))
                failedMore.tap()
                let removeBtn = app.buttons["Remove"].firstMatch
                XCTAssertTrue(removeBtn.waitForExistence(timeout: 5))
                removeBtn.tap()
                let confirmDelete = app.alerts.buttons["Delete"].firstMatch
                XCTAssertTrue(confirmDelete.waitForExistence(timeout: 5))
                confirmDelete.tap()
                let deletedRow = element("S2 E4 · Blackout")
                for _ in 0..<15 where deletedRow.exists { Thread.sleep(forTimeInterval: 0.2) }
                XCTAssertFalse(deletedRow.exists)
            }
        }
    }

    func testDownloadsWaitingForWifi() throws {
        for size in sizes {
            try openDownloads("downloads-waiting", text: size)
            waitFor("Waiting for Wi-Fi · 32%")
            shot("downloads-wifi-waiting")

            if size == .normal {
                // Pause then Resume via row menu
                let more = app.buttons["More for Paper Tigers"].firstMatch
                XCTAssertTrue(more.waitForExistence(timeout: 5))
                more.tap()
                let pauseBtn = app.buttons["Pause"].firstMatch
                XCTAssertTrue(pauseBtn.waitForExistence(timeout: 5))
                pauseBtn.tap()
                waitFor("Paused · 32%")

                more.tap()
                let resumeBtn = app.buttons["Resume"].firstMatch
                XCTAssertTrue(resumeBtn.waitForExistence(timeout: 5))
                resumeBtn.tap()
                waitFor("Waiting for Wi-Fi · 32%")
            }
        }
    }
}
