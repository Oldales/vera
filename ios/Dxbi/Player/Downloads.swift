import Foundation
import Observation
import UIKit

/**
 * Films and episodes saved to watch offline, as on Android: a stream (an addon's link, debrid ones
 * included) downloads in the background, iOS carrying on while the app is away, with up to three of
 * its subtitles alongside, and plays from the phone in dx.bi's player, picking up where it was left.
 *
 * Each lives in Application Support/Downloads/<id>/: item.json (what the page's play payload says about
 * the video, never the stream's address or headers: SavedDownload.swift), the video, and its subtitle files.
 */
@MainActor
@Observable
final class Downloads: NSObject {

    static let shared = Downloads()

    /**
     * P0-A: what a download keeps about itself ("veraAdult" in its payload, AdultSafetySpec Stored). Offline with
     * 18+ off only a clean one plays; one saved before P0-A ("legacy") waits for one connected check.
     */
    enum AdultClass: String {
        case clean, adult, legacy

        /** The class a download keeps after a connected check (AdultSafetySpec reclassify): only a legacy one takes
         * the class found ([found]: nil when the title wasn't found); a clean or adult one keeps what it was saved as */
        static func reclassify(_ stored: AdultClass, found: AdultClass?) -> AdultClass {
            guard stored == .legacy, let found = found, found != .legacy else { return stored }
            return found
        }
    }

    struct Item: Identifiable {
        enum State: String { case downloading, done, failed }
        var id: String
        var payload: JSON
        var state: State
        var written: Int64 = 0
        var expected: Int64 = 0
        /** The video's file name in its folder, once it's downloaded */
        var file: String?

        var title: String { payload.string("title") }
        var subtitle: String { payload.string("subtitle") }
        var art: URL? { URL(string: payload.text("background") ?? payload.string("poster")) }
        var progress: Double { expected > 0 ? Double(written) / Double(expected) : 0 }
        var adultClass: AdultClass { AdultClass(rawValue: payload.string("veraAdult")) ?? .legacy }
    }

    private(set) var items: [Item] = []

    /** For its messages */
    @ObservationIgnored weak var stremio: Stremio?

    /** Downloads being got ready (their subtitles, where the stream's address leads), before iOS has them */
    @ObservationIgnored private var preparing: [String: Task<Void, Never>] = [:]

    /** iOS finishing downloads while the app was away (AppDelegate hands it over) */
    @ObservationIgnored var backgroundDone: (() -> Void)?

    @ObservationIgnored private lazy var session: URLSession = {
        let config = URLSessionConfiguration.background(withIdentifier: "com.notdxbi.dxbi.downloads")
        config.sessionSendsLaunchEvents = true
        config.isDiscretionary = false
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
        // downloads that were running when the app last closed carry on in iOS's hands
        session.getAllTasks { tasks in
            let running = Set(tasks.compactMap(\.taskDescription))
            DispatchQueue.main.async {
                for i in self.items.indices where self.items[i].state == .downloading && !running.contains(self.items[i].id) {
                    self.items[i].state = .failed
                }
            }
        }
    }

    // MARK: - Keeping them

    private func load() {
        let ids = (try? FileManager.default.contentsOfDirectory(atPath: Self.folder.path)) ?? []
        // (saved before the stream's address and headers were left out: taken out of the file now)
        var old: [Item] = []
        items = ids.compactMap { id in
            guard let data = try? Data(contentsOf: Self.folder(id).appendingPathComponent("item.json")),
                  let o = (try? JSONSerialization.jsonObject(with: data)) as? JSON, let payload = o.object("payload") else { return nil }
            let item = Item(id: id, payload: SavedDownload.kept(payload), state: Item.State(rawValue: o.string("state")) ?? .failed,
                            written: Int64(o.int("written")), expected: Int64(o.int("expected")), file: o.text("file"))
            if SavedDownload.needsScrub(payload) { old.append(item) }
            return item
        }
        .sorted { $0.state != .done && $1.state == .done }
        old.forEach(save)
    }

    private func save(_ item: Item) {
        let o: JSON = ["payload": item.payload, "state": item.state.rawValue, "written": item.written, "expected": item.expected, "file": item.file ?? NSNull()]
        do {
            let data = try JSONSerialization.data(withJSONObject: o)
            try SavedDownload.write(data, to: Self.folder(item.id).appendingPathComponent("item.json"))
        } catch {
            print("[dx.bi] a download's details couldn't be saved: \(error.localizedDescription)")
        }
    }

    private func update(_ id: String, persist: Bool = true, _ change: (inout Item) -> Void) {
        guard let i = items.firstIndex(where: { $0.id == id }) else { return }
        change(&items[i])
        if persist { save(items[i]) }
    }

    private func say(_ text: String) { stremio?.show(text) }

    // MARK: - Adding, removing

