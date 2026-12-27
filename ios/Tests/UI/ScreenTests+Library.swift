import XCTest

/** Library: tabs, filter/sort/group sheet, categories, search, hold menu, multi-select, and edge states */
extension ScreenTests {
    private func openLibrary(_ fixture: String, text: TextSize = .normal) throws {
        try open(fixture, text: text)
        waitFor("Library")
        tab("Library")
    }

    /** Wall, Filter / Sort / Group sheet, Categories grouping, and Edit categories */
    func testLibraryWallAndSheets() throws {
        for size in sizes {
            try openLibrary("library-full", text: size)
            waitFor("10 titles")
            shot("library-wall")

            if size == .normal {
                app.buttons["Films"].firstMatch.tap()
                waitFor("5 titles")
                app.buttons["All"].firstMatch.tap()
                waitFor("10 titles")
            }

            let filterButton = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Filter, sort and group")).firstMatch
            XCTAssertTrue(filterButton.waitForExistence(timeout: 10))
            filterButton.tap()
            waitFor("Not started")
            shot("library-filter")

            if size == .normal {
                app.buttons["Watched"].firstMatch.tap()
                waitFor("Filter · 1")
                app.buttons["Sort"].firstMatch.tap()
                waitFor("Last watched")
                app.buttons["Name"].firstMatch.tap()
                shot("library-sort")

                app.buttons["Group"].firstMatch.tap()
                waitFor("Edit categories")
                shot("library-group")

                app.buttons["Categories"].firstMatch.tap()
                app.buttons["Done"].firstMatch.tap()
                waitFor("Rainy days")
                waitFor("Only: Watched")
                shot("library-grouped")

                filterButton.tap()
                waitFor("Edit categories")
                app.buttons["Edit categories"].firstMatch.tap()
                waitFor("Drag to reorder")
                shot("library-categories")
                app.buttons["Done"].firstMatch.tap()
            } else {
                app.buttons["Done"].firstMatch.tap()
            }
        }
    }

    /** In-library search, no-match state, hold menu, multi-select, and Add-to sheet with Undo */
    func testLibrarySearchHoldAndSelect() throws {
        for size in sizes {
            try openLibrary("library-full", text: size)
            waitFor("10 titles")

            // Hold menu -> Add to category -> Multi-select -> Add N titles to -> Undo toast
            let orbit = element("The Long Orbit")
            for _ in 0..<3 where !orbit.isHittable { app.swipeUp() }
            orbit.press(forDuration: 1.0)
            waitFor("Add to category")
            shot("library-hold")

            app.buttons["Add to category"].firstMatch.tap()
            waitFor("1 title selected")
            element("Paper Tigers").tap()
            waitFor("2 titles selected")
            shot("library-select")

            let confirm = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "to a category")).firstMatch
            XCTAssertTrue(confirm.waitForExistence(timeout: 10))
            confirm.tap()
            waitFor("Add 2 titles to")
            shot("library-add-to")

            if size == .normal {
                app.buttons["Rainy days"].firstMatch.tap()
                app.buttons["Done"].firstMatch.tap()
                waitFor("Undo")
                shot("library-added-toast")

                // Tap Undo to verify rollback toast action executes cleanly
                let undoBtn = app.buttons["Undo"].firstMatch
                XCTAssertTrue(undoBtn.waitForExistence(timeout: 5))
                undoBtn.tap()

                // In-library search
                app.buttons["Search your library"].firstMatch.tap()
                let field = app.textFields["Search your library"].firstMatch
                XCTAssertTrue(field.waitForExistence(timeout: 10))
                field.tap()
                field.typeText("pa\n")
                waitFor("In your library · 1")
                waitFor("Paper Tigers")
                shot("library-search")

                let clear = app.buttons["Clear search"].firstMatch
                XCTAssertTrue(clear.waitForExistence(timeout: 5))
                clear.tap()
                field.tap()
                field.typeText("zzz\n")
                waitFor("No matches in your library")
                shot("library-search-none")
            } else {
                app.buttons["Cancel"].firstMatch.tap()
            }
        }
    }

    /** Empty, loading, failed, offline, Kids safety, and long names / no picture */
    func testLibraryStates() throws {
        for size in sizes {
            try openLibrary("library-empty", text: size)
            waitFor("Make it yours.")
            XCTAssertTrue(lumiMarks(matching: "depth=1,visible=1").firstMatch.waitForExistence(timeout: 5), "LumiMark missing on empty Library")
            shot("library-empty-new")

            try openLibrary("library-failed", text: size)
            waitFor("Couldn't reach your addons")
            waitFor("Downloads")
            shot("library-failed")

            try openLibrary("library-kids", text: size)
            waitFor("2 titles")
            XCTAssertFalse(app.buttons["Downloads"].exists)
            XCTAssertFalse(element("Red Line").exists)
            XCTAssertFalse(element("The Long Orbit").exists)
            shot("library-kids")

            if size == .normal {
                try openLibrary("library-loading", text: size)
                waitFor("Loading…")
                shot("library-loading")

                try openLibrary("library-offline", text: size)
                waitFor("You're offline")
                waitFor("Downloads")
                shot("library-offline")

                try openLibrary("library-long", text: size)
                waitFor("2 titles")
                let filterButton = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "Filter, sort and group")).firstMatch
                filterButton.tap()
                waitFor("Not started")
                let showTitles = app.switches["Show titles"].firstMatch
                for _ in 0..<3 where !(showTitles.exists && showTitles.isHittable) { app.swipeUp() }
                showTitles.tap()
                app.buttons["Done"].firstMatch.tap()
                waitFor("Midnight at the Museum of Clocks")
                shot("library-long")
            }
        }
    }
}
