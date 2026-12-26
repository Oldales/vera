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

            if size == .normal {
                // AI & API keys + Encrypted API-key sync + toggle info sheet
                tapRow("Your keys, key sync")
                waitFor("TMDB key")
                shot("settings-ai-api-keys")
                tapRow("Encrypted API-key sync")
                waitFor("Create key")
                shot("settings-sync-vault")
                goBack()
                let info = app.buttons["About AI reranking"].firstMatch
                for _ in 0..<6 where !(info.exists && info.isHittable) { app.swipeUp() }
                if info.exists && info.isHittable {
                    info.tap()
                    waitFor("AI reranking")
                    shot("settings-sheet-info")
                    app.buttons["Done"].firstMatch.tap()
                }
                goBack()

                // Privacy & sync + Sync server + Delete my data
                tapRow("Cloud sync, sync server")
                waitFor("Sync server")
                shot("settings-privacy-sync")
                tapRow("Sync server")
                waitFor("Sync server URL")
                shot("settings-sync-server")
                goBack()
                tapRow("Delete my data")
                waitFor("Delete my data")
                shot("settings-delete-data")
                goBack()
                goBack()

                // Bottom half of Settings index (already scrolled here, 0 extra swipes)
                shot("settings-2")
            }
        }
    }

    /** Share your setup: hub with pending approval, Make a code (QR), Use a code, and setup preview */
    func testShareSetup() throws {
        try open("share", text: .normal)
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
        app.buttons["Continue"].firstMatch.tap()
        waitFor("Alexandria's setup")
        waitFor("First Addon")
        waitFor("You can disconnect anytime.")
        shot("share-preview")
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
}
