import XCTest

/** Little Lumi on empty screens, sheets (OneLumi hiding the one behind), and custom looks */
extension ScreenTests {
    func testLumiCustomLookAndOneLumi() throws {
        for size in sizes {
            try open("lumi-custom", text: size)
            waitFor("Nothing to show yet")
            shot("lumi-custom-home")
            // Open Watch party sheet over Empty Home: OneLumi keeps only the sheet's Lumi visible.
            app.buttons["Watch party"].firstMatch.tap()
            waitFor("Rejoin last party")
            shot("lumi-custom-party")
            app.buttons["Done"].firstMatch.tap()
            waitFor("Nothing to show yet")
            tab("Library")
            waitFor("Your Library Is Empty")
            shot("lumi-custom-library")
        }
    }
}
