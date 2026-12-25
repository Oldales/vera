import Foundation

/** Watch stats (they come after the lanes) */
extension Stremio {
    /** Your stats (dx.bi's Watch stats), or nil when they're switched off */
    func stats() async -> JSON? { await dx("phone.stats") as? JSON }
}
