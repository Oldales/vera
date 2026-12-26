import UIKit

/** What the hidden page tells the shared engine, and what the engine asks it (Page.swift) */
extension VeraShared {
    /** One message as the page sent it: the viewer's addons, or their rules (ages for kids, 18+, what's hidden) */
    func pageSaid(_ message: String) { engine.tell("page", message) }

    /** The page has started, or it's gone and will start again */
    func pageIs(ready: Bool) { tell("page", ["type": ready ? "ready" : "gone"]) }

    /** Who is signed in, from the page's `ctx`: another account starts with nothing of the one before */
    func account(_ ctx: JSON?) {
        guard let account = Account(ctx) else { return }
        tell("account", ["key": account.accountKey, "share": account.accountId ?? ""])
    }

    /** A setting of dx.bi's was changed: the engine has its own copy of them */
    func settingsChanged() {
        Self.reading.async { self.tell("settings", ["text": SavedSettings.forEngine()]) }
    }

    /** (one at a time, so the last change is the last one told; and the Keychain isn't read on the main thread) */
    private static let reading = DispatchQueue(label: "vera.engine.settings", qos: .utility)

    /** Something was marked watched or not: the grids kept for coming back to follow */
    func watched(_ type: String, _ id: String, _ on: Bool) { tell("watched", ["type": type, "id": id, "on": on]) }
}

extension SavedSettings {
    /** dx.bi's settings with the API keys, as the engine reads them */
    static func forEngine() -> String? { all().object("dxbi").map { Json.encode($0) } }
}

extension Page: EnginePage {
    func answer(_ method: String, _ args: Any, viewer: String) async throws -> Any? {
        try await call("dx", ["method": method, "args": args, "viewer": viewer])
    }

    func resend() { js("window.__dxbiEngine && window.__dxbiEngine.veraResendSideChannels && window.__dxbiEngine.veraResendSideChannels()") }

    /** How wide a grid's poster is drawn, in the screen's own dots: which size of picture to ask TMDB for */
    static var posterPx: Float {
        let screen = UIScreen.main
        return Float(VeraSize.poster(min(screen.bounds.width, screen.bounds.height)) * screen.scale)
    }
}
