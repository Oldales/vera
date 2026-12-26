import SwiftUI

// Downloads sheets and reusable controls:
// - DownloadsStorageSheet: iPhone storage breakdown by show/film, watched cleanup, and delete all
// - DownloadQualitySheet: quality picker for single film/episode or whole season (exported for Title page lane 2)
// - DownloadStatusIcon: circular download/progress/paused/failed/done button with menu (exported for Title page lane 2)

struct DownloadsStorageSheet: View {
    @Environment(Stremio.self) private var stremio
    private var downloads: Downloads { Downloads.shared }

    @State private var deletingEntry: DownloadStorageSummary.Entry?
    @State private var confirmDeleteWatched = false
    @State private var confirmDeleteAll = false

    private var summary: DownloadStorageSummary { downloads.storageSummary() }

    var body: some View {
        VeraSheet(title: "Storage", detents: [.medium, .large]) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.lg) {
                    storageOverviewCard

                    if summary.watchedCount > 0 || !summary.entries.isEmpty {
                        quickCleanupActions
                    }

                    if summary.entries.isEmpty {
                        EmptyState(
                            symbol: "internaldrive",
                            title: "No storage used",
                            text: "Downloaded films and episodes appear here by size."
                        )
                    } else {
                        VStack(alignment: .leading, spacing: VeraSpace.sm) {
                            SectionTitle("By title")
                                .padding(.horizontal, VeraSpace.gutter)

                            VStack(spacing: 0) {
                                ForEach(Array(summary.entries.enumerated()), id: \.element.id) { index, entry in
                                    storageRow(entry)
                                    if index < summary.entries.count - 1 {
                                        Divider()
                                            .overlay(Dx.hairline)
                                            .padding(.horizontal, VeraSpace.gutter)
                                    }
                                }
                            }
                            .background(Dx.raised, in: .rect(cornerRadius: VeraRadius.control))
                            .overlay(RoundedRectangle(cornerRadius: VeraRadius.control).strokeBorder(Dx.hairline))
                            .padding(.horizontal, VeraSpace.gutter)
                        }
                    }
                }
                .padding(.vertical, VeraSpace.lg)
                .padding(.bottom, VeraSpace.xxl)
            }
        }
        .alert(
            deletingEntry.map { "Delete \($0.title)?" } ?? "",
            isPresented: Binding(get: { deletingEntry != nil }, set: { if !$0 { deletingEntry = nil } })
        ) {
            Button("Delete", role: .destructive) {
                if let entry = deletingEntry {
                    deletingEntry = nil
                    downloads.removeGroup(entry.key)
                    VeraHaptics.confirm()
                    stremio.show("Deleted \(entry.title)")
                }
            }
            Button("Cancel", role: .cancel) { deletingEntry = nil }
        } message: {
            if let entry = deletingEntry {
                let frees = DownloadRules.sizeText(entry.bytes)
                Text(frees.isEmpty ? "You can download it again later." : "Frees \(frees). You can download it again later.")
            }
        }
        .alert(
            "Delete \(summary.watchedCount) watched \(summary.watchedCount == 1 ? "download" : "downloads")?",
            isPresented: $confirmDeleteWatched
        ) {
            Button("Delete", role: .destructive) {
                downloads.removeWatched()
                VeraHaptics.confirm()
                stremio.show("Deleted watched downloads")
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            Text("They can be downloaded again later.")
        }
        .alert("Delete all downloads?", isPresented: $confirmDeleteAll) {
            Button("Delete All", role: .destructive) {
                downloads.removeAllOwned()
                VeraHaptics.confirm()
                stremio.show("Deleted all downloads")
            }
            Button("Cancel", role: .cancel) {}
        } message: {
            let used = DownloadRules.sizeText(summary.usedBytes)
            Text(used.isEmpty ? "They can be downloaded again later." : "Frees \(used) on this iPhone. They can be downloaded again later.")
        }
    }

    private var storageOverviewCard: some View {
        VStack(alignment: .leading, spacing: VeraSpace.md) {
            ViewThatFits(in: .horizontal) {
                HStack(alignment: .firstTextBaseline) {
                    Text(DownloadRules.sizeText(summary.usedBytes).ifEmpty("0 MB"))
                        .veraFont(.editorial)
                        .foregroundStyle(Dx.ivory)
                    Text("used by Vera")
                        .veraFont(.small)
                        .foregroundStyle(Dx.secondary)
                    Spacer(minLength: VeraSpace.sm)
                    if summary.freeBytes > 0 {
                        Text("\(DownloadRules.sizeText(summary.freeBytes)) free")
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)
                    }
                }
                VStack(alignment: .leading, spacing: VeraSpace.xs) {
                    HStack(alignment: .firstTextBaseline, spacing: VeraSpace.xs) {
                        Text(DownloadRules.sizeText(summary.usedBytes).ifEmpty("0 MB"))
                            .veraFont(.editorial)
                            .foregroundStyle(Dx.ivory)
                        Text("used by Vera")
                            .veraFont(.small)
                            .foregroundStyle(Dx.secondary)
                    }
                    if summary.freeBytes > 0 {
                        Text("\(DownloadRules.sizeText(summary.freeBytes)) free")
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)
                    }
                }
            }

            GeometryReader { geo in
                let totalW = geo.size.width
                let veraW = summary.usedBytes > 0 ? max(totalW * summary.usedFraction, 8) : 0
                let freeW = totalW * summary.freeFraction
                let otherW = max(totalW - veraW - freeW, 0)
                HStack(spacing: VeraSpace.hair) {
                    if veraW > 0 {
                        Rectangle().fill(Dx.accent).frame(width: veraW)
                    }
                    if otherW > 0 {
                        Rectangle().fill(Dx.fillStrong).frame(width: otherW)
                    }
                    Rectangle().fill(Dx.ground)
                }
                .clipShape(.rect(cornerRadius: VeraRadius.micro))
            }
            .frame(height: 10)
            .accessibilityHidden(true)

            ViewThatFits(in: .horizontal) {
                HStack(spacing: VeraSpace.lg) {
                    legendDot(color: Dx.accent, label: "Vera")
                    legendDot(color: Dx.fillStrong, label: "Other apps")
                    legendDot(color: Dx.ground, label: "Free", bordered: true)
                }
                VStack(alignment: .leading, spacing: VeraSpace.xs) {
                    legendDot(color: Dx.accent, label: "Vera")
                    legendDot(color: Dx.fillStrong, label: "Other apps")
                    legendDot(color: Dx.ground, label: "Free", bordered: true)
                }
            }
        }
        .padding(VeraSpace.lg)
        .background(Dx.raised, in: .rect(cornerRadius: VeraRadius.control))
        .overlay(RoundedRectangle(cornerRadius: VeraRadius.control).strokeBorder(Dx.hairline))
        .padding(.horizontal, VeraSpace.gutter)
    }

    private func legendDot(color: Color, label: String, bordered: Bool = false) -> some View {
        HStack(spacing: VeraSpace.xs) {
            Circle()
                .fill(color)
                .frame(width: 8, height: 8)
                .overlay {
                    if bordered { Circle().strokeBorder(Dx.border, lineWidth: 1) }
                }
            Text(label)
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
        }
    }

    private var quickCleanupActions: some View {
        VStack(spacing: VeraSpace.sm) {
            if summary.watchedCount > 0 {
                let watchedSize = DownloadRules.sizeText(summary.watchedBytes)
                let label = watchedSize.isEmpty
                    ? "Delete watched (\(summary.watchedCount))"
                    : "Delete watched (\(summary.watchedCount) · \(watchedSize))"
                VeraButton(label: label, icon: "checkmark.circle", wide: true) {
                    confirmDeleteWatched = true
                }
            }
            if !summary.entries.isEmpty {
                VeraButton(label: "Delete all downloads", icon: "trash", kind: .destructive, wide: true) {
                    confirmDeleteAll = true
                }
            }
        }
        .padding(.horizontal, VeraSpace.gutter)
    }

    private func storageRow(_ entry: DownloadStorageSummary.Entry) -> some View {
        HStack(spacing: VeraSpace.md) {
            if let poster = entry.poster, let url = URL(string: poster) {
                Art(url: url, maxPixelSize: 160, name: entry.title)
                    .frame(width: 34, height: 51)
                    .clipShape(.rect(cornerRadius: VeraRadius.micro))
            }
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text(entry.title)
                    .veraFont(.card)
                    .foregroundStyle(Dx.text)
                    .lineLimit(1)
                let kind = entry.isSeries
                    ? "\(entry.itemCount) \(entry.itemCount == 1 ? "episode" : "episodes")"
                    : "Film"
                let size = DownloadRules.sizeText(entry.bytes)
                Text([kind, size].filter { !$0.isEmpty }.joined(separator: " · "))
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Button {
                VeraHaptics.tick()
                deletingEntry = entry
            } label: {
                Image(systemName: "trash")
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(Dx.danger)
                    .frame(width: VeraSize.touch, height: VeraSize.touch)
                    .contentShape(.rect)
            }
            .buttonStyle(VeraPressStyle(scale: 0.92))
            .accessibilityLabel("Delete downloads for \(entry.title)")
        }
        .padding(.horizontal, VeraSpace.lg)
        .padding(.vertical, VeraSpace.sm)
    }
}

