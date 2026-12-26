import Foundation
import Observation

/**
 * The watch party, as the page last told of it, and what is being done about being in one. It is kept here, not in the
 * sheet: closed and opened again while a party starts, the sheet still waits for that one and can't start a second.
 */
@MainActor
@Observable
final class PartyLane: LaneState {
    enum Going { case starting, joining, rejoining, leaving }

    /** `phone.party.state`; nil until the page has said */
    private(set) var state: JSON?
    /** Times in a row the page didn't say */
    private(set) var misses = 0
    private(set) var going: Going?
    /** Why the last of those didn't work */
    private(set) var problem: String?
    /** What that was to come to (in a party, or out of one): once the page tells of it, it did work */
    @ObservationIgnored private var wanted: Bool?
    /** Goes up when who is in the party may have changed: what was asked before that is out of date */
    @ObservationIgnored private(set) var turn = 0

    /** Join or Resume was pressed: the video that is being opened here, by its id (two can have one title) */
    private(set) var opening: String?
    /** The one that didn't open */
    private(set) var notOpened: String?
    @ObservationIgnored private var opens = 0
    /**
     * How long a video may take to open, in seconds: the page looks for a stream for up to 25 (findStream), then the player
     * has to start. When the page says it found none, that's the end of it
     */
    static var patience: TimeInterval {
        #if DEBUG && targetEnvironment(simulator)
        if let short = VeraFixture.current?.answer("dx", ["method": "vera.partyPatience"]) as? NSNumber { return short.doubleValue }
        #endif
        return 40
    }

    /** What the page said, or that it didn't, when asked in turn [asked] */
    func heard(_ now: JSON?, asked: Int) {
        guard asked == turn else { return }
        misses = now == nil ? misses + 1 : 0
        guard let now else { return }
        // (it worked after all: "Couldn't leave" is nothing to say in the lobby)
        if now.bool("active") == wanted { problem = nil }
        state = now
        watches(now)
    }

    /** Which video [media] is. A page from before it said so has only the title */
    static func video(_ media: JSON) -> String { media.text("videoId") ?? media.string("title") }

    /** One title at a time; nil while another opens. Else its number, for [isOpening] and [gaveUp] */
    func startOpening(_ video: String) -> Int? {
        guard opening == nil else { return nil }
        opening = video
        notOpened = nil
        opens += 1
        return opens
    }

    func isOpening(_ asked: Int) -> Bool { asked == opens && opening != nil }

    /** It took too long, or the page said it can't */
    func gaveUp(_ asked: Int) {
        guard isOpening(asked) else { return }
        notOpened = opening
        opening = nil
    }

    func opened() {
        opening = nil
        notOpened = nil
    }

    /** What the party watches now: once that is open here, or something else, the title asked for is done with */
    private func watches(_ now: JSON) {
        guard let video = opening ?? notOpened else { return }
        if let media = now.object("media"), !media.bool("here"), Self.video(media) == video { return }
        opened()
    }

    /** One at a time; nil while another is going. Else its turn, for [done] */
    func begin(_ way: Going) -> Int? {
        guard going == nil else { return nil }
        going = way
        problem = nil
        wanted = nil
        turn += 1
        return turn
    }

    /** The page is done with it: the turn to ask in how it went, nil when it no longer matters (another viewer) */
    func done(_ asked: Int) -> Int? {
        guard asked == turn else { return nil }
        turn += 1
        return turn
    }

    /** How it went is what the party is now, whatever the page answered: [why] it didn't, or else [words] */
    func finish(_ now: JSON?, why: String?, words: String, asked: Int) {
        guard asked == turn, let way = going else { return }
        heard(now, asked: asked)
        let active = now?.bool("active")
        wanted = way != .leaving
        problem = active == wanted ? nil : why ?? words
        going = nil
    }

    /** Try again */
    func again() { misses = 0 }

