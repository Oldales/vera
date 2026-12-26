import Foundation
import Observation

/** Profiles' and settings' own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class ProfilesLane: LaneState {
    /** Plugin settings as last read for the current viewer; nil until loaded */
    var settings: [Setting]?
    /** True when the page failed to answer a settings request */
    var settingsLoadFailed = false
    /** Current viewer's accent choice ("", "amber", "red", …), from phone.viewers */
    var accentKey = ""
    /** Current viewer's 18+ opt-in; nil while unknown or on kids profiles */
    var adultOn: Bool?
    /** Parental PIN unlocked for the current kids viewer session (cleared on switch) */
    var kidsUnlocked = false
    /** Whether encrypted API-key sync is configured (for AI & API keys summary; never holds the key) */
    var vaultConfigured = false
    /** Sync server status summary (for Privacy & sync) */
    var syncServerStored = ""
    var syncServerBuiltIn = ""
    var syncServerActive = ""
    var syncServerFull = ""

    /** Optimistic Stremio core setting overrides until Stremio confirms (or reverts after 5 s) */
    var stremioChosen: [String: Any] = [:]
    @ObservationIgnored private var stremioAsked = 0
    @ObservationIgnored private var stremioAskedFor: [String: Int] = [:]
    @ObservationIgnored var adultSaving = false

    func recordStremioChoice(_ key: String, value: Any?) -> Int {
        stremioAsked += 1
        stremioAskedFor[key] = stremioAsked
        stremioChosen[key] = value ?? NSNull()
        return stremioAsked
    }

    func clearStremioChoiceIfCurrent(_ key: String, token: Int) {
        if stremioAskedFor[key] == token {
            stremioChosen.removeValue(forKey: key)
        }
    }

    /** Clears confirmed overrides once Stremio's own settings match */
    func reconcileStremio(_ now: JSON) {
        for (key, pending) in stremioChosen {
            let current = now[key]
            if Self.sameStremioValue(current, pending) {
                stremioChosen.removeValue(forKey: key)
            }
        }
    }

    private static func sameStremioValue(_ a: Any?, _ b: Any) -> Bool {
        let aNull = a == nil || a is NSNull
        let bNull = b is NSNull
        if aNull || bNull { return aNull && bNull }
        if let sa = a as? String, let sb = b as? String { return sa == sb }
        if let na = a as? NSNumber, let nb = b as? NSNumber { return na == nb }
        return false
    }

    func forget() {
        settings = nil
        settingsLoadFailed = false
        accentKey = ""
        adultOn = nil
        kidsUnlocked = false
        vaultConfigured = false
        syncServerStored = ""
        syncServerBuiltIn = ""
        syncServerActive = ""
        syncServerFull = ""
        stremioChosen = [:]
        stremioAsked += 1
        stremioAskedFor = [:]
        adultSaving = false
    }
}

/** Who is watching, signing in, addons and settings (lane 4). Signing out stays in Stremio.swift */
extension Stremio {
    /** Signs in; nil when it worked, else what went wrong */
    func signIn(email: String, password: String) async -> String? {
        guard await veraSignOutSettled() else { return Self.signOutPending }
        let answer: (String, JSON?)? = await withCheckedContinuation { continuation in
            var done = false
            let finish: ((String, JSON?)?) -> Void = { value in
                guard !done else { return }
                done = true
                self.page.onEvent = nil
                continuation.resume(returning: value)
            }
            page.onEvent = { event, args in
                if event == "UserAuthenticated" || event == "Error" { finish((event, args)) }
            }
            Task {
                await ask("signIn", ["email": email, "password": password])
                try? await Task.sleep(for: .seconds(20))
                finish(nil)
            }
        }
        guard let answer else { return "Stremio didn't answer. Check your connection and try again." }
        if answer.0 == "UserAuthenticated" {
            _ = await dx("phone.veraSignedIn")
            await loadHome()
            refreshExtras()
            return nil
        }
        return answer.1?.object("error")?.text("message") ?? "That email and password didn't work."
    }

    /** "Continue Without an Account": with the last account's marker still in the page (a cold start that lost the
        account) and Stremio confirming no one is signed in, its viewers go as on a sign-out (REV 194, cloudSync.enterGuest) */
    /* Vera (REV 195): guest mode starts only once the page has done that: before, it started at once and a page that
        couldn't confirm left the last account's viewers on show, and what the guest made went to that account on its
        next sign-in. Returns the problem to show (the page keeps the choice and carries it out once it confirms). */
    func continueAsGuest() async -> String? {
        guard await veraSignOutSettled() else { return Self.signOutPending }
        let r = await dx("phone.veraContinueAsGuest") as? JSON
        guard r?.bool("ok") == true else { return Self.signOutPending }
        guest = true
        // (the viewers now are the guest's: App.swift asks who's watching once they're here)
        viewers = []
        refreshExtras()
        return nil
    }

