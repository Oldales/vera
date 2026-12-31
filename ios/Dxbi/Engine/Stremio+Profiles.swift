import Foundation
import Observation
import UIKit

struct ProfileWriteSession: Hashable {
    let generation: Int
    let viewerTag: String?
    let signOutSeq: Int
}

/** Profiles' and settings' own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class ProfilesLane: LaneState {
    /** Increments on every viewer/account switch (forget()); guards async replies against stale sessions */
    private(set) var generation = 0
    /** Plugin settings as last read for the current viewer; nil until loaded */
    var settings: [Setting]?
    /** True when the page failed to answer a settings request */
    var settingsLoadFailed = false
    /** The page's last answer about the profiles, and whose it was (`Stremio.recentProfiles`) */
    @ObservationIgnored var lastProfiles: (session: ProfileWriteSession, answer: JSON)?
    /** Current viewer's accent choice ("", "amber", "red", …), from phone.viewers */
    var accentKey = ""
    /** Current viewer's 18+ opt-in; nil while unknown or on kids profiles */
    var adultOn: Bool?
    /** Parental PIN unlocked for the current kids viewer session (cleared on switch) */
    private(set) var kidsUnlocked = false
    /** The installed addons have been asked for and may still come */
    var addonsLoading = false
    /** Whether encrypted API-key sync is configured (for AI & API keys summary; never holds the key) */
    var vaultConfigured = false
    /** Sync server status summary (for Privacy & sync) */
    var syncServerStored = ""
    var syncServerBuiltIn = ""
    var syncServerActive = ""
    var syncServerFull = ""
    /** What Profile's Share your setup row says (who you share with or whose setup you get) */
    var shareNote: String?

    /** Optimistic Stremio core setting overrides until Stremio confirms (or reverts after 5 s) */
    var stremioChosen: [String: Any] = [:]
    @ObservationIgnored private var stremioAsked = 0
    @ObservationIgnored private var stremioAskedFor: [String: Int] = [:]
    @ObservationIgnored private var stremioPendingWrites: JSON = [:]
    @ObservationIgnored var stremioWriteSession: ProfileWriteSession?
    @ObservationIgnored var stremioWriteTask: Task<Void, Never>?
    @ObservationIgnored private var pluginSaveSeq = 0
    @ObservationIgnored private var pluginSaveFor: [String: Int] = [:]
    @ObservationIgnored private var sensitivePasteboardChangeCount: Int?
    @ObservationIgnored var adultSaving = false

    /** Remembers the pasteboard changeCount when a recovery key is copied so forget() can wipe it if still ours */
    func recordSensitiveClipboardCopy(changeCount: Int = UIPasteboard.general.changeCount) {
        sensitivePasteboardChangeCount = changeCount
    }

    /** True only when Vera still owns the most recent clipboard entry */
    func shouldClearSensitiveClipboard(currentChangeCount: Int) -> Bool {
        guard let owned = sensitivePasteboardChangeCount else { return false }
        return owned == currentChangeCount
    }

    /** True only when an edit or sheet action still belongs to the active viewer session */
    func shouldAcceptEdit(for sessionGeneration: Int) -> Bool {
        sessionGeneration == generation
    }

    /** Unlocks Settings/Addons for a kids viewer only if the session hasn't changed since the PIN check started */
    @discardableResult
    func unlockKids(for sessionGeneration: Int) -> Bool {
        guard shouldAcceptEdit(for: sessionGeneration) else { return false }
        kidsUnlocked = true
        return true
    }

    /** The page that had the PIN is gone, and its next one is locked again */
    func lockKids() { kidsUnlocked = false }

    func recordStremioChoice(_ key: String, value: Any?) -> Int {
        stremioAsked += 1
        stremioAskedFor[key] = stremioAsked
        stremioChosen[key] = value ?? NSNull()
        return stremioAsked
    }

    func clearStremioChoiceIfCurrent(_ key: String, token: Int, sessionGeneration: Int? = nil) {
        if let sessionGeneration, sessionGeneration != generation { return }
        if stremioAskedFor[key] == token {
            stremioChosen.removeValue(forKey: key)
        }
    }

    /** Queues a Stremio core setting write so rapid edits merge and never race in engine-rpc's UpdateSettings */
    func enqueueStremioWrite(_ key: String, value: Any?) {
        stremioPendingWrites[key] = value ?? NSNull()
    }

    /** Takes all queued Stremio core setting writes for the next sequential RPC, or nil if none remain */
    func drainStremioWrites() -> JSON? {
        guard !stremioPendingWrites.isEmpty else { return nil }
        let batch = stremioPendingWrites
        stremioPendingWrites = [:]
        return batch
    }

    func beginPluginSave(_ key: String) -> Int {
        pluginSaveSeq += 1
        pluginSaveFor[key] = pluginSaveSeq
        return pluginSaveSeq
    }

    func isCurrentPluginSave(_ key: String, token: Int) -> Bool {
        pluginSaveFor[key] == token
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
        generation += 1
        lastProfiles = nil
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
        shareNote = nil
        stremioChosen = [:]
        stremioAsked += 1
        stremioAskedFor = [:]
        stremioPendingWrites = [:]
        stremioWriteSession = nil
        stremioWriteTask?.cancel()
        stremioWriteTask = nil
        pluginSaveSeq += 1
        pluginSaveFor = [:]
        if shouldClearSensitiveClipboard(currentChangeCount: UIPasteboard.general.changeCount) {
            UIPasteboard.general.items = []
        }
        sensitivePasteboardChangeCount = nil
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
        profilesLane.addonsLoading = true
        Task {
            do {
                _ = try await page.call("load", ["field": "installed_addons", "model": "InstalledAddonsWithFilters", "args": ["request": ["type": NSNull()] as JSON]])
                // (the list itself comes on its own, as a state of Stremio's)
                try? await Task.sleep(for: .seconds(1))
            } catch {
                print("[dx.bi] installed addons failed: \(error.localizedDescription)")
            }
            profilesLane.addonsLoading = false
        }
    }

    /** Stremio's addon lists: "official" or "community" */
    func loadRemoteAddons(_ catalog: String) {
        let request: JSON = ["base": "https://v3-cinemeta.strem.io/manifest.json", "path": ["resource": "addon_catalog", "type": "all", "id": catalog, "extra": [Any]()] as JSON]
        remoteAddonsLoading = true
        Task {
            do {
                _ = try await page.call("load", ["field": "remote_addons", "model": "CatalogWithFilters", "args": ["request": request]])
            } catch {
                print("[dx.bi] \(catalog) addons failed: \(error.localizedDescription)")
                remoteAddonsLoading = false
            }
        }
    }

    /** Each returns nil when it worked, else what went wrong */
    func install(_ addon: Addon, session: ProfileWriteSession) async -> String? {
        await attempt("addonInstall", ["transportUrl": addon.transportUrl], addonSession: session)
    }

    func uninstall(_ addon: Addon, session: ProfileWriteSession) async -> String? {
        await attempt("addonUninstall", ["transportUrl": addon.transportUrl], addonSession: session)
    }

    func install(link: String, session: ProfileWriteSession? = nil) async -> String? {
        await attempt("addonFromUrl", ["url": link], addonSession: session ?? profileWriteSession)
    }

    func attempt(_ op: String, _ args: JSON, addonSession: ProfileWriteSession? = nil) async -> String? {
        if let addonSession, !canWriteAddons(for: addonSession) { return "Profile changed." }
        do {
            _ = try await page.call(op, args)
            if let addonSession, !canWriteAddons(for: addonSession) { return "Profile changed." }
            await loadHome()
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    /** True only while the same viewer, kids flag and lane generation remain active */
    func sameProfileSession(_ generation: Int, viewerTag: String?) -> Bool {
        profilesLane.generation == generation && veraTag(viewer) == viewerTag
    }

    var profileWriteSession: ProfileWriteSession {
        ProfileWriteSession(generation: profilesLane.generation, viewerTag: veraTag(viewer), signOutSeq: veraSignOutSeq)
    }

    func canWriteProfile(for session: ProfileWriteSession) -> Bool {
        veraSwitchDepth == 0 && profileWriteSession == session
    }

    func canWriteAddons(for session: ProfileWriteSession) -> Bool {
        canWriteProfile(for: session) && viewer != nil && (viewer?.kids == false || profilesLane.kidsUnlocked)
    }

    func updateSettings(_ changes: JSON) {
        let session = profileWriteSession
        guard canWriteProfile(for: session) else { return }
        queueStremioWrites(changes, for: session)
    }

    func settings() async -> [Setting] { await answeredSettings() ?? [] }

    /** Nil when the page didn't answer, which isn't the same as a page without settings */
    func answeredSettings() async -> [Setting]? {
        ((await ask("settings")) as? [Any])?.compactMap { $0 as? JSON }.map(Setting.init)
    }

    func saveSetting(_ key: String, json: String) async {
        _ = await saveSettingChecked(key, json: json)
    }

    /** Saves a plugin setting; rejects stale sessions at dispatch and reverts optimistic cache on failure */
    func saveSettingChecked(
        _ key: String,
        json: String,
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async -> Bool {
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag) else { return false }
        let saveToken = profilesLane.beginPluginSave(key)
        let previousValue = profilesLane.settings?.first { $0.key == key }?.value
        if let i = profilesLane.settings?.firstIndex(where: { $0.key == key }) {
            profilesLane.settings?[i].value = json
        }
        do {
            _ = try await page.call("saveSetting", ["key": key, "value": Json.decode(json) ?? NSNull()])
        } catch {
            print("[dx.bi] saveSetting failed: \(error.localizedDescription)")
            if sameProfileSession(gen, viewerTag: whoTag),
               profilesLane.isCurrentPluginSave(key, token: saveToken),
               let previousValue,
               let i = profilesLane.settings?.firstIndex(where: { $0.key == key }) {
                profilesLane.settings?[i].value = previousValue
            }
            return false
        }
        guard sameProfileSession(gen, viewerTag: whoTag) else { return false }
        refreshExtras()
        return true
    }

    /** Loads all settings state for the current viewer (plugin settings, accent, sync status, 18+ opt-in) */
    func refreshSettings(leaveOut: Set<String>) async {
        let gen = profilesLane.generation
        guard let whoTag = veraTag(viewer) else { return }
        let isKids = viewer?.kids == true
        profilesLane.settingsLoadFailed = false

        let raw = await ask("settings") as? [Any]
        guard sameProfileSession(gen, viewerTag: whoTag) else { return }
        if let raw {
            let fresh = raw.compactMap { $0 as? JSON }.map(Setting.init).filter { !leaveOut.contains($0.key) }
            profilesLane.settings = fresh
            profilesLane.settingsLoadFailed = false
        } else if profilesLane.settings == nil {
            profilesLane.settingsLoadFailed = true
            return
        }

        if let v = await dx("phone.viewers") as? JSON, sameProfileSession(gen, viewerTag: whoTag) {
            profilesLane.accentKey = v.string("accentKey")
            VeraAccent.shared.set(v.text("accent"))
        }
        guard sameProfileSession(gen, viewerTag: whoTag) else { return }

        if let vault = await veraSyncVault("show"), sameProfileSession(gen, viewerTag: whoTag) {
            // Only remember whether a recovery key is set — never keep the key itself in lane state
            profilesLane.vaultConfigured = !vault.string("key").isEmpty
        }
        guard sameProfileSession(gen, viewerTag: whoTag) else { return }

        if let sync = await veraSyncServer("show"), sameProfileSession(gen, viewerTag: whoTag) {
            profilesLane.syncServerStored = sync.string("stored")
            profilesLane.syncServerBuiltIn = sync.string("builtIn")
            profilesLane.syncServerActive = sync.string("active")
            profilesLane.syncServerFull = sync.string("full")
        }
        guard sameProfileSession(gen, viewerTag: whoTag) else { return }

        if !isKids, let moods = await dx("phone.veraMoodsState") as? JSON, sameProfileSession(gen, viewerTag: whoTag) {
            profilesLane.adultOn = Self.adultOptIn(from: moods)
        } else if sameProfileSession(gen, viewerTag: whoTag) {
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

    /** Saves a Stremio core setting optimistically through a serialized write queue; reverts after 5 s if unconfirmed */
    func setStremioSetting(
        _ key: String,
        value: Any?,
        expectedSession: ProfileWriteSession? = nil
    ) {
        let session = expectedSession ?? profileWriteSession
        guard canWriteProfile(for: session) else { return }
        let token = profilesLane.recordStremioChoice(key, value: value)
        queueStremioWrites([key: value ?? NSNull()], for: session)
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(5))
            self?.profilesLane.clearStremioChoiceIfCurrent(key, token: token, sessionGeneration: session.generation)
        }
    }

    private func queueStremioWrites(_ changes: JSON, for session: ProfileWriteSession) {
        if profilesLane.stremioWriteSession != session {
            _ = profilesLane.drainStremioWrites()
            profilesLane.stremioWriteSession = session
        }
        for (key, value) in changes {
            profilesLane.enqueueStremioWrite(key, value: value)
        }
        flushStremioWrites()
    }

    private func flushStremioWrites() {
        guard profilesLane.stremioWriteTask == nil else { return }
        profilesLane.stremioWriteTask = Task { @MainActor [weak self] in
            while let self, !Task.isCancelled,
                  let session = self.profilesLane.stremioWriteSession, self.canWriteProfile(for: session),
                  let batch = self.profilesLane.drainStremioWrites() {
                await self.ask("updateSettings", ["changes": batch])
            }
            if let self, !Task.isCancelled {
                _ = self.profilesLane.drainStremioWrites()
                self.profilesLane.stremioWriteSession = nil
                self.profilesLane.stremioWriteTask = nil
            }
        }
    }

    /** Re-probes the configured streaming server when Core left it in Err */
    func reloadStreamingServer() {
        let session = profileWriteSession
        let url = (stremioSettingValue("streamingServerUrl") as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        guard !url.isEmpty, streamingServer?.string("state") == "Err" else { return }
        Task {
            guard canWriteProfile(for: session) else { return }
            await ask("dispatch", ["action": ["action": "StreamingServer", "args": ["action": "Reload"]] as JSON])
        }
    }

    /** Saves the viewer's accent choice ("", "amber", "red", …) immediately and syncs to the plugin */
    func veraSetAccent(
        _ key: String,
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async {
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag), let id = viewer?.id else { return }
        let prevKey = profilesLane.accentKey
        profilesLane.accentKey = key
        let hex = SettingsCatalog.accentHex[key] ?? SettingsCatalog.defaultAccentHex
        VeraAccent.shared.set(hex)
        let saved = await dx("phone.veraSaveProfile", id, ["accent": key] as JSON, NSNull())
        guard sameProfileSession(gen, viewerTag: whoTag) else { return }
        if let v = await dx("phone.viewers") as? JSON {
            guard sameProfileSession(gen, viewerTag: whoTag) else { return }
            profilesLane.accentKey = v.string("accentKey")
            VeraAccent.shared.set(v.text("accent"))
        } else if saved == nil {
            profilesLane.accentKey = prevKey
            VeraAccent.shared.set(SettingsCatalog.accentHex[prevKey] ?? SettingsCatalog.defaultAccentHex)
        }
    }

    /** Saves this adult viewer's 18+ opt-in; returns true if confirmed */
    func saveAdultContent(
        _ on: Bool,
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async -> Bool {
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag), viewer?.kids == false, !profilesLane.adultSaving, profilesLane.adultOn != nil else { return false }
        let stamp = titleViewerStamp()
        profilesLane.adultSaving = true
        let undoChange = noteAdultContentChanged(on, for: viewer?.id, stamp: stamp)
        // (the page saves it for whoever is watching there: never another viewer than the one who was asked)
        let state = await dxForViewer(stamp.viewerId, "phone.veraAdultContent", on) as? JSON
        guard sameProfileSession(gen, viewerTag: whoTag) else { return false }
        profilesLane.adultSaving = false
        guard sameTitleViewer(stamp) else { return false }
        // (again: what was asked for before the page knew may have come in since)
        noteAdultContentChanged(on, for: viewer?.id, stamp: stamp)
        // (also when it wasn't saved: Home's rows are gone either way, and have to come back)
        refreshExtras()
        let now = Self.adultOptIn(from: state)
        if now != on {
            undoChange?.undo()
            if state?.object("adultContent") != nil {
                profilesLane.adultOn = now
                if var rules = homeLane.rules, let now {
                    rules.adultContent = now
                    homeLane.rules = rules
                }
            }
            searchLane.limitsChanged(stremio: self)
            return false
        }
        // (only now: the page chooses Search's lists by what it has saved)
        searchLane.limitsChanged(stremio: self)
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

    /** Single session-bound writer for `x.openViewer` so stale replies, wrong accounts, or PIN-unlocked sessions never authorize offline open */
    private func updateOfflineOpenMarker(expectedSession: ProfileWriteSession, expectedMarker: String?, allow: Bool) {
        guard profileWriteSession == expectedSession else { return }
        let currentMarker = veraOfflineOpenMarker(for: expectedSession.viewerTag)
        if allow, let marker = expectedMarker, currentMarker == marker {
            cache.set(marker, forKey: "x.openViewer")
        } else {
            cache.removeObject(forKey: "x.openViewer")
        }
    }

    /** Clears the offline open marker whenever profile access rules, PINs, or viewer counts change */
    private func clearOfflineOpenMarker() {
        cache.removeObject(forKey: "x.openViewer")
    }

    // Vera: "Who's watching?" (UI/Profiles/WhoIsWatchingView.swift), with the computer's rules (dx.bi's plugin, phone.vera*)
    // Its short answer, for when veraProfiles has none. It never says `instantHomeSafe`, so it can take the offline
    // marker away, not give it, and it leaves a marker alone that veraProfiles gave
    func veraWho() async -> JSON? {
        let session = profileWriteSession
        let who = await dx("phone.veraWho") as? JSON
        if let who, profileWriteSession == session, ProfilePolicy.endsOfflineOpen(who: who, viewers: viewers.count) { clearOfflineOpenMarker() }
        return who
    }

    func veraSyncServer(_ action: String, _ value: String = "") async -> JSON? { await ask("dx", ["method": "phone.veraSyncServer", "args": [action, value]], timeout: 30) as? JSON }

    // (the addons of setups from others come off too, one setup at a time)
    func veraDeleteData(_ action: String, _ account: String = "") async -> JSON? { await ask("dx", ["method": "phone.veraDeleteData", "args": [action, account]], timeout: action == "delete" ? 300 : 30) as? JSON }

    func veraSyncVault(_ action: String, _ key: String = "", _ account: String = "") async -> JSON? { await ask("dx", ["method": "phone.veraSyncVault", "args": [action, key, account]], timeout: 90) as? JSON }

    /** Share your setup RPCs (phone.veraShare<method>), with Android's timeouts for slow crypto/addon steps */
    func veraShare(_ method: String, _ args: Any...) async -> JSON? {
        let timeout: Double
        switch method {
        case "Sync": timeout = 240
        case "Code", "Approve": timeout = 210
        case "Step", "Disconnect": timeout = 150
        case "Options": timeout = 120
        case "State", "Peek", "Claim", "ClaimState": timeout = 90
        default: timeout = 30
        }
        return await ask("dx", ["method": "phone.veraShare\(method)", "args": args], timeout: timeout) as? JSON
    }

    /** Refreshes addons, Home, extras and settings after a Share your setup apply or disconnect */
    func veraAfterShare() async {
        let gen = profilesLane.generation
        let whoTag = veraTag(viewer)
        loadAddons()
        await loadHome()
        guard sameProfileSession(gen, viewerTag: whoTag) else { return }
        refreshExtras()
        if profilesLane.settings != nil {
            await refreshSettings(leaveOut: DxbiSettingsView.leaveOut)
        }
    }

    /** Updates Profile's Share your setup subtitle for the active adult signed-in viewer */
    func refreshShareNote() async {
        guard account?.signedIn == true, viewer?.kids == false else { return }
        let gen = profilesLane.generation
        let whoTag = veraTag(viewer)
        guard let state = await veraShare("State"), sameProfileSession(gen, viewerTag: whoTag) else { return }
        guard state.bool("signedIn"), state.text("error") == nil else { return }
        profilesLane.shareNote = ShareParts.note(from: state)
    }

    func veraViewers() async -> JSON? { await dx("phone.viewers") as? JSON }

    func veraChooseViewer(_ id: String, pin: String?) async -> JSON? {
        let arg: Any = pin.map { $0 as Any } ?? NSNull()
        // Flush active playback progress before veraSwitchDepth suppresses emissions (PlaybackProgressSpec.lean)
        flushPlaybackForSwitch()
        // (a switch waits up to 30 s for Stremio's answer: vera/profiles.js, switchTo)
        veraSwitchDepth += 1
        let r = await ask("dx", ["method": "phone.veraChooseViewer", "args": [id, arg]], timeout: 40) as? JSON
        let pinBlocked = r?.bool("needPin") == true || r?.bool("wrongPin") == true || r?.bool("locked") == true
        if r?.bool("ok") == true && !pinBlocked {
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
    func veraAddViewer(
        _ name: String,
        pin: String? = nil,
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async -> JSON? {
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        var args: [Any] = [name]
        if let pin, !pin.isEmpty { args.append(pin) }
        let r = await ask("dx", ["method": "phone.veraAddViewer", "args": args]) as? JSON
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        if r?.bool("ok") == true {
            clearOfflineOpenMarker()
            refreshExtras()
        }
        return r
    }

    /** Full profile management payload (profiles, kids ages, Stremio profiles & avatars, colour/emoji palettes) */
    func veraProfiles() async -> JSON? {
        let session = profileWriteSession
        let marker = veraOfflineOpenMarker(for: session.viewerTag)
        let profiles = await ask("dx", ["method": "phone.veraProfiles", "args": [Any]()], timeout: 30) as? JSON
        if let profiles, profileWriteSession == session {
            let safeOffline = ProfilePolicy.mayMarkOfflineOpen(profiles: profiles)
            updateOfflineOpenMarker(expectedSession: session, expectedMarker: marker, allow: safeOffline)
            profilesLane.lastProfiles = (session, profiles)
        }
        return profiles
    }

    /** What [veraProfiles] said last to this very viewer, for who can't wait for a new answer */
    var recentProfiles: JSON? {
        profilesLane.lastProfiles.flatMap { $0.session == profileWriteSession ? $0.answer : nil }
    }

    /** Forces App.swift's startup Who's watching / mustChoose check to re-run (e.g. after deleting the active profile) */
    func veraRequireViewerRecheck() {
        clearOfflineOpenMarker()
        viewers = []
        veraSignOutSeq += 1
        refreshExtras()
    }

    /** Verifies the parental PIN for profile management ({ ok }, or { ok: false, locked, retryAfterMs }) */
    func veraPinCheck(_ pin: String) async -> JSON? {
        await dx("phone.veraPinCheck", pin) as? JSON
    }

    /** Saves profile edits (name, picture/colour/icon, kids age, pinToOpen, autoplay, manageAddons) */
    func veraSaveProfile(
        _ id: String,
        change: JSON,
        pin: String?,
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async -> JSON? {
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        let pinArg: Any = pin.map { $0 as Any } ?? NSNull()
        let r = await ask("dx", ["method": "phone.veraSaveProfile", "args": [id, change, pinArg] as [Any]], timeout: 30) as? JSON
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        if r?.bool("ok") == true {
            if change["pinToOpen"] != nil || change["kids"] != nil {
                clearOfflineOpenMarker()
            }
            refreshExtras()
        }
        return r
    }

    /** Saves a cropped JPEG data URL photo for a profile */
    func veraSaveProfilePhoto(
        _ id: String,
        data: String,
        pin: String?,
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async -> JSON? {
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        let pinArg: Any = pin.map { $0 as Any } ?? NSNull()
        let r = await ask("dx", ["method": "phone.veraSaveProfilePhoto", "args": [id, data, pinArg] as [Any]], timeout: 30) as? JSON
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        if r?.bool("ok") == true { refreshExtras() }
        return r
    }

    /** Deletes a profile (clearing active viewer caches immediately when deleting the current profile) */
    func veraRemoveProfile(
        _ id: String,
        pin: String?,
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async -> JSON? {
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        let wasActive = viewer?.id == id
        let pinArg: Any = pin.map { $0 as Any } ?? NSNull()
        let r = await ask("dx", ["method": "phone.veraRemoveProfile", "args": [id, pinArg] as [Any]], timeout: 30) as? JSON
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        if r?.bool("ok") == true {
            clearOfflineOpenMarker()
            if wasActive { veraOnViewerSwitch(to: nil) }
            refreshExtras()
        }
        return r
    }

    /** Sets or removes (empty string) a Stremio profile's 4-digit PIN */
    func veraStremioPin(
        _ id: String,
        pin: String,
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async -> JSON? {
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        let r = await ask("dx", ["method": "phone.veraStremioPin", "args": [id, pin]], timeout: 30) as? JSON
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        if r?.bool("ok") == true { clearOfflineOpenMarker() }
        return r
    }

    /** Creates the device's parental PIN (4-8 digits) when none is set yet */
    func veraSetParentPin(
        _ pin: String,
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async -> JSON? {
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        let r = await ask("dx", ["method": "phone.veraSetParentPin", "args": [pin]], timeout: 30) as? JSON
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        if r?.bool("ok") == true { clearOfflineOpenMarker() }
        return r
    }

    /** The plugin's curated illustrated avatar list */
    func veraIllustrated(
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async -> [String] {
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag) else { return [] }
        let raw = await dx("phone.veraIllustrated") as? [Any]
        guard sameProfileSession(gen, viewerTag: whoTag) else { return [] }
        return raw?.compactMap { $0 as? String }.filter { !$0.isEmpty } ?? []
    }

    /** Shows and anime watched on [viewerId], for the profile picture chooser's Shows tab */
    func veraAvatarShows(
        viewerId: String,
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async -> [AvatarShow]? {
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        let raw = await dx("phone.veraAvatarShows", viewerId) as? [Any]
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        guard let raw else { return [] }
        return Self.dedupeAvatarShows(raw.compactMap { ($0 as? JSON).map(AvatarShow.init) })
    }

    /** Searches shows and anime for character avatars (uses `VeraShared` when present, else the page bridge) */
    func veraAvatarSearch(
        _ words: String,
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async -> [AvatarShow]? {
        let clean = String(words.trimmingCharacters(in: .whitespacesAndNewlines).prefix(60))
        guard !clean.isEmpty else { return [] }
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        let found: [AvatarShow]?
        if VeraShared.shared.isHere {
            found = await VeraShared.shared.avatarShows(clean)
        } else {
            let r = await dx("phone.veraAvatarSearch", clean) as? JSON
            if let list = r?["list"] as? [Any] {
                found = list.compactMap { ($0 as? JSON).map(AvatarShow.init) }
            } else {
                found = nil
            }
        }
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        return found.map(Self.dedupeAvatarShows)
    }

    /** Loads character/person pictures for one show (uses `VeraShared` when present, else the page bridge) */
    func veraAvatarFaces(
        _ show: AvatarShow,
        expectedGeneration: Int? = nil,
        expectedViewerTag: String? = nil
    ) async -> [AvatarFace]? {
        let gen = expectedGeneration ?? profilesLane.generation
        let whoTag = expectedGeneration != nil ? expectedViewerTag : veraTag(viewer)
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        let found: [AvatarFace]?
        if VeraShared.shared.isHere {
            found = await VeraShared.shared.avatarFaces(show)
        } else {
            let r = await dx("phone.veraAvatarCharacters", show.key, show.name) as? JSON
            if let list = r?["list"] as? [Any] {
                found = list.compactMap { ($0 as? JSON).map(AvatarFace.init) }
            } else {
                found = nil
            }
        }
        guard sameProfileSession(gen, viewerTag: whoTag) else { return nil }
        return found.map(Self.dedupeAvatarFaces)
    }

    private static func dedupeAvatarShows(_ list: [AvatarShow]) -> [AvatarShow] {
        var seen = Set<String>()
        return list.filter { !$0.key.isEmpty && seen.insert($0.key).inserted }
    }

    private static func dedupeAvatarFaces(_ list: [AvatarFace]) -> [AvatarFace] {
        var seen = Set<String>()
        return list.filter { !$0.picture.isEmpty && seen.insert($0.picture).inserted }
    }
}
