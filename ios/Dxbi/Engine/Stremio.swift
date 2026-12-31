import Foundation
import Observation
import UIKit

/**
 * What one lane keeps for its screens beyond the state below. A Swift extension can't hold any, so each Stremio+….swift
 * has a class for its own, held here: a lane adds to it without touching this file.
 */
@MainActor
protocol LaneState: AnyObject {
    /** Another viewer or account: nothing of the one before may stay */
    func forget()
}

/**
 * Stremio as the app's screens see it: what to show (kept current, and remembered between launches
 * so the app opens on the last Home it showed) and what they can do. All of it through [Page].
 *
 * This file is the part every screen shares: the page's state, who's watching, signing out. What a screen can do is in its
 * lane's Stremio+Home, +Title, +Search, +Profiles, +Library, +Play, +Party, +Lumi (and +Stats).
 */
@MainActor
@Observable
final class Stremio {

    /** Where the app's next stream goes: dx.bi's player, another app (Infuse, VLC…), or Downloads */
    enum Target { case player, otherApp, download }

    @ObservationIgnored let page = Page()
    @ObservationIgnored let cache = UserDefaults.standard

    @ObservationIgnored let homeLane = HomeLane()
    @ObservationIgnored let titleLane = TitleLane()
    @ObservationIgnored let searchLane = SearchLane()
    @ObservationIgnored let profilesLane = ProfilesLane()
    @ObservationIgnored let libraryLane = LibraryLane()
    @ObservationIgnored let playLane = PlayLane()
    @ObservationIgnored let partyLane = PartyLane()
    @ObservationIgnored let lumiLane = LumiLane()
    private var lanes: [any LaneState] { [homeLane, titleLane, searchLane, profilesLane, libraryLane, playLane, partyLane, lumiLane] }

    var ready = false
    var account: Account?
    var continueWatching: [Continue] = []
    var rows: [Row] = []
    var allRows: [Row] = []
    var billboard: [Title] = []
    var myList: [ListRow] = []
    var forYou: ListRow?
    var airing: [Airing] = []
    // Vera: the row asked for again once its list is built (vera/patch.mjs section 29)
    @ObservationIgnored var veraAiringTask: Task<Void, Never>?
    var layout = HomeLayout()
    var viewers: [Viewer] = []
    var viewer: Viewer?
    // Vera (REV 90): increments on sign-out / account switch so App.swift re-enables "Who's watching?"
    var veraSignOutSeq = 0
    /** Whose Home, Library and open pages these are ("id:kids"): from the last start until the page has said */
    var veraCacheViewer: String?
    @ObservationIgnored var veraBillboardViewer: String?
    @ObservationIgnored private var veraLastAccount = ""
    @ObservationIgnored private var veraLastAccountHasId = false
    @ObservationIgnored var veraSwitchDepth = 0
    /** A sign-out the page hasn't confirmed yet (AccountWatchSpec.lean, heldSignOut). Kept across restarts */
    @ObservationIgnored private var veraSigningOut = false
    @ObservationIgnored private var veraSignOutTask: Task<Void, Never>?
    @ObservationIgnored var veraRefreshGen = 0
    @ObservationIgnored var searchRequestId = 0

    func veraTag(_ v: Viewer?) -> String? {
        guard let v else { return nil }
        return "\(v.id):\(v.kids ? 1 : 0)"
    }

    var details: Details?
    var search: [Row] = []
    var searchLoading = false
    var discover: Discover?
    var library: [Title] = []
    var installedAddons: [Addon] = []
    var remoteAddons: [Addon] = []
    var remoteAddonsLoading = false
    /** Settled addon descriptors for the active viewer (includes declared resources such as `stream`). */
    var veraAddonBundle: SetupAddonBundle?
    var streamingServer: JSON?
    var profileSettings: JSON = [:]

    /** Browsing without an account (Stremio allows it: no sync) */
    var guest: Bool { didSet { cache.set(guest, forKey: "guest") } }
    /** Settings → Play videos in another app */
    var otherApp: String? { didSet { cache.set(otherApp, forKey: "otherApp") } }

    /** A short message at the foot of the screen (the page's toasts, errors, what was just done) */
    var toast: Toast?
    /** What the player is showing (the page's play payload), while it's open */
    var playback: Playback?