    /** A stream the page handed over (its play payload) */
    func add(_ payload: JSON) {
        guard let url = NetGuard.webURL(payload.text("url")) else {
            return say("Only debrid and direct streams can be downloaded")
        }
        // (the same stream always gets the same folder)
        let key = payload.string("hash") + "|" + payload.string("videoId")
        let id = String(key.utf8.reduce(UInt64(5381)) { ($0 &* 33) &+ UInt64($1) }, radix: 36)
        if let existing = items.first(where: { $0.id == id }), existing.state != .failed {
            return say(existing.state == .done ? "Already downloaded" : "Already downloading")
        }
        try? FileManager.default.createDirectory(at: Self.folder(id), withIntermediateDirectories: true)
        let item = Item(id: id, payload: SavedDownload.kept(payload.merging(["subtitles": [Any]()]) { $1 }), state: .downloading)
        items.removeAll { $0.id == id }
        items.insert(item, at: 0)
        save(item)
        say("Downloading \(item.title)")
        preparing[id]?.cancel()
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
            // (removed while they were being saved)
            guard !Task.isCancelled else { return }
            update(id) { $0.payload = SavedDownload.kept(payload.merging(["subtitles": saved]) { $1 }) }
            // Where the address leads, first: iOS follows a background download's redirects by itself, with every header
            // and to http too, and never asks
            let target: NetGuard.Target
            do {
                target = try await NetGuard.follow(url, headers: NetGuard.sanitize(payload.object("headers")))
            } catch {
                guard !Task.isCancelled else { return }
                preparing[id] = nil
                update(id) { $0.state = .failed }
                return say("\(item.title) couldn't be downloaded: \(error.localizedDescription)")
            }
            guard !Task.isCancelled else { return }
            preparing[id] = nil
            var request = URLRequest(url: target.url)
            for (name, value) in target.headers { request.setValue(value, forHTTPHeaderField: name) }
            let task = session.downloadTask(with: request)
            task.taskDescription = id
            task.resume()
        }
    }

    func remove(_ item: Item) {
        preparing.removeValue(forKey: item.id)?.cancel()
        session.getAllTasks { tasks in tasks.filter { $0.taskDescription == item.id }.forEach { $0.cancel() } }
        try? FileManager.default.removeItem(at: Self.folder(item.id))
        UserDefaults.standard.removeObject(forKey: "download.at.\(item.id)")
        items.removeAll { $0.id == item.id }
    }

    /**
     * P0-A: the class phone.veraSavedLink found online for [item]'s title ([found]; nil when it found none). A
     * download saved before P0-A keeps it in its payload from now on, so it plays offline later as one saved with it
     * would. Returns the class it has now.
     */
    @discardableResult
    func reclassify(_ item: Item, found: AdultClass?) -> AdultClass {
        let now = AdultClass.reclassify(item.adultClass, found: found)
        if now != item.adultClass { update(item.id) { $0.payload["veraAdult"] = now.rawValue } }
        return now
    }

    // MARK: - Playing

    /** The payload to play a download with: from the phone, where it was left, no up-next (that's online) */
    func playback(_ item: Item) -> JSON? {
        guard item.state == .done, let file = item.file else { return nil }
        var p = item.payload
        p["url"] = Self.folder(item.id).appendingPathComponent(file).path
        p["offline"] = item.id
        p["startMs"] = UserDefaults.standard.double(forKey: "download.at.\(item.id)")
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

    /** Where a download was left (the player says when it closes) */
    func leftAt(_ id: String, ms: Double, ended: Bool) {
        UserDefaults.standard.set(ended ? 0 : ms, forKey: "download.at.\(id)")
    }
}

extension Downloads: URLSessionDownloadDelegate {
    nonisolated func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData _: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        guard let id = downloadTask.taskDescription else { return }
        MainActor.assumeIsolated {
            update(id, persist: false) {
                $0.written = totalBytesWritten
                $0.expected = max(totalBytesExpectedToWrite, 0)
            }
        }
    }

    nonisolated func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        guard let id = downloadTask.taskDescription else { return }
        // (the file has to be moved before this returns: iOS deletes it after)
        let original = downloadTask.originalRequest?.url
        let suggested = downloadTask.response?.suggestedFilename
        let name = "video.\(SavedDownload.ending([suggested, original?.lastPathComponent]))"
        let target = Self.folder(id).appendingPathComponent(name)
        try? FileManager.default.removeItem(at: target)
        // (a video that came over http from an https address isn't kept: anyone on the way could have changed it)
        let safe = original.flatMap { from in downloadTask.response?.url.map { !NetGuard.isDowngrade(from: from, to: $0) } } ?? true
        let moved = safe && (try? FileManager.default.moveItem(at: location, to: target)) != nil
        let ok = moved && ((downloadTask.response as? HTTPURLResponse).map { (200..<300).contains($0.statusCode) } ?? true)
        MainActor.assumeIsolated {
            update(id) {
                $0.state = ok ? .done : .failed
                $0.file = ok ? name : nil
                if ok {
                    $0.written = max($0.written, $0.expected)
                    // (its address had no name in it: the server's, for the 18+ check)
                    if $0.payload.text("filename") == nil, let named = suggested.flatMap(SavedDownload.mediaName) { $0.payload["filename"] = named }
                }
            }
            if let item = items.first(where: { $0.id == id }) { say(ok ? "Downloaded \(item.title)" : "\(item.title) couldn't be downloaded") }
        }
    }

    nonisolated func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let id = task.taskDescription, let error, (error as NSError).code != NSURLErrorCancelled else { return }
        MainActor.assumeIsolated { update(id) { $0.state = .failed } }
    }

    nonisolated func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        MainActor.assumeIsolated {
            backgroundDone?()
            backgroundDone = nil
        }
    }
}
