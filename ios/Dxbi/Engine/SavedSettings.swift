import Foundation

/**
 * The plugin's settings on this phone, one set of keys per plugin: UserDefaults ("plugin-settings"), but the API keys in
 * the Keychain. The page still gets them all together (Page.swift's startScript).
 */
enum SavedSettings {
    /** The names in vera/core/credentials.js (CREDENTIAL_KEYS and LOCAL_SECRET_SETTINGS): a new API key goes here too */
    static let secretKeys: Set<String> = ["tmdbKey", "mdblistKey", "tvdbKey", "veraOpenRouterKey", "veraBorrowedKey"]

    private static let defaults = UserDefaults.standard
    private static let key = "plugin-settings"
    private static let startedKey = "keychain.started"

    private static var plain: JSON {
        defaults.string(forKey: key).flatMap { Json.decode($0) as? JSON } ?? [:]
    }

    private static func account(_ plugin: String, _ name: String) -> String { "\(plugin)/\(name)" }

    /** Nothing typed in: null, or an empty string */
    private static func isEmpty(_ value: Any?) -> Bool {
        value == nil || value is NSNull || (value as? String)?.isEmpty == true
    }

    /** Everything, the API keys included, as the page keeps it. The Keychain's own copy wins over one left behind */
    static func all() -> JSON {
        var out = plain
        for name in Keychain.accounts() {
            guard let slash = name.lastIndex(of: "/") else { continue }
            switch Keychain.read(name) {
            case .value(let text):
                let plugin = String(name[..<slash])
                var mine = out.object(plugin) ?? [:]
                mine[String(name[name.index(after: slash)...])] = Json.decode(text) ?? NSNull()
                out[plugin] = mine
            case .nothing: break
            case .failed(let status): print("[dx.bi] Keychain read failed: \(status)")
            }
        }
        return out
    }

    /** Keeps one setting. False when it's an API key the Keychain wouldn't take (it's then kept nowhere) */
    static func save(plugin: String, key name: String, value: Any?) -> Bool {
        var kept = true
        var all = plain
        var mine = all.object(plugin) ?? [:]
        if secretKeys.contains(name) {
            let status = isEmpty(value) ? Keychain.delete(account(plugin, name)) : Keychain.save(Json.encode(value ?? NSNull()), account(plugin, name))
            if status != errSecSuccess {
                kept = false
                print("[dx.bi] Keychain save failed: \(status)")
            }
            // (one from before the Keychain, if it couldn't be moved: replaced now, so it goes)
            guard mine[name] != nil else { return kept }
            mine[name] = nil
        } else {
            mine[name] = value ?? NSNull()
        }
        all[plugin] = mine
        defaults.set(Json.encode(all), forKey: key)
        return kept
    }

    /**
     * At start, before the page reads anything: API keys an earlier version left in UserDefaults move to the Keychain. One
     * the Keychain won't take stays where it is, to be tried again at the next start (it would be lost otherwise).
     */
    static func moveSecrets() {
        // (iOS keeps an app's Keychain when it's deleted: a new install starts without the old one's keys)
        if !defaults.bool(forKey: startedKey) {
            if defaults.object(forKey: key) == nil {
                for name in Keychain.accounts() {
                    // (one that can't be read: the phone isn't unlocked yet, and UserDefaults can't be read either)
                    guard case .value = Keychain.read(name) else { return }
                    let status = Keychain.delete(name)
                    if status != errSecSuccess { print("[dx.bi] Keychain clean-up failed: \(status)") }
                }
            }
            defaults.set(true, forKey: startedKey)
        }
        var all = plain
        var changed = false
        for plugin in Array(all.keys) {
            guard var mine = all.object(plugin) else { continue }
            for name in secretKeys where mine[name] != nil {
                let value = mine[name]
                if !isEmpty(value) {
                    let status = Keychain.save(Json.encode(value ?? NSNull()), account(plugin, name))
                    guard status == errSecSuccess else {
                        print("[dx.bi] Keychain move failed: \(status)")
                        continue
                    }
                }
                mine[name] = nil
                changed = true
            }
            all[plugin] = mine
        }
        if changed { defaults.set(Json.encode(all), forKey: key) }
    }
}
