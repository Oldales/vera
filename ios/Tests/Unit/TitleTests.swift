import UIKit
import XCTest
@testable import Dxbi

/** Title page rules, white-logo processing, stream sorting, categories and viewer isolation (lane 2) */
final class TitleTests: XCTestCase {

    // MARK: - DetailAnswerRules (DetailAnswerSpec.lean parity)

    func testDetailAnswerShowsOnlyWhenNeitherReady() {
        XCTAssertTrue(DetailAnswerRules.shows(core: .failed, own: .failed, waited: false))
        XCTAssertFalse(DetailAnswerRules.shows(core: .failed, own: .asking, waited: false))
        XCTAssertTrue(DetailAnswerRules.shows(core: .failed, own: .asking, waited: true))
        XCTAssertTrue(DetailAnswerRules.shows(core: .asking, own: .failed, waited: true))
        XCTAssertFalse(DetailAnswerRules.shows(core: .ready, own: .failed, waited: true))
        XCTAssertFalse(DetailAnswerRules.shows(core: .failed, own: .ready, waited: true))
        XCTAssertFalse(DetailAnswerRules.shows(core: .asking, own: .asking, waited: true))
    }

    func testDetailAnswerRetryHoldsAndFailLayout() {
        XCTAssertTrue(DetailAnswerRules.retryHolds(core: .failed, own: .failed, fresh: false, waited: false))
        XCTAssertFalse(DetailAnswerRules.retryHolds(core: .failed, own: .failed, fresh: true, waited: false))
        XCTAssertFalse(DetailAnswerRules.retryHolds(core: .ready, own: .asking, fresh: false, waited: false))
        XCTAssertFalse(DetailAnswerRules.retryHolds(core: .asking, own: .asking, fresh: true, waited: true))
        XCTAssertTrue(DetailAnswerRules.failLayout(core: .asking, own: .asking, retrying: true, fresh: false, waited: false))
    }

    func testRatingsRevealAndSeriesCastWait() {
        XCTAssertFalse(DetailAnswerRules.ratingsRevealed(aboutAnswered: true, scoresAnswered: false, timedOut: false))
        XCTAssertTrue(DetailAnswerRules.ratingsRevealed(aboutAnswered: true, scoresAnswered: true, timedOut: false))
        XCTAssertTrue(DetailAnswerRules.ratingsRevealed(aboutAnswered: false, scoresAnswered: false, timedOut: true))

        XCTAssertTrue(DetailAnswerRules.seriesCastWaits(isSeries: true, details: nil))
        XCTAssertFalse(DetailAnswerRules.seriesCastWaits(isSeries: false, details: nil))
        let loading = Details(["state": "Loading"])
        XCTAssertTrue(DetailAnswerRules.seriesCastWaits(isSeries: true, details: loading))
        let ready = Details(["state": "Ready"])
        XCTAssertFalse(DetailAnswerRules.seriesCastWaits(isSeries: true, details: ready))
    }

    func testTheTopIsTallOnlyForAPictureWithoutWords() {
        // (nobody to ask, or a film whose own art is wide: the backdrop)
        XCTAssertFalse(DetailAnswerRules.tallHero(asks: false, titleWide: false, background: "b", about: nil))
        XCTAssertFalse(DetailAnswerRules.tallHero(asks: true, titleWide: true, background: "b", about: nil))
        // (not known yet: tall, and it stays that way)
        XCTAssertTrue(DetailAnswerRules.tallHero(asks: true, titleWide: false, background: "b", about: nil))
        let none = TitleAbout([:])
        XCTAssertFalse(DetailAnswerRules.tallHero(asks: true, titleWide: false, background: "b", about: none))
        XCTAssertTrue(DetailAnswerRules.tallHero(asks: true, titleWide: false, background: nil, about: none))
        let some = TitleAbout(["heroPosters": [["url": "drawn:poster:A"]]])
        XCTAssertTrue(DetailAnswerRules.tallHero(asks: true, titleWide: false, background: "b", about: some))
    }

    // MARK: - Another title under the same id

    /** The recorded answers for mal:57557 ("The One Piece"): one addon took it for Beyblade */
    func testAnotherTitlesAnswerIsNeverThePage() {
        func details(_ id: String, _ video: String, ids: [String] = [], state: String = "Ready") -> Details {
            Details([
                "state": state, "selected": ["metaPath": ["type": "series", "id": "mal:57557"], "streamPath": ["type": "series", "id": "v"]],
                "meta": ["id": id, "type": "series", "name": id, "veraIds": ids, "videos": [["id": video, "title": "1"]]],
                "resume": ["videoId": video, "timeOffset": 5],
            ])
        }
        let own = details("mal:57557", "kitsu:48322:1", ids: ["mal:57557", "kitsu:48322"])
        let beyblade = details("kitsu:13510", "kitsu:13510:1")
        func core(_ d: Details, _ own: Details?, settled: Bool = false, id: String = "mal:57557") -> TitleIdentity.Core {
            TitleIdentity.core(d, own: own, ownSettled: settled, id: id)
        }
        XCTAssertEqual(core(beyblade, own), .other)
        XCTAssertEqual(core(beyblade, nil), .wait)
        XCTAssertEqual(core(beyblade, nil, settled: true), .right)
        XCTAssertEqual(core(own, nil), .right)
        // (the same title under another database's id)
        XCTAssertEqual(core(details("kitsu:48322", "kitsu:48322:1"), own), .right)
        // (IMDb ids aren't translated)
        XCTAssertEqual(core(beyblade, nil, id: "tt0388629"), .right)

        let shown = TitleIdentity.shown(beyblade, own: own, ownSettled: true, id: "mal:57557")
        XCTAssertEqual(shown.title?.id, "mal:57557")
        XCTAssertEqual(shown.videos.map(\.id), ["kitsu:48322:1"])
        XCTAssertEqual(shown.videoId, "v")
        XCTAssertEqual(shown.metaId, "mal:57557")
        // (the own answer may come under the same title's id elsewhere: still the page that was asked for)
        XCTAssertEqual(TitleIdentity.shown(beyblade, own: details("kitsu:48322", "kitsu:48322:1"), ownSettled: true, id: "mal:57557").metaId, "mal:57557")
        // (nor does it fill anything in on the right page)
        XCTAssertFalse(TitleIdentity.fills(details("mal:57557", "kitsu:48322:1"), own: beyblade, id: "mal:57557"))
        XCTAssertTrue(TitleIdentity.fills(details("mal:57557", "kitsu:48322:1"), own: details("kitsu:48322", "kitsu:48322:1"), id: "mal:57557"))
        // (also when it says elsewhere on it which id it was asked for)
        XCTAssertFalse(TitleIdentity.fills(details("mal:57557", "kitsu:48322:1"), own: details("kitsu:13510", "kitsu:13510:1", ids: ["kitsu:13510", "mal:57557"]), id: "mal:57557"))
        XCTAssertTrue(TitleIdentity.fills(details("tt0388629", "tt0388629:1:1"), own: beyblade, id: "tt0388629"))
        let waiting = TitleIdentity.shown(beyblade, own: nil, ownSettled: false, id: "mal:57557")
        XCTAssertNil(waiting.title)
        XCTAssertNil(waiting.resumeVideoId)
        XCTAssertEqual(waiting.state, .loading)
        XCTAssertTrue(waiting.videos.isEmpty)
    }