    @ObservationIgnored private var board: JSON?
    @ObservationIgnored var nextTarget = Target.player
    @ObservationIgnored private var extrasTask: Task<Void, Never>?
    @ObservationIgnored private var lastContinue: String?
    @ObservationIgnored var onVeraPickFailed: ((String) -> Void)?

    /** Where the page waits, out of sight: a screen Stremio has nothing on */
    private static let parked = "#/dxbi"

    init() {
        guest = cache.bool(forKey: "guest")
        veraSigningOut = cache.bool(forKey: "signingOut")
        otherApp = cache.string(forKey: "otherApp")
        scrubSaved()
        // Discard legacy viewer-only offline markers (v2 binds account + viewer)
        if let old = cache.string(forKey: "x.openViewer"), !old.hasPrefix("v2:") {
            cache.removeObject(forKey: "x.openViewer")
        }
        // the last of each, from the launch before (Home caches only when viewer-tagged, REV 90)
        veraCacheViewer = cache.string(forKey: "x.cacheViewer")
        veraBillboardViewer = cache.string(forKey: "x.billboardViewer")
        apply("ctx", remembered("ctx"))
        veraLastAccount = account?.accountKey ?? ""
        veraLastAccountHasId = account?.signedIn == true && !(account?.accountId ?? "").isEmpty
        if veraCacheViewer != nil {
            apply("board", Self.savedBoard(remembered("board")))
            apply("continue_watching_preview", remembered("continue_watching_preview"))
            if veraBillboardViewer != nil && veraBillboardViewer == veraCacheViewer {
                billboard = (savedList("x.billboard") ?? []).map(Title.init)
            }
            myList = (savedList("x.myList") ?? []).map(ListRow.init)
            forYou = savedList("x.forYou")?.first.map(ListRow.init).flatMap { $0.items.isEmpty ? nil : $0 }
            airing = (savedList("x.airing") ?? []).map(Airing.init)
            layout = HomeLayout(cache.string(forKey: "x.layout").flatMap { Json.decode($0) as? JSON })
            rows = layout.arrange(Row.list(board))
        }

        page.onState = { [weak self] field, data in self?.apply(field, data, save: true) }
        page.onAddons = { [weak self] data in self?.veraAddonBundle = SetupAddonBundle.parse(data) }
        page.onPageEvent = { [weak self] event, args in self?.handlePageEvent(event, args) }
        page.onReady = { [weak self] in self?.started() }
        page.onGone = { [weak self] in
            self?.ready = false
            self?.profilesLane.lockKids()
        }
        page.onToast = { [weak self] text in self?.show(text) }
        page.onPlay = { [weak self] json in self?.handOver(json) }
        page.onControl = { [weak self] c in self?.playback?.control(c) }
        page.onNextEnd = { [weak self] token in self?.endTransition(token) }
        Downloads.shared.stremio = self
        for field in ["ctx", "board", "continue_watching_preview", "meta_details", "search", "discover", "library", "installed_addons", "remote_addons", "streaming_server"] {
            page.watch(field)
        }
    }

    /** [undo] takes back what [text] says was done, while it shows */
    func show(_ text: String, undo: (@MainActor () -> Void)? = nil) {
        let shown = Toast(text: text, undo: undo)
        toast = shown
        UIAccessibility.post(notification: .announcement, argument: undo == nil ? text : "\(text). Undo is at the foot of the screen.")
        Task { @MainActor in
            // (VoiceOver needs longer to get to the button)
            try? await Task.sleep(for: .seconds(undo != nil && UIAccessibility.isVoiceOverRunning ? 20 : shown.seconds))
            if toast?.id == shown.id { toast = nil }
        }
    }

    /** Permanent page-event dispatch (survives temporary listeners like `signIn` clearing `page.onEvent`). */
    func handlePageEvent(_ event: String, _ args: JSON?) {
        if event == "VeraPickFailed", let videoId = args?.text("videoId"), !videoId.isEmpty {
            onVeraPickFailed?(videoId)
            veraPickFailed(videoId)
        }
    }

    // MARK: - State from the page

