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
            if size == .normal {
                app.swipeUp()
                shot("profile-2")
                app.swipeDown()
            }

            tapRow("Look, Home, streams")
            waitFor("Look & sound")
            shot("settings")
            if size == .normal {
                app.swipeUp()
                shot("settings-2")
                app.swipeDown()

                // Look & sound + Accent colour sheet
                tapRow("Look & sound")
                waitFor("Accent colour")
                shot("settings-look-sound")
                tapRow("Accent colour")
                waitFor("Cinema Amber")
                shot("settings-sheet-accent")
                app.buttons["Done"].firstMatch.tap()
                waitFor("Sound volume")
                goBack()
                waitFor("Look & sound")

                // Home
                tapRow("Rows, billboard")
                waitFor("Customise Home")
                waitFor("Billboard on Home")
                shot("settings-home")
                goBack()
                waitFor("Look & sound")

                // Streams
                tapRow("Just press Play, quality")
                waitFor("Just press Play")
                waitFor("Maximum quality")
                shot("settings-streams")
                goBack()

                // Player
                tapRow("Where videos play")
                waitFor("Play videos in")
                shot("settings-player")
                goBack()

                // Episodes
                tapRow("Up next, skipping")
                waitFor("Up next countdown")
                shot("settings-episodes")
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
            waitFor("Audio language")
            goBack()

            if size == .normal {
                // Profile
                tapRow("Who's watching, adult titles")
                waitFor("Who's watching?")
                waitFor("Include adult (18+)")
                shot("settings-profile")
                goBack()
            }

            // AI & API keys + toggle info sheet
            tapRow("Your keys, key sync")
            waitFor("TMDB key")
            waitFor("Not added")
            shot("settings-ai-api-keys")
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
            goBack()

            if size == .normal {
                // Watch party
                tapRow("Watch in sync with friends")
                waitFor("Follow the host")
                shot("settings-watch-party")
                goBack()

                // Privacy & sync
                tapRow("Cloud sync, sync server")
                waitFor("Cloud sync")
                waitFor("Sync server")
                shot("settings-privacy-sync")
                goBack()
            }

            // Settings search (matching + empty state)
            let searchField = app.textFields["Search settings"].firstMatch
            for _ in 0..<14 where !(searchField.exists && searchField.isHittable) { app.swipeDown() }
            XCTAssertTrue(searchField.waitForExistence(timeout: 10))
            searchField.tap()
            searchField.typeText("billboard")
            waitFor("Billboard on Home")
            shot("settings-search")

            if size == .normal {
                let clear = app.buttons["Clear search"].firstMatch
                if clear.exists {
                    clear.tap()
                } else {
                    searchField.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: 9))
                }
                searchField.typeText("zzzzz")
                waitFor("No settings match")
                shot("settings-search-empty")
            }
        }
    }

    /** No answer from the page shows Settings didn't load with Try again */
    func testSettingsNoAnswer() throws {
        for size in sizes {
            try open("settings-offline", text: size)
            waitFor("Continue Watching")
            tab("Profile")
            waitFor("Stremio account")
            tapRow("Look, Home, streams")
            waitFor("Settings didn't load")
            XCTAssertTrue(app.buttons["Try again"].exists)
            shot("settings-error")
        }
    }
}