    // MARK: - Not out yet

    func testThePageKnowsWhetherItsOut() {
        let core = Details([
            "state": "Ready", "selected": ["metaPath": ["type": "movie", "id": "mal:63136"]],
            "meta": ["id": "mal:63136", "type": "movie", "name": "Kaiju", "year": "2027", "released": "2027-01-01T00:00:00.000Z"],
        ])
        XCTAssertEqual(core.released, "2027-01-01T00:00:00.000Z")
        XCTAssertNil(core.status)
        XCTAssertEqual(Details(["state": "Ready", "meta": ["id": "mal:63136", "status": "Not yet aired"]]).status, "Not yet aired")
        XCTAssertTrue(ReleaseBadge(["label": "Coming Mar 5", "kind": "UPCOMING"]).upcoming)
        XCTAssertFalse(ReleaseBadge(["label": "In theaters", "tone": "AMBER", "kind": "IN_THEATERS"]).upcoming)
    }

    // MARK: - Season packs

    func testAPacksFilesGoWhereTheyBelong() {
        func video(_ id: String, season: Int? = nil, watched: Bool = false) -> Video {
            Video(VeraShared.object(["id": id, "title": "File \(id)", "season": season, "episode": nil, "watched": watched]))
        }
        func file(_ id: String, _ season: Int?, _ episode: Int?) -> PackFile {
            PackFile(VeraShared.object(["id": id, "season": season, "episode": episode]))
        }
        let files = [video("c"), video("special"), video("a", watched: true), video("b"), video("a"), video("new")]
        let packed = TitleWords.packed(files, as: [file("a", 1, 1), file("b", 1, 2), file("gone", 1, 3), file("c", 2, 1), file("special", 0, nil)])
        XCTAssertEqual(packed.map(\.id), ["a", "b", "c", "special", "new"])
        XCTAssertEqual(packed.map(\.season), [1, 1, 2, 0, 1])
        XCTAssertEqual(packed.map(\.episode), [1, 2, 1, nil, nil])
        // (what's watched and what it's called are still the addon's)
        XCTAssertTrue(packed[0].watched)
        XCTAssertEqual(packed[0].title, "File a")
        XCTAssertEqual(TitleWords.packed(files, as: []).map(\.id), ["c", "special", "a", "b", "new"])
    }

    // MARK: - A show's two tabs

    func testTheOtherTabIsWhereItWasLeftOnceTheBarIsPinned() {
        // (what's over the tabs shows: it stays put)
        XCTAssertNil(TitleTabRules.target(now: 100, pinAt: 400, kept: 900))
        XCTAssertEqual(TitleTabRules.target(now: 400, pinAt: 400, kept: nil), 400)
        XCTAssertEqual(TitleTabRules.target(now: 1200, pinAt: 400, kept: nil), 400)
        XCTAssertEqual(TitleTabRules.target(now: 1200, pinAt: 400, kept: 900), 900)
        // (left before the bar was pinned: at its start, or the bar would come loose)
        XCTAssertEqual(TitleTabRules.target(now: 1200, pinAt: 400, kept: 80), 400)
    }

    // MARK: - TitleDownloadRules (SeasonBar, VeraDetailActions.kt)

    func testASeasonOffersWhatIsLeftToDownload() {
        func video(_ n: Int, upcoming: Bool = false) -> Video { Video(["id": "a:2:\(n)", "title": "Name \(n)", "season": 2, "episode": n, "upcoming": upcoming]) }
        let videos = [video(1), video(2), video(3), video(4, upcoming: true)]
        func season(_ states: [String: Downloads.Item.State]) -> TitleDownloadRules.Season? { TitleDownloadRules.season(videos) { states[$0] } }

        XCTAssertEqual(season([:])?.missing, ["a:2:1", "a:2:2", "a:2:3"])
        XCTAssertEqual(season([:])?.label, "Download season")
        // (one that failed is asked for again; one that waits or is paused isn't)
        let some = season(["a:2:1": .failed, "a:2:2": .paused, "a:2:3": .waiting])
        XCTAssertEqual(some?.missing, ["a:2:1"])
        XCTAssertEqual(some?.label, "Download the other 1")
        XCTAssertEqual(season(["a:2:1": .done, "a:2:2": .done, "a:2:3": .downloading])?.label, "Season downloaded")
        // (nothing is out yet)
        XCTAssertNil(TitleDownloadRules.season([video(4, upcoming: true)]) { _ in nil })

        XCTAssertEqual(TitleDownloadRules.detail(season: 2, count: 3), "Season 2 · 3 episodes")
        XCTAssertEqual(TitleDownloadRules.detail(season: nil, count: 1), "Episodes · 1 episode")
        XCTAssertEqual(TitleDownloadRules.detail(of: video(3)), "S2 E3 · Name 3")
        XCTAssertEqual(TitleDownloadRules.detail(of: Video(["id": "b", "title": "Special"])), "Special")
    }

    func testADownloadInAWordAndInALine() {
        XCTAssertEqual(TitleDownloadRules.word(.downloading, progress: 0.616), "62%")
        XCTAssertEqual(TitleDownloadRules.word(.waiting, progress: 0), "Waiting")
        XCTAssertEqual(TitleDownloadRules.word(.done, progress: 1), "Saved")
        XCTAssertEqual(TitleDownloadRules.line(.paused, progress: 0.45), "Paused · 45%")
        XCTAssertEqual(TitleDownloadRules.line(.failed, progress: 0.1), "Download failed")
    }

    func testASwipeGoesOverPastHalfOrWithAFlick() {
        func goes(_ drag: CGFloat, _ side: CGFloat, _ velocity: CGFloat = 0) -> Bool { TitleTabRules.goes(drag: drag, side: side, width: 400, velocity: velocity) }
        XCTAssertFalse(goes(-199, -1))
        XCTAssertTrue(goes(-201, -1))
        XCTAssertTrue(goes(201, 1))
        XCTAssertTrue(goes(-30, -1, -900))
        // (flicked back, also from past half)
        XCTAssertFalse(goes(-300, -1, 900))
        XCTAssertFalse(goes(0, -1, -900))
        XCTAssertFalse(TitleTabRules.goes(drag: 10, side: 1, width: 0, velocity: 900))
    }

