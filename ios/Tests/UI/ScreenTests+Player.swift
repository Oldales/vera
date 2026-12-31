import XCTest

/** Player stream-replacement transition cover, Cancel recovery, and PlayAnswer denial vs failed-check states. */
extension ScreenTests {
    func testPlayerPlayChecksAndRetryCover() throws {
        for size in sizes {
            // 1. Explicit adult/profile denial stays distinct from a failed check.
            try open("player-denied", title: "movie/tt99999902", text: size)
            waitFor("The Long Orbit")
            app.buttons["Play"].firstMatch.tap()
            waitFor("Play the Best Stream")
            app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Play the Best Stream")).firstMatch.tap()
            waitFor("That isn't available on this profile.")
            shot("player-play-denied")

            // 2. Failed check ("unavailable") never plays with 18+ off and shows its distinct message.
            try open("player-unavailable", title: "movie/tt99999902", text: size)
            waitFor("The Long Orbit")
            app.buttons["Play"].firstMatch.tap()
            waitFor("Play the Best Stream")
            app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Play the Best Stream")).firstMatch.tap()
            waitFor("Couldn't check that title. Try again.")
            shot("player-play-unavailable")

            // 3. Seamless retry transition cover shows "Trying another stream…" and Cancel dismisses cleanly back to the title page.
            try open("player-retry", title: "movie/tt99999902", text: size)
            waitFor("The Long Orbit")
            app.buttons["Play"].firstMatch.tap()
            waitFor("Play the Best Stream")
            app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Play the Best Stream")).firstMatch.tap()
            waitFor("Trying another stream")
            shot("player-retry-cover")
            app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Cancel")).firstMatch.tap()
            XCUIDevice.shared.orientation = .portrait
            waitFor("The Long Orbit")
            // (the page has turned upright again under the player: give its bar the time to follow)
            Thread.sleep(forTimeInterval: 2)
            shot("player-retry-cancelled")
        }
    }

    /** Settings → Player: Android's gesture switches and the guide's row. A switch that is tapped stays switched */
    func testPlayerGestureSettings() throws {
        func tapButton(_ text: String) {
            let button = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
            XCTAssertTrue(button.waitForExistence(timeout: 10), "\"\(text)\" never showed")
            for _ in 0..<12 where !button.isHittable { app.swipeUp() }
            button.tap()
        }
        for size in sizes {
            try open("settings", text: size)
            waitFor("Continue Watching")
            tab("Profile")
            waitFor("Stremio account")
            tapButton("Look, Home, streams")
            waitFor("Look & sound")
            tapButton("Where videos play")
            waitFor("Play videos in")
            shot("settings-player")

            let volume = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", "Volume.")).firstMatch
            for _ in 0..<6 where !(volume.exists && volume.isHittable) { app.swipeUp() }
            XCTAssertEqual(volume.value as? String, "0", "Volume starts off, as on Android")
            volume.tap()
            let on = expectation(for: NSPredicate(format: "value == %@", "1"), evaluatedWith: volume)
            wait(for: [on], timeout: 5)

            let guide = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Show the gestures guide")).firstMatch
            for _ in 0..<6 where !(guide.exists && guide.isHittable) { app.swipeUp() }
            XCTAssertTrue(guide.isHittable, "the guide's row can't be reached")
            shot("settings-player-gestures")
        }
    }

