import XCTest

/** Settings index, search, sections, sheets and error state */
extension ScreenTests {
    /** Scrolls up until [text] can be tapped, then taps it */
    private func tapRow(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
        let button = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
        var ready = button.exists && button.isHittable
        for _ in 0..<12 where !ready {
            app.swipeUp()
            ready = button.exists && button.isHittable
        }
        if !ready {
            XCTAssertTrue(button.waitForExistence(timeout: 10), "\"\(text)\" never showed", file: file, line: line)
        }
        button.tap()
    }

    private func goBack() {
        app.navigationBars.buttons.element(boundBy: 0).tap()
    }

    func testSettingsPagesAndSearch() throws {
        for size in sizes {
            try open("settings", text: size)
            waitFor("Continue Watching")
            tab("Profile")
            waitFor("Stremio account")

            tapRow("Look, Home, streams")
            waitFor("Look & sound")
            shot("settings")

            if size == .normal {
                // Search at the top of Settings first (0 scroll-back swipes needed)
                let searchField = app.textFields["Search settings"].firstMatch
                XCTAssertTrue(searchField.waitForExistence(timeout: 10))
                searchField.tap()
                searchField.typeText("billboard")
                waitFor("Billboard on Home")
                shot("settings-search")

                let clear = app.buttons["Clear search"].firstMatch
                if clear.exists { clear.tap() }
                searchField.typeText("zzzzz")
                waitFor("No settings match")
                shot("settings-search-empty")
                if clear.exists { clear.tap() }
                let dismissKey = app.keyboards.buttons.matching(NSPredicate(format: "label ==[c] 'return' OR label ==[c] 'done' OR label ==[c] 'search'")).firstMatch
                if dismissKey.exists && dismissKey.isHittable { dismissKey.tap() }

                // Look & sound + Accent colour choice sheet
                tapRow("Look & sound")
                waitFor("Accent colour")
                shot("settings-look-sound")
                tapRow("Accent colour")
                waitFor("Cinema Amber")
                shot("settings-sheet-accent")
                app.buttons["Done"].firstMatch.tap()
                goBack()
            }

            // Subtitles & audio + searchable language picker (tested at largest text too for wrapping)
            tapRow("Languages, subtitle size")
            waitFor("Audio language")
            shot("settings-subtitles-audio")
            tapRow("Audio language")
            waitFor("COMMON")
            shot("settings-sheet-language")
            app.buttons["Done"].firstMatch.tap()
            goBack()

            // AI & API keys + Encrypted API-key sync + toggle info sheet
            tapRow("Your keys, key sync")
            if size == .normal {
                waitFor("TMDB key")
                shot("settings-ai-api-keys")
            }
            tapRow("Encrypted API-key sync")
            waitFor("Create key")
            shot("settings-sync-vault")
            goBack()
            if size == .normal {
                let info = app.buttons["About AI reranking"].firstMatch
                for _ in 0..<6 where !(info.exists && info.isHittable) { app.swipeUp() }
                if info.exists && info.isHittable {
                    info.tap()
                    waitFor("AI reranking")
                    shot("settings-sheet-info")
                    app.buttons["Done"].firstMatch.tap()
                }
            }

            // Similar story & taste: the switches for Moods and More Like This are there, and work
            for name in ["Moods by description", "Similar stories in More Like This"] {
                let row = app.switches.matching(NSPredicate(format: "label BEGINSWITH %@", name)).firstMatch
                scroll(to: row, inset: 170)
                XCTAssertTrue(row.exists, "\"\(name)\" isn't in Settings")
                XCTAssertEqual(row.value as? String, "1", "\(name): on from the start, as on Android")
                for value in ["0", "1"] {
                    row.tap()
                    wait(for: [expectation(for: NSPredicate(format: "value == %@", value), evaluatedWith: row)], timeout: 5)
                }
            }
            shot("settings-ai-api-keys-2")
            goBack()

            // Privacy & sync + Sync server + Delete my data
            tapRow("Cloud sync, sync server")
            if size == .normal {
                waitFor("Sync server")
                shot("settings-privacy-sync")
            }
            tapRow("Sync server")
            waitFor("Sync server URL")
            shot("settings-sync-server")
            goBack()
            tapRow("Delete my data")
            waitFor("Sync server: sync.invalid")
            shot("settings-delete-data")
            goBack()
            goBack()

            // Bottom half of Settings index (already scrolled here, 0 extra swipes)
            if size == .normal { shot("settings-2") }
        }
    }