    @MainActor
    func testTheTabsFollowTheFingerAndTheBarStays() {
        let tabs = TitleTabs()
        tabs.room(400)
        tabs.placed(at: 500, under: 100)
        tabs.scrolled(to: 200)
        XCTAssertFalse(tabs.pinned)
        // (nothing on that side: the swipe is Back's)
        XCTAssertNil(tabs.beside(1))
        XCTAssertEqual(tabs.beside(-1), .extras)

        tabs.scrolled(to: 1000)
        XCTAssertTrue(tabs.pinned)
        tabs.begin(.extras)
        XCTAssertTrue(tabs.quiet)
        XCTAssertNil(tabs.beside(-1))
        tabs.move(-100)
        XCTAssertEqual(tabs.progress, 0.25)
        XCTAssertEqual(tabs.x(.episodes), -100)
        XCTAssertEqual(tabs.x(.extras), 300)
        XCTAssertEqual(tabs.drop, 600)
        // (not past its own place, nor the other way)
        tabs.move(-900)
        XCTAssertEqual(tabs.x(.extras), 0)
        tabs.move(50)
        XCTAssertEqual(tabs.x(.episodes), 0)
        tabs.end(velocity: 0, calm: true)
        XCTAssertEqual(tabs.selected, .episodes)
        XCTAssertNil(tabs.coming)

        tabs.go(to: .extras, calm: true)
        XCTAssertEqual(tabs.selected, .extras)
        XCTAssertEqual(tabs.progress, 1)
        XCTAssertEqual(tabs.x(.extras), 0)
        tabs.scrolled(to: 400)
        XCTAssertTrue(tabs.pinned)
        // (back where the episodes were left)
        tabs.begin(.episodes)
        XCTAssertEqual(tabs.drop, -600)
        tabs.move(300)
        XCTAssertEqual(tabs.progress, 0.25)
        tabs.end(velocity: 0, calm: true)
        XCTAssertEqual(tabs.selected, .episodes)
        tabs.reset()
        XCTAssertEqual(tabs.drop, 0)
    }

    // MARK: - Who may open it

    func testAKidsProfileWaitsForAnAnswerAndEitherNoIsANo() {
        let yes = TitleAccess(["block": "no", "viewer": "Robin"])
        let no = TitleAccess(["block": "yes", "viewer": "Robin"])
        let unread = TitleAccess(["viewer": "Robin"])
        let ready = Details(["state": "Ready"])
        let readyYes = Details(["state": "Ready", "vera": ["block": "no", "viewer": "Robin"] as JSON])
        let readyNo = Details(["state": "Ready", "vera": ["block": "yes", "viewer": "Robin"] as JSON])
        let readyUnread = Details(["state": "Ready", "vera": ["block": "pending", "viewer": "Robin"] as JSON])

        XCTAssertEqual(TitleAccess.block(details: nil, access: nil, kids: true), "pending")
        XCTAssertEqual(TitleAccess.block(details: ready, access: nil, kids: true), "pending")
        XCTAssertEqual(TitleAccess.block(details: nil, access: unread, kids: true), "pending")
        XCTAssertNil(TitleAccess.block(details: nil, access: yes, kids: true))
        XCTAssertNil(TitleAccess.block(details: readyYes, access: nil, kids: true))
        XCTAssertEqual(TitleAccess.block(details: readyYes, access: no, kids: true), "yes")
        XCTAssertEqual(TitleAccess.block(details: readyNo, access: yes, kids: true), "yes")
        // (still being looked up when it was asked: the page's details say so later, and that counts)
        XCTAssertNil(TitleAccess.block(details: readyYes, access: unread, kids: true))
        XCTAssertEqual(TitleAccess.block(details: readyNo, access: unread, kids: true), "yes")
        XCTAssertEqual(TitleAccess.block(details: readyUnread, access: yes, kids: true), "pending")
        XCTAssertEqual(TitleAccess.block(details: readyUnread, access: no, kids: true), "yes")
        // (anyone else's page opens at once, but a no is still one)
        XCTAssertNil(TitleAccess.block(details: nil, access: nil, kids: false))
        XCTAssertEqual(TitleAccess.block(details: nil, access: no, kids: false), "yes")
    }

    func testAKidsPageLeftAndComeBackToWaitsForANewAnswer() {
        let page = "robin:1|tt99999902"
        let ready = Details(["state": "Ready", "selected": ["metaPath": ["id": "tt99999902"], "streamPath": ["id": "tt99999902"]] as JSON])
        let yes = TitleAccess(["block": "no", "viewer": "Robin"])
        func block(_ memory: TitleMemory, _ page: String, kids: Bool?) -> String? {
            TitleAccess.block(details: memory.details(page: page), access: memory.access(page: page), kids: TitleMemory.closed(kids: kids, cacheViewer: nil))
        }

        var memory = TitleMemory()
        XCTAssertEqual(block(memory, page, kids: true), "pending")
        memory.saw(ready, page: page, kids: true)
        memory.heard(yes, page: page)
        XCTAssertNil(block(memory, page, kids: true))
        memory.left(kids: true)
        XCTAssertNil(memory.details(page: page))
        XCTAssertEqual(block(memory, page, kids: true), "pending")
        // (the episode they were on opens nothing)
        XCTAssertEqual(memory.videoId(page: page), "tt99999902")
        memory.heard(TitleAccess(["block": "yes", "viewer": "Robin"]), page: page)
        XCTAssertEqual(block(memory, page, kids: true), "yes")

        // nobody said to be watching yet: the same
        memory = TitleMemory()
        memory.saw(ready, page: "|tt99999902", kids: nil)
        memory.heard(yes, page: "|tt99999902")
        XCTAssertNil(memory.details(page: "|tt99999902"))
        memory.left(kids: nil)
        XCTAssertEqual(block(memory, "|tt99999902", kids: nil), "pending")
    }

    func testAnyoneElsesPageStaysAsItWasLeftButOnlyTheirs() {
        let sams = "sam:0|tt99999902"
        var memory = TitleMemory()
        memory.saw(Details(["state": "Ready"]), page: sams, kids: false)
        memory.heard(TitleAccess(["block": "no", "hidden": false]), page: sams)
        memory.left(kids: false)
        XCTAssertNotNil(memory.details(page: sams))
        XCTAssertNotNil(memory.access(page: sams))
        // (another viewer, another title, or Sam's profile made a kids one since)
        for other in ["robin:0|tt99999902", "sam:0|tt99999906", "sam:1|tt99999902"] {
            XCTAssertNil(memory.details(page: other))
            XCTAssertNil(memory.access(page: other))
            XCTAssertNil(memory.videoId(page: other))
        }
        memory.change(page: "robin:0|tt99999902") { $0.hidden = true }
        XCTAssertEqual(memory.access(page: sams)?.hidden, false)
        memory.change(page: sams) { $0.hidden = true }
        XCTAssertEqual(memory.access(page: sams)?.hidden, true)

        // (offline, the last one known to be watching counts; nobody known is closed)
        XCTAssertFalse(TitleMemory.closed(kids: nil, cacheViewer: "sam:0"))
        XCTAssertTrue(TitleMemory.closed(kids: nil, cacheViewer: "robin:1"))
        XCTAssertTrue(TitleMemory.closed(kids: nil, cacheViewer: nil))
        XCTAssertTrue(TitleMemory.closed(kids: true, cacheViewer: "sam:0"))
    }

