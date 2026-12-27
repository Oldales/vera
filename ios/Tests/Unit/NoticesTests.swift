import SwiftUI
import XCTest
@testable import Dxbi

/** The small screens' rules: what a release is, and what is told of it (Engine/Updates.swift, UI/Notices) */
@MainActor
final class NoticesTests: XCTestCase {
    private func answer(_ asset: JSON, page: String = "https://github.com/Oldales/vera/releases/tag/v2.39.0") -> JSON {
        ["tag_name": "v2.39.0", "html_url": page, "body": "## What's new\n\n### All devices\n- **One** — First.", "assets": [asset]]
    }

    func testAReleaseIsOfferedOnlyWithItsFile() throws {
        let release = try XCTUnwrap(Updates.release(from: answer(["name": "Vera-iOS.ipa", "state": "uploaded", "size": 48_024_781])))
        XCTAssertEqual(release.version, "2.39.0")
        XCTAssertEqual(release.size, 48_024_781)
        XCTAssertEqual(release.notes, "- **One** — First.")
        XCTAssertNil(Updates.release(from: answer(["name": "Vera-iOS.ipa", "state": "starter"])), "still uploading")
        XCTAssertNil(Updates.release(from: answer(["name": "Vera-Android.apk"])), "another device's")
        XCTAssertNil(Updates.release(from: answer(["name": "Vera-iOS.ipa"], page: "https://github.com.example/x")), "not GitHub's page")
        XCTAssertEqual(Updates.release(from: answer(["name": "Vera-iOS.ipa"]))?.size, 0)
    }

    // MARK: - Refresh Vera (Engine/RefreshReminder.swift, RefreshReminderSpec.lean)

    private func profile(_ list: String) -> Data {
        // (as signed files are: other bytes before and after the list)
        Data([0x30, 0x82, 0xFF, 0x00]) + Data("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<plist version=\"1.0\"><dict>\(list)</dict></plist>".utf8) + Data([0x00, 0xA0, 0x82])
    }

    func testUntilWhenVeraIsSigned() throws {
        let dates = "<key>CreationDate</key><date>2027-01-01T10:00:00Z</date><key>ExpirationDate</key><date>2027-01-08T10:00:00Z</date>"
        let free = try XCTUnwrap(Signing.read(profile(dates + "<key>TimeToLive</key><integer>7</integer>")))
        XCTAssertEqual(free.expires, ISO8601DateFormatter().date(from: "2027-01-08T10:00:00Z"))
        XCTAssertEqual(free.days, 7)
        XCTAssertEqual(Signing.read(profile(dates))?.days, 7, "from its dates")
        XCTAssertNil(Signing.read(profile("<key>Name</key><string>x</string>")))
        XCTAssertNil(Signing.read(Data("no list".utf8)))
        XCTAssertNil(Signing.read(Data()))
    }

    private var newYork: Calendar {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = TimeZone(identifier: "America/New_York")!
        return calendar
    }

    private func at(_ day: Int, _ hour: Int, _ minute: Int = 0) -> Date {
        newYork.date(from: DateComponents(year: 2027, month: 1, day: day, hour: hour, minute: minute))!
    }

    func testRemindersComeInTimeAndNotAtNight() {
        func planned(_ expires: Date, now: Date) -> [Date] { RefreshRules.planned(expires: expires, now: now, newYork) }
        XCTAssertEqual(planned(at(8, 15), now: at(1, 15)), [at(7, 15), at(8, 12)])
        XCTAssertEqual(planned(at(8, 2), now: at(1, 2)), [at(6, 20), at(7, 20)], "never at two in the morning")
        XCTAssertEqual(planned(at(8, 23, 30), now: at(1, 23)), [at(7, 20), at(8, 20, 30)])
        XCTAssertEqual(planned(at(8, 15), now: at(8, 9)), [at(8, 12)], "the day before has passed")
        XCTAssertEqual(planned(at(8, 15), now: at(8, 14)), [])
        for hour in 0..<24 {
            for minute in [0, 59] {
                let expires = at(10, hour, minute), found = planned(expires, now: at(1, 0))
                XCTAssertEqual(found.count, 2)
                XCTAssertLessThan(found[0], found[1])
                XCTAssertLessThan(found[1], expires)
                for moment in found { XCTAssertTrue((9..<21).contains(newYork.component(.hour, from: moment)), "\(hour):\(minute)") }
            }
        }
    }

