import Foundation
import Observation
import UIKit

/**
 * Stremio as the app's screens see it: what to show (kept current, and remembered between launches
 * so the app opens on the last Home it showed) and what they can do. All of it through [Page].
 */
@MainActor
@Observable
final class Stremio {

    /** Where the app's next stream goes: dx.bi's player, another app (Infuse, VLC…), or Downloads */
    enum Target { case player, otherApp, download }

    @ObservationIgnored let page = Page()
    @ObservationIgnored private let cache = UserDefaults.standard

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
    @ObservationIgnored private var veraAiringTask: Task<Void, Never>?
    var layout = HomeLayout()
    var viewers: [Viewer] = []
    var viewer: Viewer?
    // Vera (REV 90): increments on sign-out / account switch so App.swift re-enables "Who's watching?"
    var veraSignOutSeq = 0
    @ObservationIgnored private var veraCacheViewer: String?
    @ObservationIgnored private var veraBillboardViewer: String?
    @ObservationIgnored private var veraLastAccount = ""
    @ObservationIgnored private var veraLastAccountHasId = false
    @ObservationIgnored private var veraSwitchDepth = 0
    /** A sign-out the page hasn't confirmed yet (AccountWatchSpec.lean, heldSignOut). Kept across restarts */
    @ObservationIgnored private var veraSigningOut = false
    @ObservationIgnored private var veraSignOutTask: Task<Void, Never>?
    @ObservationIgnored private var veraRefreshGen = 0
    @ObservationIgnored private var searchRequestId = 0

    private func veraTag(_ v: Viewer?) -> String? {
        guard let v else { return nil }
        return "\(v.id):\(v.kids ? 1 : 0)"
    }

    var details: Details?
    var search: [Row] = []
    private(set) var searchLoading = false
    var discover: Discover?
    var library: [Title] = []
    var installedAddons: [Addon] = []
    var remoteAddons: [Addon] = []
    var remoteAddonsLoading = false
    var streamingServer: JSON?
    var profileSettings: JSON = [:]

    /** Browsing without an account (Stremio allows it: no sync) */
    var guest: Bool { didSet { cache.set(guest, forKey: "guest") } }
    /** Settings → Play videos in another app */
    var otherApp: String? { didSet { cache.set(otherApp, forKey: "otherApp") } }

    /** A short message over the screens (the page's toasts, errors) */
    var message: String?
    /** What the player is showing (the page's play payload), while it's open */
    var playback: Playback?

    @ObservationIgnored private var board: JSON?
    @ObservationIgnored private var nextTarget = Target.player
    @ObservationIgnored private var extrasTask: Task<Void, Never>?
    @ObservationIgnored private var lastContinue: String?

    /** Where the page waits, out of sight: a screen Stremio has nothing on */
    private static let parked = "#/dxbi"

