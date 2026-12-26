import SwiftUI

// A show's seasons and episodes (VeraSeriesPage.kt): first its seasons as posters, then the one tapped as a list, with the cast
// on a tab beside it.

/** The seasons as posters */
struct TitleSeasonsShelf: View {
    @Environment(\.veraWidth) private var screenWidth
    @Environment(\.dynamicTypeSize) private var textSize

    var seasons: [Int]
    var videos: [Video]
    var posters: [Int: String]
    var fallback: URL?
    var onPick: (Int) -> Void

    var body: some View {
        if !seasons.isEmpty {
            VStack(alignment: .leading, spacing: VeraSpace.md) {
                if textSize.isAccessibilitySize {
                    VStack(alignment: .leading, spacing: VeraSpace.xs) {
                        Text(TitleWords.seasonsHeading(seasons))
                            .veraFont(.header)
                            .foregroundStyle(Dx.text)
                            .accessibilityAddTraits(.isHeader)
                        Text("Tap a season for episodes")
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                } else {
                    HStack(alignment: .firstTextBaseline) {
                        Text(TitleWords.seasonsHeading(seasons))
                            .veraFont(.header)
                            .foregroundStyle(Dx.text)
                            .accessibilityAddTraits(.isHeader)
                        Spacer(minLength: VeraSpace.sm)
                        Text("Tap a season for episodes")
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                }

                let cardWidth = VeraSize.poster(screenWidth)
                ScrollView(.horizontal) {
                    LazyHStack(alignment: .top, spacing: VeraSpace.posterGap) {
                        ForEach(seasons, id: \.self) { season in
                            seasonCard(season, width: cardWidth)
                        }
                    }
                    .scrollTargetLayout()
                }
                .contentMargins(.horizontal, VeraSpace.gutter, for: .scrollContent)
                .scrollTargetBehavior(.viewAligned)
                .scrollIndicators(.hidden)
            }
        }
    }

    private func seasonCard(_ season: Int, width: CGFloat) -> some View {
        let epList = videos.filter { $0.season == season }
        let allWatched = !epList.isEmpty && epList.allSatisfy(\.watched)
        let artURL = posters[season].flatMap { URL(string: $0) } ?? fallback
        let name = TitleWords.seasonName(season)

        return Button {
            VeraHaptics.tick()
            onPick(season)
        } label: {
            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                Color.clear
                    .frame(width: width, height: (width * 1.5).rounded())
                    .overlay { Art(url: artURL, maxPixelSize: 640, name: name) }
                    .overlay(alignment: .topTrailing) {
                        if allWatched { WatchedTick() }
                    }
                    .background(Dx.placeholder)
                    .veraCard(VeraRadius.poster)
                Text(name)
                    .veraFont(.label)
                    .foregroundStyle(Dx.text)
                    .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                    .padding(.top, VeraSpace.xs)
                if !epList.isEmpty {
                    Text("\(epList.count) episode\(epList.count == 1 ? "" : "s")")
                        .veraFont(.meta)
                        .foregroundStyle(Dx.muted)
                        .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                }
            }
            // (at the very largest "Season" is wider than its poster)
            .dynamicTypeSize(...DynamicTypeSize.accessibility2)
            .frame(width: width, alignment: .leading)
        }
        .buttonStyle(VeraPressStyle())
        .accessibilityElement(children: .combine)
    }
}

/** The 2-tab bar shown once a season is expanded: Episodes | Cast, Extras & More */
struct TitleSeriesTabBar: View {
    enum Tab: String, CaseIterable {
        case episodes = "Episodes"
        case extras = "Cast, Extras & More"
    }

    @Binding var selected: Tab