// MARK: - Quality picker sheet (for film, episode, or whole season)

/**
 * Asks which quality to save for a film, episode, or whole season.
 * Exported for Title page (lane 2) to present via `stremio.requestDownload(...)`.
 */
struct DownloadQualitySheet: View {
    @Environment(\.dismiss) private var dismiss
    var ask: DownloadAsk
    var onPick: (String) -> Void

    @State private var always = false

    var body: some View {
        VeraSheet(
            title: "Download \(ask.title)",
            meta: ask.detail.isEmpty ? nil : ask.detail,
            detents: [.medium, .large],
            done: false
        ) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.sm) {
                    ForEach(DownloadQualityOption.all) { option in
                        Button {
                            VeraHaptics.tick()
                            if always {
                                var updated = Downloads.shared.settings
                                updated.quality = option.value
                                Downloads.shared.applySettings(updated)
                            }
                            dismiss()
                            onPick(option.value)
                        } label: {
                            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                                Text(option.label)
                                    .veraFont(.card)
                                    .foregroundStyle(Dx.text)
                                Text(option.note)
                                    .veraFont(.meta)
                                    .foregroundStyle(Dx.muted)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(VeraSpace.md)
                            .background(Dx.raised, in: .rect(cornerRadius: VeraRadius.control))
                            .contentShape(.rect)
                        }
                        .buttonStyle(VeraPressStyle(scale: 0.98))
                    }

                    if ask.canChoose {
                        Button {
                            VeraHaptics.tick()
                            dismiss()
                            onPick("choose")
                        } label: {
                            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                                Text("Choose the source myself")
                                    .veraFont(.card)
                                    .foregroundStyle(Dx.text)
                                Text("Opens the streams: tap the one you want to download.")
                                    .veraFont(.meta)
                                    .foregroundStyle(Dx.muted)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(VeraSpace.md)
                            .overlay(RoundedRectangle(cornerRadius: VeraRadius.control).strokeBorder(Dx.border))
                            .contentShape(.rect)
                        }
                        .buttonStyle(VeraPressStyle(scale: 0.98))
                    }

                    Toggle(isOn: $always) {
                        Text("Always use this quality")
                            .veraFont(.small)
                            .foregroundStyle(Dx.secondary)
                    }
                    .tint(Dx.accent)
                    .padding(.top, VeraSpace.xs)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.vertical, VeraSpace.md)
            }
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
            }
        }
    }
}

