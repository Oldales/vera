import UIKit
import XCTest

/**
 * Every screen. Each step says what has to be on it, so an empty screen fails, and keeps a picture: what it looks like is
 * for people to check. Starting the app is the slow part, so screens that can be reached from one another share a start.
 *
 * Here: the tabs, the base and starting. Each part of the app has its own tests in ScreenTests+….swift.
 */
final class ScreenTests: FixtureCase {
    /** Home, then everything one tap away from it */
    func testAroundTheApp() throws {
        for size in sizes {
            try open("home", text: size)
            waitFor("Continue Watching")
            tab("Profile")
            waitFor("Stremio account")
            shot("profile")
            tab("Library")
            waitFor("Films")
            waitFor("Series")
            waitFor("10 titles")
            shot("library")
            // (not at the start: the first start on a new simulator is slow to load the pictures)
            tab("Home")
            waitFor("Continue Watching")
            shot("home")
            tab("Search")
            let field = app.searchFields.firstMatch
            XCTAssertTrue(field.waitForExistence(timeout: 10))
            shot("search")
            field.tap()
            field.typeText("orbit\n")
            waitFor("Popular Movies")
            shot("search-found")
        }
    }

    /** The base by itself: every shared part (UI/Base/Gallery.swift), and what opens over a screen */
    func testGallery() throws {
        for size in sizes {
            for (page, words) in [("type", "Hero"), ("controls", "Finding streams"), ("cards", "Posters")] {
                try open("home", gallery: page, text: size)
                waitFor(words)
                shot("gallery-\(page)")
                app.swipeUp()
                shot("gallery-\(page)-end")
            }
            try open("home", gallery: "overlays", text: size)
            waitFor("Make it yours")
            app.buttons["Show a message with Undo"].firstMatch.tap()
            waitFor("Removed from your Library")
            shot("gallery-toast")
            // (before it leaves by itself)
            try open("home", gallery: "overlays", text: size)
            waitFor("Make it yours")
            app.buttons["Show a message with Undo"].firstMatch.tap()
            app.buttons["Undo"].firstMatch.tap()
            waitFor("Back in your Library")
            app.buttons["Open the sheet"].firstMatch.tap()
            waitFor("Mark as watched")
            if UIDevice.current.userInterfaceIdiom == .pad, size == .normal {
                assertHittable(app.buttons["Say something here"].firstMatch, "gallery-sheet collapsed on iPad")
            }
            shot("gallery-sheet")
            // (over the sheet, not behind it)
            // (in the largest text the last message lies over the button, and the button is further down)
            XCTAssertTrue(element("Back in your Library").waitForNonExistence(timeout: 20))
            scroll(to: app.buttons["Say something here"].firstMatch)
            app.buttons["Say something here"].firstMatch.tap()
            waitFor("Removed from Continue Watching")
            shot("gallery-sheet-toast")
        }
    }

    /** Holding a poster: what it is, then what can be done with it */
    func testHoldMenu() throws {
        for size in sizes {
            try open("home", gallery: "cards", text: size)
            waitFor("The Long Orbit")
            element("The Long Orbit").press(forDuration: 1)
            waitFor("Details")
            shot("gallery-hold")
        }
    }

    func testNothingYet() throws {
        for size in sizes {
            try open("empty", text: size)
            waitFor("Nothing to show yet")
            shot("home-empty")
            tab("Library")
            waitFor("Make it yours.")
            shot("library-empty")
        }
    }

    func testStarting() throws {
        for size in sizes {
            try open("starting", text: size)
            waitFor("Starting")
            shot("starting")
        }
    }
}
