import XCTest

/** The small screens' sheets coming, changing height and going, and Report a problem's steps */
extension MotionTests {
    func testUpdateSheet() throws {
        try open("update")
        waitFor("Vera 2.39.0 is ready")
        Thread.sleep(forTimeInterval: 1)
        app.buttons["Not now"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 1)
    }

    func testPartySheet() throws {
        try open("party-lobby")
        waitFor("Continue Watching")
        Thread.sleep(forTimeInterval: 1)
        app.buttons["Watch party"].firstMatch.tap()
        waitFor("Rejoin last party")
        Thread.sleep(forTimeInterval: 1)
        // (a line more: the sheet grows with it)
        app.buttons["Start a party"].firstMatch.tap()
        waitFor("The party didn't start")
        Thread.sleep(forTimeInterval: 1)
        app.textFields["Party code"].firstMatch.tap()
        Thread.sleep(forTimeInterval: 1.5)
    }

    func testReportSteps() throws {
        try open("report")
        waitFor("Continue Watching")
        tab("Profile")
        waitFor("Stremio account")
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Report a problem")).firstMatch
        for _ in 0..<6 where !(row.exists && row.isHittable) { app.swipeUp() }
        row.tap()
        waitFor("Don't include passwords")
        app.buttons["Preview"].firstMatch.tap()
        waitFor("Also sent")
        Thread.sleep(forTimeInterval: 0.7)
        app.buttons["Send report"].firstMatch.tap()
        // (not the code: it's in the preview too)
        waitFor("Report sent")
        Thread.sleep(forTimeInterval: 1.5)
    }
}