// MARK: - Reusable download status icon (exported for Title page lane 2)

/** Circular download icon (arrow, progress ring, paused, failed, checkmark) with quick menu */
struct DownloadStatusIcon<More: View>: View {
    @Environment(Stremio.self) private var stremio
    var item: Downloads.Item?
    var onDownload: () -> Void
    /** What else there is to do with it where it's shown, under the download's own */
    @ViewBuilder var more: More

    var body: some View {
        if let item {
            Menu {
                if item.state == .done {
                    Button { stremio.play(download: item) } label: { Label("Play downloaded", systemImage: "play.fill") }
                }
                if item.state == .failed {
                    Button { Downloads.shared.retry(item) } label: { Label("Try again", systemImage: "arrow.clockwise") }
                }
                if item.state == .downloading || item.state == .waiting {
                    Button { Downloads.shared.pause(item) } label: { Label("Pause", systemImage: "pause.fill") }
                } else if item.state == .paused {
                    Button { Downloads.shared.resume(item) } label: { Label("Resume", systemImage: "play.fill") }
                }
                Button(role: .destructive) { Downloads.shared.remove(item) } label: {
                    Label(item.state == .done ? "Delete download" : item.state == .failed ? "Remove" : "Cancel download", systemImage: "trash")
                }
                more
            } label: {
                face(for: item)
            }
            .accessibilityLabel(accessibilityText(for: item))
        } else {
            Button {
                VeraHaptics.tick()
                onDownload()
            } label: {
                face(for: nil)
            }
            .buttonStyle(VeraPressStyle())
            .accessibilityLabel("Download")
        }
    }

    private func face(for item: Downloads.Item?) -> some View {
        ZStack {
            if let item {
                switch item.state {
                case .done:
                    Circle().fill(Dx.accent)
                    Image(systemName: "checkmark")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundStyle(Dx.onAccent)
                case .failed:
                    Circle().strokeBorder(Dx.danger, lineWidth: 1.5)
                    Image(systemName: "exclamationmark")
                        .font(.system(size: 14, weight: .bold))
                        .foregroundStyle(Dx.danger)
                case .paused:
                    Circle().strokeBorder(Dx.muted, lineWidth: 1.5)
                    Image(systemName: "pause.fill")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Dx.text)
                case .waiting, .downloading:
                    Circle().strokeBorder(Dx.border, lineWidth: 2)
                    Circle()
                        .trim(from: 0, to: max(item.progress, 0.05))
                        .stroke(Dx.accent, style: StrokeStyle(lineWidth: 2.5, lineCap: .round))
                        .rotationEffect(.degrees(-90))
                    Text("\(Int((item.progress * 100).rounded()))")
                        .veraFont(.micro)
                        .foregroundStyle(Dx.text)
                }
            } else {
                Circle().strokeBorder(Dx.border, lineWidth: 1.5)
                Image(systemName: "arrow.down")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(Dx.text)
            }
        }
        .frame(width: 34, height: 34)
        .frame(width: VeraSize.touch, height: VeraSize.touch)
        .contentShape(.rect)
    }

    private func accessibilityText(for item: Downloads.Item) -> String {
        switch item.state {
        case .done: "Downloaded"
        case .failed: "Download failed"
        case .paused: "Download paused"
        case .waiting: "Download waiting"
        case .downloading: "Downloading \(Int((item.progress * 100).rounded())) percent"
        }
    }
}
