import Foundation

/**
 * Native side of `vera/proofs/AdultSafetySpec.lean` (`nativeLink`, `savedOutcome`, `foundStored`, `reclassify`)
 * and `vera/proofs/StreamRetrySpec.lean` (`readLinkCheck`, `resolveDirectLink`), matching Android's `VeraPlayAnswer.kt`.
 *
 * A refusal (`deny`) stays distinct from a failed/unavailable check (`unavailable`) and from no answer (`missing`).
 * Neither `deny` nor `unavailable` ever plays the option's fallback link, regardless of the 18+ setting;
 * `missing` falls back only when 18+ is on for the requesting viewer now.
 */
enum PlayAnswer: Equatable {
    /** The `#/player/...` link allowed by `veraAdultVerdict`. */
    case link(String)
    /** Not played: `unavailable == true` when the title couldn't be checked; `false` when refused for this profile. */
    case denied(unavailable: Bool, message: String)
    /** No answer (the page wasn't ready, timed out, or returned nothing). */
    case missing

    /** Stored classification written when a download was saved (`veraAdult`); `.legacy` for pre-P0 downloads. */
    enum Stored: String, Equatable, CaseIterable {
        case adult = "adult"
        case clean = "clean"
        case legacy = "legacy"
    }

    /** Outcome for a saved download under the viewer's current 18+ setting and page answer. */
    enum Saved: Equatable {
        case playOnline(String)
        case playOffline
        case block(String)
        /** Saved before P0-A, 18+ off, and the title can't be checked now: `verifyMessage`. */
        case verify
    }

    /** Outcome of the separate `play` RPC (`VeraPlayAnswer.Launch` on Android / `engine-rpc.js`). */
    enum Launch: Equatable {
        case started
        case notStarted
        case refused(message: String)
    }

    static let deniedMessage = "That isn't available on this profile."
    static let unavailableMessage = "Couldn't check that title. Try again."
    static let verifyMessage = "Connect once to verify this download"

    /**
     * Parses the page's answer from `phone.play` or `phone.veraSavedLink`:
     * - non-empty `String` (starting with `#/player/` when `playerLinksOnly`) -> `.link`
     * - `{ veraDenied: "deny" | "unavailable", message? }` -> `.denied`
     * - `{ link: String, veraAdult?: ... }` -> delegates to `read(link, playerLinksOnly:)`
     * - anything else -> `.missing`
     */
    static func read(_ res: Any?, playerLinksOnly: Bool = false) -> PlayAnswer {
        if let s = res as? String {
            if s.isEmpty || (playerLinksOnly && !s.hasPrefix("#/player/")) { return .missing }
            return .link(s)
        }
        if let o = res as? JSON {
            switch o.string("veraDenied") {
            case "deny":
                return .denied(unavailable: false, message: o.text("message") ?? deniedMessage)
            case "unavailable":
                return .denied(unavailable: true, message: o.text("message") ?? unavailableMessage)
            default:
                if let link = o["link"] as? String {
                    return read(link, playerLinksOnly: playerLinksOnly)
                }
                return .missing
            }
        }
        return .missing
    }

    /**
     * Parses the bridge's `play` RPC reply (`VeraPlayAnswer.launch` / `StreamRetrySpec.parsePlayLaunch`):
     * - boolean `true` -> `.started`
     * - `{ veraDenied: "deny" | "unavailable", message? }` -> `.refused(message:)`
     * - boolean `false` / `nil` / anything else -> `.notStarted`
     */
    static func launch(_ res: Any?) -> Launch {
        if let num = res as? NSNumber, CFGetTypeID(num) == CFBooleanGetTypeID() {
            return num.boolValue ? .started : .notStarted
        }
        if let flag = res as? Bool {
            return flag ? .started : .notStarted
        }
        if case .denied(_, let message) = read(res) {
            return .refused(message: message)
        }
        return .notStarted
    }

    /**
     * Parses `phone.veraLinkHidden(link)` for direct player-link playback (`play(link:)`) per `StreamRetrySpec.lean`:
     * - explicit JSON boolean `false` -> `.link(link)` (allowed)
     * - `"settings"` -> `.denied(unavailable: false, message: deniedMessage)` (refused under profile/18+ settings)
     * - `"transient"` or boolean `true` or unexpected non-nil value -> `.denied(unavailable: true, message: unavailableMessage)`
     * - `nil` / `NSNull` -> `.missing` (never plays with 18+ off)
     * Non-`#/player/` links are always `.denied(unavailable: true, ...)`.
     */
    static func readLinkCheck(_ res: Any?, link: String) -> PlayAnswer {
        guard link.hasPrefix("#/player/") else {
            return .denied(unavailable: true, message: unavailableMessage)
        }
        if res == nil || res is NSNull {
            return .missing
        }
        if let num = res as? NSNumber, CFGetTypeID(num) == CFBooleanGetTypeID() {
            return num.boolValue
                ? .denied(unavailable: true, message: unavailableMessage)
                : .link(link)
        }
        if let flag = res as? Bool {
            return flag
                ? .denied(unavailable: true, message: unavailableMessage)
                : .link(link)
        }
        if let text = res as? String {
            if text == "settings" {
                return .denied(unavailable: false, message: deniedMessage)
            }
            return .denied(unavailable: true, message: unavailableMessage)
        }
        return .denied(unavailable: true, message: unavailableMessage)
    }

    /**
     * The class `phone.veraSavedLink` found online for a download's title (`AdultSafetySpec.foundStored`):
     * `.clean` or `.adult` when found; `nil` for anything else, and ALWAYS `nil` when `veraDenied == "unavailable"`.
     */
    static func foundOf(_ res: Any?) -> Stored? {
        guard let o = res as? JSON else { return nil }
        if o.string("veraDenied") == "unavailable" { return nil }
        switch o["veraAdult"] as? String {
        case "clean": return .clean
        case "adult": return .adult
        default: return nil
        }
    }