    func loadAddons() {
        Task { await ask("load", ["field": "installed_addons", "model": "InstalledAddonsWithFilters", "args": ["request": ["type": NSNull()] as JSON]]) }
    }

    /** Stremio's addon lists: "official" or "community" */
    func loadRemoteAddons(_ catalog: String) {
        let request: JSON = ["base": "https://v3-cinemeta.strem.io/manifest.json", "path": ["resource": "addon_catalog", "type": "all", "id": catalog, "extra": [Any]()] as JSON]
        remoteAddonsLoading = true
        Task { await ask("load", ["field": "remote_addons", "model": "CatalogWithFilters", "args": ["request": request]]) }
    }

    /** Each returns nil when it worked, else what went wrong */
    func install(_ addon: Addon) async -> String? { await attempt("addonInstall", ["transportUrl": addon.transportUrl]) }
    func uninstall(_ addon: Addon) async -> String? { await attempt("addonUninstall", ["transportUrl": addon.transportUrl]) }
    func install(link: String) async -> String? { await attempt("addonFromUrl", ["url": link]) }

    func attempt(_ op: String, _ args: JSON) async -> String? {
        do {
            _ = try await page.call(op, args)
            await loadHome()
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    func updateSettings(_ changes: JSON) { Task { await ask("updateSettings", ["changes": changes]) } }

    func settings() async -> [Setting] {
        ((await ask("settings")) as? [Any] ?? []).compactMap { $0 as? JSON }.map(Setting.init)
    }

    func saveSetting(_ key: String, json: String) async {
        if let i = profilesLane.settings?.firstIndex(where: { $0.key == key }) {
            profilesLane.settings?[i].value = json
        }
        await ask("saveSetting", ["key": key, "value": Json.decode(json) ?? NSNull()])
        refreshExtras()
    }

    /** Loads all settings state for the current viewer (plugin settings, accent, sync status, 18+ opt-in) */
    func refreshSettings(leaveOut: Set<String>) async {
        let who = viewer?.id
        let isKids = viewer?.kids == true
        profilesLane.settingsLoadFailed = false

        let raw = await ask("settings") as? [Any]
        guard viewer?.id == who else { return }
        if let raw {
            let fresh = raw.compactMap { $0 as? JSON }.map(Setting.init).filter { !leaveOut.contains($0.key) }
            profilesLane.settings = fresh
            profilesLane.settingsLoadFailed = false
        } else if profilesLane.settings == nil {
            profilesLane.settingsLoadFailed = true
            return
        }

        if let v = await dx("phone.viewers") as? JSON, viewer?.id == who {
            profilesLane.accentKey = v.string("accentKey")
            VeraAccent.shared.set(v.text("accent"))
        }

        if let vault = await veraSyncVault("show"), viewer?.id == who {
            // Only remember whether a recovery key is set — never keep the key itself in lane state
            profilesLane.vaultConfigured = !vault.string("key").isEmpty
        }

        if let sync = await veraSyncServer("show"), viewer?.id == who {
            profilesLane.syncServerStored = sync.string("stored")
            profilesLane.syncServerBuiltIn = sync.string("builtIn")
            profilesLane.syncServerActive = sync.string("active")
            profilesLane.syncServerFull = sync.string("full")
        }

        if !isKids, let moods = await dx("phone.veraMoodsState") as? JSON, viewer?.id == who {
            profilesLane.adultOn = Self.adultOptIn(from: moods)
        } else if viewer?.id == who {
            profilesLane.adultOn = nil
        }
    }

    private static func adultOptIn(from state: JSON?) -> Bool? {
        guard let adult = state?.object("adultContent"), adult.bool("available") else { return nil }
        return adult.bool("on")
    }

    /** Reads a Stremio core setting with optimistic local changes applied */
    func stremioSettingValue(_ key: String) -> Any? {
        if let chosen = profilesLane.stremioChosen[key] {
            return chosen is NSNull ? nil : chosen
        }
        let val = profileSettings[key]
        return (val == nil || val is NSNull) ? nil : val
    }

    /** Saves a Stremio core setting optimistically; reverts after 5 s if Stremio does not confirm */
    func setStremioSetting(_ key: String, value: Any?) {
        let token = profilesLane.recordStremioChoice(key, value: value)
        updateSettings([key: value ?? NSNull()])
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(5))
            self?.profilesLane.clearStremioChoiceIfCurrent(key, token: token)
        }
    }

