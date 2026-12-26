import SwiftUI

// What a title's page shows of its downloads and offers for them (VeraDetailActions.kt, VeraSeriesPage.kt, SeasonBar). Asking for
// one goes through `requestDownload` (Stremio+Library.swift); what's saved is in `Downloads`.

enum TitleDownloadRules {
    /** Under the round button: one short word */
    static func word(_ state: Downloads.Item.State, progress: Double) -> String {
        switch state {
        case .done: "Saved"
        case .failed: "Failed"
        case .paused: "Paused"
        case .waiting: "Waiting"
        case .downloading: "\(percent(progress))%"
        }
    }

    /** In an episode's line */
    static func line(_ state: Downloads.Item.State, progress: Double) -> String {
        switch state {
        case .done: "Downloaded"
        case .failed: "Download failed"
        case .paused: "Paused · \(percent(progress))%"
        case .waiting: "Waiting · \(percent(progress))%"
        case .downloading: "Downloading \(percent(progress))%"
        }
    }

    /** Rounded as in the ring next to it (DownloadStatusIcon) */
    private static func percent(_ progress: Double) -> Int { Int((progress * 100).rounded()) }

    /** A season's episodes that are out: how many, and the ones still to download (also one that failed) */
    struct Season: Equatable {
        var out: Int
        var missing: [String]

        var label: String {
            if missing.isEmpty { return "Season downloaded" }
            return missing.count < out ? "Download the other \(missing.count)" : "Download season"
        }
    }

    /** nil: nothing of it is out yet, so there's no button */
    static func season(_ videos: [Video], state: (String) -> Downloads.Item.State?) -> Season? {
        let out = videos.filter { !$0.upcoming }.map(\.id)
        guard !out.isEmpty else { return nil }
        return Season(out: out.count, missing: out.filter { id in
            let saved = state(id)
            return saved == nil || saved == .failed
        })
    }

    /** What's asked for, under the title in the question about its quality */
    static func detail(season: Int?, count: Int) -> String {
        "\(TitleWords.seasonName(season)) · \(count) episode\(count == 1 ? "" : "s")"
    }

    static func detail(of video: Video) -> String {
        var parts: [String] = []
        if let season = video.season, let episode = video.episode { parts.append("S\(season) E\(episode)") }
        if !video.title.isEmpty { parts.append(video.title) }
        return parts.joined(separator: " · ")
    }
}

/** What can be done with a download, but for taking it away */
struct TitleDownloadChoices: View {
    var item: Downloads.Item
    var onPlay: (Downloads.Item) -> Void

    var body: some View {
        switch item.state {
        case .done: Button { onPlay(item) } label: { Label("Play downloaded", systemImage: "play.fill") }
        case .failed: Button { Downloads.shared.retry(item) } label: { Label("Retry download", systemImage: "arrow.clockwise") }
        case .paused: Button { Downloads.shared.resume(item) } label: { Label("Resume download", systemImage: "play.fill") }
        case .waiting, .downloading: Button { Downloads.shared.pause(item) } label: { Label("Pause download", systemImage: "pause.fill") }
        }
    }
}

struct TitleDownloadRemoval: View {
    var item: Downloads.Item

    var body: some View {
        Button(role: .destructive) { Downloads.shared.remove(item) } label: {
            Label(item.state == .done ? "Delete download" : "Cancel download", systemImage: item.state == .done ? "trash" : "xmark")
        }
    }
}

/** The whole season at once, right of its filter: a circle like DownloadStatusIcon's, a tick once it's all there */
struct TitleSeasonDownload: View {
    var season: TitleDownloadRules.Season
    /** Streams are being looked for already */
    var busy: Bool
    var onDownload: ([String]) -> Void

    var body: some View {
        Button {
            VeraHaptics.tick()
            onDownload(season.missing)
        } label: {
            Image(systemName: season.missing.isEmpty ? "checkmark" : "arrow.down")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(Dx.text)
                .frame(width: 34, height: 34)
                .overlay(Circle().strokeBorder(Dx.border, lineWidth: 1.5))
                .opacity(busy ? 0.45 : 1)
                .frame(width: VeraSize.touch, height: VeraSize.touch)
                .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle())
        .disabled(season.missing.isEmpty || busy)
        .accessibilityLabel(season.label)
    }
}