    func testPlayerControlsSheetsAndOverlays() throws {
        func openFixturePlayer(_ fixture: String, text: TextSize) throws {
            XCUIDevice.shared.orientation = .portrait
            try open(fixture, title: "movie/tt99999902", text: text)
            waitFor("The Long Orbit")
            app.buttons["Play"].firstMatch.tap()
            waitFor("Play the Best Stream")
            app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Play the Best Stream")).firstMatch.tap()
        }

        func tapSheetRow(_ label: String) {
            let pred = NSPredicate(format: "label CONTAINS[c] %@", label)
            let button = app.buttons.matching(pred).firstMatch
            for _ in 0..<14 where !(button.exists && button.isHittable) { moveSheet() }
            XCTAssertTrue(button.waitForExistence(timeout: 5), "missing sheet row \(label)")
            button.tap()
        }

        // (half its height at a time, without a fling: at the largest text it shows two rows, and a swipe goes past more)
        func moveSheet() {
            let sheet = app.scrollViews.firstMatch
            guard sheet.waitForExistence(timeout: 5) else { return }
            sheet.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
                .press(forDuration: 0.05, thenDragTo: sheet.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)))
        }

        // (the long lists make their rows as they come into view)
        func waitInSheet(_ word: String) {
            for _ in 0..<14 where !element(word).waitForExistence(timeout: 2) { moveSheet() }
            waitFor(word)
        }

        func waitForButton(_ label: String) {
            XCTAssertTrue(app.buttons[label].firstMatch.waitForExistence(timeout: 10), "\"\(label)\" never showed")
        }

        // (a page's words are on the first page too, as its rows and what they're set to: only its Back button, or, for
        // the first page, a row no other page has, says that it's there)
        func onMainPage() {
            let row = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Stream info")).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 10), "the sheet's first page never showed")
        }

        func openPage(_ label: String, shows word: String) {
            tapSheetRow(label)
            waitForButton("Back to Settings")
            waitInSheet(word)
        }

        func backToMain() {
            app.buttons["Back to Settings"].firstMatch.tap()
            onMainPage()
        }

        for size in sizes {
            // 1. Landscape controls + unified settings sheet & every subpage + lock + portrait toggle.
            try openFixturePlayer("player-controls", text: size)
            XCUIDevice.shared.orientation = .landscapeLeft
            waitFor("North Station")
            shot("player-sideways")

            app.buttons["Settings"].firstMatch.tap()
            onMainPage()
            shot("player-settings")

            // (one row a language: a tap on the one that plays opens its versions)
            openPage("Subtitles", shows: "More languages")
            shot("player-subtitles")
            tapSheetRow("English")
            waitInSheet("With this stream")
            shot("player-subtitles-versions")
            tapSheetRow("More languages")
            waitForButton("Back to Subtitles")
            waitInSheet("Japanese")
            shot("player-subtitles-more")
            app.buttons["Back to Subtitles"].firstMatch.tap()
            waitForButton("Back to Settings")
            // (what isn't a language keeps its place at the end)
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Size and timing")).firstMatch.tap()
            waitForButton("Back to Subtitles")
            waitInSheet("Timing")
            shot("player-subtitles-size")
            app.buttons["Back to Subtitles"].firstMatch.tap()
            waitForButton("Back to Settings")
            // (off and on again: no row goes, and what was on comes back)
            let subtitles = app.switches["Subtitles"].firstMatch
            XCTAssertEqual(subtitles.value as? String, "1")
            (subtitles.switches.firstMatch.exists ? subtitles.switches.firstMatch : subtitles).tap()
            wait(for: [expectation(for: NSPredicate(format: "value == %@", "0"), evaluatedWith: subtitles)], timeout: 5)
            shot("player-subtitles-off")
            (subtitles.switches.firstMatch.exists ? subtitles.switches.firstMatch : subtitles).tap()
            wait(for: [expectation(for: NSPredicate(format: "value == %@", "1"), evaluatedWith: subtitles)], timeout: 5)
            backToMain()

            openPage("Audio", shows: "French")
            shot("player-audio")
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Sound")).firstMatch.tap()
            waitForButton("Back to Audio")
            waitInSheet("Night mode")
            shot("player-audio-sound")
            app.buttons["Back to Audio"].firstMatch.tap()
            waitForButton("Back to Settings")
            backToMain()

            openPage("Speed", shows: "1.25x")
            shot("player-speed")
            backToMain()

            openPage("Quality", shows: "4K")
            shot("player-quality")
            backToMain()

            openPage("Picture", shows: "Remove black bars")
            shot("player-picture")
            backToMain()

            openPage("Episodes", shows: "First Light")
            shot("player-episodes")
            backToMain()

            openPage("Sleep timer", shows: "15 minutes")
            shot("player-sleep-timer")
            backToMain()

            openPage("Stream info", shows: "HEVC")
            shot("player-stream-info")
            backToMain()

            // Dismiss sheet by tapping scrim outside the centered landscape card, then test Lock -> Unlock.
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.08, dy: 0.25)).tap()
            waitFor("Lock the screen")
            app.buttons["Lock the screen"].firstMatch.tap()
            app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
            waitFor("Unlock the screen")
            shot("player-locked")
            app.buttons["Unlock the screen"].firstMatch.tap()
            waitFor("North Station")

            // Toggle to portrait inside the player (on iPad multitasking, check whichever orientation button shows).
            let upright = app.buttons["Upright"].firstMatch
            if upright.waitForExistence(timeout: 3) {
                upright.tap()
            }
            XCUIDevice.shared.orientation = .portrait
            waitFor("North Station")
            shot("player-portrait")

            // An addon's subtitle that syncs itself, with the viewer's own timing on it.
            try openFixturePlayer("player-autosync", text: size)
            waitFor("North Station")
            app.buttons["Settings"].firstMatch.tap()
            onMainPage()
            openPage("Subtitles", shows: "Size and timing")
            app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Size and timing")).firstMatch.tap()
            waitForButton("Back to Subtitles")
            waitInSheet("Auto-sync")
            waitInSheet("You set the timing")
            waitInSheet("Reset")
            shot("player-subtitles-autosync")

            // 2. Skip intro capsule.
            try openFixturePlayer("player-skip", text: size)
            XCUIDevice.shared.orientation = .landscapeLeft
            waitFor("Skip intro")
            shot("player-skip")

            // 3. Up Next countdown card.
            try openFixturePlayer("player-upnext", text: size)
            XCUIDevice.shared.orientation = .landscapeLeft
            waitFor("Play next")
            shot("player-upnext")

            // 4. First-time gestures guide.
            try openFixturePlayer("player-gestures", text: size)
            XCUIDevice.shared.orientation = .landscapeLeft
            waitFor("Gestures in the player")
            shot("player-gestures")
            app.buttons["Got it"].firstMatch.tap()

            XCUIDevice.shared.orientation = .portrait
        }
    }

    /** Audio with another copy's languages: one that plays, one on its way, one that couldn't be had. */
    func testPlayerBorrowAudio() throws {
        func moveSheet() {
            let sheet = app.scrollViews.firstMatch
            guard sheet.waitForExistence(timeout: 5) else { return }
            sheet.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.8))
                .press(forDuration: 0.05, thenDragTo: sheet.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)))
        }
        func waitInSheet(_ word: String) {
            for _ in 0..<14 where !element(word).waitForExistence(timeout: 2) { moveSheet() }
            waitFor(word)
        }
        for size in sizes {
            XCUIDevice.shared.orientation = .portrait
            try open("player-borrow", title: "movie/tt99999902", text: size)
            waitFor("The Long Orbit")
            app.buttons["Play"].firstMatch.tap()
            waitFor("Play the Best Stream")
            app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Play the Best Stream")).firstMatch.tap()
            XCUIDevice.shared.orientation = .landscapeLeft
            waitFor("North Station")

            app.buttons["Settings"].firstMatch.tap()
            let audioRow = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Audio")).firstMatch
            XCTAssertTrue(audioRow.waitForExistence(timeout: 10), "Audio row never showed")
            audioRow.tap()
            XCTAssertTrue(app.buttons["Back to Settings"].firstMatch.waitForExistence(timeout: 10))
            func row(_ name: String, says value: String) -> XCUIElement {
                let row = app.buttons.matching(NSPredicate(format: "label == %@ AND value == %@", name, value)).firstMatch
                for _ in 0..<14 where !row.waitForExistence(timeout: 2) { moveSheet() }
                XCTAssertTrue(row.exists, "\(name) never said \"\(value)\"")
                return row
            }
            let german = row("German", says: "Getting it")
            _ = row("Japanese", says: "Couldn't get it")
            shot("player-audio-elsewhere")
            // (a tap on what plays keeps it: the one on its way is called off. Then another opens its versions)
            let spanish = app.buttons.matching(NSPredicate(format: "label == %@", "Spanish")).firstMatch
            // (a list that still moves takes the first tap as its stop, so it may need another)
            for _ in 0..<14 where german.exists {
                if spanish.exists && spanish.isHittable { spanish.tap() } else { moveSheet() }
                _ = german.waitForNonExistence(timeout: 5)
            }
            XCTAssertFalse(german.exists, "a tap on what plays didn't call off the one on its way")
            row("Spanish", says: "2 versions").tap()
            waitInSheet("From another copy")
            shot("player-audio-elsewhere-versions")

            XCUIDevice.shared.orientation = .portrait
        }
    }
}
