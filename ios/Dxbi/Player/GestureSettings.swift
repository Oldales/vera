import Foundation
import Observation

/**
 * Settings → Player's gesture switches and "Show the gestures guide" (Android's VeraSettings.kt), kept on this phone in
 * PlayerControlsModel.Prefs. Observable, so the rows redraw when one is switched, or once the player has shown the guide.
 */
@MainActor
@Observable
final class GestureSettings {
    static let shared = GestureSettings()

    /** The rows of the Gestures group, in Android's order */
    static let guideKey = "go.gestureGuide"
    static let keys: [String] = PlayerControlsModel.allGestures.map { prefix + $0.key } + [guideKey]

    private static let prefix = "gesture."

    @ObservationIgnored private let defaults: UserDefaults
    /** (UserDefaults can't be observed: every read goes past this, and every change raises it) */
    private var changes = 0

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
    }

    private static func gesture(_ key: String) -> PlayerControlsModel.GestureSpec? {
        guard key.hasPrefix(prefix) else { return nil }
        return PlayerControlsModel.allGestures.first { prefix + $0.key == key }
    }

    /** The row for [key]; nil when it isn't one of these */
    func setting(_ key: String) -> Setting? {
        _ = changes
        if let gesture = Self.gesture(key) {
            return row(key, type: "toggle", label: gesture.label, description: gesture.description,
                       value: PlayerControlsModel.Prefs.gestureOn(gesture.key, defaults: defaults))
        }
        guard key == Self.guideKey else { return nil }
        let seen = PlayerControlsModel.Prefs.guideSeen(defaults: defaults)
        return row(key, type: "link", label: "Show the gestures guide",
                   description: seen ? "Seen on this phone: tap to see it with the next video" : "It shows with the next video",
                   value: NSNull())
    }

    private func row(_ key: String, type: String, label: String, description: String, value: Any) -> Setting {
        Setting(["key": key, "type": type, "label": label, "description": description, "value": value])
    }

    /** Switches a gesture on or off; false when [key] isn't one */
    func save(_ key: String, on: Bool) -> Bool {
        guard let gesture = Self.gesture(key) else { return false }
        PlayerControlsModel.Prefs.setGesture(gesture.key, on: on, defaults: defaults)
        changes += 1
        return true
    }

    /** The guide's row was tapped: it shows again with the next video; false when [key] isn't that row */
    func open(_ key: String) -> Bool {
        guard key == Self.guideKey else { return false }
        PlayerControlsModel.Prefs.resetGuide(defaults: defaults)
        changes += 1
        return true
    }

    /** Got it was pressed in the player */
    func guideDone() {
        PlayerControlsModel.Prefs.markGuideSeen(defaults: defaults)
        changes += 1
    }
}
