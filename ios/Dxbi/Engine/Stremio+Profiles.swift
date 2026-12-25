import Foundation
import Observation

/** Profiles' and settings' own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class ProfilesLane: LaneState {
    func forget() {}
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
        await ask("saveSetting", ["key": key, "value": Json.decode(json) ?? NSNull()])
        refreshExtras()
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