    var body: some View {
        VStack(spacing: 0) {
            ScrollView(.horizontal) {
                HStack(spacing: VeraSpace.xl) {
                    ForEach(Tab.allCases, id: \.self) { tab in
                        let on = selected == tab
                        Button {
                            VeraHaptics.tick()
                            selected = tab
                        } label: {
                            VStack(spacing: VeraSpace.sm) {
                                Text(tab.rawValue)
                                    .veraFont(.card)
                                    .foregroundStyle(on ? Dx.ivory : Dx.muted)
                                    .lineLimit(1)
                                Rectangle()
                                    .fill(on ? Dx.accent : Color.clear)
                                    .frame(height: 2.5)
                            }
                            .frame(minHeight: VeraSize.touch)
                            .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(on ? .isSelected : [])
                    }
                }
                .padding(.horizontal, VeraSpace.gutter)
            }
            .scrollIndicators(.hidden)
            Rectangle().fill(Dx.hairline).frame(height: 1)
        }
    }
}

/** One season's episodes under its controls: which season, and which of its episodes */
struct TitleEpisodesList: View {
    @Environment(Stremio.self) private var stremio

    var title: Title
    /** What's watched and where they left off */
    var details: Details?
    /** None: a show whose episodes aren't in seasons */
    var seasons: [Int]
    var season: Int?
    var videos: [Video]
    @Binding var filter: EpisodeFilter
    @Binding var order: EpisodeOrder
    var onAllSeasons: () -> Void
    var onSeason: (Int) -> Void
    var onPlay: (Video) -> Void
    /** The streams of an episode, to play one or (true) to download it */
    var onStreams: (Video, Bool) -> Void
    /** The episode, whether it's watched now, and whether that goes for the ones before it too */
    var onWatched: (Video, Bool, Bool) -> Void

    private func download(_ video: Video) -> Downloads.Item? {
        stremio.kidsNow ? nil : stremio.savedDownload(of: title.id, videoId: video.id)
    }

    private var shown: [Video] {
        let listed = videos.filter { video in
            guard seasons.isEmpty || video.season == season else { return false }
            switch filter {
            case .all: return true
            case .notWatched: return !video.watched
            case .downloaded: return download(video)?.state == .done
            }
        }
        return order == .lastToFirst ? listed.reversed() : listed
    }

    var body: some View {
        let shown = self.shown
        VStack(alignment: .leading, spacing: 0) {
            controls
            if shown.isEmpty {
                Text("No episodes match this filter.")
                    .veraFont(.small)
                    .foregroundStyle(Dx.muted)
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.vertical, VeraSpace.xl)
            }
            LazyVStack(spacing: 0) {
                ForEach(TitleWords.lines(shown)) { episodeRow($0.value) }
            }
        }
    }

    private var controls: some View {
        HStack(spacing: VeraSpace.sm) {
            if seasons.isEmpty {
                seasonChipLabel(TitleWords.seasonName(nil), chevron: false)
            } else {
                Menu {
                    Button { onAllSeasons() } label: { Label("All Seasons", systemImage: "square.grid.2x2") }
                    Divider()
                    Picker("Season", selection: Binding(get: { season }, set: { if let picked = $0 { onSeason(picked) } })) {
                        ForEach(seasons, id: \.self) { Text(TitleWords.seasonName($0)).tag(Int?.some($0)) }
                    }
                } label: {
                    seasonChipLabel(TitleWords.seasonName(season), chevron: true)
                }
                .accessibilityLabel("Season: \(TitleWords.seasonName(season))")
            }
            Spacer(minLength: 0)
            Menu {
                // (toggles: with a Picker in it, a menu's section doesn't show its name)
                Section("Show") {
                    // (a kids profile has no downloads)
                    ForEach(EpisodeFilter.allCases.filter { $0 != .downloaded || !stremio.kidsNow }, id: \.self) { choice in
                        Toggle(choice.rawValue, isOn: Binding(get: { filter == choice }, set: { _ in filter = choice }))
                    }
                }
                Section("Order") {
                    ForEach(EpisodeOrder.allCases, id: \.self) { choice in
                        Toggle(choice.rawValue, isOn: Binding(get: { order == choice }, set: { _ in order = choice }))
                    }
                }
            } label: {
                Image(systemName: "line.3.horizontal.decrease")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(filter != .all || order != .firstToLast ? Dx.accent : Dx.text)
                    .frame(width: VeraSize.touch, height: VeraSize.touch)
                    .contentShape(.rect)
            }
            .accessibilityLabel("Filter and sort episodes")
        }
        .padding(.leading, VeraSpace.gutter)
        .padding(.trailing, VeraSpace.sm)
        .padding(.vertical, VeraSpace.sm)
    }

