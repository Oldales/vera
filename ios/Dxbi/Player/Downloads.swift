import Foundation
import Network
import Observation
import UIKit

/**
 * Films and episodes saved to watch offline, as on Android: a stream (an addon's link, debrid ones
 * included) downloads in the background, iOS carrying on while the app is away, with up to three of
 * its subtitles alongside, and plays from the phone in dx.bi's player, picking up where it was left.
 *
 * Each lives in Application Support/Downloads/<id>/: item.json (what the page's play payload says about
 * the video, never the stream's address or headers: SavedDownload.swift), the video, and its subtitle files.
 * Pause resume-data and queued stream payloads are held strictly in memory and never written to disk.
 *
 * Each belongs to the account that made it, as on Windows (app/src/core/Downloads.ts): signed out, or in as someone else,
 * it isn't listed and can't be played or resumed, and its file stays for when they're back.
 */
@MainActor
@Observable
final class Downloads: NSObject {

    static let shared = Downloads()
    static let maxParallel = 2

    /**
     * P0-A: what a download keeps about itself ("veraAdult" in its payload, AdultSafetySpec Stored). Offline with
     * 18+ off only a clean one plays; one saved before P0-A ("legacy") waits for one connected check.
     */
    enum AdultClass: String, CaseIterable {
        case clean, adult, legacy

        /** The class a download keeps after a connected check (AdultSafetySpec reclassify): legacy takes a found
         * clean or adult class; clean becomes adult when found adult online; adult never becomes clean, and nil
         * (failed/unknown lookup) changes nothing */
        static func reclassify(_ stored: AdultClass, found: AdultClass?) -> AdultClass {
            guard let found, found != .legacy else { return stored }
            switch stored {
            case .legacy: return found
            case .clean: return found == .adult ? .adult : .clean
            case .adult: return .adult
            }
        }
    }

    struct Item: Identifiable {
        enum State: String { case waiting, downloading, paused, done, failed }
        var id: String
        var payload: JSON
        var state: State
        var written: Int64 = 0
        var expected: Int64 = 0
        /** The video's file name in its folder, once it's downloaded */
        var file: String?
        /** Whose it is: Stremio's account id, "" for one made without an account, nil from before accounts were kept */
        var account: String?
        /** Milliseconds since epoch when marked watched (0 if not watched) */
        var watchedAt: Int64 = 0

        var title: String { payload.string("title") }
        var subtitle: String { payload.string("subtitle") }
        var metaId: String { payload.text("veraTitle") ?? payload.string("metaId") }
        var metaType: String { payload.text("metaType") ?? payload.string("type") }
        var videoId: String { payload.string("videoId") }
        var poster: String? { payload.text("poster") }
        var art: URL? { URL(string: payload.text("background") ?? payload.string("poster")) }
        var season: Int? { payload.isNull("season") ? nil : payload.int("season") }
        var number: Int? { payload.isNull("number") ? nil : payload.int("number") }
        var quality: String { payload.string("quality") }
        var provider: String { payload.string("provider") }
        var progress: Double { expected > 0 ? min(max(Double(written) / Double(expected), 0), 1) : 0 }
        var usedBytes: Int64 { state == .done ? max(written, expected) : max(written, 0) }
        var watched: Bool { watchedAt > 0 }
        var groupKey: String { metaId.isEmpty ? title : metaId }
        var adultClass: AdultClass { AdultClass(rawValue: payload.string("veraAdult")) ?? .legacy }
    }

    /** Everyone's */
    private var all: [Item] = []

    /** The ones of whoever is signed in */
    var items: [Item] { all.filter { owns($0) } }
    // Retain ownership and queue accounting across a Viewer change. Recheck visibility on every UI read.
    var visibleItems: [Item] {
        stremio?.libraryCachedAllowAdult == true ? items : items.filter { $0.adultClass != .adult }
    }

    /** Downloads -> Settings (quality, auto-delete watched, Wi-Fi only) */
    var settings: DownloadSettings = DownloadSettings.load()

    /** Network reachability for Wi-Fi-only and offline waiting states */
    var isOnline = true
    var isExpensive = false
    var waitingForNetwork: Bool { !isOnline || (settings.wifiOnly && isExpensive) }

    /** Who is signed in ("" for no one), as the page last said; nil until it has once */
    private var account: String? = UserDefaults.standard.string(forKey: "downloads.account")

    /** For its messages and fresh-stream re-downloads */
    @ObservationIgnored weak var stremio: Stremio? {
        didSet {
            if stremio != nil { watchStremioReadiness() }
        }
    }

    /** Downloads being got ready (their subtitles, where the stream's address leads), before iOS has them */
    @ObservationIgnored private var preparing: [String: Task<Void, Never>] = [:]
    /** Per-launch tokens so a cancelled preparing task never clobbers a newer launch for the same id */
    @ObservationIgnored private var preparingTokens: [String: UUID] = [:]

    /** In-memory only (NEVER written to disk): resume blobs produced by URLSessionDownloadTask.cancel(byProducingResumeData:) */
    @ObservationIgnored private var resumeData: [String: Data] = [:]