    init() {
        guest = cache.bool(forKey: "guest")
        veraSigningOut = cache.bool(forKey: "signingOut")
        otherApp = cache.string(forKey: "otherApp")
        scrubSaved()
        // the last of each, from the launch before (Home caches only when viewer-tagged, REV 90)
        veraCacheViewer = cache.string(forKey: "x.cacheViewer")
        veraBillboardViewer = cache.string(forKey: "x.billboardViewer")
        apply("ctx", remembered("ctx"))
        veraLastAccount = account?.accountKey ?? ""
        veraLastAccountHasId = account?.signedIn == true && !(account?.accountId ?? "").isEmpty
        if veraCacheViewer != nil {
            apply("board", remembered("board"))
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
        page.onReady = { [weak self] in self?.started() }
        page.onGone = { [weak self] in self?.ready = false }
        page.onToast = { [weak self] text in self?.show(text) }
        page.onPlay = { [weak self] json in self?.handOver(json) }
        page.onControl = { [weak self] c in self?.playback?.control(c) }
        Downloads.shared.stremio = self
        for field in ["ctx", "board", "continue_watching_preview", "meta_details", "search", "discover", "library", "installed_addons", "remote_addons", "streaming_server"] {
            page.watch(field)
        }
    }

    func show(_ text: String) {
        message = text
        let shown = text
        Task { @MainActor in
            try? await Task.sleep(for: .seconds(4))
            if message == shown { message = nil }
        }
    }

    // MARK: - State from the page

    /**
     * What's kept on the phone of a state (the live one stays whole). An addon's address often has a debrid key in it, so
     * none is kept: not the account's addon list, a row's Discover link, or a Continue Watching item's player link. Rows
     * have See All again once the page answers.
     */
    private static func forDisk(_ field: String, _ data: JSON) -> JSON {
        var kept = data
        switch field {
        case "ctx":
            kept["addons"] = nil
        case "board":
            kept["catalogs"] = data.objects("catalogs").map { row -> JSON in
                var row = row
                row["discover"] = nil
                return row
            }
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

    /** Copies saved by a version that kept those addresses: cleaned, once */
    private func scrubSaved() {
        guard !cache.bool(forKey: "state.scrubbed") else { return }
        for field in ["ctx", "board", "continue_watching_preview"] where cache.object(forKey: "state.\(field)") != nil {
            if let old = remembered(field) {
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
    private func ask(_ op: String, _ args: JSON = [:], timeout: Double = 20) async -> Any? {
        do {
            return try await page.call(op, args, timeout: timeout)
        } catch {
            print("[dx.bi] \(op) failed: \(error.localizedDescription)")
            return nil
        }
    }

    @discardableResult
    private func dx(_ method: String, _ args: Any...) async -> Any? {
        await ask("dx", ["method": method, "args": args])
    }

    /** Pulls fresh library, account, addons, notifications and sync when the app comes back to the foreground */
    internal func freshen() {
        Task { await dx("phone.veraFreshen") }
    }

    private func loadHome() async {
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
                viewers = v.objects("list").map { Viewer(id: $0.string("id"), name: $0.string("name"), kids: $0.bool("kids")) }
                viewer = viewers.first { $0.id == v.string("current") } ?? viewers.first
                VeraAccent.shared.set(v.text("accent"))
            }
            let whoTag = veraTag(viewer)
            if let whoTag, let prev = veraCacheViewer, whoTag != prev {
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

    private func refreshLayout(gen: Int, whoTag: String?) async {
        if let l = await dx("phone.layout") as? JSON {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            layout = HomeLayout(l)
            rows = layout.arrange(allRows)
            cache.set(Json.encode(l), forKey: "x.layout")
            if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
        }
    }

    private func refreshMyList(gen: Int, whoTag: String?) async {
        if let list = await dx("phone.myList") as? [Any] {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            myList = list.compactMap { $0 as? JSON }.map(ListRow.init)
            cache.set(Json.encode(list), forKey: "x.myList")
            if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
        }
    }

    private func refreshAiring(gen: Int, whoTag: String?) async {
        if let list = await dx("phone.airing") as? [Any] {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            airing = list.compactMap { $0 as? JSON }.map(Airing.init)
            cache.set(Json.encode(list), forKey: "x.airing")
            if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
        }
        // Vera: a list still being built (just after a profile switch) comes when it's done (vera/patch.mjs section 29)
        veraAiringTask?.cancel()
        veraAiringTask = Task {
            for _ in 0..<8 {
                if Task.isCancelled || gen != veraRefreshGen || veraTag(viewer) != whoTag { return }
                if let list = await dx("phone.veraAiringLater") as? [Any] {
                    if Task.isCancelled || gen != veraRefreshGen || veraTag(viewer) != whoTag { return }
                    airing = list.compactMap { $0 as? JSON }.map(Airing.init)
                    cache.set(Json.encode(list), forKey: "x.airing")
                    if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
                    return
                }
            }
        }
    }

    private func refreshBillboard(gen: Int, whoTag: String?) async {
        // the billboard and Because you watched fetch from the internet: they can take a few seconds
        // Vera (REV 90): always overwrite when viewer or Kids flag changed so Adult billboard never sticks on Kids Home
        if let list = await dx("phone.billboard") as? [Any] {
            guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
            let mapped = list.compactMap { $0 as? JSON }.map(Title.init)
            if !mapped.isEmpty || billboard.isEmpty || veraBillboardViewer != whoTag {
                billboard = mapped
                veraBillboardViewer = whoTag
                cache.set(Json.encode(list), forKey: "x.billboard")
                if let whoTag { cache.set(whoTag, forKey: "x.billboardViewer") }
            }
        }
    }

    private func refreshForYou(gen: Int, whoTag: String?) async {
        for _ in 0..<36 {
            if Task.isCancelled || gen != veraRefreshGen || veraTag(viewer) != whoTag { return }
            if let answer = await dx("phone.forYou") as? JSON {
                guard !Task.isCancelled, gen == veraRefreshGen, veraTag(viewer) == whoTag else { return }
                let row = ListRow(answer)
                forYou = row.items.isEmpty ? nil : row
                cache.set(Json.encode([answer]), forKey: "x.forYou")
                if let whoTag { cache.set(whoTag, forKey: "x.cacheViewer") }
                return
            }
            try? await Task.sleep(for: .seconds(1.5))
        }
    }

    // MARK: - Details

    private func path(_ resource: String, _ type: String, _ id: String) -> JSON {
        ["resource": resource, "type": type, "id": id, "extra": [Any]()]
    }

    func isCanonicalMovieId(_ type: String, _ id: String) -> Bool {
        guard type == "movie" else { return false }
        return id.wholeMatch(of: /tt\d+/) != nil || id.wholeMatch(of: /tmdb:\d+/) != nil
    }

    /** A title's details, and the streams for [videoId] (a canonical film's streams are its own; others wait for an episode or defaultVideoId) */
    func open(_ type: String, _ id: String, videoId: String? = nil) {
        let streamsFor = videoId ?? (isCanonicalMovieId(type, id) ? id : nil)
        let args: JSON = [
            "metaPath": path("meta", type, id),
            "streamPath": streamsFor.map { path("stream", type, $0) } ?? NSNull(),
            "guessStream": streamsFor == nil && type != "series",
        ]
        Task { await ask("load", ["field": "meta_details", "model": "MetaDetails", "args": args]) }
    }

    func setInLibrary(_ add: Bool) {
        Task {
            await ask("library", ["add": add])
            refreshExtras()
        }
    }

    /** Adds a title that isn't open (Home's +): Stremio wants the whole title, so it's opened first */
    func setInLibrary(_ title: Title, _ add: Bool) {
        open(title.type, title.id)
        Task {
            for _ in 0..<40 where !(details?.metaId == title.id && details?.state == .ready) {
                try? await Task.sleep(for: .milliseconds(150))
            }
            guard details?.metaId == title.id else { return show("Couldn't reach Stremio. Try again.") }
            await ask("library", ["add": add])
            if let i = billboard.firstIndex(where: { $0.id == title.id }) { billboard[i].inLibrary = add }
            refreshExtras()
        }
    }

    func setWatched(_ watched: Bool) { Task { await ask("watched", ["value": watched]) } }

    func removeFromContinue(_ id: String) { Task { await ask("dismiss", ["id": id]) } }

    /** RecSys v3: passive title-page dwell and explicit taste signals (non-kids viewers) */
    func veraNoteDwell(type: String, id: String, name: String, ms: Int) {
        guard let v = viewer, !v.kids, ms >= 400, id.hasPrefix("tt") else { return }
        let vid = v.id
        Task {
            _ = await dx("phone.veraForYouSignal", vid, ["kind": "dwell", "type": type, "id": id, "name": name, "ms": ms])
        }
    }

    func veraNoteSignal(kind: String, type: String, id: String, name: String) {
        guard let v = viewer, !v.kids, id.hasPrefix("tt") else { return }
        let vid = v.id
        Task {
            _ = await dx("phone.veraForYouSignal", vid, ["kind": kind, "type": type, "id": id, "name": name])
        }
    }

    /** The open title's streams, described by dx.bi, with Just press Play's pick */
    func streams(immediate: Bool = false) async -> StreamChoices? {
        let raw = immediate ? await dx("phone.streams", "meta_details", ["direct": true]) : await dx("phone.streams")
        return (raw as? JSON).map(StreamChoices.init)
    }

    /** Plays one of [streams] (dx.bi keeps the next best ready in case it won't play) */
    func play(_ option: StreamOption, in target: Target = .player) {
        // (another app and Downloads only once the page has said the viewer isn't a kids profile)
        let allowOther = viewer?.kids == false
        nextTarget = !allowOther && (target == .otherApp || target == .download) ? .player : (target == .player && allowOther && otherApp != nil ? .otherApp : target)
        Task {
            // (P0-A: a denial or a failed check never plays; the listed link stands in only with 18+ on)
            let answer = await dx("phone.play", option.index)
            if let link = answer as? String { await ask("play", ["link": link]); return }
            if let denied = answer as? JSON, let kind = denied.text("veraDenied") {
                return show(denied.text("message") ?? (kind == "deny" ? Self.adultDenied : Self.adultUnavailable))
            }
            guard await adultOn() else { return show(Self.adultUnavailable) }
            await ask("play", ["link": option.play])
        }
    }

    static let adultDenied = "That isn't available on this profile."
    static let adultUnavailable = "Couldn't check that title. Try again."
    static let adultVerify = "Connect once to verify this download"

    /** 18+ is on for the viewer on screen now (the page's own rules; unreadable means off) */
    private func adultOn() async -> Bool {
        guard let rules = await dx("phone.veraRulesSnapshot") as? JSON else { return false }
        return viewer?.kids == false && rules.int("kidsAge") <= 0 && rules.bool("adultContent")
            && rules.string("viewerId") == viewer?.id
    }

    /** Continue Watching: Stremio's own player link for where they left off */
    func play(link: String) {
        nextTarget = viewer?.kids == false && otherApp != nil ? .otherApp : .player
        Task { await ask("play", ["link": link]) }
    }

    func reviews(_ type: String, _ id: String) async -> Reviews? {
        (await ask("dx", ["method": "phone.reviews", "args": [type, id]], timeout: 40) as? JSON).map(Reviews.init)
    }

    // MARK: - Search, Discover, Library

    func search(_ query: String) {
        searchRequestId += 1
        search = []
        searchLoading = true
        let reqId = searchRequestId
        let reqViewer = veraTag(viewer) ?? ""
        Task {
            await ask("load", ["field": "search", "model": "CatalogsWithExtra", "args": ["extra": [["search", query]]], "veraSearchRequest": reqId, "veraSearchViewer": reqViewer])
            guard reqId == searchRequestId, (veraTag(viewer) ?? "") == reqViewer else { return }
            await ask("loadRange", ["field": "search", "start": 0, "end": 20])
        }
    }

    /** A Discover link (a row's See All: #/discover/<addon>/<type>/<catalog>?genre=…) */
    func discover(link: String) {
        guard let m = link.wholeMatch(of: /#\/discover\/([^\/]+)\/([^\/]+)\/([^\/?]+)(?:\?(.*))?/) else { return }
        let decode = { (s: Substring) in String(s).removingPercentEncoding ?? String(s) }
        var extra: [[String]] = []
        for pair in (m.output.4 ?? "").split(separator: "&") where pair.contains("=") {
            let kv = pair.split(separator: "=", maxSplits: 1)
            extra.append([decode(kv[0]), decode(kv[1])])
        }
        discover(base: decode(m.output.1), type: decode(m.output.2), catalog: decode(m.output.3), extra: extra)
    }

    func discover(base: String, type: String, catalog: String, extra: [[String]] = []) {
        let request: JSON = ["base": base, "path": ["resource": "catalog", "type": type, "id": catalog, "extra": extra] as JSON]
        Task { await ask("load", ["field": "discover", "model": "CatalogWithFilters", "args": ["request": request]]) }
    }

    /** The same catalog with another genre (nil: all) */
    func discoverGenre(_ genre: String?) {
        guard let request = discover?.request, let path = request.object("path") else { return }
        var extra = ((path["extra"] as? [Any]) ?? []).compactMap { $0 as? [String] }.filter { $0.first != "genre" }
        if let genre { extra.append(["genre", genre]) }
        discover(base: request.string("base"), type: path.string("type"), catalog: path.string("id"), extra: extra)
    }

    func discoverMore() {
        Task { await ask("dispatch", ["field": "discover", "action": ["action": "CatalogWithFilters", "args": ["action": "LoadNextPage"]] as JSON]) }
    }

    /** Discover opened for the first time: Stremio's first catalog (Popular movies) */
    func discoverStart() {
        guard discover?.request == nil else { return }
        if let link = allRows.first(where: { $0.type == "movie" })?.discover ?? allRows.first?.discover { discover(link: link) }
    }

    func loadLibrary(_ type: String? = nil) {
        Task { await ask("load", ["field": "library", "model": "LibraryWithFilters", "args": ["request": ["type": type ?? NSNull(), "sort": "lastwatched"] as JSON]]) }
    }

    func libraryMore() {
        Task { await ask("dispatch", ["field": "library", "action": ["action": "LibraryWithFilters", "args": ["action": "LoadNextPage"]] as JSON]) }
    }

    // MARK: - Account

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

    private static let signOutPending = "Stremio hasn't finished signing out on this iPhone yet. Try again in a moment."

    func signOut() {
        // (saved before anything else: closing the app right after the tap can't lose it)
        cache.set(true, forKey: "signingOut")
        veraSigningOut = true
        veraClearAccountState(signingOut: true)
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
    private func veraSignOutSettled() async -> Bool {
        let until = Date().addingTimeInterval(20)
        while veraSigningOut, Date() < until, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(250)) }
        return !veraSigningOut
    }

    // MARK: - Addons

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

    private func attempt(_ op: String, _ args: JSON) async -> String? {
        do {
            _ = try await page.call(op, args)
            await loadHome()
            return nil
        } catch {
            return error.localizedDescription
        }
    }

    /** From a stremio:// link: an addon to ask about, and a title to open (App.swift) */
    var pendingAddon: String?
    var pendingTitle: TitleRef?

    // MARK: - Settings

    func updateSettings(_ changes: JSON) { Task { await ask("updateSettings", ["changes": changes]) } }

    func settings() async -> [Setting] {
        ((await ask("settings")) as? [Any] ?? []).compactMap { $0 as? JSON }.map(Setting.init)
    }

    func saveSetting(_ key: String, json: String) async {
        await ask("saveSetting", ["key": key, "value": Json.decode(json) ?? NSNull()])
        refreshExtras()
    }

    func saveLayout(_ layout: HomeLayout) {
        self.layout = layout
        rows = layout.arrange(allRows)
        let data: JSON = ["order": layout.order, "hidden": Array(layout.hidden), "names": layout.names]
        Task {
            await dx("homeLayout.save", data)
            refreshExtras()
        }
    }

    // Vera (REV 90): clear all viewer-scoped Home/Search/Library state and caches immediately on profile switch
    func veraOnViewerSwitch(to next: Viewer? = nil) {
        veraRefreshGen += 1
        extrasTask?.cancel()
        extrasTask = nil
        veraAiringTask?.cancel()
        veraAiringTask = nil
        viewer = next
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
        for k in ["state.board", "state.continue_watching_preview", "x.billboard", "x.billboardViewer", "x.cacheViewer", "x.myList", "x.forYou", "x.airing", "x.layout"] {
            cache.removeObject(forKey: k)
        }
        if let tag = veraCacheViewer { cache.set(tag, forKey: "x.cacheViewer") }
        veraForgetPictures()
    }

    /** The pictures and answers kept on the phone say what the viewer before was looking at */
    private func veraForgetPictures() {
        URLCache.shared.removeAllCachedResponses()
        VeraImageCache.shared.clear()
    }

    // Vera (REV 90): clear all account- and viewer-scoped state on sign-out or account change
    func veraClearAccountState(signingOut: Bool) {
        veraOnViewerSwitch(to: nil)
        viewers = []
        viewer = nil
        installedAddons = []
        remoteAddons = []
        profileSettings = [:]
        VeraAccent.shared.set("#E5A93C")
        cache.removeObject(forKey: "partyName")
        cache.removeObject(forKey: "recentSearches")
        for k in cache.dictionaryRepresentation().keys where k.hasPrefix("recentSearches.") {
            cache.removeObject(forKey: k)
        }
        veraSignOutSeq += 1
        if signingOut {
            veraLastAccount = ""
            veraLastAccountHasId = false
            account = nil
            cache.removeObject(forKey: "state.ctx")
        }
    }

    // Vera: "Who's watching?" (UI/VeraWho.swift), with the computer's rules (dx.bi's plugin, phone.vera*)
    func veraWho() async -> JSON? {
        let who = await dx("phone.veraWho") as? JSON
        if let who {
            let open = !who.bool("show") && !who.bool("mustChoose")
            cache.set(open ? veraTag(viewer) : nil, forKey: "x.openViewer")
        }
        return who
    }

    /** The page can't say who's watching (offline): the last time it could, the viewer whose Home is kept here was free
        to open, with nobody to choose and no PIN */
    var veraWasOpen: Bool { veraCacheViewer != nil && cache.string(forKey: "x.openViewer") == veraCacheViewer }

    /** The way to Downloads shows: never on a kids profile. Offline the page can't say who's watching, and that's what
        downloads are for: then only when the last viewer was free to open and wasn't a kids one */
    var veraMayOpenDownloads: Bool {
        if let viewer { return !viewer.kids }
        return veraWasOpen && veraCacheViewer?.hasSuffix(":0") == true
    }

    /** What a kids profile sees for a saved title that isn't for it (as on Android, VeraSaved.kt) */
    private static let kidsDenied = "This title isn't allowed on a kids profile."

    /** Whether a kids profile is in use; before the page has said, the last one that was */
    private var kidsNow: Bool { viewer?.kids ?? (veraCacheViewer?.hasSuffix(":1") == true) }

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

    // MARK: - Watch party (dx.bi's own: end-to-end encrypted, everyone streams from their own addons)

    func party() async -> JSON? { await dx("phone.party.state") as? JSON }

    func startParty(name: String) async -> String? {
        await attempt("dx", ["method": "phone.party.start", "args": [name]])
    }

    func joinParty(code: String, name: String) async -> String? {
        await attempt("dx", ["method": "phone.party.join", "args": [code, name]])
    }

    func leaveParty() { Task { await dx("phone.party.leave") } }
    func sayInParty(_ text: String) { Task { await dx("phone.party.say", text) } }

    // MARK: - Playback: the page hands a stream over (dxbi-tv.js startHandoff), the player reports back

    private func handOver(_ json: String) {
        guard var payload = Json.decode(json) as? JSON else { return }
        // (only Downloads says a video is on the phone: play(download:))
        payload["offline"] = nil
        // (a video still playing ends first: replaced, it would play on with nothing to stop it)
        playback?.finish(ended: false)
        // (a kids profile has neither another app nor Downloads: no buttons for them, and none here either; nor before
        // the page has said who's watching)
        let target = viewer?.kids == false ? nextTarget : .player
        nextTarget = .player
        page.js("window.__dxbiIos.active = \(Json.quote(json))")
        if target == .download {
            Downloads.shared.add(payload)
            // nothing plays: the page goes back to where it was
            closed(position: 0, duration: 0, ended: false, error: nil, payload: payload)
            return
        }
        if target == .otherApp {
            if let app = OtherApp.find(otherApp), let url = app.link(payload) {
                UIApplication.shared.open(url)
                watchedElsewhere(payload)
                closed(position: 0, duration: 0, ended: false, error: nil, payload: payload)
                return
            }
            show("No external player found: install Infuse, VLC, Outplayer or SenPlayer. Playing it here.")
        }
        let playback = Playback(payload: payload, stremio: self)
        self.playback = playback
        // (from here, not from a screen watching for it: the screens under the player don't update
        // while it covers them, so it never closed)
        PlayerHost.show(playback, stremio: self)
    }

    /** The player's external player button: carries on in another app */
    func playExternally(_ playback: Playback) {
        guard viewer?.kids == false else { return }
        if playback.payload.text("offline") != nil { return playback.show("Downloads play here only") }
        guard let app = OtherApp.find(otherApp), let url = app.link(playback.payload) else {
            show("No external player found: install Infuse, VLC, Outplayer or SenPlayer.")
            return
        }
        watchedElsewhere(playback.payload)
        playback.finish(ended: false)
        UIApplication.shared.open(url)
    }

    /**
     * Played in another app: it keeps no watch progress here, so the episode (or film) counts as
     * watched once it's opened there
     */
    private func watchedElsewhere(_ payload: JSON) {
        guard payload.text("offline") == nil, let video = payload.text("videoId") else { return }
        setWatched(video: video, true)
    }

    /** The cast with their photos (TMDB, with a key in Vera settings), or nil */
    func cast(_ type: String, _ imdb: String, names: [JSON]) async -> [JSON]? {
        (await ask("dx", ["method": "phone.cast", "args": [type, imdb, names]], timeout: 25) as? [Any])?.compactMap { $0 as? JSON }
    }

    /** Search for this (a name tapped on a title's page): the Search tab opens with it */
    var pendingSearch: String?

    func searchFor(_ text: String) { pendingSearch = text }

    /**
     * Report a problem, as dx.bi does everywhere: what they typed, with dx.bi's version, the phone,
     * settings, addon names and recent errors (no passwords, keys or stream links). The report's code
     * to post in dx.bi's Discord, or what went wrong
     */
    func veraReportPreview(_ description: String, draftId: String = "") async -> JSON? {
        await dx("report.preview", description, draftId) as? JSON
    }

    func report(_ description: String, draftId: String = "") async -> Result<String, Page.Failure> {
        do {
            let code = try await page.call("dx", ["method": "report.send", "args": [description, draftId]], timeout: 30)
            return .success((code as? String) ?? "")
        } catch {
            return .failure(Page.Failure(message: error.localizedDescription))
        }
    }

    /** A download, from the phone */
    func play(download item: Downloads.Item) {
        guard var payload = Downloads.shared.playback(item) else { return }
        Task {
            // Vera: a kids profile plays a saved title only when its rating allows it, asked now: it may have been saved by
            // someone else. No answer (offline too) isn't a yes
            let who = viewer?.id
            if kidsNow {
                let type = item.payload.string("metaType")
                let id = item.payload.string("veraTitle")
                guard !type.isEmpty, !id.isEmpty, await dx("phone.veraDecide", type, id) as? Bool == true else {
                    return show(Self.kidsDenied)
                }
            }
            // (P0-A #7: a saved file is checked under the viewer's 18+ setting now, as Play checks a stream. A download
            // keeps its class from when it was saved (the play payload's veraAdult); offline with 18+ off only a clean
            // one plays, and one saved before P0-A waits for one connected check)
            let original = item.payload
            var saved: [String: Any] = [
                "url": SavedDownload.standIn(original), "type": original.string("metaType"), "metaId": original.string("veraTitle"),
                "videoId": original.string("videoId"),
                "filename": original.string("filename"),
            ]
            if item.adultClass != .legacy { saved["veraAdult"] = item.adultClass.rawValue }
            let answer = await dx("phone.veraSavedLink", saved, [Any]())
            let reply = answer as? JSON
            // (P0-A HIGH 1: the class the page found for the title online, never from one it couldn't find; a legacy
            // download keeps it. AdultSafetySpec foundStored, reclassify)
            let found = reply.flatMap { r in r.text("veraDenied") == "unavailable" ? nil : Downloads.AdultClass(rawValue: r.string("veraAdult")) }
            let stored = Downloads.shared.reclassify(item, found: found)
            if let reply = reply, reply.text("veraDenied") == "deny" {
                return show(reply.text("message") ?? Self.adultDenied)
            }
            let allowed = answer is String || reply?["link"] is String
            if !allowed, stored != .clean, !(await adultOn()) {
                return show(stored == .adult ? Self.adultDenied : Self.adultVerify)
            }
            // (the subtitle setting as it is now, not as the download was saved with; the page not answering keeps that)
            var subtitles = payload.objects("subtitles")
            let languages = subtitles.map { $0.string("lang") }
            if let now = await ask("dx", ["method": "phone.veraSubtitleStart", "args": [languages]], timeout: 2) as? JSON {
                for (key, value) in now where key != "start" { payload[key] = value }
                let start = Int(now.double("start", -1))
                for i in subtitles.indices { subtitles[i]["start"] = i == start }
                payload["subtitles"] = subtitles
            }
            // (someone else's turn since it was asked: the checks above were for the viewer before)
            guard viewer?.id == who || (who == nil && !kidsNow), Downloads.shared.owns(item) else { return }
            self.playback?.finish(ended: false)
            let playback = Playback(payload: payload, stremio: self)
            self.playback = playback
            PlayerHost.show(playback, stremio: self)
        }
    }

    /** One video of the open title watched or not (a film: its own id); [upTo]: and the episodes before it in its season */
    func setWatched(video id: String, _ watched: Bool, upTo: Bool = false) {
        Task { await ask("videoWatched", ["id": id, "value": watched, "upTo": upTo]) }
    }

    /** Your stats (dx.bi's Watch stats), or nil when they're switched off */
    func stats() async -> JSON? { await dx("phone.stats") as? JSON }

    func progress(position: Double, duration: Double, paused: Bool, seek: Bool = false) {
        let playbackId = Json.quote(playback?.payload.string("playbackId") ?? "")
        page.js("window.__dxbiTv && window.__dxbiTv.onProgress(\(Int(position * 1000)), \(Int(duration * 1000)), \(paused), \(playbackId), 0, \(seek))")
    }

    func partyTick(position: Double, duration: Double, paused: Bool, buffering: Bool, rate: Double) {
        let playbackId = Json.quote(playback?.payload.string("playbackId") ?? "")
        page.js("window.__dxbiTv && window.__dxbiTv.onPartyTick(\(Int(position * 1000)), \(Int(duration * 1000)), \(paused), \(buffering), \(rate), \(playbackId))")
    }

    /** The player closed: the page records where it got to, and goes on to the next episode when asked */
    func closed(position: Double, duration: Double, ended: Bool, error: String?, next: Bool = false, payload: JSON? = nil, atZero: Bool = false) {
        if error != nil { page.js("window.veraLog?.add('player', 'ios')") }
        let active = payload ?? playback?.payload
        // a download: it keeps its own place (the page didn't hand it over, so there's nothing to tell it)
        if let id = active?.text("offline") {
            Downloads.shared.leftAt(id, ms: position * 1000, ended: ended)
            if let error { show("That download couldn't be played: \(error)") }
            playback = nil
            PlayerHost.hide()
            return
        }
        var close: JSON = [
            "timeMs": Int(position * 1000),
            "durationMs": Int(duration * 1000),
            "ended": ended,
            "next": next,
            "error": error ?? NSNull(),
            "hash": active?.string("hash") ?? "",
            "videoId": active?.string("videoId") ?? "",
            "playbackId": active?.string("playbackId") ?? "",
        ]
        if atZero { close["veraAtZero"] = true }
        page.js("window.__dxbiIos.active = ''; window.__dxbiIos.pendingClose = \(Json.quote(Json.encode(close))); window.__dxbiTv && window.__dxbiTv.playerClosed && window.__dxbiTv.playerClosed()")
        playback = nil
        PlayerHost.hide()
    }
}