    /**
     * Class a download keeps after an online check (`AdultSafetySpec.reclassify`):
     * only `.legacy` moves to `.clean` or `.adult`; saved `.clean`/`.adult` never change.
     */
    static func reclassify(stored: Stored, found: Stored?) -> Stored {
        if stored == .legacy, let found, found != .legacy { return found }
        return stored
    }

    /** Wire value for `veraAdult` (`nil` for `.legacy`, which is never written). */
    static func storedName(_ stored: Stored) -> String? {
        switch stored {
        case .clean: return "clean"
        case .adult: return "adult"
        case .legacy: return nil
        }
    }

    /** Returns `stream` with `veraAdult` updated only when `stream` was `.legacy` and `reclassified` is clean/adult. */
    static func withReclassified(_ stream: JSON, reclassified: String?) -> JSON {
        let stored = storedOf(stream)
        let candidate = reclassified.flatMap { value -> Stored? in
            let parsed = storedOf(["veraAdult": value])
            return parsed == .legacy ? nil : parsed
        }
        let next = reclassify(stored: stored, found: candidate)
        guard next != stored, let name = storedName(next) else { return stream }
        var copy = stream
        copy["veraAdult"] = name
        return copy
    }

    /**
     * Link `play(_ option:)` hands to the player (`AdultSafetySpec.nativeLink`):
     * - `.link(l)` -> `l`
     * - `.denied` (`deny` or `unavailable`) -> `nil` regardless of `adultOn`
     * - `.missing` -> `optionPlay` (when non-empty `#/player/` or non-empty link) ONLY if `adultOn == true`
     */
    static func nativeLink(adultOn: Bool, optionPlay: String, answer: PlayAnswer) -> String? {
        switch answer {
        case .link(let l):
            return l
        case .denied:
            return nil
        case .missing:
            return adultOn && !optionPlay.isEmpty ? optionPlay : nil
        }
    }

    /** Resolves a direct `#/player/` link using `readLinkCheck` + `nativeLink` (`StreamRetrySpec.resolveDirectLink`). */
    static func resolveDirectLink(adultOn: Bool, link: String, checkResult: Any?) -> String? {
        let answer = readLinkCheck(checkResult, link: link)
        return nativeLink(adultOn: adultOn, optionPlay: link.hasPrefix("#/player/") ? link : "", answer: answer)
    }

    /**
     * Parses `window.__dxbi.veraLinkVerdict(link)` at the launch boundary (`StreamRetrySpec.readLinkVerdict`):
     * - `"allow"` -> `.link(link)`
     * - `"deny"` -> `.denied(unavailable: false, message: deniedMessage)`
     * - `"unavailable"` -> `.denied(unavailable: true, message: unavailableMessage)`
     * - `nil` / unexpected -> `.missing` (never launches with 18+ off)
     */
    static func readLinkVerdict(_ res: Any?, link: String) -> PlayAnswer {
        guard link.hasPrefix("#/player/") else {
            return .denied(unavailable: true, message: unavailableMessage)
        }
        guard let text = res as? String else { return .missing }
        switch text {
        case "allow":
            return .link(link)
        case "deny":
            return .denied(unavailable: false, message: deniedMessage)
        case "unavailable":
            return .denied(unavailable: true, message: unavailableMessage)
        default:
            return .missing
        }
    }

    /** Resolves a selected `#/player/` link at the launch boundary (`StreamRetrySpec.resolveLaunchLink`). */
    static func resolveLaunchLink(adultOn: Bool, link: String, verdict: Any?) -> String? {
        let answer = readLinkVerdict(verdict, link: link)
        return nativeLink(adultOn: adultOn, optionPlay: link.hasPrefix("#/player/") ? link : "", answer: answer)
    }

    /** User-facing message when `nativeLink` returns `nil`, keeping denial distinct from unavailable. */
    static func messageOf(_ answer: PlayAnswer) -> String {
        if case .denied(_, let message) = answer { return message }
        return unavailableMessage
    }

    /** Download's stored class (`AdultSafetySpec`): only explicit `"adult"` / `"clean"` count; else `.legacy`. */
    static func storedOf(_ stream: JSON?) -> Stored {
        switch stream?.string("veraAdult") {
        case "adult": return .adult
        case "clean": return .clean
        default: return .legacy
        }
    }

    /** Saved download outcome (`AdultSafetySpec.savedOutcome`). */
    static func savedOutcome(adultOn: Bool, stored: Stored, answer: PlayAnswer) -> Saved {
        switch answer {
        case .link(let l):
            return .playOnline(l)
        case .denied(let unavailable, let message) where !unavailable:
            return .block(message)
        default:
            switch stored {
            case .clean:
                return .playOffline
            case .adult:
                return adultOn ? .playOffline : .block(deniedMessage)
            case .legacy:
                return adultOn ? .playOffline : .verify
            }
        }
    }

    /** 18+ on now for `viewerId`: rules belong to that viewer, say `adultContent == true`, no age cap, and not kids. */
    static func adultOn(
        viewerId: String?,
        rulesViewerId: String?,
        rulesAdult: Bool?,
        kidsAge: Int?,
        kids: Bool?
    ) -> Bool {
        guard let viewerId, !viewerId.isEmpty,
              viewerId == rulesViewerId,
              rulesAdult == true,
              (kidsAge ?? 0) <= 0,
              kids != true else {
            return false
        }
        return true
    }
}
