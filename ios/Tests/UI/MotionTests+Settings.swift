import XCTest

/** Profile inline switcher expansion, Settings navigation, and Accent colour sheet motion */
extension MotionTests {
    func testProfileAndSettingsMotion() throws {
        try open("settings")
        waitFor("Continue Watching")
        tab("Profile")
        waitFor("Stremio account")
        Thread.sleep(forTimeInterval: 0.5)

        // Expand and collapse the inline profile switcher
        let avatar = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Sam. Switch profile")).firstMatch
        if avatar.waitForExistence(timeout: 5) {
            avatar.tap()
            waitFor("Manage")
            Thread.sleep(forTimeInterval: 0.7)
            avatar.tap()
            Thread.sleep(forTimeInterval: 0.5)
        }

        // Open Settings -> Look & sound -> Accent colour sheet -> close
        let settingsRow = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Look, Home, streams")).firstMatch
        for _ in 0..<4 where !(settingsRow.exists && settingsRow.isHittable) { app.swipeUp() }
        settingsRow.tap()
        waitFor("Look & sound")
        Thread.sleep(forTimeInterval: 0.5)

        app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Look & sound")).firstMatch.tap()
        waitFor("Accent colour")
        Thread.sleep(forTimeInterval: 0.5)

        app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Accent colour")).firstMatch.tap()
        waitFor("Cinema Amber")
        Thread.sleep(forTimeInterval: 0.7)
        app.buttons["Done"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 0.5)
    }
}