    func testWhatComesByItself() {
        let free = Signing(expires: at(8, 15), days: 7), paid = Signing(expires: at(8, 15), days: 365)
        func notice(_ signing: Signing, _ now: Date, told: Date? = nil, asked: Bool = false, on: Bool = false) -> RefreshRules.Notice {
            RefreshRules.notice(signing, now: now, toldFor: told, asked: asked, remindersOn: on)
        }
        XCTAssertEqual(notice(free, at(1, 15)), .question)
        XCTAssertEqual(notice(free, at(1, 15), asked: true), .none)
        XCTAssertEqual(notice(free, at(1, 15), on: true), .none)
        XCTAssertEqual(notice(paid, at(1, 15)), .none)
        XCTAssertEqual(notice(free, at(7, 15), asked: true, on: true), .due)
        XCTAssertEqual(notice(paid, at(7, 15)), .due)
        XCTAssertEqual(notice(free, at(7, 15), told: free.expires, asked: true), .none, "once for each signing")
        XCTAssertEqual(notice(free, at(7, 15), told: at(1, 15), asked: true), .due, "signed again since")
        XCTAssertEqual(notice(free, at(8, 15)), .none)
    }

    @MainActor
    private final class Centre: ReminderCentre {
        var allowed = RefreshReminder.Permission.unknown
        var says = RefreshReminder.Permission.allowed
        var planned: [String: Date] = [:]
        var bodies: [String] = []
        var cleared = 0
        /** While iOS is still taking a reminder */
        var during: (@MainActor () -> Void)?

        func ask() async { allowed = says }
        func permission() async -> RefreshReminder.Permission { allowed }
        func add(_ id: String, title: String, body: String, at moment: Date) async {
            during?()
            planned[id] = moment
            bodies.append(body)
        }
        func removePlanned(_ ids: [String]) { for id in ids { planned[id] = nil } }
        func removeShown(_ ids: [String]) { cleared += 1 }
    }

    @MainActor
    func testRemindersAreOnlyThereWhenAskedForAndAllowed() async throws {
        let store = "vera.tests.refresh", defaults = try XCTUnwrap(UserDefaults(suiteName: store))
        defaults.removePersistentDomain(forName: store)
        defer { defaults.removePersistentDomain(forName: store) }
        let centre = Centre(), signing = Signing(expires: Date().addingTimeInterval(6 * 86_400), days: 7)
        let reminder = RefreshReminder(signing: signing, centre: centre, defaults: defaults)

        await reminder.freshen()
        XCTAssertEqual(centre.planned, [:], "nobody asked for them")
        await reminder.turnOn()
        XCTAssertTrue(reminder.on)
        XCTAssertEqual(centre.planned.values.sorted(), RefreshRules.planned(expires: signing.expires, now: Date()))
        XCTAssertTrue(centre.bodies.allSatisfy { $0.contains("Refresh All") })
        await reminder.freshen()
        XCTAssertEqual(centre.planned.count, 2, "planned again, not twice")
        XCTAssertEqual(centre.cleared, 1, "what was shown stays while the date does")

        // the next start, with Vera signed again
        let next = Signing(expires: signing.expires.addingTimeInterval(86_400), days: 7)
        let again = RefreshReminder(signing: next, centre: centre, defaults: defaults)
        await again.freshen()
        XCTAssertEqual(centre.planned.values.sorted(), RefreshRules.planned(expires: next.expires, now: Date()))
        XCTAssertEqual(centre.cleared, 2)

        again.turnOff()
        XCTAssertEqual(centre.planned, [:])
        await again.freshen()
        XCTAssertEqual(centre.planned, [:])

        // turned off while iOS is still taking the first one
        centre.during = { again.turnOff() }
        await again.turnOn()
        XCTAssertEqual(centre.planned, [:])
        XCTAssertFalse(again.on)

        // a no in iOS
        centre.during = nil
        centre.says = .denied
        await again.turnOn()
        XCTAssertFalse(again.on)
        XCTAssertEqual(again.permission, .denied)
        XCTAssertEqual(centre.planned, [:])
    }

    func testHowLongIsLeft() {
        XCTAssertEqual(RefreshRules.leftText(7 * 86_400 - 60), "6 days left")
        XCTAssertEqual(RefreshRules.leftText(48 * 3600), "2 days left")
        XCTAssertEqual(RefreshRules.leftText(47.5 * 3600), "47 hours left")
        XCTAssertEqual(RefreshRules.leftText(3600), "1 hour left")
        XCTAssertEqual(RefreshRules.leftText(60), "Less than an hour left")
        XCTAssertEqual(RefreshRules.leftText(0), "Run out")
    }