    /** The sheet closed: the next one asks anew. What is still going stays, and so does how it ends */
    func sheetClosed() {
        state = nil
        misses = 0
        if going == nil { problem = nil }
        notOpened = nil
    }

    func forget() {
        turn += 1
        going = nil
        opened()
        sheetClosed()
    }
}

/** Watch party (dx.bi's own: end-to-end encrypted, everyone streams from their own addons) and reports (lane 8) */
extension Stremio {
    private func party() async -> JSON? { await dx("phone.party.state") as? JSON }

    func refreshParty() async {
        let asked = partyLane.turn
        let now = await party()
        if !Task.isCancelled { partyLane.heard(now, asked: asked) }
    }

    func startParty(name: String) async {
        await changeParty(.starting, "The party didn't start. Try again.") { await self.intoParty("phone.party.start", [name]) }
    }

    func joinParty(code: String, name: String, again: Bool = false) async {
        await changeParty(again ? .rejoining : .joining, "Couldn't join the party. Try again.") {
            await self.intoParty("phone.party.join", [code, name])
        }
    }

    /** For the viewer who pressed: a page that is still loading asks it later, and doesn't when another one is here by then */
    private func intoParty(_ method: String, _ args: [Any]) async -> String? {
        guard let who = viewer?.id else { return "Vera is still starting. Try again in a moment." }
        return await attempt("dx", ["method": method, "args": args, "viewer": who])
    }

    func leaveParty() async {
        await changeParty(.leaving, "Couldn't leave the party. Try again.") {
            await self.dx("phone.party.leave")
            return nil
        }
    }

    private func changeParty(_ way: PartyLane.Going, _ words: String, _ work: () async -> String?) async {
        guard let turn = partyLane.begin(way) else { return }
        let why = await work()
        guard let after = partyLane.done(turn) else { return }
        partyLane.finish(await party(), why: why, words: words, asked: after)
    }

    /** What the page answers when nothing will open; anything else, or no answer: it may still */
    private static let notOpening: Set<String> = ["noStream", "notAllowed", "closed", "failed", "nothing"]

    /** Opens [video], which the party is watching: the host goes on with it, a guest joins in. The sheet may close meanwhile */
    func rejoinParty(_ video: String) async {
        guard let asked = partyLane.startOpening(video) else { return }
        let end = Date(timeIntervalSinceNow: PartyLane.patience)
        let how = try? await page.call("dx", ["method": "phone.party.rejoin", "args": [Any]()], timeout: PartyLane.patience) as? String
        if let how, Self.notOpening.contains(how) { return partyLane.gaveUp(asked) }
        while partyLane.isOpening(asked), playback == nil, Date() < end { try? await Task.sleep(for: .seconds(0.5)) }
        guard partyLane.isOpening(asked) else { return }
        // (with the sheet closed nobody heard what they watch by now: the next one hears it at once, and clears this)
        if playback != nil { partyLane.opened() } else { partyLane.gaveUp(asked) }
    }
    func sayInParty(_ text: String) async { await dx("phone.party.say", text) }

    /**
     * Report a problem, as everywhere: what they typed, with Vera's version, the phone, settings, addon names and
     * recent errors (no passwords, keys or stream links). First what would be sent, or why it can't be ("failed"), then
     * sending it: the report's code, or what went wrong
     */
    func veraReportPreview(_ description: String, draftId: String = "") async -> JSON? {
        await dx("report.preview", description, draftId) as? JSON
    }

    func report(_ description: String, draftId: String = "") async -> Result<String, Page.Failure> {
        do {
            let code = try await page.call("dx", ["method": "report.send", "args": [description, draftId]], timeout: 30)
            // (no code: it wasn't sent)
            guard let code = code as? String, !code.isEmpty else { return .failure(Page.Failure(message: "Couldn't send the report. Try again in a moment.")) }
            return .success(code)
        } catch {
            return .failure(Page.Failure(message: error.localizedDescription))
        }
    }
}