    /** Held, or from its ⋮: what can be done with an episode */
    @ViewBuilder
    private func actions(_ video: Video) -> some View {
        let saved = download(video)
        if !video.upcoming {
            Button { onStreams(video, false) } label: { Label("Choose stream", systemImage: "list.bullet") }
            // (Downloads never open on a kids profile, nor before the page has said who's watching)
            if stremio.viewer?.kids == false {
                switch saved?.state {
                case .done: Button { if let saved { stremio.play(download: saved) } } label: { Label("Play downloaded", systemImage: "play.fill") }
                case .failed: Button { onStreams(video, true) } label: { Label("Retry download", systemImage: "arrow.clockwise") }
                case .downloading: EmptyView()
                case nil: Button { onStreams(video, true) } label: { Label("Download this episode", systemImage: "arrow.down.circle") }
                }
            }
            Divider()
        }
        Button { onWatched(video, !video.watched, false) } label: {
            Label(video.watched ? "Mark as not watched" : "Mark as watched", systemImage: video.watched ? "eye.slash" : "eye")
        }
        if let number = video.episode, number > 1 {
            Button { onWatched(video, true, true) } label: {
                Label("Mark up to E\(number) as watched", systemImage: "checkmark.circle")
            }
        }
        if let saved {
            Divider()
            Button(role: .destructive) { Downloads.shared.remove(saved) } label: {
                Label(saved.state == .downloading ? "Cancel download" : "Delete download", systemImage: saved.state == .downloading ? "xmark" : "trash")
            }
        }
    }

    private func name(_ video: Video) -> String { video.title.ifEmpty(video.episode.map { "Episode \($0)" } ?? "Episode") }

