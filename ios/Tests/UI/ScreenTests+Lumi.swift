import XCTest

/** Little Lumi on empty screens, sheets (OneLumi hiding the one behind), and custom looks */
extension ScreenTests {
    func lumiMarks(matching filter: String) -> XCUIElementQuery {
        app.otherElements.matching(NSPredicate(format: "identifier == 'lumi-mark' AND value CONTAINS %@", filter))
    }

    func testLumiCustomLookAndOneLumi() throws {
        for size in sizes {
            try open("lumi-custom", text: size)
            waitFor("Nothing to show yet")
            XCTAssertTrue(lumiMarks(matching: "depth=1,visible=1").firstMatch.waitForExistence(timeout: 5))
            shot("lumi-custom-home")

            // Open Watch party sheet over Empty Home: OneLumi keeps only the sheet's Lumi visible.
            app.buttons["Watch party"].firstMatch.tap()
            waitFor("Rejoin last party")
            XCTAssertTrue(lumiMarks(matching: "depth=3,visible=1").firstMatch.waitForExistence(timeout: 5))
            XCTAssertTrue(lumiMarks(matching: "depth=1,visible=1").firstMatch.waitForNonExistence(timeout: 5))
            shot("lumi-custom-party")

            // At largest text on iPhone, PartyLobby scrolls: scrolling Party's mark above the sheet viewport
            // must remove it from the lineup so a clipped mark never blocks another Lumi.
            if size == .largest && app.frame.width < 500 {
                app.swipeUp()
                app.swipeUp()
                XCTAssertTrue(lumiMarks(matching: "depth=3,visible=1").firstMatch.waitForNonExistence(timeout: 5))
            }

            app.buttons["Done"].firstMatch.tap()
            waitFor("Nothing to show yet")
            XCTAssertTrue(lumiMarks(matching: "depth=1,visible=1").firstMatch.waitForExistence(timeout: 5))

            tab("Library")
            waitFor("Make it yours.")
            XCTAssertTrue(lumiMarks(matching: "depth=1,visible=1").firstMatch.waitForExistence(timeout: 5))
            shot("lumi-custom-library")
        }
    }

    /** The screen this moment. `shot` waits for it to stand still, and by then Lumi's face is back to calm (4.2 s) */
    private func snap(_ name: String) throws {
        let picture = XCUIScreen.main.screenshot()
        let attached = XCTAttachment(screenshot: picture)
        attached.name = name
        attached.lifetime = .keepAlways
        add(attached)
        guard let folder = ProcessInfo.processInfo.environment["VERA_SHOTS"] else { return }
        try picture.pngRepresentation.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
    }

    private func waitStatus(_ identifier: String, contains needle: String, timeout: TimeInterval = 15, file: StaticString = #filePath, line: UInt = #line) -> String {
        let el = app.descendants(matching: .any)[identifier].firstMatch
        XCTAssertTrue(el.waitForExistence(timeout: timeout), "\(identifier) missing", file: file, line: line)
        let pred = NSPredicate(format: "value CONTAINS %@", needle)
        let exp = XCTNSPredicateExpectation(predicate: pred, object: el)
        XCTAssertEqual(XCTWaiter.wait(for: [exp], timeout: timeout), .completed, "\(identifier) never contained \"\(needle)\": \(el.value ?? "")", file: file, line: line)
        return el.value as? String ?? ""
    }

    private func intField(_ name: String, in status: String) -> Int {
        status.split(separator: ",")
            .first { $0.hasPrefix("\(name)=") }
            .flatMap { Int($0.dropFirst(name.count + 1)) } ?? 0
    }