    /** In-memory only (NEVER written to disk): queued raw payloads waiting for a parallel slot or Wi-Fi */
    @ObservationIgnored private var queuedPayloads: [String: JSON] = [:]

    /** Ids intentionally paused by user or Wi-Fi-only gate so didCompleteWithError doesn't mark them failed */
    @ObservationIgnored private var pausingIds: Set<String> = []

    /** Ids currently awaiting a fresh stream from `Stremio.redownload` (observed so rows show progress while fetching) */
    private(set) var redownloadingIds: Set<String> = []

    /** Generation bumped on viewer switches (including adult -> Kids within the same account) to abort in-flight launches */
    @ObservationIgnored private(set) var viewerGen = 0

    /** Network path monitor */
    @ObservationIgnored private let pathMonitor = NWPathMonitor()
    @ObservationIgnored private let pathQueue = DispatchQueue(label: "com.notdxbi.dxbi.downloads.net")

    /** iOS finishing downloads while the app was away (AppDelegate hands it over) */
    @ObservationIgnored var backgroundDone: (() -> Void)?

    @ObservationIgnored private lazy var session: URLSession = {
        let config = URLSessionConfiguration.background(withIdentifier: "com.notdxbi.dxbi.downloads")
        config.sessionSendsLaunchEvents = true
        config.isDiscretionary = false
        config.allowsExpensiveNetworkAccess = true
        return URLSession(configuration: config, delegate: self, delegateQueue: .main)
    }()

    nonisolated private static let folder: URL = {
        var base = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Downloads", isDirectory: true)
        try? FileManager.default.createDirectory(at: base, withIntermediateDirectories: true)
        // (films are big, and can be downloaded again: not in the phone's backups)
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try? base.setResourceValues(values)
        return base
    }()

    nonisolated private static func folder(_ id: String) -> URL { folder.appendingPathComponent(id, isDirectory: true) }

    override init() {
        super.init()
        load()
        startNetworkMonitor()
        // downloads that were running when the app last closed carry on in iOS's hands
        session.getAllTasks { tasks in
            let running = Set(tasks.compactMap(\.taskDescription))
            DispatchQueue.main.async {
                for i in self.all.indices where self.all[i].state == .downloading && !running.contains(self.all[i].id) {
                    self.all[i].state = .failed
                    self.save(self.all[i])
                }
                self.applyAutoDelete()
            }
        }
    }