    /**
     * What's kept on the phone of a state (the live one stays whole). An addon's address often has a debrid key in it, so
     * none is kept: not the account's addon list, a row's Discover link, or a Continue Watching item's player link. Rows
     * have See All again once the page answers. A title its addon marks adult isn't kept either: 18+ may be off by the next
     * start, and it comes back with the addon's answer.
     */
    static func forDisk(_ field: String, _ data: JSON) -> JSON {
        var kept = data
        switch field {
        case "ctx":
            kept["addons"] = nil
        case "board":
            kept["catalogs"] = data.objects("catalogs").map { row -> JSON in
                var row = row
                row["discover"] = nil
                if row["items"] != nil { row["items"] = row.objects("items").filter { !HomeTitleFilter.isAdultJSON($0) } }
                return row
            }
            kept[boardMarks] = true
        case "continue_watching_preview":
            kept["items"] = data.objects("items").map { item -> JSON in
                var item = item
                item["play"] = nil
                return item
            }
        default: break
        }
        return kept
    }

    /**
     * Home's rows saved up to 2.38.632 don't say which titles their addon marked adult, so they can't be told from the others:
     * they aren't shown, and the addons are asked as on a first start (Android's savedBoard, AdultSafetySpec.lean section 13)
     */
    private static let boardMarks = "adultMarks"
    static func savedBoard(_ saved: JSON?) -> JSON? { saved.flatMap { $0.bool(boardMarks) ? $0 : nil } }

    /** Copies saved by a version that kept those addresses: cleaned, once */
    private func scrubSaved() {
        guard !cache.bool(forKey: "state.scrubbed") else { return }
        for field in ["ctx", "board", "continue_watching_preview"] where cache.object(forKey: "state.\(field)") != nil {
            if let old = remembered(field), field != "board" || Self.savedBoard(old) != nil {
                cache.set(Json.encode(Self.forDisk(field, old)), forKey: "state.\(field)")
            } else {
                cache.removeObject(forKey: "state.\(field)")
            }
        }
        cache.set(true, forKey: "state.scrubbed")
    }

    private func remembered(_ field: String) -> JSON? {
        cache.string(forKey: "state.\(field)").flatMap { Json.decode($0) as? JSON }
    }

    private func savedList(_ key: String) -> [JSON]? {
        cache.string(forKey: key).flatMap { Json.decode($0) as? [Any] }?.compactMap { $0 as? JSON }
    }

    private func apply(_ field: String, _ data: JSON?, save: Bool = false) {
        guard let data else { return }
        // (while a sign-out is on its way, a signed-in account is the one being signed out; no one signed in is its end)
        if veraSigningOut, field == "ctx", !data.bool("signedIn") { veraSignedOut() }
        if veraSigningOut { return }
        if field != "ctx", veraSwitchDepth > 0 { return }
        if save, ["ctx", "board", "continue_watching_preview"].contains(field) {
            cache.set(Json.encode(Self.forDisk(field, data)), forKey: "state.\(field)")
            if field != "ctx", let tag = veraTag(viewer) {
                veraCacheViewer = tag
                cache.set(tag, forKey: "x.cacheViewer")
            }
        }
        switch field {
        case "ctx":
            let nextAccount = Account(data)
            let signedIn = nextAccount?.signedIn == true
            let nextKey = nextAccount?.accountKey ?? ""
            let nextHasId = signedIn && !(nextAccount?.accountId ?? "").isEmpty
            let prevKey = veraLastAccount
            let prevHasId = veraLastAccountHasId
            let upgradingKey = !prevHasId && !prevKey.isEmpty && nextHasId
            var needsReload = false
            if save {
                if !signedIn && !prevKey.isEmpty {
                    veraClearAccountState(signingOut: true)
                } else if signedIn && !nextKey.isEmpty && !prevKey.isEmpty && nextKey != prevKey && !upgradingKey {
                    veraClearAccountState(signingOut: false)
                    needsReload = ready
                } else if signedIn && !nextKey.isEmpty && prevKey.isEmpty && ready {
                    // (what a guest searched, watched and set up isn't this account's, and both can have a viewer called
                    // "main": cleared as between two accounts. App.swift asks who's watching once this one's are here)
                    veraClearAccountState(signingOut: false)
                    needsReload = true
                }
            }
            if !signedIn {
                veraLastAccount = ""
                veraLastAccountHasId = false
            } else if !nextKey.isEmpty {
                veraLastAccount = nextKey
                veraLastAccountHasId = nextHasId || (nextKey == prevKey && prevHasId)
            }
            account = nextAccount
            if save {
                // (each account's downloads are its own; one without an id, which Stremio always gives, changes nothing)
                if !signedIn { Downloads.shared.setAccount("") }
                else if let id = nextAccount?.accountId, !id.isEmpty { Downloads.shared.setAccount(id) }
            }
            profileSettings = data.object("settings") ?? [:]
            if needsReload {
                Task {
                    _ = await self.dx("phone.veraSignedIn")
                    await self.loadHome()
                    self.refreshExtras()
                }
            }
        case "board":
            board = data
            allRows = Row.list(data)
            rows = layout.arrange(allRows)
        case "continue_watching_preview":
            continueWatching = Continue.list(data)
            // the library changing (watched something, added to the list, another device) changes dx.bi's rows
            let sig = Json.encode(data)
            if lastContinue != nil, sig != lastContinue, ready { refreshExtras() }
            lastContinue = sig
        case "meta_details": details = Details(data)
        case "search":
            // P5-1: ignore stale Search pushes from an earlier query or prior viewer after a profile switch
            let req = data.int("request")
            let currentViewer = veraTag(viewer) ?? ""
            if req > 0 && req == searchRequestId && data.string("viewer") == currentViewer {
                search = Row.list(data)
                searchLoading = false
            }
        case "discover": discover = Discover(data)
        case "library": library = data.objects("items").map(Title.init)
        case "installed_addons": installedAddons = data.objects("items").map(Addon.init)
        case "remote_addons":
            remoteAddons = data.objects("items").map(Addon.init)
            remoteAddonsLoading = Load(data) == .loading
        case "streaming_server": streamingServer = data
        default: break
        }
    }