    func testSizeAsAndroidWritesIt() {
        XCTAssertEqual(Updates.sizeText(48_024_781), "45.8 MB")
        XCTAssertEqual(Updates.sizeText(500_000), "488 KB")
        XCTAssertEqual(Updates.sizeText(0), "")
        XCTAssertEqual(Updates.sizeText(-1), "")
    }

    /** Profile's line: gone once it's installed or skipped */
    func testNewerVersionToTellAbout() {
        XCTAssertEqual(Updates.stillNewer("2.39.0", current: "2.38.631", skipped: nil), "2.39.0")
        XCTAssertEqual(Updates.stillNewer("2.39.0", current: "2.38.631", skipped: "2.38.700"), "2.39.0")
        XCTAssertNil(Updates.stillNewer("2.39.0", current: "2.38.631", skipped: "2.39.0"))
        XCTAssertNil(Updates.stillNewer("2.39.0", current: "2.39.0", skipped: nil))
        XCTAssertNil(Updates.stillNewer(nil, current: "2.38.631", skipped: nil))
    }

    /** Closed and opened again while a party starts, the sheet can't start a second */
    func testOnePartyAtATime() throws {
        let lane = PartyLane()
        let inside: JSON = ["active": true], outside: JSON = ["active": false]
        lane.heard(outside, asked: lane.turn)
        let poll = lane.turn
        let start = try XCTUnwrap(lane.begin(.starting))
        lane.sheetClosed()
        XCTAssertEqual(lane.going, .starting)
        XCTAssertNil(lane.begin(.joining))
        let after = try XCTUnwrap(lane.done(start))
        lane.finish(inside, why: nil, words: "didn't start", asked: after)
        XCTAssertNil(lane.going)
        XCTAssertNil(lane.problem)
        // (asked before it started, answered after)
        lane.heard(outside, asked: poll)
        XCTAssertEqual(lane.state?.bool("active"), true)
    }

    /** How it went is what the party is now, and a page that says nothing isn't a yes */
    func testPartyProblems() throws {
        let lane = PartyLane()
        func go(_ way: PartyLane.Going, _ now: JSON?, why: String? = nil) throws -> String? {
            let turn = try XCTUnwrap(lane.begin(way))
            lane.finish(now, why: why, words: "didn't work", asked: try XCTUnwrap(lane.done(turn)))
            return lane.problem
        }
        XCTAssertEqual(try go(.joining, ["active": false]), "didn't work")
        XCTAssertEqual(try go(.joining, ["active": false], why: "No party has that code"), "No party has that code")
        XCTAssertNil(try go(.joining, ["active": true], why: "Took too long"))
        XCTAssertEqual(try go(.leaving, ["active": true]), "didn't work")
        XCTAssertEqual(try go(.leaving, nil), "didn't work")
        XCTAssertEqual(lane.state?.bool("active"), true)
        XCTAssertNil(try go(.leaving, ["active": false]))
        // (it left after all)
        _ = try go(.joining, ["active": true])
        XCTAssertEqual(try go(.leaving, ["active": true]), "didn't work")
        lane.heard(["active": false], asked: lane.turn)
        XCTAssertNil(lane.problem)
        // (and with the sheet closed meanwhile, and the page not saying at first)
        let ways: [(PartyLane.Going, Bool)] = [(.leaving, false), (.starting, true), (.joining, true)]
        for (way, now) in ways {
            let turn = try XCTUnwrap(lane.begin(way))
            lane.sheetClosed()
            lane.finish(nil, why: nil, words: "didn't work", asked: try XCTUnwrap(lane.done(turn)))
            XCTAssertEqual(lane.problem, "didn't work")
            lane.heard(["active": !now], asked: lane.turn)
            XCTAssertEqual(lane.problem, "didn't work")
            lane.heard(["active": now], asked: lane.turn)
            XCTAssertNil(lane.problem)
        }
    }