    /** "Marked as watched" is only said when it was, and never to the next viewer */
    @MainActor
    func testWhatWasntKeptIsntSaidToBe() {
        let stremio = Stremio()
        stremio.viewer = Viewer(id: "sam", name: "Sam")
        let stamp = stremio.titleViewerStamp()
        XCTAssertEqual(stremio.marked(["ok": true] as JSON, nil, true, for: "sam", stamp: stamp), .done)
        XCTAssertEqual(stremio.marked(["ok": false] as JSON, nil, true, for: "sam", stamp: stamp), .failed)
        XCTAssertEqual(stremio.marked(nil, nil, true, for: "sam", stamp: stamp), .failed)
        stremio.viewer = Viewer(id: "robin", name: "Robin")
        XCTAssertEqual(stremio.marked(["ok": true] as JSON, nil, true, for: "sam", stamp: stamp), .gone)
        XCTAssertEqual(stremio.marked(nil, nil, true, for: "sam", stamp: stamp), .gone)
    }

    // MARK: - An episode under its season's own series

    private final class SplitEngine: SharedEngine, @unchecked Sendable {
        let isHere = true
        func ask(_ name: String, _ args: String) async -> String? {
            name == "splitEpisode" ? "{\"id\":\"tt99999913\",\"videoId\":\"tt99999913:1:4\"}" : nil
        }
        func listen(_ name: String, _ args: String) -> AsyncStream<String> { AsyncStream { $0.finish() } }
        func tell(_ name: String, _ args: String) {}
    }

    @MainActor
    func testAnEpisodeNobodyHasIsAskedUnderItsSeasonsSeriesOnce() async {
        func answer(_ video: String) -> Details {
            Details(["state": "Ready", "selected": ["metaPath": ["id": "tt99999912"], "streamPath": ["id": video]] as JSON])
        }
        let stremio = Stremio(), shared = VeraShared(SplitEngine())
        // (what its own page says while it starts would take the made-up title away)
        stremio.page.onReady = nil
        stremio.page.onGone = nil
        stremio.page.onState = nil
        stremio.page.onPageEvent = nil
        stremio.viewer = Viewer(id: "sam", name: "Sam")
        stremio.details = answer("tt99999912:5:4")
        // (no page answers here: what it asked is what counts)
        let asking = Task { await stremio.openSplitStreams(show: "tt99999912", videoId: "tt99999912:5:4", shared: shared) }
        for _ in 0..<300 where stremio.titleLane.streamAlias == nil { try? await Task.sleep(for: .milliseconds(10)) }
        asking.cancel()
        XCTAssertEqual(stremio.titleLane.streamAlias, StreamAlias(show: "tt99999912", split: "tt99999913:1:4", parent: "tt99999912:5:4"))

        // the page goes on showing the show's own episode
        stremio.details = answer("tt99999913:1:4")
        XCTAssertEqual(stremio.shownVideoId, "tt99999912:5:4")
        let again = await stremio.openSplitStreams(show: "tt99999912", videoId: "tt99999912:5:4", shared: shared)
        XCTAssertFalse(again)
    }

    func testASeasonOfItsOwnOpensWhereTheyWereInIt() throws {
        let id = "tt99999913"
        let watching = Continue(title: Title(id: id, type: "series", name: "Night Line"), progress: 0.4, videoId: "\(id):1:2", newEpisodes: 0)
        let library = [LibraryItem(id: id, type: "series", name: "Night Line", savedVideoId: "\(id):1:3")]
        XCTAssertEqual(TitleOpening.savedEpisode(of: id, watching: [watching], library: library), "\(id):1:2")
        XCTAssertEqual(TitleOpening.savedEpisode(of: id, watching: [], library: library), "\(id):1:3")
        XCTAssertNil(TitleOpening.savedEpisode(of: id, watching: [], library: nil))
    }

    // MARK: - Opened at a season

    func testOpensOnTheSeasonItWasOpenedAt() {
        let videos = ["1:1", "1:2", "7:1"].map { Video(["id": "tt99999911:\($0)"]) }
        var ref = TitleRef(type: "series", id: "tt99999911")
        XCTAssertNil(ref.videoId)
        XCTAssertNil(TitleOpening.episode(ref, in: videos))

        ref.videoId = "tt99999911:7:1"
        XCTAssertEqual(TitleOpening.episode(ref, in: videos)?.id, "tt99999911:7:1")
        // (nothing to look in yet, or an episode the show doesn't have)
        XCTAssertNil(TitleOpening.episode(ref, in: []))
        ref.videoId = "tt99999911:9:1"
        XCTAssertNil(TitleOpening.episode(ref, in: videos))
        // (Play on a season's card starts that season; a plain Play goes by where they are in the show)
        ref.videoId = "tt99999911:7:1"
        ref.play = true
        XCTAssertEqual(TitleOpening.episode(ref, in: videos)?.id, "tt99999911:7:1")
        ref.videoId = nil
        XCTAssertNil(TitleOpening.episode(ref, in: videos))
    }

    // MARK: - MoreSheetRules & TitleWords

    func testMoreSheetRowsAndDividers() {
        let rows = MoreSheetRules.rows(canCategorise: true, canAllow: true, canHide: true)
        XCTAssertEqual(rows, [.watched, .category, .reviews, .allowKids, .infoCredits, .share, .hide])
        XCTAssertEqual(MoreSheetRules.rows(rating: true, canCategorise: true, canAllow: false, canHide: false).prefix(3), [.watched, .rating, .category])
        XCTAssertFalse(MoreSheetRules.dividerBefore(rows, at: 0))
        XCTAssertTrue(MoreSheetRules.dividerBefore(rows, at: 1))
        XCTAssertFalse(MoreSheetRules.dividerBefore(rows, at: 2))
        XCTAssertTrue(MoreSheetRules.dividerBefore(rows, at: 6))
        XCTAssertEqual(
            MoreSheetRules.rows(canCategorise: false, trailer: true, otherApp: true, canAllow: false, canHide: false),
            [.watched, .reviews, .trailer, .otherApp, .infoCredits, .share]
        )
        XCTAssertEqual(MoreSheetRules.watchedLabel(false), "Mark as watched")
        XCTAssertEqual(MoreSheetRules.watchedLabel(true), "Mark as not watched")
        XCTAssertEqual(MoreSheetRules.meta(type: "movie", year: "2025", runtime: "148 min"), "Film · 2025 · 2h 28m")
        XCTAssertEqual(MoreSheetRules.meta(type: "series", year: "2021-", runtime: "52min"), "Series · 2021- · 52m")
    }

    func testShortRuntimeAndFormatting() {
        XCTAssertEqual(TitleWords.shortRuntime("107 min"), "1h 47m")
        XCTAssertEqual(TitleWords.shortRuntime("120 min"), "2h")
        XCTAssertEqual(TitleWords.shortRuntime("52min"), "52m")
        XCTAssertEqual(TitleWords.shortRuntime("2h 28min"), "2h 28m")
        XCTAssertEqual(TitleWords.seasonName(nil), "Episodes")
        XCTAssertEqual(TitleWords.seasonName(0), "Specials")
        XCTAssertEqual(TitleWords.seasonName(2), "Season 2")
        XCTAssertEqual(TitleWords.seasonsHeading([1, 2, 3]), "3 Seasons")
        XCTAssertEqual(TitleWords.seasonsHeading([1]), "1 Season")
        XCTAssertEqual(TitleWords.seasonsHeading([1, 2, 0]), "2 Seasons + Specials")
        XCTAssertEqual(TitleWords.seasonsHeading([0]), "Specials")
        XCTAssertEqual(TitleWords.remainingText(resumeMs: 1_200_000, durationMs: 3_120_000), "32m left")
        XCTAssertEqual(TitleWords.remainingText(resumeMs: 600_000, durationMs: 5_400_000), "1h 20m left")
        XCTAssertTrue(TitleWords.episodeUnnamed(Video(["id": "a:1:1", "title": ""])))
        XCTAssertTrue(TitleWords.episodeUnnamed(Video(["id": "a:1:1", "title": "Episode 12"])))
        XCTAssertFalse(TitleWords.episodeUnnamed(Video(["id": "a:1:1", "title": "Platform Nine"])))
    }

