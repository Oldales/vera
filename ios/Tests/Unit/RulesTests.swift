import XCTest
@testable import Dxbi

/** The app's rules that need no screen and no page */
final class RulesTests: XCTestCase {
    func testDetailsKeepTheMarkWhenTitleDropsAddonFields() {
        XCTAssertTrue(Details(["meta": ["adult": true]]).adultMarked)
        XCTAssertTrue(Details(["meta": ["behaviorHints": ["adult": true]]]).adultMarked)
        XCTAssertFalse(Details(["meta": ["name": "Fixture"]]).adultMarked)
    }

    func testMediaRetryStillChecksTheDestination() async throws {
        let source = try XCTUnwrap(URL(string: "https://cdn.example/open"))
        let policy = MediaDestination(["veraAdultTitle": "Arrival"])
        let clean = try await NetGuard.follow(source, headers: [:], permits: { policy.permits($0) }) { request, _ in
            if request.value(forHTTPHeaderField: "Range") != nil { throw URLError(.networkConnectionLost) }
            return nil
        }
        XCTAssertEqual(clean.url, source)
        do {
            _ = try await NetGuard.follow(source, headers: [:], permits: { policy.permits($0) }) { request, _ in
                if request.value(forHTTPHeaderField: "Range") != nil { throw URLError(.timedOut) }
                return URL(string: "https://cdn.example/XXX/movie.mkv")
            }
            XCTFail("The second request cannot bypass the marker check")
        } catch let reason as NetGuard.Stop {
            XCTAssertEqual(reason, .blockedMedia)
        }
    }

    func testMediaRedirectIsCheckedBeforeTheNextRequest() async throws {
        let source = try XCTUnwrap(URL(string: "https://cdn.example/open?key=xxx"))
        let marked = try XCTUnwrap(URL(string: "https://cdn.example/%2558%2558%2558/movie.mkv"))
        let policy = MediaDestination(["veraAdultTitle": "Arrival"])
        XCTAssertTrue(policy.permits(source))
        XCTAssertFalse(policy.permitsName("attachment; filename=Other.XXX2160p.mkv"))
        XCTAssertFalse(policy.permits(marked))
        XCTAssertTrue(MediaDestination(["veraAdultTitle": "xXx"]).permits(marked))
        do {
            _ = try await NetGuard.follow(source, headers: [:], permits: { policy.permits($0) }) { request, _ in
                XCTAssertEqual(request.url, source)
                return marked
            }
            XCTFail("The redirect should have been refused")
        } catch let reason as NetGuard.Stop {
            XCTAssertEqual(reason, .blockedMedia)
        }
    }

    private func link(_ text: String) -> StremioLink? { URL(string: text).flatMap(StremioLink.read) }

    func testStremioLinks() {
        XCTAssertEqual(link("stremio://addon.example/key/manifest.json"), .addon("https://addon.example/key/manifest.json"))
        XCTAssertEqual(link("stremio:///detail/movie/tt0111161"), .title(type: "movie", id: "tt0111161"))
        XCTAssertEqual(link("stremio://detail/series/tt0903747/tt0903747:1:1"), .title(type: "series", id: "tt0903747"))
        XCTAssertNil(link("stremio://known.example@other.example/manifest.json"))
        XCTAssertNil(link("stremio://addon.example/something"))
        XCTAssertNil(link("https://addon.example/manifest.json"))
    }

    func testPageLinks() {
        func going(_ text: String, main: Bool) -> Page.Going { Page.going(to: URL(string: text), mainFrame: main) }
        XCTAssertEqual(going("https://vera-web-cxg.pages.dev/#/dxbi", main: true), .stay)
        XCTAssertEqual(going("https://example.com/", main: true), .outside)
        XCTAssertEqual(going("javascript:alert(1)", main: true), .nowhere)
        XCTAssertEqual(going("about:blank", main: false), .stay)
        XCTAssertEqual(going("about:srcdoc", main: false), .nowhere)
    }

    func testNoStepDownFromHttps() throws {
        let safe = try XCTUnwrap(URL(string: "https://a.example/x")), plain = try XCTUnwrap(URL(string: "http://a.example/x"))
        XCTAssertTrue(NetGuard.isDowngrade(from: safe, to: plain))
        XCTAssertFalse(NetGuard.isDowngrade(from: safe, to: safe))
        XCTAssertFalse(NetGuard.isSameOrigin(safe, plain))
    }