    private func startNetworkMonitor() {
        #if DEBUG && targetEnvironment(simulator)
        if VeraFixture.current != nil { return }
        #endif
        pathMonitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            let expensive = path.isExpensive
            DispatchQueue.main.async {
                guard let self else { return }
                self.updateNetwork(online: online, expensive: expensive)
            }
        }
        pathMonitor.start(queue: pathQueue)
    }

    /** Re-runs the waiting queue once the page and viewer settle after app launch or profile switch */
    private func watchStremioReadiness() {
        guard let stremio else { return }
        withObservationTracking {
            _ = stremio.ready
            _ = stremio.viewer?.id
            _ = stremio.viewer?.kids
            _ = stremio.account?.accountId
        } onChange: { [weak self] in
            Task { @MainActor [weak self] in
                guard let self else { return }
                self.pumpQueue()
                self.watchStremioReadiness()
            }
        }
    }

    func updateNetwork(online: Bool, expensive: Bool) {
        let wasBlocked = waitingForNetwork
        isOnline = online
        isExpensive = expensive
        if waitingForNetwork && !wasBlocked {
            holdActiveForNetwork()
        } else if !waitingForNetwork {
            pumpQueue()
        }
    }

    // MARK: - Keeping them

    private func load() {
        let ids = (try? FileManager.default.contentsOfDirectory(atPath: Self.folder.path)) ?? []
        // (saved before the stream's address and headers were left out: taken out of the file now)
        var old: [Item] = []
        all = ids.compactMap { id in
            guard let data = try? Data(contentsOf: Self.folder(id).appendingPathComponent("item.json")),
                  let o = (try? JSONSerialization.jsonObject(with: data)) as? JSON, let payload = o.object("payload") else { return nil }
            let watchedAt = Self.int64(o["watchedAt"])
            let written = Self.int64(o["written"])
            let expected = Self.int64(o["expected"])
            let item = Item(
                id: id,
                payload: SavedDownload.kept(payload),
                state: Item.State(rawValue: o.string("state")) ?? .failed,
                written: written,
                expected: expected,
                file: o.text("file"),
                account: o["account"] as? String,
                watchedAt: watchedAt
            )
            if SavedDownload.needsScrub(payload) { old.append(item) }
            return item
        }
        .sorted { $0.state != .done && $1.state == .done }
        old.forEach(save)
    }

    private static func int64(_ value: Any?) -> Int64 {
        if let n = value as? Int64 { return n }
        if let n = value as? Int { return Int64(n) }
        if let n = value as? Double { return Int64(n) }
        if let n = value as? NSNumber { return n.int64Value }
        return 0
    }

    private func save(_ item: Item) {
        let o: JSON = [
            "payload": SavedDownload.kept(item.payload),
            "state": item.state.rawValue,
            "written": item.written,
            "expected": item.expected,
            "file": item.file ?? NSNull(),
            "account": item.account ?? NSNull(),
            "watchedAt": item.watchedAt,
        ]
        do {
            let data = try JSONSerialization.data(withJSONObject: o)
            try SavedDownload.write(data, to: Self.folder(item.id).appendingPathComponent("item.json"))
        } catch {
            print("[dx.bi] a download's details couldn't be saved: \(error.localizedDescription)")
        }
    }

    private func update(_ id: String, persist: Bool = true, _ change: (inout Item) -> Void) {
        guard let i = all.firstIndex(where: { $0.id == id }) else { return }
        change(&all[i])
        if persist { save(all[i]) }
    }

    // MARK: - Whose they are

    /** One from before accounts were kept belongs to whoever is signed in */
    func owns(_ item: Item) -> Bool { item.account == nil || item.account == account }

    /**
     * The account signed in now ("" when signed out). The others' downloads leave the list and can't be played or resumed,
     * and their unfinished ones stop. No saved file is deleted: signing back in shows them again
     */
    func setAccount(_ id: String) {
        guard id != account else { return }
        account = id
        for i in all.indices {
            if all[i].account == nil {
                guard !id.isEmpty else { continue }
                all[i].account = id
                save(all[i])
            } else if !owns(all[i]), all[i].state == .downloading {
                stop(all[i].id)
                all[i].state = .failed
                save(all[i])
            } else if !owns(all[i]), all[i].state == .waiting || all[i].state == .paused {
                stop(all[i].id)
                resumeData.removeValue(forKey: all[i].id)
                queuedPayloads.removeValue(forKey: all[i].id)
                if all[i].state == .waiting {
                    all[i].state = .paused
                    save(all[i])
                }
            }
        }
        // Clear any leftover in-memory resume secrets not belonging to the active account
        let ownedIds = Set(items.map(\.id))
        resumeData = resumeData.filter { ownedIds.contains($0.key) }
        queuedPayloads = queuedPayloads.filter { ownedIds.contains($0.key) }
        redownloadingIds = redownloadingIds.filter { ownedIds.contains($0) }
        UserDefaults.standard.set(id, forKey: "downloads.account")
        applyAutoDelete()
    }

    func beginRedownload(_ id: String) -> Bool {
        guard !redownloadingIds.contains(id) else { return false }
        redownloadingIds.insert(id)
        return true
    }

    func endRedownload(_ id: String) {
        redownloadingIds.remove(id)
    }

    /** No fresh stream came for a download that waited its turn: it says so and can be tried again, and the next one gets its
        turn. Without a connection it goes on waiting for one */
    func freshStreamFailed(_ id: String) {
        guard !waitingForNetwork, let item = all.first(where: { $0.id == id }), owns(item), item.state == .waiting else { return }
        update(id) { $0.state = .failed }
    }

    func isRedownloading(_ id: String) -> Bool {
        redownloadingIds.contains(id)
    }

    /** Whether [id] is still present and owned by the current account (false if deleted while a retry was in flight) */
    func hasLive(_ id: String) -> Bool {
        all.contains { $0.id == id && owns($0) }
    }

    /** Invalidates in-flight subtitle/redirect preparation across viewer switches (including adult -> Kids on the same account).
     *  Any item still in `.downloading` while preparing transitions to `.paused` so it frees its parallel slot and never hangs on "Starting…". */
    func onViewerChanged(kids: Bool = false) {
        viewerGen += 1
        let preparingIds = Array(preparing.keys)
        for (_, task) in preparing { task.cancel() }
        preparing.removeAll()
        preparingTokens.removeAll()
        for id in preparingIds {
            if let item = all.first(where: { $0.id == id }), owns(item), item.state == .downloading {
                update(id) { $0.state = .paused }
            }
        }
        if kids {
            queuedPayloads.removeAll()
            redownloadingIds.removeAll()
        }
        if !kids {
            pumpQueue()
        }
    }

    /** Clears an aborted `preparing` launch and transitions a stranded `.downloading` row to `.paused` */
    private func abortPreparing(id: String, token: UUID) {
        guard preparingTokens[id] == token else { return }
        preparing[id] = nil
        preparingTokens[id] = nil
        if let item = all.first(where: { $0.id == id }), owns(item), item.state == .downloading {
            update(id) { $0.state = .paused }
        }
        pumpQueue()
    }

    /** Pure check for whether download status toasts may appear (never leak title names on a Kids profile) */
    nonisolated static func mayAnnounce(kidsNow: Bool) -> Bool { !kidsNow }

    static let torrentOnlyError = "Only debrid and direct streams can be downloaded"

    /** Pure check for committing an in-flight download transfer after an async subtitle/redirect await */
    nonisolated static func canCommitLaunch(
        ownerAccount: String?,
        currentAccount: String?,
        ownerViewerGen: Int,
        currentViewerGen: Int,
        kidsNow: Bool,
        itemStillLive: Bool
    ) -> Bool {
        ownerAccount == currentAccount && ownerViewerGen == currentViewerGen && !kidsNow && itemStillLive
    }

    private func stop(_ id: String) {
        preparing.removeValue(forKey: id)?.cancel()
        preparingTokens.removeValue(forKey: id)
        resumeData.removeValue(forKey: id)
        queuedPayloads.removeValue(forKey: id)
        pausingIds.remove(id)
        redownloadingIds.remove(id)
        session.getAllTasks { tasks in tasks.filter { $0.taskDescription == id }.forEach { $0.cancel() } }
    }

    private func say(_ text: String) {
        guard Self.mayAnnounce(kidsNow: stremio?.kidsNow ?? false) else { return }
        stremio?.show(text)
    }

    // MARK: - Settings & Storage

    func applySettings(_ next: DownloadSettings) {
        let wifiChanged = next.wifiOnly != settings.wifiOnly
        settings = next
        next.save()
        if wifiChanged {
            // Apple URLSessionConfiguration rule: the more restrictive of session and URLRequest wins.
            // Cached resumeData bakes in the old URLRequest.allowsExpensiveNetworkAccess, so discard it on toggle
            // so resumed transfers build a fresh URLRequest with the updated wifiOnly policy.
            resumeData.removeAll()
            if waitingForNetwork {
                holdActiveForNetwork(keepResumeData: false)
            } else if next.wifiOnly {
                // Active tasks started with wifiOnly=false carry allowsExpensiveNetworkAccess=true into background;
                // bounce them through waiting -> pumpQueue so they restart with allowsExpensiveNetworkAccess=false.
                holdActiveForNetwork(keepResumeData: false)
                pumpQueue()
            } else {
                pumpQueue()
            }
        }
        applyAutoDelete()
    }

    func storageSummary() -> DownloadStorageSummary {
        let values = try? Self.folder.resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey, .volumeTotalCapacityKey])
        let free = values?.volumeAvailableCapacityForImportantUsage ?? 0
        let total = Int64(values?.volumeTotalCapacity ?? 0)
        return DownloadStorageSummary.build(items: visibleItems, freeBytes: free, totalCapacityBytes: total)
    }

    func applyAutoDelete(nowMs: Int64 = Int64(Date().timeIntervalSince1970 * 1000)) {
        let due = DownloadRules.autoDeleteIds(items: items, mode: settings.autoDelete, nowMs: nowMs)
        guard !due.isEmpty else { return }
        for item in items where due.contains(item.id) {
            remove(item)
        }
    }

    // MARK: - Adding, pausing, resuming, retrying, removing

    private static func short(_ text: String) -> String {
        String(text.utf8.reduce(UInt64(5381)) { ($0 &* 33) &+ UInt64($1) }, radix: 36)
    }

    /** Stable key across StreamPicker (`hash`) and `phone.download` (which omits `hash`), matching Android `Downloads.kt` */
    nonisolated static func keyPart(for payload: JSON) -> String {
        let meta = payload.text("veraTitle") ?? payload.string("metaId")
        let video = payload.string("videoId")
        if !meta.isEmpty {
            return meta + "|" + (video.isEmpty ? meta : video)
        }
        return payload.string("hash") + "|" + video
    }

    /** Whether `add` may replace an existing download in `state` (`replacingPending` allows post-restart resume/queue redownloads) */
    nonisolated static func canReplaceExisting(state: Item.State, replacingPending: Bool) -> Bool {
        switch state {
        case .failed: return true
        case .paused, .waiting: return replacingPending
        case .downloading, .done: return false
        }
    }

    /** Removes stale `video.*` and `sub*` files inside a non-done download folder before a retry/replacement (never deletes `item.json`). */
    nonisolated static func removeMediaFiles(in folder: URL) {
        guard let entries = try? FileManager.default.contentsOfDirectory(atPath: folder.path) else { return }
        for name in entries where name.hasPrefix("video.") || name.hasPrefix("sub") {
            try? FileManager.default.removeItem(at: folder.appendingPathComponent(name))
        }
    }

    /** Moves a finished temporary download into [folder]/[name] ONLY when [safe] and HTTP status is 2xx (never leaves 4xx/5xx error bodies on disk). */
    nonisolated static func commitDownloadedFile(from location: URL, to folder: URL, name: String, safe: Bool, statusCode: Int?) -> Bool {
        let httpOk = statusCode.map { (200..<300).contains($0) } ?? true
        guard safe && httpOk else { return false }
        let target = folder.appendingPathComponent(name)
        try? FileManager.default.removeItem(at: target)
        return (try? FileManager.default.moveItem(at: location, to: target)) != nil
    }

    /** A stream the page handed over (its play payload) */
    @discardableResult
    func add(_ payload: JSON, quiet: Bool = false, replacingPending: Bool = false, requireExistingId: String? = nil) -> Bool {
        guard NetGuard.webURL(payload.text("url")) != nil else {
            if !quiet { say(Self.torrentOnlyError) }
            return false
        }
        // (the same title/episode always gets the same folder; one more when it's another account's already)
        let incomingMeta = payload.text("veraTitle") ?? payload.string("metaId")
        let incomingVideo = payload.text("videoId") ?? incomingMeta
        let plain = Self.short(Self.keyPart(for: payload))
        let own = plain + "-" + Self.short(account ?? "")
        let existing = items.first {
            $0.id == plain || $0.id == own ||
            (!incomingMeta.isEmpty && $0.metaId == incomingMeta && ($0.videoId.isEmpty ? $0.metaId : $0.videoId) == incomingVideo)
        }
        if let requiredId = requireExistingId {
            guard let existing, existing.id == requiredId else { return false }
        }
        let id = existing?.id ?? (all.contains { $0.id == plain } ? own : plain)
        if let existing, !Self.canReplaceExisting(state: existing.state, replacingPending: replacingPending) {
            if !quiet { say(existing.state == .done ? "Already downloaded" : "Already downloading") }
            return false
        }
        try? FileManager.default.createDirectory(at: Self.folder(id), withIntermediateDirectories: true)
        if let existing, existing.state != .done {
            Self.removeMediaFiles(in: Self.folder(id))
        }
        var item = Item(id: id, payload: SavedDownload.kept(payload.merging(["subtitles": [Any]()]) { $1 }), state: .downloading, account: account)
        item.expected = Self.int64(payload["size"])
        all.removeAll { $0.id == id }
        all.insert(item, at: 0)
        resumeData.removeValue(forKey: id)
        queuedPayloads.removeValue(forKey: id)
        save(item)
        if !quiet { say("Downloading \(item.title)") }

        let activeCount = items.filter { $0.state == .downloading && $0.id != id }.count
        if waitingForNetwork || activeCount >= Self.maxParallel {
            queuedPayloads[id] = payload
            update(id) { $0.state = .waiting }
            return true
        }
        launchDownload(id: id, payload: payload)
        return true
    }

    private func launchDownload(id: String, payload: JSON) {
        guard let item = all.first(where: { $0.id == id }), owns(item), stremio?.kidsNow != true else { return }
        guard let url = NetGuard.webURL(payload.text("url")) else {
            update(id) { $0.state = .failed }
            return
        }
        let ownerAccount = account
        let ownerViewerGen = viewerGen
        let token = UUID()
        update(id) { $0.state = .downloading }
        preparing[id]?.cancel()
        preparingTokens[id] = token
        preparing[id] = Task {
            // subtitles are small: saved first (up to three, already ordered by language)
            var saved: [JSON] = []
            for (i, s) in payload.objects("subtitles").prefix(3).enumerated() {
                guard let subURL = URL(string: s.string("url")) else { continue }
                let name = "sub\(i).\(SubtitleFetch.ending(subURL))"
                do {
                    try await SubtitleFetch.save(subURL, to: Self.folder(id).appendingPathComponent(name), sameOriginAs: url)
                } catch {
                    print("[dx.bi] a download's subtitle couldn't be saved: \(error.localizedDescription)")
                    continue
                }
                var local = s
                local["file"] = name
                saved.append(local)
            }
            // (removed, account switched, or viewer switched to another/Kids profile while subtitles were being saved)
            guard !Task.isCancelled, Self.canCommitLaunch(
                ownerAccount: ownerAccount,
                currentAccount: self.account,
                ownerViewerGen: ownerViewerGen,
                currentViewerGen: self.viewerGen,
                kidsNow: self.stremio?.kidsNow ?? false,
                itemStillLive: self.hasLive(id)
            ) else {
                abortPreparing(id: id, token: token)
                return
            }
            update(id) { $0.payload = SavedDownload.kept(payload.merging(["subtitles": saved]) { $1 }) }
            // Where the address leads, first: iOS follows a background download's redirects by itself, with every header
            // and to http too, and never asks
            let target: NetGuard.Target
            do {
                let policy = MediaDestination(payload)
                if let resolved = NetGuard.webURL(payload.text("resolvedUrl")), !policy.permits(resolved) {
                    throw NetGuard.Stop.blockedMedia
                }
                target = try await NetGuard.follow(url, headers: NetGuard.sanitize(payload.object("headers")), permits: { policy.permits($0) },
                    ask: NetGuard.mediaAsk { policy.permitsName($0) })
            } catch {
                guard !Task.isCancelled, Self.canCommitLaunch(
                    ownerAccount: ownerAccount,
                    currentAccount: self.account,
                    ownerViewerGen: ownerViewerGen,
                    currentViewerGen: self.viewerGen,
                    kidsNow: self.stremio?.kidsNow ?? false,
                    itemStillLive: self.hasLive(id)
                ) else {
                    abortPreparing(id: id, token: token)
                    return
                }
                if preparingTokens[id] == token {
                    preparing[id] = nil
                    preparingTokens[id] = nil
                }
                update(id) { $0.state = .failed }
                if visibleItems.contains(where: { $0.id == item.id }) {
                    say("\(item.title) couldn't be downloaded: \(error.localizedDescription)")
                }
                pumpQueue()
                return
            }
            guard !Task.isCancelled, Self.canCommitLaunch(
                ownerAccount: ownerAccount,
                currentAccount: self.account,
                ownerViewerGen: ownerViewerGen,
                currentViewerGen: self.viewerGen,
                kidsNow: self.stremio?.kidsNow ?? false,
                itemStillLive: self.hasLive(id)
            ) else {
                abortPreparing(id: id, token: token)
                return
            }
            if preparingTokens[id] == token {
                preparing[id] = nil
                preparingTokens[id] = nil
            }
            if waitingForNetwork {
                queuedPayloads[id] = payload
                update(id) { $0.state = .waiting }
                return
            }
            var request = URLRequest(url: target.url)
            request.allowsExpensiveNetworkAccess = !settings.wifiOnly
            for (name, value) in target.headers { request.setValue(value, forHTTPHeaderField: name) }
            let task = session.downloadTask(with: request)
            task.taskDescription = id
            task.resume()
        }
    }

    /** Pauses an active or waiting download (keeping resume data strictly in memory, never on disk) */
    func pause(_ item: Item) {
        guard owns(item), item.state == .downloading || item.state == .waiting else { return }
        let id = item.id
        preparing.removeValue(forKey: id)?.cancel()
        preparingTokens.removeValue(forKey: id)
        // (a fresh stream still being looked for would start it again)
        stremio?.cancelRedownload(id)
        endRedownload(id)
        pausingIds.insert(id)
        update(id) { $0.state = .paused }
        session.getAllTasks { [weak self] tasks in
            let matching = tasks.compactMap { $0 as? URLSessionDownloadTask }.filter { $0.taskDescription == id }
            for task in matching {
                task.cancel { data in
                    DispatchQueue.main.async {
                        guard let self else { return }
                        if let data, let current = self.all.first(where: { $0.id == id }), self.owns(current), current.state == .paused {
                            self.resumeData[id] = data
                        }
                        self.pausingIds.remove(id)
                    }
                }
            }
            if matching.isEmpty {
                DispatchQueue.main.async { self?.pausingIds.remove(id) }
            }
        }
        pumpQueue()
    }

    /** Resumes a paused download for the owning account (never on a Kids profile or another account) */
    func resume(_ item: Item) {
        guard owns(item), item.state == .paused || item.state == .waiting else { return }
        if stremio?.kidsNow == true { return }
        let id = item.id
        if waitingForNetwork {
            update(id) { $0.state = .waiting }
            return
        }
        let activeCount = items.filter { $0.state == .downloading && $0.id != id }.count
        if activeCount >= Self.maxParallel {
            update(id) { $0.state = .waiting }
            return
        }
        if let data = resumeData.removeValue(forKey: id) {
            update(id) { $0.state = .downloading }
            let task = session.downloadTask(withResumeData: data)
            task.taskDescription = id
            task.resume()
            return
        }
        if let queued = queuedPayloads.removeValue(forKey: id) {
            launchDownload(id: id, payload: queued)
            return
        }
        // Resume data wasn't in memory (e.g., after app restart — never stored on disk): ask plugin for a fresh link
        guard stremio?.ready == true, stremio?.veraMayOpenDownloads == true else {
            update(id) { $0.state = .waiting }
            return
        }
        stremio?.redownload(item)
    }

    /** Retries a failed download for the owning account */
    func retry(_ item: Item) {
        guard owns(item), item.state == .failed else { return }
        if stremio?.kidsNow == true { return }
        let id = item.id
        if waitingForNetwork {
            update(id) { $0.state = .waiting }
            return
        }
        let activeCount = items.filter { $0.state == .downloading && $0.id != id }.count
        if activeCount >= Self.maxParallel {
            update(id) { $0.state = .waiting }
            return
        }
        if let data = resumeData.removeValue(forKey: id) {
            update(id) { $0.state = .downloading }
            let task = session.downloadTask(withResumeData: data)
            task.taskDescription = id
            task.resume()
            return
        }
        if let queued = queuedPayloads.removeValue(forKey: id) {
            launchDownload(id: id, payload: queued)
            return
        }
        guard stremio?.ready == true, stremio?.veraMayOpenDownloads == true else {
            update(id) { $0.state = .waiting }
            return
        }
        stremio?.redownload(item)
    }

    /** Holds active downloads in `.waiting` when connectivity is lost or Wi-Fi-only policy changes */
    private func holdActiveForNetwork(keepResumeData: Bool = true) {
        for item in items where item.state == .downloading {
            let id = item.id
            preparing.removeValue(forKey: id)?.cancel()
            preparingTokens.removeValue(forKey: id)
            pausingIds.insert(id)
            update(id) { $0.state = .waiting }
            session.getAllTasks { [weak self] tasks in
                let matching = tasks.compactMap { $0 as? URLSessionDownloadTask }.filter { $0.taskDescription == id }
                for task in matching {
                    task.cancel { data in
                        DispatchQueue.main.async {
                            guard let self else { return }
                            if keepResumeData, let data, let current = self.all.first(where: { $0.id == id }), self.owns(current), current.state == .waiting {
                                self.resumeData[id] = data
                            }
                            self.pausingIds.remove(id)
                        }
                    }
                }
                if matching.isEmpty {
                    DispatchQueue.main.async { self?.pausingIds.remove(id) }
                }
            }
        }
    }

    /** Starts queued `.waiting` downloads for the current account up to `maxParallel` */
    func pumpQueue() {
        guard !waitingForNetwork, stremio?.kidsNow != true else { return }
        var activeCount = items.filter { $0.state == .downloading || redownloadingIds.contains($0.id) }.count
        guard activeCount < Self.maxParallel else { return }
        for item in items where item.state == .waiting && !redownloadingIds.contains(item.id) {
            guard activeCount < Self.maxParallel else { break }
            let id = item.id
            if let data = resumeData.removeValue(forKey: id) {
                update(id) { $0.state = .downloading }
                let task = session.downloadTask(withResumeData: data)
                task.taskDescription = id
                task.resume()
                activeCount += 1
            } else if let queued = queuedPayloads.removeValue(forKey: id) {
                launchDownload(id: id, payload: queued)
                activeCount += 1
            } else {
                #if DEBUG && targetEnvironment(simulator)
                if VeraFixture.current != nil { continue }
                #endif
                // Wait until the web page and viewer have settled rather than timing out on launch
                guard stremio?.ready == true, stremio?.veraMayOpenDownloads == true else { continue }
                stremio?.redownload(item)
                if redownloadingIds.contains(id) { activeCount += 1 }
            }
        }
    }

    func setWatched(_ item: Item, _ watched: Bool) {
        guard owns(item) else { return }
        let nowMs = watched ? Int64(Date().timeIntervalSince1970 * 1000) : 0
        update(item.id) { $0.watchedAt = nowMs }
        if watched { applyAutoDelete() }
    }

    func removeWatched() {
        for item in visibleItems where item.state == .done && item.watched {
            remove(item)
        }
    }

    func removeGroup(_ groupKey: String) {
        for item in visibleItems where item.groupKey == groupKey {
            remove(item)
        }
    }

    func removeAllOwned() {
        for item in visibleItems {
            remove(item)
        }
    }

    func remove(_ item: Item) {
        guard owns(item) else { return }
        stremio?.cancelRedownload(item.id)
        stop(item.id)
        try? FileManager.default.removeItem(at: Self.folder(item.id))
        UserDefaults.standard.removeObject(forKey: "download.at.\(item.id)")
        all.removeAll { $0.id == item.id }
        pumpQueue()
    }

    /**
     * P0-A: the class phone.veraSavedLink found online for [item]'s title ([found]; nil when it found none). A legacy
     * download takes a found clean or adult class, and a stored clean download becomes adult when found adult online
     * (AdultSafetySpec reclassify), so offline later it follows what was found. Returns the class it has now.
     */
    @discardableResult
    func reclassify(_ item: Item, found: AdultClass?) -> AdultClass {
        let now = AdultClass.reclassify(item.adultClass, found: found)
        if now != item.adultClass { update(item.id) { $0.payload["veraAdult"] = now.rawValue } }
        return now
    }

    // MARK: - Playing

    /** The payload to play a download with: from the phone, where it was left (or 0 when `fromStart`), no up-next (that's online) */
    func playback(_ item: Item, fromStart: Bool = false) -> JSON? {
        guard owns(item), item.state == .done, let file = item.file else { return nil }
        var p = item.payload
        p["url"] = Self.folder(item.id).appendingPathComponent(file).path
        p["offline"] = item.id
        p["startMs"] = fromStart ? 0.0 : UserDefaults.standard.double(forKey: "download.at.\(item.id)")
        p["next"] = NSNull()
        p["skips"] = [Any]()
        p["headers"] = [String: String]()
        p["subtitles"] = item.payload.objects("subtitles").compactMap { s -> JSON? in
            guard let name = s.text("file") else { return nil }
            var local = s
            local["url"] = Self.folder(item.id).appendingPathComponent(name).path
            return local
        }
        return p
    }

    /** Where a download has got to while it plays: iOS can end the app without a word. Only the place: what comes with
        the end of a video (`leftAt`) could delete the file that is still playing */
    func reached(_ id: String, ms: Double) {
        guard ms > 0, ms.isFinite else { return }
        UserDefaults.standard.set(ms, forKey: "download.at.\(id)")
    }

    /** Whether a closing player knows where it was: closed before its first picture, or by a fault, it says 0 for "never got
        there", and the place from last time stays */
    nonisolated static func knowsPlace(ms: Double, ended: Bool, atZero: Bool, rendered: Bool) -> Bool {
        ended || ms > 0 || (atZero && rendered)
    }

    /** Where a download was left (the player says when it closes; marks watched at EOF or >= 90% when duration > 60s) */
    func leftAt(_ id: String, ms: Double, durationMs: Double = 0, ended: Bool) {
        let reachedEnd = ended || (durationMs > 60_000 && ms >= durationMs * 0.9)
        UserDefaults.standard.set(reachedEnd ? 0 : ms, forKey: "download.at.\(id)")
        if reachedEnd, let item = all.first(where: { $0.id == id }), owns(item), !item.watched {
            update(id) { $0.watchedAt = Int64(Date().timeIntervalSince1970 * 1000) }
            applyAutoDelete()
        }
    }

    #if DEBUG
    /** Test-only helpers for deterministic unit testing of in-flight preparing, resumeData, and leftAt flows */
    func seedForTesting(_ item: Item, preparingTask: Task<Void, Never>? = nil, resumeBlob: Data? = nil, queuedPayload: JSON? = nil) {
        all.removeAll { $0.id == item.id }
        all.insert(item, at: 0)
        if let preparingTask {
            preparing[item.id] = preparingTask
            preparingTokens[item.id] = UUID()
        }
        if let resumeBlob { resumeData[item.id] = resumeBlob }
        if let queuedPayload { queuedPayloads[item.id] = queuedPayload }
    }

    func clearForTesting(_ id: String) {
        preparing.removeValue(forKey: id)?.cancel()
        preparingTokens.removeValue(forKey: id)
        resumeData.removeValue(forKey: id)
        queuedPayloads.removeValue(forKey: id)
        redownloadingIds.remove(id)
        all.removeAll { $0.id == id }
        try? FileManager.default.removeItem(at: Self.folder(id))
        UserDefaults.standard.removeObject(forKey: "download.at.\(id)")
    }

    func hasResumeDataForTesting(_ id: String) -> Bool { resumeData[id] != nil }
    func hasQueuedPayloadForTesting(_ id: String) -> Bool { queuedPayloads[id] != nil }
    func isPreparingForTesting(_ id: String) -> Bool { preparing[id] != nil }
    #endif

    // MARK: - Simulator fixture seeding (debug simulator only)

    #if DEBUG && targetEnvironment(simulator)
    func applyFixtureDownloads(_ raw: JSON) {
        let list = raw.objects("items")
        all = list.compactMap { o in
            let id = o.string("id")
            guard !id.isEmpty, let payload = o.object("payload") else { return nil }
            return Item(
                id: id,
                payload: SavedDownload.kept(payload),
                state: Item.State(rawValue: o.string("state")) ?? .done,
                written: Self.int64(o["written"]),
                expected: Self.int64(o["expected"]),
                file: o.text("file"),
                account: o.text("account") ?? account,
                watchedAt: Self.int64(o["watchedAt"])
            )
        }
        if let online = raw["isOnline"] as? Bool { isOnline = online }
        if let expensive = raw["isExpensive"] as? Bool { isExpensive = expensive }
        if let s = raw.object("settings") {
            settings = DownloadSettings(
                quality: s.text("quality") ?? settings.quality,
                autoDelete: s.text("autoDelete") ?? settings.autoDelete,
                wifiOnly: s.bool("wifiOnly")
            )
        }
    }
    #endif
}