    func testScoresInOrderWithTheirMarks() {
        let scores = ["tomatoes": "91%", "metacritic": "78", "tmdb": "7.1", "imdb": "1.0"].map { Score(source: $0.key, name: $0.key, note: "", value: $0.value, votes: 0, url: nil) }
        let all = TitleRating.all(imdb: "8.1", tmdb: nil, scores: scores)
        XCTAssertEqual(all.map(\.short), ["IMDb", "RT", "MC", "TMDB"])
        XCTAssertEqual(all.map(\.value), ["8.1", "91%", "78", "7.1"])
        XCTAssertEqual(all[1].mark, "vera_rating_rt_fresh")
        let rotten = TitleRating.all(imdb: nil, tmdb: "6.0", scores: [Score(source: "tomatoes", name: "", note: "", value: "41%", votes: 0, url: nil)])
        XCTAssertEqual(rotten.map(\.mark), ["vera_rating_rt_rotten", "vera_rating_tmdb"])
    }

    func testEpisodeWordsAndWhatFillsThem() {
        XCTAssertEqual(TitleWords.episodeLine(Video(["id": "a:2:3", "title": "Signal Failure", "season": 2, "episode": 3])), "S2 E3 · Signal Failure")
        XCTAssertEqual(TitleWords.episodeLine(Video(["id": "a:2:3", "title": "", "season": 2, "episode": 3])), "S2 E3")
        XCTAssertEqual(TitleWords.episodeLine(Video(["id": "a", "title": "Signal Failure"])), "Signal Failure")

        let bare = Video(["id": "a:1:1", "title": "Episode 1", "watched": true])
        let named = Video(["id": "a:1:2", "title": "Night Shift", "thumbnail": "own"])
        let found = [
            "a:1:1": Video(["id": "a:1:1", "title": "Platform Nine", "thumbnail": "new"]),
            "a:1:2": Video(["id": "a:1:2", "title": "Other", "thumbnail": "new"]),
        ]
        let filled = TitleWords.filled([bare, named], with: found)
        XCTAssertEqual(filled.map(\.title), ["Platform Nine", "Night Shift"])
        XCTAssertEqual(filled.map(\.thumbnail), ["new", "own"])
        // (what's watched is the page's to say)
        XCTAssertEqual(filled.map(\.watched), [true, false])
    }

    func testADigitalReleaseIsNewsForHalfAYear() throws {
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-07-01T00:00:00Z"))
        XCTAssertTrue(TitleWords.recent("2026-06-01", now: now))
        XCTAssertTrue(TitleWords.recent("2026-09-01", now: now))
        XCTAssertFalse(TitleWords.recent("2025-12-01", now: now))
        XCTAssertFalse(TitleWords.recent("soon", now: now))
    }

    @MainActor
    func testCategoriesAreOnlyTheirOwnViewers() {
        let comfort: JSON = ["id": "c1", "name": "Comfort", "ids": ["tt99999901"]]
        let answer: JSON = ["viewer": "sam", "list": [comfort]]
        XCTAssertEqual(Stremio.categories(answer, of: "sam", now: "sam")?.map(\.name), ["Comfort"])
        XCTAssertNil(Stremio.categories(answer, of: "sam", now: "robin"))
        XCTAssertNil(Stremio.categories(answer, of: "robin", now: "robin"))
        XCTAssertNil(Stremio.categories(nil, of: "sam", now: "sam"))
        // (an answer without a list isn't "none": saved over, all of them would be gone)
        XCTAssertNil(Stremio.categories(["viewer": "sam"] as JSON, of: "sam", now: "sam"))
        XCTAssertNil(Stremio.categories(["viewer": "sam", "list": NSNull()] as JSON, of: "sam", now: "sam"))
        XCTAssertEqual(Stremio.categories(["viewer": "sam", "list": [Any]()] as JSON, of: "sam", now: "sam")?.count, 0)
    }

    func testCategoryValidationAndWords() {
        let existing = [LibraryCategory(id: "c1", name: "Comfort", ids: ["tt99999901"])]
        XCTAssertEqual(TitleWords.categoryNameProblem("   ", existing: existing), "Give it a name.")
        XCTAssertEqual(TitleWords.categoryNameProblem(String(repeating: "a", count: 41), existing: existing), "Use 40 characters or fewer.")
        XCTAssertEqual(TitleWords.categoryNameProblem("default", existing: existing), "Default is the tab for titles in no category.")
        XCTAssertEqual(TitleWords.categoryNameProblem("comfort", existing: existing), "You already have “comfort”.")
        XCTAssertNil(TitleWords.categoryNameProblem("comfort", existing: existing, renaming: "c1"))
        XCTAssertNil(TitleWords.categoryNameProblem("Sci-Fi", existing: existing))

        XCTAssertEqual(TitleWords.categoryPickWords(titleName: "The Long Orbit", names: ["Comfort"], joinedList: false), "The Long Orbit added to Comfort")
        XCTAssertEqual(TitleWords.categoryPickWords(titleName: "The Long Orbit", names: ["Comfort"], joinedList: true), "The Long Orbit added to My List and Comfort")
        XCTAssertEqual(TitleWords.categoryPickWords(titleName: "The Long Orbit", names: ["A", "B"], joinedList: true), "The Long Orbit added to My List and 2 categories")
        XCTAssertEqual(TitleWords.categoryPickWords(titleName: "The Long Orbit", names: [], joinedList: false), "The Long Orbit taken out of every category")

        XCTAssertTrue(TitleWords.canCategorise(Title(id: "tt99999901", type: "movie", name: "A"), viewerId: "main"))
        XCTAssertFalse(TitleWords.canCategorise(Title(id: "tt99999901", type: "movie", name: "A"), viewerId: nil))
        XCTAssertFalse(TitleWords.canCategorise(Title(id: "tt99999901", type: "channel", name: "A"), viewerId: "main"))
    }

    // MARK: - One title open at a time