    /** Re-probes the configured streaming server when Core left it in Err */
    func reloadStreamingServer() {
        let url = (stremioSettingValue("streamingServerUrl") as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !url.isEmpty, streamingServer?.string("state") == "Err" else { return }
        Task {
            await ask("dispatch", ["action": ["action": "StreamingServer", "args": ["action": "Reload"]] as JSON])
        }
    }

    /** Saves the viewer's accent choice ("", "amber", "red", …) immediately and syncs to the plugin */
    func veraSetAccent(_ key: String) async {
        guard let id = viewer?.id else { return }
        profilesLane.accentKey = key
        let hex = SettingsCatalog.accentHex[key] ?? SettingsCatalog.defaultAccentHex
        VeraAccent.shared.set(hex)
        _ = await dx("phone.veraSaveProfile", id, ["accent": key] as JSON, NSNull())
        guard viewer?.id == id else { return }
        if let v = await dx("phone.viewers") as? JSON, viewer?.id == id {
            profilesLane.accentKey = v.string("accentKey")
            VeraAccent.shared.set(v.text("accent"))
        }
    }

    /** Saves this adult viewer's 18+ opt-in; returns true if confirmed */
    func saveAdultContent(_ on: Bool) async -> Bool {
        guard let who = viewer?.id, viewer?.kids == false, !profilesLane.adultSaving, profilesLane.adultOn != nil else { return false }
        profilesLane.adultSaving = true
        let was = profilesLane.adultOn
        profilesLane.adultOn = on
        // Cached Home rows were built with the old 18+ choice: clear them right away
        for key in ["x.forYou", "x.billboard", "x.billboardViewer"] { cache.removeObject(forKey: key) }
        let state = await dx("phone.veraAdultContent", on) as? JSON
        profilesLane.adultSaving = false
        guard viewer?.id == who else { return false }
        let now = Self.adultOptIn(from: state)
        if now != on {
            profilesLane.adultOn = state?.object("adultContent") == nil ? was : now
            return false
        }
        refreshExtras()
        return true
    }

    /** Whether Settings and Addons need the parental PIN; nil when Vera didn't answer (fail-closed) */
    func veraLocked() async -> Bool? {
        await dx("phone.veraLocked") as? Bool
    }

    /** Verifies the parental PIN (or checks if none is set when nil) */
    func veraUnlock(_ pin: String?) async -> JSON? {
        await dx("phone.veraUnlock", pin ?? NSNull()) as? JSON
    }

    /** Clears remembered stream decode failures so Play will try those kinds again */
    func veraForgetPlayFails() async -> JSON? {
        await dx("phone.veraForgetPlayFails") as? JSON
    }

    // Vera: "Who's watching?" (UI/Profiles/WhoIsWatchingView.swift), with the computer's rules (dx.bi's plugin, phone.vera*)
    func veraWho() async -> JSON? {
        let who = await dx("phone.veraWho") as? JSON
        if let who {
            let open = !who.bool("show") && !who.bool("mustChoose")
            cache.set(open ? veraTag(viewer) : nil, forKey: "x.openViewer")
        }
        return who
    }

    func veraSyncServer(_ action: String, _ value: String = "") async -> JSON? { await ask("dx", ["method": "phone.veraSyncServer", "args": [action, value]], timeout: 30) as? JSON }

    // (the addons of setups from others come off too, one setup at a time)
    func veraDeleteData(_ action: String, _ account: String = "") async -> JSON? { await ask("dx", ["method": "phone.veraDeleteData", "args": [action, account]], timeout: action == "delete" ? 300 : 30) as? JSON }

    func veraSyncVault(_ action: String, _ key: String = "", _ account: String = "") async -> JSON? { await ask("dx", ["method": "phone.veraSyncVault", "args": [action, key, account]], timeout: 90) as? JSON }

    func veraViewers() async -> JSON? { await dx("phone.viewers") as? JSON }

    func veraChooseViewer(_ id: String, pin: String?) async -> JSON? {
        let arg: Any = pin.map { $0 as Any } ?? NSNull()
        // (a switch waits up to 30 s for Stremio's answer: vera/profiles.js, switchTo)
        veraSwitchDepth += 1
        let r = await ask("dx", ["method": "phone.veraChooseViewer", "args": [id, arg]], timeout: 40) as? JSON
        if r?.bool("ok") == true {
            let target = viewers.first { $0.id == id }
            let targetTag = veraTag(target)
            let switched = viewer?.id != id || (veraCacheViewer != nil && veraCacheViewer != targetTag) || (veraBillboardViewer != nil && veraBillboardViewer != targetTag)
            if switched { veraOnViewerSwitch(to: target) }
            veraSwitchDepth -= 1
            if switched { await loadHome() }
            refreshExtras()
            return r
        }
        veraSwitchDepth -= 1
        return r
    }

    /** Adds a viewer. The page can ask for the parental PIN first ({ needPin }, then { wrongPin, locked, retryAfterMs }) */
    func veraAddViewer(_ name: String, pin: String? = nil) async -> JSON? {
        var args: [Any] = [name]
        if let pin, !pin.isEmpty { args.append(pin) }
        let r = await ask("dx", ["method": "phone.veraAddViewer", "args": args]) as? JSON
        if r?.bool("ok") == true { refreshExtras() }
        return r
    }
}