    /** Join or Resume: it opens until it's open, given up on, or not what the party watches any more */
    func testOpeningWhatThePartyWatches() throws {
        let lane = PartyLane()
        func party(_ title: String, here: Bool = false) -> JSON { ["active": true, "media": ["videoId": title, "title": "Party video", "here": here] as JSON] }
        lane.heard(party("One"), asked: lane.turn)
        let first = try XCTUnwrap(lane.startOpening("One"))
        XCTAssertNil(lane.startOpening("One"))
        // (the sheet closed and opened again: still that one)
        lane.sheetClosed()
        lane.heard(party("One"), asked: lane.turn)
        XCTAssertEqual(lane.opening, "One")
        lane.heard(party("One", here: true), asked: lane.turn)
        XCTAssertNil(lane.opening)
        lane.gaveUp(first)
        XCTAssertNil(lane.notOpened)

        let second = try XCTUnwrap(lane.startOpening("One"))
        lane.gaveUp(second)
        XCTAssertNil(lane.opening)
        XCTAssertEqual(lane.notOpened, "One")
        lane.heard(party("One"), asked: lane.turn)
        XCTAssertEqual(lane.notOpened, "One")
        // (the host went on: neither the button nor the words are about the new title)
        lane.heard(party("Two"), asked: lane.turn)
        XCTAssertNil(lane.notOpened)
        let third = try XCTUnwrap(lane.startOpening("Two"))
        lane.heard(party("Three"), asked: lane.turn)
        XCTAssertNil(lane.opening)
        let fourth = try XCTUnwrap(lane.startOpening("Three"))
        lane.gaveUp(third)
        XCTAssertTrue(lane.isOpening(fourth))
        lane.forget()
        XCTAssertFalse(lane.isOpening(fourth))
    }

    /** A page that doesn't tell the video's id yet: its title is what there is to go by */
    func testAnOlderPagesVideoGoesByItsTitle() throws {
        let lane = PartyLane()
        func party(_ title: String) -> JSON { ["active": true, "media": ["title": title, "here": false] as JSON] }
        XCTAssertEqual(PartyLane.video(["videoId": "one", "title": "One"]), "one")
        let first = try XCTUnwrap(lane.startOpening(PartyLane.video(["title": "One"])))
        lane.heard(party("One"), asked: lane.turn)
        XCTAssertTrue(lane.isOpening(first))
        lane.heard(party("Two"), asked: lane.turn)
        XCTAssertFalse(lane.isOpening(first))
        let second = try XCTUnwrap(lane.startOpening("Two"))
        lane.gaveUp(second)
        XCTAssertEqual(lane.notOpened, "Two")
        lane.heard(party("Three"), asked: lane.turn)
        XCTAssertNil(lane.notOpened)
    }

    /** Another viewer: how the one before's party went is nothing to them */
    func testPartyOfTheViewerBefore() throws {
        let lane = PartyLane()
        let start = try XCTUnwrap(lane.begin(.starting))
        lane.forget()
        XCTAssertNil(lane.going)
        XCTAssertNil(lane.done(start))
        XCTAssertNil(lane.state)
    }

    #if DEBUG && targetEnvironment(simulator)
    /** The made-up page can fail, answer late (or time out), and stay not ready */
    func testFixtureErrorDelayAndNotReady() async throws {
        let fixture = VeraFixture([
            "ready": false,
            "states": ["ctx": ["signedIn": false] as JSON] as JSON,
            "settings": ["theme": "old"] as JSON,
            "dx": [
                "fail": ["$error": "Bridge refused"] as JSON,
                "slow": ["$delay": 0.2, "ok": true] as JSON,
                "timeout": ["$delay": 5.0, "ok": true] as JSON,
                "text": ["$delay": 0.05, "$value": "FX42QT"] as JSON,
                "nothing": ["$delay": 0.05, "$value": NSNull()] as JSON,
                "gated": ["$after": "gate", "ok": true] as JSON,
            ] as JSON,
            "ops": [
                "signIn": ["$error": "Offline"] as JSON,
                "settings": ["theme": "override"] as JSON,
            ] as JSON,
        ])

        let page = Page()
        try await Task.sleep(for: .milliseconds(50))
        var sawReady = false
        var sawCtx = false
        page.onReady = { sawReady = true }
        page.onState = { field, _ in if field == "ctx" { sawCtx = true } }
        fixture.start(page)
        try await Task.sleep(for: .milliseconds(80))
        XCTAssertTrue(sawCtx)
        XCTAssertFalse(sawReady)

        do {
            _ = try await fixture.call("dx", ["method": "fail"])
            XCTFail("expected error")
        } catch {
            XCTAssertEqual(error.localizedDescription, "Bridge refused")
        }

        let before = Date()
        let slowRaw = try await fixture.call("dx", ["method": "slow"])
        let slow = try XCTUnwrap(slowRaw as? JSON)
        XCTAssertGreaterThanOrEqual(Date().timeIntervalSince(before), 0.15)
        XCTAssertEqual(slow.bool("ok"), true)
        XCTAssertNil(slow["$delay"])

        do {
            _ = try await fixture.call("dx", ["method": "timeout"], timeout: 0.15)
            XCTFail("expected timeout")
        } catch {
            XCTAssertEqual(error.localizedDescription, "The page didn't answer")
        }

        let text = try await fixture.call("dx", ["method": "text"]) as? String
        XCTAssertEqual(text, "FX42QT")
        let nothing = try await fixture.call("dx", ["method": "nothing"])
        XCTAssertNil(nothing)

        let gatedTask = Task { try await fixture.call("dx", ["method": "gated"]) as? JSON }
        try await Task.sleep(for: .milliseconds(40))
        _ = try await fixture.call("dx", ["method": "gate"])
        let gatedRaw = try await gatedTask.value
        let gated = try XCTUnwrap(gatedRaw)
        XCTAssertEqual(gated.bool("ok"), true)
        XCTAssertNil(gated["$after"])

        let settingsRaw = try await fixture.call("settings", [:])
        let settings = try XCTUnwrap(settingsRaw as? JSON)
        XCTAssertEqual(settings.string("theme"), "override")

        do {
            _ = try await fixture.call("signIn", [:])
            XCTFail("expected op error")
        } catch {
            XCTAssertEqual(error.localizedDescription, "Offline")
        }
    }