    func testAPageAsksAgainOnlyOnceItsAloneAndAnotherWasAskedFor() {
        let first = UUID(), second = UUID()
        var pages = TitlePages()
        pages.appear(first)
        pages.ask("a")
        XCTAssertFalse(pages.mustAsk(first, "a"))

        // another opens over it
        pages.appear(second)
        pages.ask("b")
        XCTAssertFalse(pages.mustAsk(first, "a"))
        pages.leave(first)
        XCTAssertFalse(pages.mustAsk(first, "a"))
        XCTAssertFalse(pages.mustAsk(second, "b"))

        // a swipe back, let go halfway: nobody asks
        pages.appear(first)
        XCTAssertFalse(pages.mustAsk(first, "a"))
        pages.leave(first)
        XCTAssertFalse(pages.mustAsk(second, "b"))

        // all the way
        pages.appear(first)
        pages.leave(second)
        XCTAssertTrue(pages.mustAsk(first, "a"))
        pages.ask("a")
        XCTAssertFalse(pages.mustAsk(first, "a"))
    }

    // MARK: - "How was it?" (RatingBarSpec.lean, RatingVisitTest.kt)

    @MainActor
    private final class Asked {
        var kinds: [String] = []
        var answer: ThumbAnswer? = ThumbAnswer(choice: nil, ignored: 0)

        func visit() async -> ThumbVisit {
            let visit = ThumbVisit { [self] kind in
                kinds.append(kind)
                if kind == "rating" || kind == "ratingIgnored" { return answer }
                return ThumbAnswer(choice: Thumb.allCases.first { $0.signal == kind }, ignored: 0)
            }
            await visit.read()
            return visit
        }
    }

    @MainActor
    func testTheThumbsComeOnlyForAFinishedTitleNotRatedYet() async {
        for choice in [nil, Thumb.up, Thumb.down] {
            for ignored in 0...3 {
                let asked = Asked()
                asked.answer = ThumbAnswer(choice: choice, ignored: ignored)
                let visit = await asked.visit()
                visit.offer(finished: false)
                XCTAssertFalse(visit.showing)
                visit.offer(finished: true)
                XCTAssertEqual(visit.showing, choice == nil && ignored < 3)
            }
        }
    }

    @MainActor
    func testLettingTheQuestionPassCountsOnce() async {
        let visit = await Asked().visit()
        visit.offer(finished: true)
        XCTAssertTrue(visit.close())
        XCTAssertTrue(visit.closing)
        XCTAssertFalse(visit.close())
        visit.finishClose()
        visit.offer(finished: true)
        XCTAssertFalse(visit.showing)
    }

    @MainActor
    func testMarkingAsWatchedAsksAgainAndTakingItBackStopsIt() async {
        let asked = Asked()
        asked.answer = ThumbAnswer(choice: nil, ignored: 3)
        let visit = await asked.visit()
        visit.close()
        visit.markWatched(true)
        visit.reveal()
        XCTAssertTrue(visit.showing)
        XCTAssertFalse(visit.close())
        visit.markWatched(true)
        visit.markWatched(false)
        visit.reveal()
        XCTAssertFalse(visit.showing)
    }

    @MainActor
    func testBackOnThePageMayAskAgainUntilItWasLetPassThreeTimes() async {
        let visit = await Asked().visit()
        for _ in 0..<3 {
            visit.offer(finished: true)
            XCTAssertTrue(visit.showing)
            visit.leave()
            // (gone: nothing asks on a page that isn't there)
            visit.offer(finished: true)
            XCTAssertFalse(visit.showing)
            visit.back()
        }
        visit.offer(finished: true)
        XCTAssertFalse(visit.showing)
    }

    @MainActor
    func testThePlayerOverThePageIsntAVisitThatEnded() async {
        let visit = await Asked().visit()
        // (nothing was left: `back` changes nothing, and a question they let pass stays closed)
        visit.back()
        visit.offer(finished: true)
        XCTAssertTrue(visit.showing)
        visit.close()
        visit.back()
        visit.offer(finished: true)
        XCTAssertFalse(visit.showing)
    }

    @MainActor
    func testMarkingAsWatchedReadsAnAnswerThatDidntCome() async throws {
        let asked = Asked()
        asked.answer = nil
        let visit = await asked.visit()
        XCTAssertTrue(visit.failed)
        asked.answer = ThumbAnswer(choice: nil, ignored: 0)
        visit.markWatched(true)
        for _ in 0..<50 where visit.saved == nil { try await Task.sleep(for: .milliseconds(20)) }
        visit.reveal()
        XCTAssertTrue(visit.showing)
        XCTAssertEqual(asked.kinds, ["rating", "rating"])
    }

    @MainActor
    func testAThumbTappedAgainIsTakenBack() async {
        let asked = Asked()
        let visit = await asked.visit()
        await visit.choose(.up, fromBar: true)
        XCTAssertEqual(asked.kinds, ["rating"])
        visit.offer(finished: true)
        await visit.choose(.up, fromBar: true)
        XCTAssertEqual(visit.confirming, .up)
        // (the other one isn't there any more)
        await visit.choose(.down, fromBar: true)
        XCTAssertEqual(visit.saved?.choice, .up)
        await visit.choose(.up, fromBar: true)
        XCTAssertNil(visit.saved?.choice)
        XCTAssertEqual(asked.kinds, ["rating", "like", "clearLike"])
        XCTAssertFalse(visit.close())
    }

    // MARK: - People and companies

    /** Search's people and studios open these same pages */
    func testWhoSearchMeans() {
        XCTAssertEqual(PersonRef(SearchPersonShortcut(tmdbId: 201, name: "Ada Moreau", role: "Actor")), PersonRef(name: "Ada Moreau", id: 201))
        XCTAssertEqual(PersonRef(SearchPersonShortcut(name: "Ada Moreau")), PersonRef(name: "Ada Moreau", id: nil))

        let company = BrowseGrid(["type": "movie", "preset": "Northstar", "base": ["company": 301, "brand": ["kind": "studio", "name": "Northstar"]]])
        XCTAssertEqual(StudioRef(company), StudioRef(name: "Northstar", id: 301))
        let network = BrowseGrid(["type": "series", "preset": "Harbour TV", "base": ["network": 302, "brand": ["kind": "network", "name": "Harbour TV"]]])
        XCTAssertEqual(StudioRef(network), StudioRef(name: "Harbour TV", id: 302, network: true))
        // A mood, a person and plain Browse are no studio's
        XCTAssertNil(StudioRef(BrowseGrid(["type": "all", "preset": "Cozy", "base": ["mood": ["id": "cozy"]]])))
        XCTAssertNil(StudioRef(BrowseGrid(["type": "all"])))
    }

    @MainActor
    func testWhatACardSaysOfSomeone() {
        let alive = PersonInfo(["name": "Ada Moreau", "department": "Acting", "birthday": "1987-04-02", "place": "Croix-Rousse, Lyon, Rhone, France"])
        XCTAssertEqual(PersonView.lines(alive).last, "Known for: Acting")
        XCTAssertTrue(PersonView.lines(alive)[0].hasPrefix("Born "))
        XCTAssertTrue(PersonView.lines(alive)[0].hasSuffix(" · Croix-Rousse, France"))
        XCTAssertEqual(PersonView.lines(PersonInfo(["name": "Ada Moreau"])), [])

        let ref = StudioRef(name: "Night Ferry Pictures", id: 301)
        XCTAssertEqual(StudioView.lines(ref, StudioInfo(["headquarters": "Bristol, England", "country": "GB"])), ["Bristol, England · GB", "Films and series from Night Ferry Pictures"])
        XCTAssertEqual(StudioView.lines(StudioRef(name: "Channel North", id: 302, network: true), nil), ["Series on Channel North"])
        XCTAssertEqual(TitleWords.initials("Ada van der Moreau"), "AM")
        XCTAssertEqual(TitleWords.initials("Mika"), "M")
        XCTAssertEqual(TitleWords.initials(""), "")
    }