    private func started() {
        ready = true
        Task {
            // The page itself boots at #/dxbi so its own Home never mounts out of sight; keep parking as a guard.
            await ask("go", ["hash": Self.parked])
            // (a sign-out still on its way first, so nothing more of that account is loaded)
            await veraFinishSignOut().value
            // Run Home catalogs and profile extras concurrently instead of serializing extras behind loadHome().
            refreshExtras()
            await loadHome()
        }
    }

    @discardableResult
    func ask(_ op: String, _ args: JSON = [:], timeout: Double = 20) async -> Any? {
        do {
            return try await page.call(op, args, timeout: timeout)
        } catch {
            print("[dx.bi] \(op) failed: \(error.localizedDescription)")
            return nil
        }
    }

    @discardableResult
    func dx(_ method: String, _ args: Any...) async -> Any? {
        await ask("dx", ["method": method, "args": args])
    }

    /**
     * Calls `dx` for one viewer: the page does it only while that viewer is on and their profile has settled
     * (`dx` in `vera/bridge/engine-rpc.js`). Nobody known yet: it isn't asked at all, as Android's `veraCallForViewer`
     */
    @discardableResult
    func dxForViewer(_ viewerId: String?, _ method: String, _ args: Any..., timeout: Double = 20) async -> Any? {
        await dxForViewerArray(viewerId, method, args, timeout: timeout)
    }

    /** Array-argument form of `dxForViewer` for callers that build their own argument list */
    @discardableResult
    func dxForViewerArray(_ viewerId: String?, _ method: String, _ args: [Any], timeout: Double = 20) async -> Any? {
        guard let viewerId, !viewerId.isEmpty else { return nil }
        return await ask("dx", ["method": method, "args": args, "viewer": viewerId], timeout: timeout)
    }

    /**
     * For a read that has to say why it failed (Library): throws what went wrong. Asked before anyone is known it goes without
     * a viewer, and its caller checks who the answer says it's for
     */
    func dxForViewerThrowing(_ viewerId: String?, _ method: String, _ args: Any..., timeout: Double = 20) async throws -> Any? {
        var payload: JSON = ["method": method, "args": args]
        if let viewerId, !viewerId.isEmpty { payload["viewer"] = viewerId }
        return try await page.call("dx", payload, timeout: timeout)
    }

    /** Pulls fresh library, account, addons, notifications and sync when the app comes back to the foreground */
    internal func freshen() {
        Task { await dx("phone.veraFreshen") }
    }

    func loadHome() async {
        await ask("load", ["field": "board", "model": "CatalogsWithExtra", "args": ["extra": [Any]()]])
        await ask("loadRange", ["field": "board", "start": 0, "end": 30])
        if veraSwitchDepth == 0, !veraSigningOut, let cw = await ask("get", ["field": "continue_watching_preview"]) as? JSON {
            apply("continue_watching_preview", cw, save: true)
        }
    }