extension Downloads: URLSessionDownloadDelegate {
    nonisolated func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData _: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let id = downloadTask.taskDescription else { return }
        MainActor.assumeIsolated {
            update(id, persist: false) {
                $0.written = totalBytesWritten
                $0.expected = max(totalBytesExpectedToWrite, $0.expected)
            }
        }
    }

    nonisolated func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let id = downloadTask.taskDescription else { return }
        // (the file has to be moved before this returns: iOS deletes it after)
        let original = downloadTask.originalRequest?.url
        let suggested = downloadTask.response?.suggestedFilename
        let name = "video.\(SavedDownload.ending([suggested, original?.lastPathComponent]))"
        // (a video that came over http from an https address or a non-2xx HTTP response isn't moved onto disk)
        let destination = downloadTask.response?.url
        let safe = MainActor.assumeIsolated {
            guard let item = items.first(where: { $0.id == id }), let original, let destination,
                  !NetGuard.isDowngrade(from: original, to: destination) else { return false }
            let policy = MediaDestination(item.payload)
            return policy.permits(destination) && (suggested.map(policy.permitsName) ?? true)
        }
        let statusCode = (downloadTask.response as? HTTPURLResponse)?.statusCode
        let ok = Self.commitDownloadedFile(from: location, to: Self.folder(id), name: name, safe: safe, statusCode: statusCode)
        MainActor.assumeIsolated {
            resumeData.removeValue(forKey: id)
            queuedPayloads.removeValue(forKey: id)
            update(id) {
                $0.state = ok ? .done : .failed
                $0.file = ok ? name : nil
                if ok {
                    $0.written = max($0.written, $0.expected)
                    // (its address had no name in it: the server's, for the 18+ check)
                    if $0.payload.text("filename") == nil, let named = suggested.flatMap(SavedDownload.mediaName) { $0.payload["filename"] = named }
                }
            }
            if let item = visibleItems.first(where: { $0.id == id }) { say(ok ? "Downloaded \(item.title)" : "\(item.title) couldn't be downloaded") }
            pumpQueue()
        }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let id = task.taskDescription, let error else { return }
        let nsError = error as NSError
        let partialResume = nsError.userInfo[NSURLSessionDownloadTaskResumeData] as? Data
        MainActor.assumeIsolated {
            if pausingIds.contains(id) { return }
            if nsError.code == NSURLErrorCancelled { return }
            if let partialResume, let current = all.first(where: { $0.id == id }), owns(current) {
                resumeData[id] = partialResume
            }
            update(id) { $0.state = .failed }
            pumpQueue()
        }
    }

    nonisolated func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        MainActor.assumeIsolated {
            backgroundDone?()
            backgroundDone = nil
        }
    }
}
