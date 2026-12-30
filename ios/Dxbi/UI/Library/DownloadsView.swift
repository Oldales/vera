import SwiftUI

/**
 * Films and episodes saved to watch offline (matching Android's DownloadUi.kt):
 * - Two underline tabs: Downloads (grouped by show/film, pause/resume/retry/waiting/watched) and Settings
 * - Storage bar and Storage management sheet (breakdown by title, delete watched, delete all)
 * - Quality, auto-delete watched, and Wi-Fi-only settings
 * - Strict account ownership & Kids profile guard
 */
struct DownloadsView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize
    private var downloads: Downloads { Downloads.shared }

    @State private var tab = 0
    @State private var removing: Downloads.Item?
    @State private var confirmDeleteWatched = false
    @State private var showStorageSheet = false

    private var items: [Downloads.Item] { downloads.visibleItems }
    private var groups: [DownloadGroup] { DownloadGroup.groups(from: items) }
    private var watchedCount: Int { items.filter { $0.state == .done && $0.watched }.count }
    private var usedBytes: Int64 { items.reduce(0) { $0 + $1.usedBytes } }

    var body: some View {
        Group {
            if stremio.kidsNow || !stremio.veraMayOpenDownloads {
                ScrollView {
                    EmptyState(
                        symbol: "lock",
                        title: "Downloads aren't available",
                        text: "Downloads open once Vera has connected on a grown-up's profile."
                    )
                }
            } else if tab == 0 {
                ScrollView {
                    VStack(alignment: .leading, spacing: 0) {
                        statusBanners
                        tabBar
                        downloadsTabContent
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, VeraSpace.section)
                }
            } else {
                VStack(alignment: .leading, spacing: 0) {
                    statusBanners
                    tabBar
                    settingsTab
                }
            }
        }
        .screenBackground()
        .navigationTitle("Downloads")
        .navigationBarTitleDisplayMode(.large)
        .task {
            #if DEBUG && targetEnvironment(simulator)
            await stremio.loadFixtureDownloadsIfPresent()
            #endif
            downloads.applyAutoDelete()
        }
        .sheet(isPresented: $showStorageSheet) {
            DownloadsStorageSheet()
        }
        .sheet(item: Binding(
            get: { stremio.libraryLane.downloadAsk },
            set: {
                stremio.libraryLane.downloadAsk = $0
                if $0 == nil { stremio.libraryLane.downloadOnChoose = nil }
            }
        )) { ask in
            DownloadQualitySheet(ask: ask) { quality in
                stremio.startDownload(ask, quality: quality)
            }
        }
        .alert(
            removing.map { $0.state == .done ? "Delete this download?" : "Stop this download?" } ?? "",
            isPresented: Binding(get: { removing != nil }, set: { if !$0 { removing = nil } })
        ) {
            Button("Delete", role: .destructive) {
                if let item = removing {
                    removing = nil
                    downloads.remove(item)
                    VeraHaptics.confirm()
                }
            }
            Button("Cancel", role: .cancel) { removing = nil }
        } message: {
            if let item = removing {
                Text([item.title, item.subtitle].filter { !$0.isEmpty }.joined(separator: " · "))
            }
        }
        .alert(
            "Delete \(watchedCount) watched \(watchedCount == 1 ? "download" : "downloads")?",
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
    }

    // MARK: - Banners & Tabs

    @ViewBuilder
    private var statusBanners: some View {
        if !stremio.ready {
            Text("You're offline. Your downloads still play.")
                .veraFont(.small)
                .foregroundStyle(Dx.muted)
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.bottom, VeraSpace.xs)
        }

        if let busy = stremio.libraryLane.downloadBusy {
            HStack(spacing: VeraSpace.sm) {
                ProgressView().tint(Dx.accent)
                Text(busy)
                    .veraFont(.small)
                    .foregroundStyle(Dx.secondary)
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.bottom, VeraSpace.xs)
        }
    }

    private var tabBar: some View {
        let labels = [
            items.isEmpty ? "Downloads" : "Downloads (\(items.count))",
            "Settings",
        ]
        return ScrollView(.horizontal) {
            HStack(spacing: VeraSpace.xl) {
                ForEach(Array(labels.enumerated()), id: \.offset) { index, label in
                    let selected = tab == index
                    Button {
                        VeraHaptics.tick()
                        withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) {
                            tab = index
                        }
                    } label: {
                        VStack(spacing: VeraSpace.xs + VeraSpace.hair) {
                            Text(label)
                                .veraFont(.control)
                                .foregroundStyle(selected ? Dx.ivory : Dx.muted)
                                .lineLimit(1)
                            Capsule()
                                .fill(selected ? Dx.accent : Color.clear)
                                .frame(height: 3)
                        }
                        .fixedSize(horizontal: true, vertical: false)
                        .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch)
                        .contentShape(.rect)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.96))
                    .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
                }
            }
            .padding(.horizontal, VeraSpace.gutter)
        }
        .scrollIndicators(.hidden)
        .padding(.bottom, VeraSpace.sm)
    }

    // MARK: - Downloads tab

    @ViewBuilder
    private var downloadsTabContent: some View {
        if items.isEmpty {
            VStack(spacing: VeraSpace.sm) {
                LumiCompanion(mood: .empty, size: 88)
                    .padding(.bottom, VeraSpace.sm)
                Text("Nothing downloaded yet.")
                    .veraFont(.editorial)
                    .foregroundStyle(Dx.ivory)
                    .accessibilityAddTraits(.isHeader)
                Text("On a film, tap Download under Play. On a series, tap ⋯ next to an episode, then Download this episode, or tap Download season.\n\nChoose the quality in Settings, above.")
                    .foregroundStyle(Dx.secondary)
                VStack(spacing: VeraSpace.sm) {
                    NavigationLink(value: Route.discover) {
                        Label("Browse films", systemImage: "film")
                    }
                    .buttonStyle(VeraButtonStyle(kind: .primary))
                }
                .padding(.top, VeraSpace.lg)
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: 340)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.xxxl + VeraSpace.lg)
            .frame(maxWidth: .infinity)
        } else {
            storageSummaryRow

            ForEach(groups) { group in
                groupHeader(group)
                ForEach(group.items) { item in
                    downloadRow(item)
                }
            }
        }
    }

    private var storageSummaryRow: some View {
        let usedText = DownloadRules.sizeText(usedBytes).ifEmpty("Nothing")
        return ViewThatFits(in: .horizontal) {
            HStack(spacing: VeraSpace.md) {
                storageButton(usedText: usedText)
                Spacer(minLength: VeraSpace.sm)
                if watchedCount > 0 { deleteWatchedButton }
            }
            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                storageButton(usedText: usedText)
                if watchedCount > 0 { deleteWatchedButton }
            }
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.bottom, VeraSpace.xs)
    }

    private func storageButton(usedText: String) -> some View {
        Button {
            VeraHaptics.tick()
            showStorageSheet = true
        } label: {
            HStack(spacing: VeraSpace.xs) {
                Text("\(usedText) on this iPhone")
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                Image(systemName: "chevron.right")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(Dx.muted)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: VeraSize.touch)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.96))
        .accessibilityLabel("Storage, \(usedText) on this iPhone")
    }

    private var deleteWatchedButton: some View {
        Button {
            VeraHaptics.tick()
            confirmDeleteWatched = true
        } label: {
            Text("Delete watched (\(watchedCount))")
                .veraFont(.meta)
                .foregroundStyle(Dx.secondary)
                .frame(minHeight: VeraSize.touch)
                .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.96))
    }

    private func groupHeader(_ group: DownloadGroup) -> some View {
        HStack(spacing: VeraSpace.md) {
            if let poster = group.poster, let url = URL(string: poster) {
                Art(url: url, maxPixelSize: 160, name: group.title)
                    .frame(width: 30, height: 45)
                    .clipShape(.rect(cornerRadius: VeraRadius.micro))
            }
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text(group.title)
                    .veraFont(.header)
                    .foregroundStyle(Dx.text)
                    .lineLimit(1)
                let countText = group.isSeries
                    ? "\(group.items.count) \(group.items.count == 1 ? "episode" : "episodes")"
                    : "Film"
                let size = DownloadRules.sizeText(group.totalBytes)
                Text([countText, size].filter { !$0.isEmpty }.joined(separator: " · "))
                    .veraFont(.meta)
                    .foregroundStyle(Dx.quiet)
                    .lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.lg)
        .padding(.bottom, VeraSpace.xs)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder
    private func downloadRow(_ item: Downloads.Item) -> some View {
        let status = DownloadRules.statusText(
            for: item,
            waitingForNetwork: downloads.waitingForNetwork,
            wifiOnly: downloads.settings.wifiOnly,
            fetching: downloads.isRedownloading(item.id)
        )
        let tech = [item.quality, item.provider].filter { !$0.isEmpty }.joined(separator: " · ")

        // Match Android's DownloadUi.kt row (thumbnail + flexible text column + single trailing ••• menu)
        // so status lines like "Downloading 42% of 1.6 GB" and "Waiting for Wi-Fi · 32%" stay on one line.
        Group {
            if textSize.isAccessibilitySize {
                Button {
                    if item.state == .done {
                        VeraHaptics.tick()
                        stremio.play(download: item)
                    }
                } label: {
                    VStack(alignment: .leading, spacing: VeraSpace.sm) {
                        HStack(alignment: .top, spacing: VeraSpace.sm) {
                            downloadThumb(item)
                            Spacer(minLength: VeraSize.touch + VeraSpace.sm)
                        }
                        downloadMeta(item, status: status, tech: tech)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.98))
                .disabled(item.state != .done)
                .padding(.leading, VeraSpace.gutter)
                .padding(.trailing, VeraSpace.gutter)
                .padding(.vertical, VeraSpace.sm)
                .overlay(alignment: .topTrailing) {
                    rowMoreMenu(item)
                        .padding(.top, VeraSpace.sm)
                        .padding(.trailing, VeraSpace.sm)
                }
            } else {
                HStack(spacing: VeraSpace.xs) {
                    Button {
                        if item.state == .done {
                            VeraHaptics.tick()
                            stremio.play(download: item)
                        }
                    } label: {
                        HStack(spacing: VeraSpace.md) {
                            downloadThumb(item)
                            downloadMeta(item, status: status, tech: tech)
                        }
                        .contentShape(.rect)
                    }
                    .buttonStyle(VeraPressStyle(scale: 0.98))
                    .disabled(item.state != .done)

                    rowMoreMenu(item)
                }
                .padding(.leading, VeraSpace.gutter)
                .padding(.trailing, VeraSpace.sm)
                .padding(.vertical, VeraSpace.sm)
            }
        }
        .holdMenu(item.title, meta: item.subtitle) {
            rowMenuItems(item)
        }
    }

    private func downloadThumb(_ item: Downloads.Item) -> some View {
        ZStack {
            Art(url: item.art, maxPixelSize: 384, name: item.title)
                .frame(width: 120, height: 68)
                .clipShape(.rect(cornerRadius: VeraRadius.small))
            if item.state == .done {
                Image(systemName: "play.circle.fill")
                    .font(.system(size: 28))
                    .symbolRenderingMode(.palette)
                    .foregroundStyle(Dx.ink, Dx.ivory)
                    .accessibilityHidden(true)
            }
        }
        .overlay(alignment: .bottom) {
            if item.state != .done && item.state != .failed {
                ProgressLine(value: item.progress)
            }
        }
        .clipShape(.rect(cornerRadius: VeraRadius.small))
        .accessibilityHidden(true)
    }

    private func downloadMeta(_ item: Downloads.Item, status: String, tech: String) -> some View {
        VStack(alignment: .leading, spacing: VeraSpace.hair) {
            Text(item.subtitle.isEmpty ? item.title : item.subtitle)
                .veraFont(.card)
                .foregroundStyle(Dx.text)
                .lineLimit(textSize.isAccessibilitySize ? nil : 2)
                .fixedSize(horizontal: false, vertical: true)
            if !tech.isEmpty {
                Text(tech)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.quiet)
                    .lineLimit(textSize.isAccessibilitySize ? nil : 1)
            }
            Text(status)
                .veraFont(.meta)
                .foregroundStyle(item.state == .failed ? Dx.danger : Dx.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func rowMoreMenu(_ item: Downloads.Item) -> some View {
        Menu {
            rowMenuItems(item)
        } label: {
            Image(systemName: "ellipsis")
                .font(.system(size: 16, weight: .semibold))
                .foregroundStyle(Dx.muted)
                .frame(width: VeraSize.touch, height: VeraSize.touch)
                .contentShape(.rect)
        }
        .accessibilityLabel("More for \(item.subtitle.isEmpty ? item.title : item.subtitle)")
    }

    @ViewBuilder
    private func rowMenuItems(_ item: Downloads.Item) -> some View {
        if item.state == .done {
            Button { stremio.play(download: item) } label: { Label("Play", systemImage: "play.fill") }
            Button {
                VeraHaptics.tick()
                downloads.setWatched(item, !item.watched)
            } label: {
                Label(item.watched ? "Mark as not watched" : "Mark as watched", systemImage: item.watched ? "checkmark.circle.fill" : "checkmark.circle")
            }
        }
        if item.state == .failed {
            Button { downloads.retry(item) } label: { Label("Try again", systemImage: "arrow.clockwise") }
        }
        if item.state == .downloading || item.state == .waiting {
            Button { downloads.pause(item) } label: { Label("Pause", systemImage: "pause.fill") }
        } else if item.state == .paused {
            Button { downloads.resume(item) } label: { Label("Resume", systemImage: "play.fill") }
        }
        Divider()
        Button(role: .destructive) { removing = item } label: {
            Label(item.state == .done ? "Delete" : item.state == .failed ? "Remove" : "Cancel download", systemImage: "trash")
        }
    }

    // MARK: - Settings tab

    private var settingsTab: some View {
        let summary = downloads.storageSummary()
        return VeraList {
            VeraSection("Download preferences") {
                Picker("Quality", selection: Binding(
                    get: { downloads.settings.quality },
                    set: { value in
                        var next = downloads.settings
                        next.quality = value
                        downloads.applySettings(next)
                    }
                )) {
                    ForEach(DownloadQualityOption.withAsk, id: \.value) { opt in
                        Text(opt.label).tag(opt.value)
                    }
                }
                .foregroundStyle(Dx.text)

                Picker("Delete watched downloads", selection: Binding(
                    get: { downloads.settings.autoDelete },
                    set: { value in
                        var next = downloads.settings
                        next.autoDelete = value
                        downloads.applySettings(next)
                    }
                )) {
                    ForEach(DownloadSettings.autoDeleteOptions, id: \.value) { opt in
                        Text(opt.label).tag(opt.value)
                    }
                }
                .foregroundStyle(Dx.text)

                Toggle(isOn: Binding(
                    get: { downloads.settings.wifiOnly },
                    set: { on in
                        var next = downloads.settings
                        next.wifiOnly = on
                        downloads.applySettings(next)
                    }
                )) {
                    VStack(alignment: .leading, spacing: VeraSpace.hair) {
                        Text("Download on Wi-Fi only")
                            .veraFont(.body)
                            .foregroundStyle(Dx.text)
                        Text("Saves your mobile data: downloads wait for Wi-Fi.")
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)
                    }
                }
                .tint(Dx.accent)
            }

            VeraSection("Storage") {
                Button {
                    VeraHaptics.tick()
                    showStorageSheet = true
                } label: {
                    HStack(spacing: VeraSpace.md) {
                        VStack(alignment: .leading, spacing: VeraSpace.hair) {
                            Text("On this iPhone")
                                .veraFont(.card)
                                .foregroundStyle(Dx.text)
                            let used = DownloadRules.sizeText(summary.usedBytes).ifEmpty("0 MB")
                            let free = summary.freeBytes > 0 ? "\(DownloadRules.sizeText(summary.freeBytes)) free" : ""
                            Text([ "\(used) used by Vera", free ].filter { !$0.isEmpty }.joined(separator: " · "))
                                .veraFont(.meta)
                                .foregroundStyle(Dx.muted)
                        }
                        Spacer(minLength: VeraSpace.sm)
                        Text("Manage")
                            .veraFont(.label)
                            .foregroundStyle(Dx.secondary)
                        Image(systemName: "chevron.right")
                            .font(.system(size: 13, weight: .semibold))
                            .foregroundStyle(Dx.muted)
                            .accessibilityHidden(true)
                    }
                    .frame(minHeight: VeraSize.touch)
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.98))
            }
        }
    }
}