    func refreshExtras() {
        extrasTask?.cancel()
        extrasTask = Task {
            let gen = veraRefreshGen
            if let v = await dx("phone.viewers") as? JSON {
                guard !Task.isCancelled, gen == veraRefreshGen else { return }
                viewers = v.objects("list").map(Viewer.init)
                viewer = viewers.first { $0.id == v.string("current") } ?? viewers.first
                VeraAccent.shared.set(v.text("accent"))
            }
            let whoTag = veraTag(viewer)
            if let whoTag, let prev = veraCacheViewer, whoTag != prev {
                forgetLanes()
                billboard = []
                veraBillboardViewer = nil
                myList = []
                forYou = nil
                airing = []
                layout = HomeLayout()
                board = nil
                allRows = []
                rows = []
                continueWatching = []
                lastContinue = nil
                searchRequestId += 1
                search = []
                searchLoading = false
                library = []
                discover = nil
                details = nil
                pendingSearch = nil
                veraCacheViewer = whoTag
                for k in ["state.board", "state.continue_watching_preview", "x.billboard", "x.billboardViewer", "x.myList", "x.forYou", "x.airing", "x.layout"] {
                    cache.removeObject(forKey: k)
                }
                cache.set(whoTag, forKey: "x.cacheViewer")
                veraForgetPictures()
                await loadHome()
                guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            } else if let whoTag, veraCacheViewer == nil {
                veraCacheViewer = whoTag
                cache.set(whoTag, forKey: "x.cacheViewer")
            }
            // Run layout, myList, airing, billboard, and For you concurrently instead of awaiting all five serially.
            await withTaskGroup(of: Void.self) { group in
                group.addTask { @MainActor [weak self] in await self?.refreshLayout(gen: gen, whoTag: whoTag) }
                group.addTask { @MainActor [weak self] in await self?.refreshMyList(gen: gen, whoTag: whoTag) }
                group.addTask { @MainActor [weak self] in await self?.refreshAiring(gen: gen, whoTag: whoTag) }
                group.addTask { @MainActor [weak self] in await self?.refreshBillboard(gen: gen, whoTag: whoTag) }
                group.addTask { @MainActor [weak self] in await self?.refreshForYou(gen: gen, whoTag: whoTag) }
            }
        }
    }

    // MARK: - Account

    static let signOutPending = "Stremio hasn't finished signing out on this iPhone yet. Try again in a moment."

    func signOut() {
        flushPlaybackForSwitch()
        // (saved before anything else: closing the app right after the tap can't lose it)
        cache.set(true, forKey: "signingOut")
        veraSigningOut = true
        veraClearAccountState(signingOut: true)
        SetupStore.shared.clearTransient()
        Downloads.shared.setAccount("")
        guest = false
        veraFinishSignOut()
    }

    /** The page has said no one is signed in: what it still sent of the account meanwhile goes too */
    private func veraSignedOut() {
        veraSigningOut = false
        veraClearAccountState(signingOut: true)
        cache.removeObject(forKey: "signingOut")
    }

    /**
     * Carries a sign-out through, once at a time: asks the page again until it says no one is signed in. One tapped while
     * the page was still starting never reached it, and the account came back by itself. (No page now: started() goes on)
     */
    @discardableResult
    private func veraFinishSignOut() -> Task<Void, Never> {
        if let running = veraSignOutTask { return running }
        let task = Task {
            while veraSigningOut, ready {
                _ = await dx("phone.veraSignOut")
                await ask("signOut")
                let again = Date().addingTimeInterval(10)
                while veraSigningOut, ready, Date() < again { try? await Task.sleep(for: .milliseconds(250)) }
            }
            veraSignOutTask = nil
        }
        veraSignOutTask = task
        return task
    }

