import XCTest

/** Who is watching, Profile states (kids, guest, long name, update badge, switcher) and signing in */
extension ScreenTests {
    func testWhoIsWatching() throws {
        for size in sizes {
            try open("viewers", text: size)
            waitFor("Alexandria")
            shot("who")
        }
    }

    func testSignedOut() throws {
        for size in sizes {
            try open("signed-out", text: size)
            waitFor("Continue Without an Account")
            shot("welcome")
        }
    }

    /** What one viewer had open isn't there for the next */
    func testAnotherViewerStartsOver() throws {
        try open("another-viewer", title: "series/tt99999911")
        waitFor("Resume S2, E3")
        tab("Profile")
        waitFor("Switch profile")
        app.buttons["Switch profile"].firstMatch.tap()
        waitFor("Alexandria")
        element("Alexandria").tap()
        waitFor("Stremio account")
        tab("Home")
        waitFor("Continue Watching")
        XCTAssertFalse(element("Resume S2, E3").exists)
        shot("home-another-viewer")
    }

    /** Kids profile hides Downloads, Sign out and Support Vera, and gates Settings & Addons behind the Parental PIN */
    func testProfileKids() throws {
        for size in sizes {
            try open("kids-pin", text: size)
            waitFor("Continue Watching")
            tab("Profile")
            waitFor("Robin")
            waitFor("KIDS")
            waitFor("Report a problem")
            XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Films and episodes saved")).firstMatch.exists)
            XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Sign out")).firstMatch.exists)
            XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Support Vera")).firstMatch.exists)
            shot("profile-kids")

            if size == .normal {
                let settingsRow = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Look, Home, streams")).firstMatch
                for _ in 0..<4 where !(settingsRow.exists && settingsRow.isHittable) { app.swipeUp() }
                XCTAssertTrue(settingsRow.waitForExistence(timeout: 10))
                settingsRow.tap()
                waitFor("Parental PIN")
                shot("settings-pin-gate")
                let cancel = app.buttons["Cancel"].firstMatch
                for _ in 0..<4 where !(cancel.exists && cancel.isHittable) { app.swipeUp() }
                cancel.tap()
                waitFor("Robin")
            }
        }
    }

    /** Long viewer name, inline switcher expansion, Check for updates badge & tap, and guest profile */
    func testProfileUpdateLongAndGuest() throws {
        for size in sizes {
            try open("profile-long", text: size)
            waitFor("Vera 2.39.0 is ready")
            app.buttons["Not now"].firstMatch.tap()
            waitFor("Continue Watching")
            tab("Profile")
            waitFor("Alexandria Bartholomew-Kensington")
            waitFor("Vera 2.39.0 is ready")
            shot("profile-long")

            if size == .normal {
                let avatar = app.buttons["Alexandria Bartholomew-Kensington the Third. Switch profile"].firstMatch
                XCTAssertTrue(avatar.waitForExistence(timeout: 10))
                avatar.tap()
                waitFor("Manage")
                shot("profile-switcher")

                // Collapse switcher and scroll Help cleanly above the tab bar so the UPDATE badge and status line show
                avatar.tap()
                app.swipeUp()
                let updateRow = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Check for updates")).firstMatch
                for _ in 0..<4 where !(updateRow.exists && updateRow.isHittable) { app.swipeUp() }
                XCTAssertTrue(updateRow.waitForExistence(timeout: 10))
                shot("profile-update")
                updateRow.tap()
                waitFor("Open the release page")
                app.buttons["Not now"].firstMatch.tap()
            }
        }

        try open("profile-guest", text: .normal)
        waitFor("Continue Without an Account")
        app.buttons["Continue Without an Account"].firstMatch.tap()
        waitFor("Nothing to show yet")
        tab("Profile")
        waitFor("Sign in")
        app.swipeUp()
        shot("profile-guest")
    }
}