    /** Fixtures that only define states.library still answer phone.veraLibrarySearch and phone.veraLibraryCategories */
    func testFixtureSynthesizesLibraryFromStates() async throws {
        let base = VeraFixture([
            "states": [
                "library": [
                    "items": [
                        ["id": "tt99999901", "type": "movie", "name": "Harbour Lights"] as JSON,
                        ["id": "tt99999911", "type": "series", "name": "North Station"] as JSON,
                    ],
                ] as JSON,
            ] as JSON,
            "dx": [
                "phone.viewers": ["current": "main"] as JSON,
            ] as JSON,
        ])

        let allRaw = try await base.call("dx", ["method": "phone.veraLibrarySearch", "args": ["", true]])
        let all = try XCTUnwrap(allRaw as? JSON)
        XCTAssertEqual(all.string("viewer"), "main")
        XCTAssertEqual(all.objects("items").count, 2)

        let filteredRaw = try await base.call("dx", ["method": "phone.veraLibrarySearch", "args": ["north", false]])
        let filtered = try XCTUnwrap(filteredRaw as? JSON)
        XCTAssertEqual(filtered.objects("items").map { $0.string("id") }, ["tt99999911"])

        let catsRaw = try await base.call("dx", ["method": "phone.veraLibraryCategories", "args": []])
        let cats = try XCTUnwrap(catsRaw as? JSON)
        XCTAssertEqual(cats.string("viewer"), "main")
        XCTAssertTrue(cats.objects("list").isEmpty)

        // Explicit dx error/entry still overrides synthesized fallback
        let failing = VeraFixture([
            "states": ["library": ["items": []] as JSON] as JSON,
            "dx": ["phone.veraLibrarySearch": ["$error": "Library offline"] as JSON] as JSON,
        ])
        do {
            _ = try await failing.call("dx", ["method": "phone.veraLibrarySearch", "args": ["", true]])
            XCTFail("expected explicit error to override synthesized library")
        } catch {
            XCTAssertEqual(error.localizedDescription, "Library offline")
        }
    }
    #endif

    /** No screen shows it yet (Home, Search and the title page will): its picture is taken here */
    func testReachFailurePicture() throws {
        guard let folder = ProcessInfo.processInfo.environment["VERA_SHOTS"] else { return }
        let view = ReachFailure(text: "None of them answered. Check your connection and try again. Downloads still play.", second: .init {}) {}
            .frame(width: 393)
            .frame(minHeight: 852)
            .font(VeraType.body.font)
            .foregroundStyle(Dx.text)
            .background(Dx.ground)
            .environment(\.colorScheme, .dark)
        for (tag, size) in [("", DynamicTypeSize.large), ("-largest", .accessibility5)] {
            let renderer = ImageRenderer(content: view.dynamicTypeSize(size))
            renderer.scale = 3
            let png = try XCTUnwrap(renderer.uiImage?.pngData())
            try png.write(to: URL(fileURLWithPath: folder).appendingPathComponent("reach-failure\(tag).png"))
        }
    }
}