    /** Waits up to 20 s for a sign-out still on its way; false when the page hasn't finished it */
    func veraSignOutSettled() async -> Bool {
        let until = Date().addingTimeInterval(20)
        while veraSigningOut, Date() < until, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(250)) }
        return !veraSigningOut
    }

    /** From a stremio:// link: an addon to ask about, and a title to open (App.swift) */
    var pendingAddon: String?
    var pendingTitle: TitleRef?

    // Vera (REV 90): clear all viewer-scoped Home/Search/Library state and caches immediately on profile switch
    func veraOnViewerSwitch(to next: Viewer? = nil) {
        veraRefreshGen += 1
        extrasTask?.cancel()
        extrasTask = nil
        veraAiringTask?.cancel()
        veraAiringTask = nil
        viewer = next
        forgetLanes()
        billboard = []
        veraBillboardViewer = nil
        veraCacheViewer = veraTag(next)
        myList = []
        forYou = nil
        airing = []
        layout = HomeLayout()
        board = nil
        allRows = []
        rows = []
        continueWatching = []
        lastContinue = nil
        searchRequestId += 1
        search = []
        searchLoading = false
        library = []
        discover = nil
        details = nil
        pendingSearch = nil
        for k in ["state.board", "state.continue_watching_preview", "x.billboard", "x.billboardViewer", "x.cacheViewer", "x.openViewer", "x.myList", "x.forYou", "x.airing", "x.layout"] {
            cache.removeObject(forKey: k)
        }
        if let tag = veraCacheViewer { cache.set(tag, forKey: "x.cacheViewer") }
        veraForgetPictures()
    }

    /** What each lane keeps of the viewer before, and a message whose Undo would take back what they did */
    private func forgetLanes() {
        lanes.forEach { $0.forget() }
        if toast?.undo != nil { toast = nil }
    }

    /** The pictures and answers kept on the phone say what the viewer before was looking at */
    private func veraForgetPictures() {
        URLCache.shared.removeAllCachedResponses()
        VeraImageCache.shared.clear()
    }

    // Vera (REV 90): clear all account- and viewer-scoped state on sign-out or account change
    func veraClearAccountState(signingOut: Bool) {
        veraClearAccountState(signingOut: signingOut, shared: .shared)
    }

    func veraClearAccountState(signingOut: Bool, shared: VeraShared) {
        veraOnViewerSwitch(to: nil)
        viewers = []
        viewer = nil
        installedAddons = []
        remoteAddons = []
        veraAddonBundle = nil
        profileSettings = [:]
        VeraAccent.shared.set("#E5A93C")
        cache.removeObject(forKey: "partyName")
        cache.removeObject(forKey: "x.billboardSeconds")
        cache.removeObject(forKey: "recentSearches")
        for k in cache.dictionaryRepresentation().keys where k.hasPrefix("recentSearches.") {
            cache.removeObject(forKey: k)
        }
        // (the player's sound, speed and subtitles too; its gestures are this phone's and stay)
        PlayerControlsModel.Prefs.clearViewerPrefs(defaults: cache)
        LibraryLane.clearCached(defaults: cache)
        LibraryChoice.clearAll(defaults: cache)
        TitleLane.clearEpisodePrefs(defaults: cache)
        veraSignOutSeq += 1
        if signingOut {
            veraLastAccount = ""
            veraLastAccountHasId = false
            account = nil
            cache.removeObject(forKey: "state.ctx")
            // Offline sign-out gets no ctx push from the page: clear the shared Kotlin engine right away
            shared.account(["signedIn": false])
        }
    }

    /** Account + viewer marker for `x.openViewer` (`v2:<account>|<viewerTag>`). Legacy bare `id:kids` markers never match. */
    func veraOfflineOpenMarker(for viewerTag: String?) -> String? {
        guard let viewerTag, !viewerTag.isEmpty else { return nil }
        let acct: String
        if let key = account?.accountKey, !key.isEmpty {
            acct = "a:\(key)"
        } else if guest && account?.signedIn != true {
            acct = "guest"
        } else {
            return nil
        }
        return "v2:\(acct)|\(viewerTag)"
    }

    /** The page can't say who's watching (offline): the last time it could, the viewer whose Home is kept here was free
        to open, with nobody to choose and no PIN */
    var veraWasOpen: Bool {
        guard let expected = veraOfflineOpenMarker(for: veraCacheViewer) else { return false }
        return cache.string(forKey: "x.openViewer") == expected
    }

    /** Whether a kids profile is in use; before the page has said, the last one that was */
    var kidsNow: Bool { viewer?.kids ?? (veraCacheViewer?.hasSuffix(":1") == true) }

    /** Search for this (a name tapped on a title's page): the Search tab opens with it */
    var pendingSearch: String?
}