    /** Show and Hide leave the recovery key's field as it was: what is typed goes on, and nothing of it is lost */
    func testShowKeyKeepsTheFieldEditable() throws {
        try open("settings", text: .normal)
        waitFor("Continue Watching")
        tab("Profile")
        waitFor("Stremio account")
        tapRow("Look, Home, streams")
        waitFor("Look & sound")
        tapRow("Your keys, key sync")
        tapRow("Encrypted API-key sync")
        waitFor("Create key")

        let hidden = app.secureTextFields["Recovery key"].firstMatch
        let shown = app.textFields["Recovery key"].firstMatch
        hidden.tap()
        hidden.typeText("made")
        app.buttons["Show recovery key"].firstMatch.tap()
        XCTAssertTrue(shown.waitForExistence(timeout: 10))
        // (no tap first: typing fails when the field has lost the keyboard)
        shown.typeText("-up")
        XCTAssertEqual(shown.value as? String, "made-up")
        app.buttons["Hide recovery key"].firstMatch.tap()
        XCTAssertTrue(hidden.waitForExistence(timeout: 10))
        hidden.typeText("!")
        app.buttons["Show recovery key"].firstMatch.tap()
        XCTAssertTrue(shown.waitForExistence(timeout: 10))
        XCTAssertEqual(shown.value as? String, "made-up!")
    }

    /** Share your setup: hub with pending approval, Make a code (QR), Use a code, setup preview, and waiting for their Approve */
    func testShareSetup() throws {
        for size in sizes {
            try open("share", text: size)
            waitFor("Continue Watching")
            tab("Profile")
            waitFor("Share your setup")
            tapRow("Share your setup")
            waitFor("Waiting for your approval")
            waitFor("API keys are never shared")
            shot("share")

            tapRow("Make a code")
            waitFor("Code K 7 P 4 Q X 9 M")
            shot("share-code")
            app.buttons["Close"].firstMatch.tap()
            waitFor("What they get")

            tapRow("Use a code")
            waitFor("8 letters and numbers")
            shot("share-enter")
            let field = app.textFields.firstMatch
            field.tap()
            field.typeText("K7P4QX9M")
            // (the upper one: a new simulator's keyboard first explains itself, with a Continue of its own)
            let buttons = app.buttons.matching(NSPredicate(format: "label == %@", "Continue")).allElementsBoundByIndex
            try XCTUnwrap(buttons.min { $0.frame.minY < $1.frame.minY }, "no Continue").tap()
            waitFor("Alexandria's setup")
            waitFor("First Addon")
            waitFor("You can disconnect anytime.")
            shot("share-preview")

            // (the note above scrolls: the two buttons are always there)
            assertHittable(app.buttons["Request setup"].firstMatch, "Request setup is off the screen")
            app.buttons["Request setup"].firstMatch.tap()
            waitFor("Security code: 482 913")
            shot("share-setting-up")
            assertHittable(app.buttons["Close"].firstMatch, "Close is off the screen")
        }
    }

    /** No answer from the page shows Settings didn't load with Try again */
    func testSettingsNoAnswer() throws {
        try open("settings-offline", text: .normal)
        waitFor("Continue Watching")
        tab("Profile")
        waitFor("Stremio account")
        tapRow("Look, Home, streams")
        waitFor("Settings didn't load")
        XCTAssertTrue(app.buttons["Try again"].exists)
        shot("settings-error")
    }

    /** One page that didn't answer says so with Try again, and never shows a made-up state in its place */
    func testSettingsPagesTryAgain() throws {
        for size in sizes {
            try open("settings-silent", text: size)
            waitFor("Continue Watching")
            tab("Profile")
            waitFor("Stremio account")
            tapRow("Look, Home, streams")
            waitFor("Look & sound")

            tapRow("Your keys, key sync")
            tapRow("Encrypted API-key sync")
            waitFor("Your recovery key couldn't be read")
            XCTAssertTrue(app.buttons["Try again"].firstMatch.exists)
            XCTAssertFalse(app.buttons["Create key"].exists)
            goBack()
            goBack()

            tapRow("Cloud sync, sync server")
            tapRow("Sync server")
            waitFor("Your sync server couldn't be read")
            XCTAssertTrue(app.buttons["Try again"].firstMatch.exists)
            XCTAssertFalse(app.textFields["Sync server URL"].exists)
            shot("settings-try-again")
            goBack()
            tapRow("Delete my data")
            waitFor("Nothing was deleted")
            XCTAssertTrue(app.buttons["Try again"].firstMatch.exists)
            goBack()
            goBack()
            goBack()

            tapRow("Add, remove and order your addons")
            waitFor("No addons to show")
            shot("addons-try-again")
        }
    }
}