    func testOnlyYouTubesOwnIdsGoInAnAddress() {
        XCTAssertEqual(TitleClip(["key": "AbC_-123456"]).link?.absoluteString, "https://www.youtube.com/watch?v=AbC_-123456")
        XCTAssertNil(TitleClip(["key": "../evil?x=1"]).link)
        XCTAssertNil(TitleClip(["key": ""]).picture)
        // (the trailer in More goes by the same)
        XCTAssertNotNil(TitleClip.address("AbC_-123456"))
        XCTAssertNil(TitleClip.address("AbC_-123456&list=1"))
    }

    // MARK: - StreamListRules

    func testStreamSortingAndFiltering() {
        let s0 = StreamOption(0, ["res": 1080, "provider": "A", "instant": true, "size": 5e9, "seeds": 10, "veraRank": 2.0, "filename": "Alpha.1080p.mkv"])
        let s1 = StreamOption(1, ["res": 2160, "provider": "B", "instant": false, "size": 20e9, "seeds": 50, "veraRank": 5.0, "filename": "Beta.2160p.mkv"])
        let s2 = StreamOption(2, ["res": 720, "provider": "A", "instant": true, "size": 1e9, "seeds": 200, "veraRank": 1.0, "filename": "Gamma.720p.mkv"])
        let all = [s0, s1, s2]

        XCTAssertEqual(StreamListRules.sort(all, by: .match).map(\.index), [1, 0, 2])
        XCTAssertEqual(StreamListRules.sort(all, by: .best).map(\.index), [1, 0, 2])
        XCTAssertEqual(StreamListRules.sort(all, by: .seeds).map(\.index), [2, 1, 0])
        XCTAssertEqual(StreamListRules.sort(all, by: .largest).map(\.index), [1, 0, 2])
        XCTAssertEqual(StreamListRules.sort(all, by: .smallest).map(\.index), [2, 0, 1])
        XCTAssertEqual(StreamListRules.sort(all, by: .addon).map(\.index), [0, 1, 2])
        XCTAssertEqual(StreamListRules.sort(all, by: .match, quality: "1080p").map(\.index), [0])
        XCTAssertEqual(StreamListRules.sort(all, by: .match, provider: "A", instantOnly: true).map(\.index), [0, 2])
        XCTAssertEqual(StreamListRules.qualities(all), ["4K", "1080p", "720p"])
        XCTAssertEqual(StreamListRules.providers(all), ["A", "B"])
        XCTAssertTrue(StreamListRules.canHideFile(s0))
        XCTAssertFalse(StreamListRules.canHideFile(StreamOption(3, ["filename": "ab"])))
    }

    // MARK: - White logo rules (TitleLogoInk)

    func testLogoInkDecisions() {
        XCTAssertEqual(TitleLogoInk.decide(dark: false, edged: false, paints: false), .asIs)
        XCTAssertEqual(TitleLogoInk.decide(dark: true, edged: true, paints: true), .asIs)
        XCTAssertEqual(TitleLogoInk.decide(dark: true, edged: false, paints: true), .painted)
        XCTAssertEqual(TitleLogoInk.decide(dark: true, edged: false, paints: false), .written)
    }

    func testLogoInkMeasurePlainDarkLettersSolidPlateAndWhiteLogo() {
        // 1. Solid dark rectangle plate (60 x 30) -> single solid block, low outline ratio, not apart -> .written
        var plate = [UInt8](repeating: 0, count: 60 * 30 * 4)
        for i in 0..<(60 * 30) {
            plate[i * 4] = 15
            plate[i * 4 + 1] = 15
            plate[i * 4 + 2] = 15
            plate[i * 4 + 3] = 255
        }
        let plateInk = TitleLogoInk.measure(rgba: plate, width: 60, height: 30)
        XCTAssertNotNil(plateInk)
        XCTAssertEqual(plateInk?.look, .written)

        // 2. Two separated dark letter blocks (apart = true, strong = 1.0, plain dark) -> .painted
        var letters = [UInt8](repeating: 0, count: 60 * 30 * 4)
        for y in 4..<26 {
            for x in 4..<20 {
                let i = (y * 60 + x) * 4
                letters[i] = 10; letters[i + 1] = 10; letters[i + 2] = 10; letters[i + 3] = 255
            }
            for x in 36..<52 {
                let i = (y * 60 + x) * 4
                letters[i] = 10; letters[i + 1] = 10; letters[i + 2] = 10; letters[i + 3] = 255
            }
        }
        let lettersInk = TitleLogoInk.measure(rgba: letters, width: 60, height: 30)
        XCTAssertNotNil(lettersInk)
        XCTAssertEqual(lettersInk?.look, .painted)

        // 3. White letters -> not dark, stays .asIs
        var white = letters
        for i in 0..<(60 * 30) where white[i * 4 + 3] == 255 {
            white[i * 4] = 245; white[i * 4 + 1] = 245; white[i * 4 + 2] = 245
        }
        let whiteInk = TitleLogoInk.measure(rgba: white, width: 60, height: 30)
        XCTAssertEqual(whiteInk?.look, .asIs)
        XCTAssertEqual(whiteInk?.white, true)
    }

    func testPaintWhiteDropsFaintShadowsAndPreservesFullInk() {
        var rgba: [UInt8] = [
            10, 20, 30, 60,   // faint shadow (alpha <= 95) -> dropped to 0
            10, 20, 30, 255,  // full dark ink -> painted solid white (255,255,255,255)
        ]
        TitleLogoInk.paintWhite(rgba: &rgba)
        XCTAssertEqual(rgba[3], 0)
        XCTAssertEqual(Array(rgba[4..<8]), [255, 255, 255, 255])
    }

    func testInkBoundsTrimsClearMargins() {
        var rgba = [UInt8](repeating: 0, count: 100 * 50 * 4)
        for y in 10..<40 {
            for x in 20..<80 {
                rgba[(y * 100 + x) * 4 + 3] = 255
            }
        }
        let box = TitleLogoInk.inkBounds(rgba: rgba, width: 100, height: 50)
        XCTAssertEqual(box?.left, 20)
        XCTAssertEqual(box?.top, 10)
        XCTAssertEqual(box?.right, 80)
        XCTAssertEqual(box?.bottom, 40)
    }

    // MARK: - Play waiting for its stream, and lists

    func testNothingOfARestartIsLeftForTheNextStream() {
        var pressed = PlayWait(target: "tt99999902", fromStart: true, resuming: true, late: true)
        let was = pressed.end()
        XCTAssertTrue(was.fromStart)
        XCTAssertEqual(pressed, PlayWait())
        XCTAssertNil(pressed.target)
        XCTAssertFalse(pressed.fromStart)
        XCTAssertFalse(pressed.resuming)
    }

