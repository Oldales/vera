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
            shot("player-retry-cancelled")
        }
    }
}
