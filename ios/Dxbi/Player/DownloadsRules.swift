import Foundation

// Pure Download rules, settings, status formatting, grouping, season planning, and storage breakdown
// (matching Android's DownloadUi.kt and Downloads.kt).

struct DownloadQualityOption: Identifiable, Hashable {
    var value: String
    var label: String
    var note: String
    var id: String { value }

    /** Exact quality choices from Android's DOWNLOAD_QUALITIES */
    static let all: [DownloadQualityOption] = [
        DownloadQualityOption(value: "best", label: "Best quality", note: "The sharpest stream that's ready. Biggest files."),
        DownloadQualityOption(value: "2160", label: "4K", note: "Up to 4K."),
        DownloadQualityOption(value: "1080", label: "1080p", note: "Sharp on any screen. Usually 1–4 GB for a film."),
        DownloadQualityOption(value: "720", label: "720p", note: "Smaller files, fine on a phone. Usually around 1 GB."),
        DownloadQualityOption(value: "small", label: "Smallest file", note: "The smallest 720p or better: saves the most space."),
    ]

    static let withAsk: [(value: String, label: String)] =
        [("ask", "Ask each time")] + all.map { ($0.value, $0.label) }
}

/** Downloads -> Settings preferences */
struct DownloadSettings: Equatable {
    /** "ask", "best", "2160", "1080", "720", or "small" */
    var quality: String = "ask"
    /** "off", "finished", or "day" */
    var autoDelete: String = "off"
    /** Wait for Wi-Fi before downloading */
    var wifiOnly: Bool = false

    static let autoDeleteOptions: [(value: String, label: String)] = [
        ("off", "Never"),
        ("finished", "As soon as I finish one"),
        ("day", "A day after I finish one"),
    ]

    static func load(defaults: UserDefaults = .standard) -> DownloadSettings {
        let validQualities = Set(DownloadQualityOption.withAsk.map(\.value))
        let validDelete = Set(autoDeleteOptions.map(\.value))
        let q = defaults.string(forKey: "downloads.quality").flatMap { validQualities.contains($0) ? $0 : nil } ?? "ask"
        let del = defaults.string(forKey: "downloads.autoDelete").flatMap { validDelete.contains($0) ? $0 : nil } ?? "off"
        let wifi = defaults.bool(forKey: "downloads.wifiOnly")
        return DownloadSettings(quality: q, autoDelete: del, wifiOnly: wifi)
    }

    func save(defaults: UserDefaults = .standard) {
        defaults.set(quality, forKey: "downloads.quality")
        defaults.set(autoDelete, forKey: "downloads.autoDelete")
        defaults.set(wifiOnly, forKey: "downloads.wifiOnly")
    }
}

/** A pending film, episode, or whole-season download prompt */
struct DownloadAsk: Identifiable, Hashable {
    let id = UUID()
    var type: String
    var metaId: String
    var videoIds: [String]
    var title: String
    var detail: String
    /** Single film/episode may choose a specific stream; a whole season picks one quality for all */
    var canChoose: Bool { videoIds.count == 1 }
}

/** Storage summary for the Downloads storage view */
struct DownloadStorageSummary: Equatable {
    struct Entry: Identifiable, Equatable {
        var key: String
        var title: String
        var poster: String?
        var isSeries: Bool
        var itemCount: Int
        var bytes: Int64
        var watchedCount: Int
        var id: String { key }
    }

    var usedBytes: Int64
    var freeBytes: Int64
    var totalCapacityBytes: Int64
    var watchedCount: Int
    var watchedBytes: Int64
    var entries: [Entry]

    /** Share of device capacity occupied by Vera downloads (0...1) */
    var usedFraction: Double {
        guard totalCapacityBytes > 0, usedBytes > 0 else { return 0 }
        return min(max(Double(usedBytes) / Double(totalCapacityBytes), 0.01), 1)
    }

    /** Share of device capacity currently free (0...1) */
    var freeFraction: Double {
        guard totalCapacityBytes > 0, freeBytes > 0 else { return 0 }
        return min(max(Double(freeBytes) / Double(totalCapacityBytes), 0), 1)
    }

    static func build(
        items: [Downloads.Item],
        freeBytes: Int64,
        totalCapacityBytes: Int64
    ) -> DownloadStorageSummary {
        var used: Int64 = 0
        var watchedCount = 0
        var watchedBytes: Int64 = 0
        var grouped: [String: [Downloads.Item]] = [:]
        var order: [String] = []
        for item in items {
            let b = item.usedBytes
            used += b
            if item.state == .done && item.watched {
                watchedCount += 1
                watchedBytes += b
            }
            let key = item.groupKey
            if grouped[key] == nil { order.append(key) }
            grouped[key, default: []].append(item)
        }
        let entries: [Entry] = order.compactMap { key in
            guard let list = grouped[key], let first = list.first else { return nil }
            let total = list.reduce(Int64(0)) { $0 + $1.usedBytes }
            let isSeries = first.metaType == "series" || list.count > 1 || first.season != nil
            return Entry(
                key: key,
                title: first.title.isEmpty ? "Download" : first.title,
                poster: first.poster,
                isSeries: isSeries,
                itemCount: list.count,
                bytes: total,
                watchedCount: list.filter { $0.state == .done && $0.watched }.count
            )
        }
        .sorted { a, b in
            if a.bytes != b.bytes { return a.bytes > b.bytes }
            return a.title.localizedCaseInsensitiveCompare(b.title) == .orderedAscending
        }
        return DownloadStorageSummary(
            usedBytes: used,
            freeBytes: max(freeBytes, 0),
            totalCapacityBytes: max(totalCapacityBytes, 0),
            watchedCount: watchedCount,
            watchedBytes: watchedBytes,
            entries: entries
        )
    }
}

