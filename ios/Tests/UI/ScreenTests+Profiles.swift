import XCTest

/** Who is watching, Profile states (kids, guest, long name, update badge, switcher) and signing in */
extension ScreenTests {
    /** Swipes up until [element] can be tapped: at the largest text most things are further down */
    @discardableResult
    private func reach(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) -> XCUIElement {
        var ready = element.waitForExistence(timeout: 3) && element.isHittable
        for _ in 0..<12 where !ready {
            app.swipeUp()
            ready = element.exists && element.isHittable
        }
        XCTAssertTrue(ready, "\(element) can't be reached", file: file, line: line)
        return element
    }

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
        waitFor("Resume S2 E3")
        tab("Profile")
        waitFor("Edit profile")
        let avatar = app.buttons["Sam. Switch profile"].firstMatch
        XCTAssertTrue(avatar.waitForExistence(timeout: 10))
        avatar.tap()
        waitFor("Alexandria")
        element("Alexandria").tap()
        waitFor("Edit profile")
        tab("Home")
        waitFor("Continue Watching")
        XCTAssertFalse(element("Resume S2 E3").exists)
        shot("home-another-viewer")
    }

    /** Edit profile (name, Kids age chips, PIN, autoplay, delete) and Picture & Colour chooser */
    func testEditProfileAndPictureChooser() throws {
        for size in sizes {
            try open("profiles-manage", text: size)
            waitFor("Continue Watching")
            tab("Profile")
            waitFor("Edit profile")
            reach(app.buttons["Edit profile"].firstMatch).tap()
            waitFor("Autoplay next episode")
            shot("profile-edit")

            reach(app.buttons["Change picture"].firstMatch).tap()
            waitFor("Choose a picture")
            waitFor("Search a show or anime")
            waitFor("Use your own photo")
            if size == .normal {
                waitFor("North Station")
                waitFor("Captain Mireille")
            }
            shot("profile-picture")

            let colour = app.buttons["Colour"].firstMatch
            slide(to: colour)
            colour.tap()
            waitFor("Use this picture")
            shot("profile-picture-colour")
            app.buttons["Done"].firstMatch.tap()

            // (the rest of the editor: at the largest text the first picture has the top of it alone)
            if size == .largest {
                reach(app.buttons["Delete profile"].firstMatch)
                shot("profile-edit-2")
            }
        }
    }

    /** Locked viewer at start (`mustChoose`): Edit is hidden, Sign Out shows, and picking a locked profile prompts for PIN */
    func testWhoIsWatchingLockedAndPin() throws {
        for size in sizes {
            try open("who-locked", text: size)
            waitFor("Alexandria")
            XCTAssertFalse(app.buttons["Edit profiles"].firstMatch.exists)
            reach(element("Alexandria")).tap()
            waitFor("Parental PIN")
            shot("who-pin")
            app.buttons["Cancel"].firstMatch.tap()
            reach(element("KIDS 12"))
            shot("who-locked")
            waitFor("Choose a profile to continue.")
            XCTAssertTrue(app.buttons["Sign Out"].firstMatch.exists)
        }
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

            reach(app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Look, Home, streams")).firstMatch).tap()
            waitFor("Parental PIN")
            shot("settings-pin-gate")

            // (4 to 8 digits: three aren't sent)
            let unlock = app.buttons["Unlock"].firstMatch
            let field = app.secureTextFields.firstMatch
            field.tap()
            field.typeText("123")
            XCTAssertFalse(unlock.isEnabled)
            field.typeText("4")
            XCTAssertTrue(unlock.isEnabled)

            // (in the largest text it's under the number pad, which takes a swipe that starts on it)
            let cancel = app.buttons["Cancel"].firstMatch
            for _ in 0..<6 where !(cancel.exists && cancel.isHittable) {
                app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.1)))
            }
            reach(cancel).tap()
            waitFor("Robin")
        }
    }

    /** Long viewer name, inline switcher expansion, Check for updates badge & tap, and guest profile */
    func testProfileUpdateLongAndGuest() throws {
        try open("profile-long", text: .normal)
        waitFor("Vera 2.39.0 is ready")
        app.buttons["Not now"].firstMatch.tap()
        waitFor("Continue Watching")
        tab("Profile")
        waitFor("Alexandria Bartholomew-Kensington")
        waitFor("Vera 2.39.0 is ready")
        shot("profile-long")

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

        try open("profile-guest", text: .normal)
        waitFor("Continue Without an Account")
        app.buttons["Continue Without an Account"].firstMatch.tap()
        waitFor("Your addons")
        app.buttons["Skip"].firstMatch.tap()
        waitFor("Nothing to show yet")
        tab("Profile")
        waitFor("Sign in")
        app.swipeUp()
        shot("profile-guest")
    }
}
