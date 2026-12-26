import Foundation
import Observation

/**
 * Device-wide Lumi look and loading style (mirrors `VeraLook.lumiAppearance` / `startScreenStyle` on Android).
 * Held as a shared `@Observable` like `VeraAccent.shared` so standalone renders (e.g. unit test snapshots) work without
 * requiring a `Stremio` environment object.
 */
@MainActor
@Observable
final class VeraLumiLook {
    static let shared = VeraLumiLook()

    static let appearanceKey = "lumiAppearanceV2"
    static let legacyAppearanceKey = "lumiAppearance"
    static let startScreenStyleKey = "startScreenStyle"
    static let appIconKey = "appIcon"

    static let startScreenStyles: [(id: String, label: String)] = [
        ("cinema", "Cinema backdrop"),
        ("lumi", "Lumi"),
        ("lumi_flare", "Lumi flare"),
        ("lumi_spiral", "Lumi spiral"),
    ]

    /** The player shows a plain spinner while a stream starts. Once it shows these stages: true, and "Video loading screen"
        (Android's look.startScreen) gets its row in Settings */
    static let stagesInPlayer = false

    private let defaults: UserDefaults

    var appearance: LumiAppearance {
        didSet {
            guard appearance != oldValue else { return }
            defaults.set(appearance.serialize(), forKey: Self.appearanceKey)
            defaults.removeObject(forKey: Self.legacyAppearanceKey)
        }
    }

    var startScreenStyle: String {
        didSet {
            let clean = Self.cleanStartScreenStyle(startScreenStyle)
            if clean != startScreenStyle { startScreenStyle = clean; return }
            defaults.set(clean, forKey: Self.startScreenStyleKey)
        }
    }

    var appIcon: String {
        didSet {
            guard appIcon != oldValue else { return }
            defaults.set(appIcon, forKey: Self.appIconKey)
        }
    }

    init(defaults: UserDefaults = .standard, systemAppIcon: (@MainActor () -> String)? = nil) {
        self.defaults = defaults
        let saved = defaults.string(forKey: Self.appearanceKey) ?? defaults.string(forKey: Self.legacyAppearanceKey)
        #if DEBUG && targetEnvironment(simulator)
        let fixtureLook = VeraFixture.current?.answer("dx", ["method": "vera.lumiAppearance"]) as? String
        let fixtureStyle = VeraFixture.current?.answer("dx", ["method": "vera.startScreenStyle"]) as? String
        #else
        let fixtureLook: String? = nil
        let fixtureStyle: String? = nil
        #endif
        self.appearance = LumiAppearance.parse(fixtureLook ?? saved)
        self.startScreenStyle = Self.cleanStartScreenStyle(fixtureStyle ?? defaults.string(forKey: Self.startScreenStyleKey))
        let liveIcon = (systemAppIcon ?? VeraAppIcon.currentSystemId)()
        self.appIcon = VeraAppIcon.resolveId(liveIcon)
    }

    static func cleanStartScreenStyle(_ style: String?) -> String {
        guard let style, startScreenStyles.contains(where: { $0.id == style }) else { return "cinema" }
        return style
    }
}

/** Lumi's own state: how they look, which icon the app has (LaneState, Stremio.swift). */
@MainActor
@Observable
final class LumiLane: LaneState {
    var appearance: LumiAppearance {
        get { VeraLumiLook.shared.appearance }
        set { VeraLumiLook.shared.appearance = newValue }
    }

    var startScreenStyle: String {
        get { VeraLumiLook.shared.startScreenStyle }
        set { VeraLumiLook.shared.startScreenStyle = newValue }
    }

    var appIcon: String {
        get { VeraLumiLook.shared.appIcon }
        set { VeraLumiLook.shared.appIcon = newValue }
    }

    /** Lumi's saved look is device-wide (same as Android's `VeraLook`), not cleared on viewer switch. */
    func forget() {}
}