    private func seasonChipLabel(_ text: String, chevron: Bool) -> some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.poster)
        return HStack(spacing: VeraSpace.xs) {
            Text(text).veraFont(.label).foregroundStyle(Dx.text).lineLimit(1)
            if chevron {
                Image(systemName: "chevron.down")
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Dx.text)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, VeraSpace.md)
        .frame(minHeight: VeraSize.chip)
        .background(Dx.surface, in: shape)
        .overlay(shape.strokeBorder(Dx.border))
        .frame(minHeight: VeraSize.touch)
        .contentShape(.rect)
    }

    private func episodeRow(_ video: Video) -> some View {
        let saved = download(video)
        let started = !video.watched && ((video.progress ?? 0) > 0 || (video.id == details?.resumeVideoId && (details?.resumeMs ?? 0) > 0))
        let rowOpacity: Double = (video.watched || video.upcoming) ? 0.56 : 1.0
        let left = started ? TitleWords.episodeRemainingText(video: video, details: details, runtime: title.runtime) : nil
        let date = TitleWords.airDate(video.released)
        let stateText: String? = video.upcoming ? "Coming soon" : (video.watched ? "Watched" : left)
        let baseMeta = [date, stateText].compactMap { $0 }.joined(separator: " · ")
        let progressValue: Double = {
            if let p = video.progress, p > 0 { return p }
            if video.id == details?.resumeVideoId, let d = details, d.durationMs > 0 {
                return min(max(d.resumeMs / d.durationMs, 0), 1)
            }
            return 0
        }()

        return VStack(spacing: 0) {
            HStack(alignment: .center, spacing: VeraSpace.md) {
                Button {
                    guard !video.upcoming else { return }
                    VeraHaptics.tick()
                    onPlay(video)
                } label: {
                    HStack(alignment: .center, spacing: VeraSpace.md) {
                        episodeThumbnail(video, started: started, progress: progressValue, opacity: rowOpacity)
                        VStack(alignment: .leading, spacing: VeraSpace.hair) {
                            Text(name(video))
                                .veraFont(.card)
                                .foregroundStyle(Dx.text)
                                .lineLimit(1)
                            if !baseMeta.isEmpty || saved != nil {
                                episodeMetaLine(baseMeta: baseMeta, saved: saved)
                            }
                            if let overview = video.overview, !overview.isEmpty {
                                Text(overview)
                                    .veraFont(.meta)
                                    .foregroundStyle(Dx.quiet)
                                    .lineLimit(2)
                                    .multilineTextAlignment(.leading)
                                    .padding(.top, VeraSpace.hair)
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .opacity(rowOpacity)
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .disabled(video.upcoming)
                .holdMenu(name(video), meta: [TitleWords.seasonName(video.season), video.episode.map { "Episode \($0)" }].compactMap { $0 }.joined(separator: " · ")) { actions(video) }

                Menu {
                    actions(video)
                } label: {
                    Image(systemName: "ellipsis")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Dx.muted)
                        .frame(width: VeraSize.touch, height: VeraSize.touch)
                        .contentShape(.circle)
                }
                .accessibilityLabel("Episode actions for \(name(video))")
            }
            .padding(.leading, VeraSpace.gutter)
            .padding(.trailing, VeraSpace.sm)
            .padding(.vertical, VeraSpace.md)

            Rectangle()
                .fill(Dx.hairline)
                .frame(height: 1)
                .padding(.horizontal, VeraSpace.gutter)
        }
    }

    private func episodeThumbnail(_ video: Video, started: Bool, progress: Double, opacity: Double) -> some View {
        let shape = RoundedRectangle(cornerRadius: VeraRadius.small)
        return ZStack {
            Art(url: URL(string: video.thumbnail ?? "") ?? title.backdrop, maxPixelSize: 640)
            if video.upcoming {
                VStack {
                    Spacer()
                    HStack {
                        Text("UPCOMING")
                            .veraFont(.micro)
                            .foregroundStyle(Dx.ink)
                            .padding(.horizontal, VeraSpace.xs)
                            .padding(.vertical, VeraSpace.hair)
                            .background(Dx.ivory, in: RoundedRectangle(cornerRadius: VeraRadius.micro))
                        Spacer()
                    }
                    .padding(VeraSpace.xs)
                }
            } else if started {
                Image(systemName: "play.fill")
                    .font(.system(size: 12, weight: .bold))
                    .foregroundStyle(Dx.ivory)
                    .frame(width: 28, height: 28)
                    .background(Dx.ground.opacity(0.62), in: .circle)
                VStack {
                    Spacer()
                    ProgressLine(value: progress)
                }
            }
            if let ep = video.episode {
                VStack {
                    HStack {
                        Text("E\(ep)")
                            .veraFont(.micro)
                            .foregroundStyle(Dx.ivory)
                            .padding(.horizontal, VeraSpace.sm)
                            .padding(.vertical, VeraSpace.hair)
                            .background(Dx.ground.opacity(0.78), in: RoundedRectangle(cornerRadius: VeraRadius.micro))
                            .overlay(RoundedRectangle(cornerRadius: VeraRadius.micro).strokeBorder(Dx.hairline))
                        Spacer()
                    }
                    .padding(VeraSpace.xs)
                    Spacer()
                }
            }
        }
        // (the picture doesn't grow, so what's written on it only does a little)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .frame(width: 136, height: 77)
        .clipShape(shape)
        .background(Dx.placeholder, in: shape)
        .opacity(opacity)
    }

    @ViewBuilder
    private func episodeMetaLine(baseMeta: String, saved: Downloads.Item?) -> some View {
        HStack(spacing: VeraSpace.xs) {
            if !baseMeta.isEmpty {
                Text(baseMeta)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .lineLimit(1)
            }
            if let saved {
                if !baseMeta.isEmpty {
                    Text("·").veraFont(.meta).foregroundStyle(Dx.muted)
                }
                switch saved.state {
                case .done: Text("Downloaded").veraFont(.meta).foregroundStyle(Dx.ok).lineLimit(1)
                case .failed: Text("Download failed").veraFont(.meta).foregroundStyle(Dx.danger).lineLimit(1)
                case .downloading: Text("Downloading \(Int(saved.progress * 100))%").veraFont(.meta).foregroundStyle(Dx.accent).lineLimit(1)
                }
            }
        }
    }
}