    func testWhatsNewShowsOnce() {
        let version = WhatsNew.order("2.38.631")
        XCTAssertNotNil(version)
        XCTAssertNil(WhatsNew.order("2.38"))
        XCTAssertEqual(WhatsNew.order("2.38.633.340", includeBetaBuild: true), 340)
        XCTAssertEqual(WhatsNew.order("2.38.633.341", includeBetaBuild: true), 341)
        XCTAssertEqual(WhatsNew.step(seen: nil, current: 5, wasHere: false, hasNotes: true), .init(shows: false, newest: 5))
        XCTAssertEqual(WhatsNew.step(seen: 4, current: 5, wasHere: true, hasNotes: true), .init(shows: true, newest: 5))
        XCTAssertEqual(WhatsNew.step(seen: 5, current: 5, wasHere: true, hasNotes: true), .init(shows: false, newest: 5))
    }

    @MainActor
    func testReleaseNotesKeepOnlyThisDevice() {
        let body = "## What's new\n\n### All devices\n- One\n\n### TV\n- Two\n\n### iPhone and iPad\n- Three\n\n## Which file do I download?\n- Four"
        XCTAssertEqual(Updates.releaseNotes(from: body), "- One\n- Three")
        XCTAssertTrue(Updates.isNewer("2.38.631", than: "2.38.99"))
        XCTAssertFalse(Updates.isNewer("2.38.631", than: "2.38.631"))

        let grouped = """
            ## What's new

            ### All devices
            #### Fixed
            - **Subtitles:** Fixed timing drift.
            #### New
            - **Release notes:** Grouped by category.
            #### Ignored
            - Must never appear.

            ### iPhone and iPad
            #### New
            - **Player:** Faster seek.
            #### Improved
            - **Title pages:** Posters load sooner.

            ## About this beta
            - Ignored footer.
            """
        let extracted = Updates.releaseNotes(from: grouped)
        XCTAssertEqual(
            extracted,
            "#### New\n- **Release notes:** Grouped by category.\n- **Player:** Faster seek.\n\n#### Improved\n- **Title pages:** Posters load sooner.\n\n#### Fixed\n- **Subtitles:** Fixed timing drift."
        )
        let entries = WhatsNew.entries(WhatsNew.lines(extracted))
        XCTAssertEqual(entries, [
            .heading("New"),
            .bullet("**Release notes:** Grouped by category."),
            .bullet("**Player:** Faster seek."),
            .heading("Improved"),
            .bullet("**Title pages:** Posters load sooner."),
            .heading("Fixed"),
            .bullet("**Subtitles:** Fixed timing drift."),
        ])
    }

    func testHomeOrder() {
        func row(_ index: Int, _ key: String) -> Row { Row(["index": index, "key": key, "name": key, "type": "movie"]) }
        let rows = [row(0, "a"), row(1, "b"), row(2, "c")]
        let layout = HomeLayout(["order": ["c", "a"], "hidden": ["b"], "names": ["c": "Mine"]])
        XCTAssertEqual(layout.arrange(rows).map(\.key), ["c", "a"])
        XCTAssertEqual(layout.arrange(rows).first?.name, "Mine")
    }

    func testDownloadReclassifyRules() {
        XCTAssertEqual(Downloads.AdultClass.reclassify(.legacy, found: .clean), .clean)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.legacy, found: .adult), .adult)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.legacy, found: nil), .legacy)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.legacy, found: .legacy), .legacy)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.clean, found: .adult), .adult)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.clean, found: .clean), .clean)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.clean, found: nil), .clean)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.clean, found: .legacy), .clean)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.adult, found: .clean), .adult)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.adult, found: .adult), .adult)
        XCTAssertEqual(Downloads.AdultClass.reclassify(.adult, found: nil), .adult)
    }

    /** The bundles the hidden page runs are in the app (project.yml's list) */
    func testThePagesScriptsAreInTheApp() throws {
        for name in ["dxbi.plugin.js", "dxbi-tv.js", "dxbi-engine.js", "whats-new.md"] {
            let url = try XCTUnwrap(Bundle.main.url(forResource: name, withExtension: nil), name)
            XCTAssertGreaterThan(try Data(contentsOf: url).count, 0, name)
        }
    }
}
