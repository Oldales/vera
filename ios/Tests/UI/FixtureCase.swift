import XCTest

/** Opens the app on a made-up account (ios/Tests/Fixtures, Engine/Fixture.swift) and keeps pictures of it */
class FixtureCase: XCTestCase {
    enum TextSize: String, CaseIterable {
        case normal = "UICTContentSizeCategoryL"
        case largest = "UICTContentSizeCategoryAccessibilityXXXL"
        var tag: String { self == .normal ? "" : "-largest" }
    }

    /** The largest text too, when lab.sh was asked for everything */
    var sizes: [TextSize] { ProcessInfo.processInfo.environment["VERA_FULL"]?.isEmpty == false ? TextSize.allCases : [.normal] }

    /** Without the app's animations: each one is waited for, after every tap. Only a clip of the motion needs them */
    var still: Bool { true }

    private(set) var app = XCUIApplication()
    private var text = TextSize.normal

    override func setUp() {
        continueAfterFailure = false
        if XCUIDevice.shared.orientation != .portrait { XCUIDevice.shared.orientation = .portrait }
    }

    /** [title]: "series/tt99999911", to open on that title's page. [gallery]: a page of UI/Base/Gallery.swift instead of the app.
        [still]: false for a test that swipes back, since with iOS's animations off the page doesn't follow the finger at all */
    func open(_ fixture: String, title: String? = nil, gallery: String? = nil, text: TextSize = .normal, still: Bool? = nil, posterTitles: Bool = false) throws {
        let file = try XCTUnwrap(Bundle(for: FixtureCase.self).url(forResource: fixture, withExtension: "json", subdirectory: "Fixtures"), "no fixture \(fixture)")
        self.text = text
        app.terminate()
        app = XCUIApplication()
        app.launchArguments = ["-VeraFixture", file.path, "-UIPreferredContentSizeCategoryName", text.rawValue]
        if still ?? self.still { app.launchArguments += ["-VeraFixtureStill", "YES"] }
        if let title { app.launchArguments += ["-VeraFixtureTitle", title] }
        if let gallery { app.launchArguments += ["-VeraGallery", gallery] }
        if posterTitles { app.launchArguments += ["-posterLabels", "YES"] }
        app.launch()
    }

    /** Anything on screen that says [text] */
    func element(_ text: String) -> XCUIElement {
        app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
    }

    func waitFor(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
        // (not waitForExistence: that looks for the first time after a second, also when it's there already)
        let end = Date(timeIntervalSinceNow: 30)
        // (less and less often: looking takes the app's time too, and GitHub's Macs have little)
        var pause = 0.2
        while !element(text).exists {
            guard Date() < end else {
                shot("missing")
                XCTFail("\"\(text)\" never showed", file: file, line: line)
                return
            }
            Thread.sleep(forTimeInterval: pause)
            pause = min(pause * 1.5, 1)
        }
    }

    /** Fails if [element] isn't reachable without scrolling within [timeout] seconds */
    func assertHittable(_ element: XCUIElement, _ message: String, timeout: TimeInterval = 3, file: StaticString = #filePath, line: UInt = #line) {
        let end = Date(timeIntervalSinceNow: timeout)
        while !element.isHittable, Date() < end { Thread.sleep(forTimeInterval: 0.2) }
        XCTAssertTrue(element.isHittable, message, file: file, line: line)
    }

    /** Scrolls until [element] can be tapped clear of the bars, up again too when it's above. A list's rows are only there near the
        screen: one that isn't there yet is looked for further down. Near the screen it's dragged exactly as far as it takes: a
        swipe goes on by itself, on a small iPhone past the place and back past it again */
    func scroll(to element: XCUIElement, inset: CGFloat = 100, tries: Int = 20) {
        var before: CGFloat?
        for _ in 0..<tries {
            guard element.exists, element.frame.height > 1 else {
                app.swipeUp(velocity: .slow)
                continue
            }
            let height = app.frame.height
            let middle = element.frame.midY
            let clear = middle >= inset && middle <= height - inset
            if element.isHittable {
                // (at the end of a page it may not get any further)
                if clear { return }
                if let before, abs(before - middle) < 2 { return }
            }
            before = middle
            let way = clear ? -height * 0.2 : height / 2 - middle
            if way < -height {
                app.swipeUp()
            } else if way > height {
                app.swipeDown()
            } else {
                drag(by: max(-height * 0.4, min(height * 0.4, way)))
            }
        }
    }

    /** Moves the page by [way] points, down when it's more than 0, and holds it there: it doesn't go on by itself */
    private func drag(by way: CGFloat) {
        let middle = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5))
        middle.withOffset(CGVector(dx: 0, dy: -way / 2))
            .press(forDuration: 0.05, thenDragTo: middle.withOffset(CGVector(dx: 0, dy: way / 2)), withVelocity: .slow, thenHoldForDuration: 0.1)
    }

    /** Slides the line [element] is in sideways until all of it is on the screen: at the largest text the last tab isn't, and a tap
        there lands nowhere */
    func slide(to element: XCUIElement) {
        XCTAssertTrue(element.waitForExistence(timeout: 10), "\(element) isn't there")
        for _ in 0..<6 where element.frame.maxX > app.frame.width {
            let line = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: app.frame.width * 0.8, dy: element.frame.midY))
            line.press(forDuration: 0.05, thenDragTo: line.withOffset(CGVector(dx: -app.frame.width * 0.6, dy: 0)))
        }
    }

    /** Along the bottom on an iPhone, along the top on an iPad */
    func tab(_ name: String) {
        let bar = app.tabBars.buttons[name].firstMatch
        // (scrolled down, an iPhone's bar is one round button, the tab that's open: a tap brings the others back)
        let small = app.tabBars.buttons.matching(NSPredicate(format: "value == %@", "Collapsed")).firstMatch
        if !bar.exists, small.exists {
            small.tap()
            _ = bar.waitForExistence(timeout: 5)
        }
        (bar.exists ? bar : app.buttons[name].firstMatch).tap()
    }

    /** The screen, once two pictures in a row are the same. A screen that never stops moving is taken as it is after 5 s */
    private func settled() -> (XCUIScreenshot, Data) {
        let end = Date(timeIntervalSinceNow: 5)
        var before: Data?
        while true {
            Thread.sleep(forTimeInterval: 0.6)
            let picture = XCUIScreen.main.screenshot()
            let png = picture.pngRepresentation
            if png == before || Date() > end { return (picture, png) }
            before = png
        }
    }

    /** A picture of the whole screen: in lab.sh's folder and in the test's result */
    func shot(_ name: String) {
        let (picture, png) = settled()
        let attached = XCTAttachment(screenshot: picture)
        attached.name = name + text.tag
        attached.lifetime = .keepAlways
        add(attached)
        guard let folder = ProcessInfo.processInfo.environment["VERA_SHOTS"] else { return }
        let file = URL(fileURLWithPath: folder).appendingPathComponent("\(name)\(text.tag).png")
        XCTAssertNoThrow(try png.write(to: file))
    }
}