/** One show or film group in the Downloads list */
struct DownloadGroup: Identifiable {
    var key: String
    var title: String
    var poster: String?
    var isSeries: Bool
    var items: [Downloads.Item]
    var id: String { key }

    var totalBytes: Int64 { items.reduce(0) { $0 + $1.usedBytes } }

    static func groups(from items: [Downloads.Item]) -> [DownloadGroup] {
        var bucket: [String: [Downloads.Item]] = [:]
        var order: [String] = []
        for item in items {
            let key = item.groupKey
            if bucket[key] == nil { order.append(key) }
            bucket[key, default: []].append(item)
        }
        return order.compactMap { key in
            guard let raw = bucket[key], let first = raw.first else { return nil }
            let sorted = raw.sorted { a, b in
                let as_ = a.season ?? 0
                let bs = b.season ?? 0
                if as_ != bs { return as_ < bs }
                let an = a.number ?? 0
                let bn = b.number ?? 0
                if an != bn { return an < bn }
                return a.subtitle.localizedCaseInsensitiveCompare(b.subtitle) == .orderedAscending
            }
            let isSeries = first.metaType == "series" || sorted.count > 1 || first.season != nil
            return DownloadGroup(
                key: key,
                title: first.title.isEmpty ? "Download" : first.title,
                poster: first.poster,
                isSeries: isSeries,
                items: sorted
            )
        }
    }
}

/** Pure helper rules for status wording, sizes, auto-delete, and season planning */
enum DownloadRules {
    /** Formatted byte size matching Android's sizeText */
    static func sizeText(_ bytes: Int64) -> String {
        guard bytes > 0 else { return "" }
        if bytes >= 1_000_000_000 {
            return String(format: "%.1f GB", Double(bytes) / 1e9)
        }
        return String(format: "%.0f MB", max(Double(bytes) / 1e6, 1))
    }

    /** Status line matching Android's downloadStatus(d, waiting) */
    static func statusText(
        for item: Downloads.Item,
        waitingForNetwork: Bool,
        wifiOnly: Bool,
        fetching: Bool = false
    ) -> String {
        if fetching && item.state != .done {
            return "Finding a fresh stream…"
        }
        let pct = Int((item.progress * 100).rounded())
        switch item.state {
        case .done:
            let bytes = max(item.expected, item.written)
            return [sizeText(bytes), item.watched ? "Watched" : ""].filter { !$0.isEmpty }.joined(separator: " · ")
        case .failed:
            return "Didn't finish: the link may have expired, or your debrid service isn't ready yet. Try again."
        case .paused:
            return pct > 0 ? "Paused · \(pct)%" : "Paused"
        case .waiting:
            if waitingForNetwork {
                let prefix = wifiOnly ? "Waiting for Wi-Fi" : "Waiting for a connection"
                return pct > 0 ? "\(prefix) · \(pct)%" : prefix
            }
            return pct > 0 ? "Waiting · \(pct)%" : "Waiting…"
        case .downloading:
            if waitingForNetwork {
                let prefix = wifiOnly ? "Waiting for Wi-Fi" : "Waiting for a connection"
                return pct > 0 ? "\(prefix) · \(pct)%" : prefix
            }
            if item.expected > 0 {
                return "Downloading \(pct)% of \(sizeText(item.expected))"
            }
            if item.written > 0 {
                return "Downloading · \(sizeText(item.written))"
            }
            return "Starting…"
        }
    }

    /** Filters videoIds for a film, episode, or whole season: skips already downloaded / active / paused / waiting */
    static func pendingVideoIds(
        metaId: String,
        videoIds: [String],
        existing: [Downloads.Item]
    ) -> [String] {
        let activeByVideo: Set<String> = Set(
            existing
                .filter { $0.metaId == metaId && $0.state != .failed }
                .map { $0.videoId.isEmpty ? $0.metaId : $0.videoId }
        )
        return videoIds.filter { !activeByVideo.contains($0) }
    }

    /** Returns watched completed item ids eligible for auto-delete under `mode` at `nowMs` */
    static func autoDeleteIds(
        items: [Downloads.Item],
        mode: String,
        nowMs: Int64
    ) -> Set<String> {
        let waitMs: Int64
        switch mode {
        case "finished": waitMs = 0
        case "day": waitMs = 24 * 3600 * 1000
        default: return []
        }
        return Set(
            items
                .filter { $0.state == .done && $0.watchedAt > 0 && (nowMs - $0.watchedAt) >= waitMs }
                .map(\.id)
        )
    }

    /** Summary toast after queueing 1+ downloads (matches Android's Downloader) */
    static func batchMessage(added: Int, total: Int, firstProblem: String?) -> String {
        if added > 0 && added == total {
            return added == 1 ? "Downloading. See Library → Downloads." : "Downloading \(added) episodes"
        }
        if added > 0 {
            let missed = total - added
            return "Downloading \(added) of \(total). \(missed) had no ready stream."
        }
        return firstProblem ?? "Couldn't download that."
    }

    /**
     * Viewer-ownership check for initiating or continuing a download (single or mid-season).
     * Never allows Kids profiles, viewer switches, Kids-flag flips, or account changes.
     */
    static func mayStartDownload(
        startingViewerId: String?,
        startingViewerTag: String?,
        startingAccount: String,
        currentViewerId: String?,
        currentViewerTag: String?,
        currentAccount: String,
        kidsNow: Bool
    ) -> Bool {
        guard !kidsNow else { return false }
        guard currentAccount == startingAccount else { return false }
        if let startingViewerTag {
            return currentViewerTag == startingViewerTag && currentViewerId == startingViewerId
        }
        return currentViewerId == startingViewerId
    }
}