    func testARestartNeverPlaysThePickOfAListForGoingOn() {
        let restart = PlayWait(target: "tt99999902", fromStart: true), resume = PlayWait(target: "tt99999902", resuming: true)
        XCTAssertFalse(StreamsRead(key: "a").fits(restart))
        XCTAssertTrue(StreamsRead(key: "a", fromStart: true).fits(restart))
        XCTAssertTrue(StreamsRead(key: "a").fits(resume))
        XCTAssertFalse(StreamsRead(key: "a", fromStart: true).fits(resume))
    }

    func testAListReadForACalledOffRestartIsReadAgain() {
        var pressed = PlayWait(target: "tt99999902", fromStart: true)
        let read = StreamsRead(key: "a", fromStart: true)
        // (Play waits: asked again at every word from an addon)
        XCTAssertFalse(read.stands(key: "a", for: pressed))
        pressed.end()
        XCTAssertFalse(read.stands(key: "a", for: pressed))
        // (read again, for going on: that one stays until there are other streams)
        XCTAssertTrue(StreamsRead(key: "a").stands(key: "a", for: pressed))
        XCTAssertFalse(StreamsRead(key: "a").stands(key: "b", for: pressed))
        // (the stream of a Restart didn't play: the list to pick another from is Restart's too)
        XCTAssertFalse(StreamsRead(key: "a").stands(key: "a", for: PlayWait(fromStart: true)))
    }

    func testPlayDoesntWaitForEveryAddonOnceItIsLate() {
        var pressed = PlayWait(target: "tt99999902")
        XCTAssertFalse(pressed.sure(sameAsLastTime: false, settled: false))
        XCTAssertTrue(pressed.sure(sameAsLastTime: true, settled: false))
        XCTAssertTrue(pressed.sure(sameAsLastTime: false, settled: true))
        pressed.late = true
        XCTAssertTrue(pressed.sure(sameAsLastTime: false, settled: false))
        // (nobody pressed Play: nothing starts by itself)
        XCTAssertFalse(PlayWait(late: true).sure(sameAsLastTime: true, settled: true))
    }

    func testTwoOfTheSameInAListAreTwoLines() {
        let north = TitleBrand(["name": "Studio North", "kind": "company"])
        let south = TitleBrand(["name": "Studio South", "kind": "company"])
        let lines = TitleWords.lines([north, north, south, north])
        XCTAssertEqual(Set(lines.map { $0.id }).count, 4)
        XCTAssertEqual(lines[0].id, north.id)
        XCTAssertEqual(lines[2].id, south.id)
        XCTAssertEqual(lines.map { $0.value.name }, ["Studio North", "Studio North", "Studio South", "Studio North"])
    }

    func testEveryRowKeepsItsDoubles() {
        let clip = TitleClip(["key": "AbC_-123456", "name": "Trailer"])
        let film = Title(id: "tt99999906", type: "movie", name: "Red Line")
        let score = Score(source: "imdb", name: "IMDb", note: "", value: "7.1", votes: 0, url: nil)
        let review = Review(author: "Kit", rating: nil, date: "", text: "Good.", url: nil)
        XCTAssertEqual(Set(TitleWords.lines([clip, clip]).map(\.id)).count, 2)
        XCTAssertEqual(Set(TitleWords.lines([film, film, film]).map(\.id)).count, 3)
        XCTAssertEqual(Set(TitleWords.lines([score, score]).map(\.id)).count, 2)
        XCTAssertEqual(Set(TitleWords.lines([review, review]).map(\.id)).count, 2)
    }

    // MARK: - The top, and Play

    func testNoLogoOverAPosterWithTheTitleOnIt() {
        let about = TitleAbout(["posterText": ["card.jpg": true, "plain.jpg": false] as JSON])
        func worded(_ url: String, _ about: TitleAbout?) -> Bool? { TitleHeroRules.worded(URL(string: url), about: about) }
        XCTAssertEqual(worded("https://image.tmdb.org/t/p/w500/card.jpg", about), true)
        XCTAssertEqual(worded("https://image.tmdb.org/t/p/original/plain.jpg", about), false)
        XCTAssertNil(worded("https://image.tmdb.org/t/p/w500/other.jpg", about))
        XCTAssertNil(worded("https://images.metahub.space/poster/small/tt99999902/img", about))
        XCTAssertNil(worded("https://image.tmdb.org/t/p/w500/card.jpg", nil))
        XCTAssertNil(TitleHeroRules.worded(nil, about: about))
    }

    func testTheScoresMarksAreAllThereAndFitTheLine() throws {
        let marks = TitleRating.all(imdb: "7.1", tmdb: "70%", scores: [Score(source: "tomatoes", name: "", note: "", value: "81%", votes: 0, url: nil)]).compactMap(\.mark)
        XCTAssertEqual(marks, ["vera_rating_imdb", "vera_rating_rt_fresh", "vera_rating_tmdb"])
        for mark in marks + ["vera_rating_rt_rotten"] {
            let size = TitleHeroRules.markSize(try XCTUnwrap(UIImage(named: mark), "no \(mark)").size)
            XCTAssertGreaterThan(size.height, 12)
            XCTAssertLessThanOrEqual(size.height, 16.01)
            XCTAssertLessThanOrEqual(size.width, 40.01)
        }
        XCTAssertEqual(TitleHeroRules.markSize(.zero), .zero)
    }

    func testPlayIsShorterWhileTheThumbsAreBesideIt() {
        XCTAssertEqual(TitleWords.playWords("Resume S2 E3 · 32m left", thumbs: true, resuming: true), "Resume S2 E3")
        XCTAssertEqual(TitleWords.playWords("Resume S2 E3 · 32m left", thumbs: false, resuming: true), "Resume S2 E3 · 32m left")
        XCTAssertEqual(TitleWords.playWords("Watch again", thumbs: true, resuming: false), "Watch again")
    }

    // MARK: - TitleLane viewer isolation

    @MainActor
    func testTitleLaneForgetsOnViewerSwitch() {
        let lane = TitleLane()
        lane.keep(TitleAbout(["certification": "PG-13"]), type: "movie", id: "tt99999902")
        XCTAssertEqual(lane.about("movie", "tt99999902")?.certification, "PG-13")
        XCTAssertNil(lane.about("series", "tt99999902"))
        lane.forget()
        XCTAssertNil(lane.about("movie", "tt99999902"))
        XCTAssertNil(lane.streamAlias)
    }

    @MainActor
    func testEpisodePrefsAreEachViewersOwn() {
        let lane = TitleLane(), show = "tt99999911-prefs"
        defer { lane.keepEpisodePrefs(viewer: "sam", titleId: show, filter: .all, order: .firstToLast) }
        lane.keepEpisodePrefs(viewer: "sam", titleId: show, filter: .notWatched, order: .lastToFirst)
        XCTAssertTrue(lane.episodePrefs(viewer: "sam", titleId: show) == (.notWatched, .lastToFirst))
        XCTAssertTrue(lane.episodePrefs(viewer: "robin", titleId: show) == (.all, .firstToLast))
    }
}