    private func coordCenter(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) -> XCUICoordinate {
        let frame = element.frame
        XCTAssertGreaterThan(frame.width, 0, "target has zero width", file: file, line: line)
        XCTAssertGreaterThan(frame.height, 0, "target has zero height", file: file, line: line)
        return app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: frame.midX, dy: frame.midY))
    }

    /** Launch overlay over Home (picture + tap block), fast Home reveal, and fast Who's watching reveal (viewer gate kept). */
    func testLaunchOverHomeAndWho() throws {
        // 1. Frozen mid-hop launch overlay over Home: proves the overlay paints over Home and blocks taps underneath.
        try open("lumi-launch-over-home")
        let overlay = app.descendants(matching: .any)["LaunchIntroOverlay"].firstMatch
        XCTAssertTrue(overlay.waitForExistence(timeout: 10), "LaunchIntroOverlay missing over Home")
        try snap("lumi-launch-over-home")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        XCTAssertTrue(overlay.exists, "LaunchIntroOverlay disappeared on tap")
        XCTAssertFalse(element("Continue Watching").exists, "VoiceOver reached Home through LaunchIntroOverlay:\n\(app.debugDescription)")

        // 2. Fast Home startup: launch finishes its flight (not cut short), then reveals interactive Home.
        try open("lumi-launch-home")
        let homeStatus = waitStatus("LaunchIntroStatus", contains: "done=1,covered=1", timeout: 10)
        XCTAssertGreaterThan(intField("draws", in: homeStatus), 20, "Fast Home cut launch short: \(homeStatus)")
        waitFor("Continue Watching")
        assertHittable(element("Continue Watching"), "Home not interactive after launch reveal")

        // 3. Fast Who's watching startup: launch finishes its flight, reveals picker, and never leaks Home.
        try open("lumi-launch-who")
        let whoStatus = waitStatus("LaunchIntroStatus", contains: "done=1,covered=1", timeout: 10)
        XCTAssertGreaterThan(intField("draws", in: whoStatus), 20, "Fast Who's watching cut launch short: \(whoStatus)")
        waitFor("Who's watching?")
        // WhoIsWatchingView's own footer mentions "Continue Watching", so check Home's tab bar and title instead.
        XCTAssertFalse(app.tabBars.firstMatch.exists, "Viewer gate leaked tab bar before Who's watching")
        XCTAssertFalse(element("Harbour Lights").exists, "Viewer gate leaked Home before Who's watching")
    }

    /** Plays a film whose stream is still starting, and waits for the curtain over it */
    private func startStream(_ fixture: String, style: String, text: TextSize = .normal, upright: Bool = false) throws {
        XCUIDevice.shared.orientation = .portrait
        try open(fixture, title: "movie/tt99999902", text: text)
        waitFor("The Long Orbit")
        let best = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", "Play the Best Stream")).firstMatch
        app.buttons["Play"].firstMatch.tap()
        // (the page may still have been filling in: with the largest text Play then moves away from under the tap)
        if !best.waitForExistence(timeout: 5) { app.buttons["Play"].firstMatch.tap() }
        waitFor("Play the Best Stream")
        best.tap()
        if !upright { XCUIDevice.shared.orientation = .landscapeLeft }
        _ = waitStatus("PlayerCurtainStatus", contains: "style=\(style),")
    }

    private func assertButton(_ label: String, _ why: String, file: StaticString = #filePath, line: UInt = #line) {
        let button = app.buttons[label].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 10), "\(why): no \"\(label)\"", file: file, line: line)
        XCTAssertTrue(button.isHittable, "\(why): \"\(label)\" can't be tapped", file: file, line: line)
    }

    /** What the player shows until the first picture: every loading screen, sideways and upright, with the way out over it */
    func testPlayerCurtain() throws {
        let screens = [
            ("lumi-player-cinema", "cinema", false), ("lumi-player-cinema-upright", "cinema", true),
            ("lumi-player-lumi", "lumi", false), ("lumi-player-spiral", "lumi_spiral", false),
            ("lumi-player-flare", "lumi_flare", false), ("lumi-player-flare-upright", "lumi_flare", true),
        ]
        for size in sizes {
            for (fixture, style, upright) in screens {
                try startStream(fixture, style: style, text: size, upright: upright)
                assertButton("Cancel playback", fixture)
                XCTAssertFalse(app.buttons["Settings"].firstMatch.exists, "\(fixture): the player's controls are over the curtain")
                if style == "cinema" {
                    shot(fixture)
                } else {
                    _ = waitStatus("PlayerCurtainStatus", contains: "up=1,running=1")
                    // (the star has landed, or is on its way round)
                    Thread.sleep(forTimeInterval: 3)
                    try snap(fixture + (size == .normal ? "" : "-largest"))
                }
            }
        }

        // The app goes away and comes back: Lumi goes on.
        XCUIDevice.shared.press(.home)
        Thread.sleep(forTimeInterval: 1)
        app.activate()
        _ = waitStatus("PlayerCurtainStatus", contains: "up=1,running=1")

        // Cancel closes the player, and its curtain with it.
        app.buttons["Cancel playback"].firstMatch.tap()
        XCUIDevice.shared.orientation = .portrait
        XCTAssertTrue(app.descendants(matching: .any)["PlayerCurtainStatus"].firstMatch.waitForNonExistence(timeout: 10), "the curtain outlived the player")
        waitFor("The Long Orbit")
    }

    /** With Reduce Motion Lumi stands still, and what can be over a video is over the curtain too */
    func testPlayerCurtainStillAndUnderTheRest() throws {
        for size in sizes {
            try startStream("lumi-player-calm", style: "lumi_flare", text: size)
            _ = waitStatus("PlayerCurtainStatus", contains: "up=1,running=0")
            assertButton("Cancel playback", "Reduce Motion")
            shot("lumi-player-calm")

            // No connection: its banner, and the banner's own way out.
            try startStream("lumi-player-offline", style: "lumi_flare", text: size)
            waitFor("Waiting for the connection")
            assertButton("Close", "offline")
            assertButton("Cancel playback", "offline")
            try snap("lumi-player-offline" + (size == .normal ? "" : "-largest"))

            // Paused before the first picture (a call): the player's own controls, or there'd be no way to go on.
            try startStream("lumi-player-paused", style: "lumi", text: size)
            assertButton("Forward 10 seconds", "paused")
            assertButton("Back", "paused")
            XCTAssertFalse(app.buttons["Cancel playback"].firstMatch.exists, "two ways back on one spot")
            try snap("lumi-player-paused" + (size == .normal ? "" : "-largest"))
        }
        XCUIDevice.shared.orientation = .portrait
    }

    /** The first picture: the curtain goes, nothing of it asks for frames any more, and the player is there */
    func testPlayerCurtainGoesWithTheFirstPicture() throws {
        for (fixture, style) in [("lumi-player-picture", "lumi_flare"), ("lumi-player-picture-cinema", "cinema")] {
            try startStream(fixture, style: style)
            let after = waitStatus("PlayerCurtainStatus", contains: "up=0,running=0", timeout: 30)
            if style != "cinema" { XCTAssertGreaterThan(intField("draws", in: after), 20, "Lumi never moved: \(after)") }
            XCTAssertTrue(app.buttons["Cancel playback"].firstMatch.waitForNonExistence(timeout: 5))
            assertButton("Settings", "the picture is there")
            Thread.sleep(forTimeInterval: 0.6)
            let later = app.descendants(matching: .any)["PlayerCurtainStatus"].firstMatch.value as? String ?? ""
            XCTAssertEqual(intField("draws", in: later), intField("draws", in: after), "Lumi is still drawn behind the picture")
            shot(fixture)
        }
        XCUIDevice.shared.orientation = .portrait
    }

    /** The three loading stages: touch-ready at rest, exact body tap, hold-to-pet, star throw, and Calm display-link stop. */
    func testLumiStages() throws {
        try open("home", gallery: "lumi")
        for (name, style) in [("Lumi flare", "lumi_flare"), ("Lumi", "lumi"), ("Lumi spiral", "lumi_spiral")] {
            app.buttons[name].firstMatch.tap()
            _ = waitStatus("LumiStageStatus", contains: "style=\(style),ready=1", timeout: 15)
            try snap("lumi-stage-\(style)")

            let body = app.otherElements["LumiBodyTarget"].firstMatch
            XCTAssertTrue(body.waitForExistence(timeout: 5), "LumiBodyTarget missing on \(style)")
            coordCenter(body).tap()
            if style == "lumi_spiral", !(app.descendants(matching: .any)["LumiStageStatus"].firstMatch.value as? String ?? "").contains("happy") {
                // (it hops: by the time of the tap it can be somewhere else)
                coordCenter(body).tap()
            }
            _ = waitStatus("LumiStageStatus", contains: "faces=awe happy", timeout: 5)
            try snap("lumi-stage-\(style)-tapped")

            if style == "lumi_flare" {
                coordCenter(body).press(forDuration: 0.85)
                _ = waitStatus("LumiStageStatus", contains: "pet=1", timeout: 5)

                let star = app.otherElements["LumiStarTarget"].firstMatch
                XCTAssertTrue(star.waitForExistence(timeout: 5), "LumiStarTarget missing on \(style)")
                coordCenter(star).tap()
                _ = waitStatus("LumiStageStatus", contains: "star=1", timeout: 5)

                app.buttons["Calm"].firstMatch.tap()
                let calmStart = waitStatus("LumiStageStatus", contains: "calm=1,running=0", timeout: 5)
                let drawsBefore = intField("draws", in: calmStart)
                Thread.sleep(forTimeInterval: 0.45)
                let calmAfter = app.descendants(matching: .any)["LumiStageStatus"].firstMatch.value as? String ?? ""
                let drawsAfter = intField("draws", in: calmAfter)
                XCTAssertLessThanOrEqual(drawsAfter - drawsBefore, 1, "Calm stage kept ticking display link: \(calmStart) -> \(calmAfter)")
            }
        }
    }
    /** Guards `.isHittable` with an on-screen frame check (Xcode 26 XCTest fails when an off-screen ScrollView item has no hit point). */
    private func isOnScreenAndTappable(_ element: XCUIElement, horizontalInset: CGFloat = 12, verticalInset: CGFloat = 44) -> Bool {
        guard element.exists else { return false }
        let frame = element.frame
        guard frame.width > 1, frame.height > 1 else { return false }
        let visible = app.frame.insetBy(dx: horizontalInset, dy: verticalInset)
        guard visible.contains(CGPoint(x: frame.midX, y: frame.midY)) else { return false }
        return element.isHittable
    }

    /** Scrolls vertically until the button whose words have [text] can be tapped, then taps it */
    private func press(_ text: String, file: StaticString = #filePath, line: UInt = #line) {
        waitFor(text, file: file, line: line)
        let button = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
        scroll(to: button)
        XCTAssertTrue(isOnScreenAndTappable(button, verticalInset: 44), "\"\(text)\" can't be tapped", file: file, line: line)
        button.tap()
    }

    /** Swipes a horizontal strip (identified by an anchor button in that strip) until [text] can be tapped, then taps it. */
    private func pressInHorizontalStrip(_ text: String, anchoredBy anchor: String, file: StaticString = #filePath, line: UInt = #line) {
        let target = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", text)).firstMatch
        let anchorButton = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", anchor)).firstMatch
        XCTAssertTrue(anchorButton.waitForExistence(timeout: 5), "strip anchor \"\(anchor)\" missing", file: file, line: line)
        let stripY = anchorButton.frame.midY
        for _ in 0..<8 where !isOnScreenAndTappable(target) {
            let goRight = target.exists && target.frame.width > 1 && target.frame.midX < 12
            let fromX = app.frame.width * (goRight ? 0.25 : 0.80)
            let toX = app.frame.width * (goRight ? 0.75 : 0.25)
            let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: fromX, dy: stripY))
            let end = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: toX, dy: stripY))
            start.press(forDuration: 0.05, thenDragTo: end)
            Thread.sleep(forTimeInterval: 0.25)
        }
        XCTAssertTrue(isOnScreenAndTappable(target), "\"\(text)\" can't be tapped horizontally", file: file, line: line)
        target.tap()
    }

    /** Scrolls the icon list to [label], taps it, dismisses iOS's SpringBoard confirmation, and waits until it is selected. */
    private func selectAppIcon(_ label: String, requireAlert: Bool = false, file: StaticString = #filePath, line: UInt = #line) {
        let row = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] %@", label)).firstMatch
        for _ in 0..<6 where !isOnScreenAndTappable(row, verticalInset: 88) { app.swipeDown() }
        for _ in 0..<6 where !isOnScreenAndTappable(row, verticalInset: 88) { app.swipeUp() }
        XCTAssertTrue(isOnScreenAndTappable(row, verticalInset: 44), "icon \"\(label)\" can't be tapped", file: file, line: line)
        row.tap()
        let said = XCUIApplication(bundleIdentifier: "com.apple.springboard").alerts.buttons["OK"].firstMatch
        let sawAlert = said.waitForExistence(timeout: 8)
        if requireAlert {
            XCTAssertTrue(sawAlert, "SpringBoard confirmation alert did not appear for \"\(label)\"", file: file, line: line)
        }
        if sawAlert { said.tap() }
        let end = Date(timeIntervalSinceNow: 10)
        while !row.isSelected, Date() < end { Thread.sleep(forTimeInterval: 0.3) }
        XCTAssertTrue(row.isSelected, "icon \"\(label)\" was not selected", file: file, line: line)
    }

    /** Settings, Look & sound: Customise Lumi (including wardrobe replacement & Reset in largest text), then App logo round-trip. */
    func testCustomiseLumiAndAppLogo() throws {
        for size in sizes {
            try open("settings", text: size)
            waitFor("Continue Watching")
            tab("Profile")
            press("Look, Home, streams")
            press("Look & sound")
            press("Customise Lumi")
            waitFor("Lumi preview")
            // (the loading screen has no Lumi on it yet)
            waitFor("Loading screen is Cinema backdrop")
            shot("lumi-customise-cinema")
            press("Use Lumi flare")
            XCTAssertTrue(app.buttons["Use Lumi flare"].firstMatch.waitForNonExistence(timeout: 5), "the banner stays with Lumi flare chosen at \(size)")
            shot("lumi-customise")

            pressInHorizontalStrip("Headwear", anchoredBy: "Body")
            pressInHorizontalStrip("Director", anchoredBy: "None")
            let director = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'Director'")).firstMatch
            let selectEnd = Date(timeIntervalSinceNow: 5)
            while !director.isSelected, Date() < selectEnd { Thread.sleep(forTimeInterval: 0.1) }
            XCTAssertTrue(director.isSelected, "Director was not selected at \(size)")

            pressInHorizontalStrip("Ears & wings", anchoredBy: "Headwear")
            let replacement = element("Replaces Director")
            let noneCard = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'None'")).firstMatch
            if noneCard.waitForExistence(timeout: 5) {
                let y = noneCard.frame.midY
                for _ in 0..<6 where !isOnScreenAndTappable(replacement) {
                    let goRight = replacement.exists && replacement.frame.width > 1 && replacement.frame.midX < 12
                    let fromX = app.frame.width * (goRight ? 0.25 : 0.80)
                    let toX = app.frame.width * (goRight ? 0.75 : 0.25)
                    let start = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: fromX, dy: y))
                    let end = app.coordinate(withNormalizedOffset: .zero).withOffset(CGVector(dx: toX, dy: y))
                    start.press(forDuration: 0.05, thenDragTo: end)
                    Thread.sleep(forTimeInterval: 0.25)
                }
            }
            // (a beret has no room for cat's ears)
            waitFor("Replaces Director")
            shot("lumi-customise-ears")

            let reset = app.buttons["Reset"].firstMatch
            XCTAssertTrue(reset.waitForExistence(timeout: 5), "Reset missing after selecting Director at \(size)")
            reset.tap()
            XCTAssertTrue(reset.waitForNonExistence(timeout: 5), "Reset stays when there's nothing to reset at \(size)")

            app.navigationBars.buttons.element(boundBy: 0).tap()
            press("Video loading screen")
            waitFor("What shows while a stream starts")
            shot("lumi-loading-screen")
            press("Lumi spiral")
            waitFor("Customise Lumi")
            let row = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'Video loading screen' AND label CONTAINS[c] 'Lumi spiral'")).firstMatch
            XCTAssertTrue(row.waitForExistence(timeout: 5), "Video loading screen doesn't say Lumi spiral at \(size)")
            press("App logo")
            waitFor("Luminous Lumi")
            shot("lumi-app-logo")
        }

        // Start from Default so a rerun can't pass via early return, verify real switch to Luminous Lumi, then restore Default.
        let defaultRow = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'Default (Ticket'")).firstMatch
        let lumiRow = app.buttons.matching(NSPredicate(format: "label CONTAINS[c] 'Luminous Lumi'")).firstMatch
        if !defaultRow.isSelected {
            selectAppIcon("Default (Ticket")
        }
        XCTAssertTrue(defaultRow.isSelected, "Default icon must be selected before switching")
        XCTAssertFalse(lumiRow.isSelected, "Luminous Lumi must not already be selected before switching")

        selectAppIcon("Luminous Lumi", requireAlert: true)
        XCTAssertFalse(defaultRow.isSelected, "Default stayed selected after switching to Luminous Lumi")

        selectAppIcon("Default (Ticket")
        XCTAssertFalse(lumiRow.isSelected, "Luminous Lumi stayed selected after restoring Default")
    }
}
