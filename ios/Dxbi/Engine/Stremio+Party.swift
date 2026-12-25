import Foundation
import Observation

/** The small screens' own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class PartyLane: LaneState {
    func forget() {}
}

/** Watch party (dx.bi's own: end-to-end encrypted, everyone streams from their own addons) and reports (lane 8) */
extension Stremio {
    func party() async -> JSON? { await dx("phone.party.state") as? JSON }

    func startParty(name: String) async -> String? {
        await attempt("dx", ["method": "phone.party.start", "args": [name]])
    }

    func joinParty(code: String, name: String) async -> String? {
        await attempt("dx", ["method": "phone.party.join", "args": [code, name]])
    }

    func leaveParty() { Task { await dx("phone.party.leave") } }
    func sayInParty(_ text: String) { Task { await dx("phone.party.say", text) } }

    /**
     * Report a problem, as dx.bi does everywhere: what they typed, with dx.bi's version, the phone,
     * settings, addon names and recent errors (no passwords, keys or stream links). The report's code
     * to post in dx.bi's Discord, or what went wrong
     */
    func veraReportPreview(_ description: String, draftId: String = "") async -> JSON? {
        await dx("report.preview", description, draftId) as? JSON
    }

    func report(_ description: String, draftId: String = "") async -> Result<String, Page.Failure> {
        do {
            let code = try await page.call("dx", ["method": "report.send", "args": [description, draftId]], timeout: 30)
            return .success((code as? String) ?? "")
        } catch {
            return .failure(Page.Failure(message: error.localizedDescription))
        }
    }
}
