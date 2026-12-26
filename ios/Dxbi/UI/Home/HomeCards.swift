import SwiftUI

/** Cold-start/switch billboard placeholder matching the fitted rounded hero card (no shimmer: DESIGN.md section 5) */
struct HomeBillboardPlaceholder: View {
    var height: CGFloat

    var body: some View {
        RoundedRectangle(cornerRadius: VeraRadius.hero)
            .fill(Dx.placeholder)
            .overlay(RoundedRectangle(cornerRadius: VeraRadius.hero).strokeBorder(Dx.hairline))
            .frame(maxWidth: .infinity)
            .frame(height: height)
            .padding(.horizontal, VeraSpace.gutter)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("Featured title, loading")
    }
}

/**
 * Full Home poster hold menu matching Android's VeraHoldMenu.kt:
 * Details, Mark as watched / not watched (with Undo), Add to / Remove from My List (with Undo),
 * More like this vibe (non-kids tt titles), and Not interested (instant hide + Undo).
 */
struct HomeTitleHoldModifier: ViewModifier {
    @Environment(Stremio.self) private var stremio
    var title: Title
    /** Episode to open from "Details" on a merged season card (`FoundTitle.openVideoId`) */
    var videoId: String? = nil
    /** False on a season card: marking it would mark the whole parent show watched (Android's `veraHoldShowsWatched`) */
    var canMarkWatched = true

    private var effective: Title { stremio.homeLane.effectiveTitle(title) }

    private var metaLine: String {
        [
            effective.type == "movie" ? "Film" : "Series",
            effective.year,
            effective.watched ? "Watched" : nil,
            effective.inLibrary ? "In My List" : nil,
        ].compactMap { $0 }.joined(separator: " · ")
    }

    func body(content: Content) -> some View {
        let shown = effective
        content.holdMenu(shown.name, meta: metaLine) {
            NavigationLink(value: Route.title(TitleRef(type: shown.type, id: shown.id, name: shown.name, videoId: videoId))) {
                Label("Details", systemImage: "info.circle")
            }
            if canMarkWatched {
                Button {
                    let who = stremio.viewer?.id
                    let next = !shown.watched
                    Task {
                        let outcome = await stremio.homeMarkWatched(who: who, title: shown, watched: next)
                        guard who == nil || stremio.viewer?.id == who else { return }
                        switch outcome {
                        case .done:
                            VeraHaptics.confirm()
                            stremio.show(next ? "\(shown.name) marked as watched" : "\(shown.name) marked as not watched") {
                                Task {
                                    let back = await stremio.homeMarkWatched(who: who, title: shown, watched: !next, undo: true)
                                    if back != .done && (who == nil || stremio.viewer?.id == who) {
                                        stremio.show("Couldn't undo. Try again in a moment.")
                                    }
                                }
                            }
                        case .openTitle:
                            stremio.pendingTitle = shown.ref
                        case .failed:
                            stremio.show("Couldn't change watched status")
                        }
                    }
                } label: {
                    Label(shown.watched ? "Mark as not watched" : "Mark as watched", systemImage: "checkmark")
                }
            }
            Button {
                let who = stremio.viewer?.id
                let add = !shown.inLibrary
                Task {
                    let ok = await stremio.homeKeepInList(who: who, title: shown, add: add)
                    guard who == nil || stremio.viewer?.id == who else { return }
                    guard ok else { return stremio.show("Couldn't change My List") }
                    VeraHaptics.confirm()
                    stremio.show(add ? "\(shown.name) added to My List" : "\(shown.name) removed from My List") {
                        Task {
                            let undone = await stremio.homeKeepInList(who: who, title: shown, add: !add)
                            if !undone && (who == nil || stremio.viewer?.id == who) {
                                stremio.show("Couldn't undo. Try again in a moment.")
                            }
                        }
                    }
                }
            } label: {
                Label(shown.inLibrary ? "Remove from My List" : "Add to My List", systemImage: shown.inLibrary ? "minus" : "plus")
            }
            if !stremio.kidsNow && shown.id.hasPrefix("tt") {
                Button {
                    let who = stremio.viewer?.id
                    stremio.homeLikeVibe(who: who, title: shown)
                    VeraHaptics.confirm()
                    stremio.show("We'll recommend more like \(shown.name)")
                } label: {
                    Label("More like this vibe", systemImage: "hand.thumbsup")
                }
            }
            Divider()
            Button(role: .destructive) {
                let who = stremio.viewer?.id
                Task {
                    let ok = await stremio.homeHideTitle(who: who, title: shown, hidden: true)
                    guard who == nil || stremio.viewer?.id == who else { return }
                    guard ok else { return stremio.show("Couldn't hide the title") }
                    VeraHaptics.confirm()
                    stremio.show("\(shown.name) won't show again") {
                        Task {
                            let undone = await stremio.homeHideTitle(who: who, title: shown, hidden: false)
                            if !undone && (who == nil || stremio.viewer?.id == who) {
                                stremio.show("Couldn't undo. Try again in a moment.")
                            }
                        }
                    }
                }
            } label: {
                Label("Not interested", systemImage: "eye.slash")
            }
        }
    }
}

extension View {
    func homeTitleMenu(_ title: Title, videoId: String? = nil, canMarkWatched: Bool = true) -> some View {
        modifier(HomeTitleHoldModifier(title: title, videoId: videoId, canMarkWatched: canMarkWatched))
    }
}

/**
 * Android-matched Continue Watching card (DESIGN.md section 5):
 * Poster-width 2:3 art with centered play circle, NEW badge, progress line inside the rounded clip,
 * and two equal-width 44pt+ action halves below it (Info and ⋮). Tapping the art resumes playback.
 */
struct HomeContinueTile: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.veraWidth) private var screen
    var item: Continue

    private var effective: Title { stremio.homeLane.effectiveTitle(item.title) }
    private var episode: String? { episodeLabel(item.videoId) }

    private var continueMeta: String {
        let detail = episode ?? (item.progress > 0 ? "\(Int((item.progress * 100).rounded()))% in" : "Up next")
        return [effective.type == "movie" ? "Film" : "Series", detail].joined(separator: " · ")
    }

    private var resumeLabel: String {
        [
            item.progress > 0 ? "Resume" : "Play",
            effective.name,
            episode,
            item.newEpisodes > 0 ? "\(item.newEpisodes) new" : nil,
        ].compactMap { $0 }.joined(separator: ", ")
    }

    var body: some View {
        let width = VeraSize.poster(screen)
        VStack(spacing: 0) {
            NavigationLink(value: Route.title(TitleRef(type: effective.type, id: effective.id, name: effective.name, play: true))) {
                posterArt(width: width)
                    .zoomSource(effective.id)
            }
            .buttonStyle(VeraPressStyle())
            .accessibilityLabel(resumeLabel)
            .holdMenu(effective.name, meta: continueMeta) {
                continueMenuActions
            }

            HStack(spacing: 0) {
                NavigationLink(value: Route.title(effective.ref)) {
                    Image(systemName: "info.circle")
                        .font(.system(size: VeraSize.icon, weight: .medium))
                        .foregroundStyle(Dx.muted)
                        .frame(maxWidth: .infinity, minHeight: VeraSize.touch)
                        .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.92))
                .accessibilityLabel("Details: \(effective.name)")

                Menu {
                    Section("\(effective.name)\n\(continueMeta)") {
                        continuePrimaryActions
                    }
                    Divider()
                    continueDestructiveAction
                } label: {
                    Image(systemName: "ellipsis")
                        .rotationEffect(.degrees(90))
                        .font(.system(size: VeraSize.icon, weight: .medium))
                        .foregroundStyle(Dx.muted)
                        .frame(maxWidth: .infinity, minHeight: VeraSize.touch)
                        .contentShape(.rect)
                }
                .accessibilityLabel("More for \(effective.name)")
            }
            .frame(width: width)
        }
        .frame(width: width)
    }

    private func posterArt(width: CGFloat) -> some View {
        Color.clear
            .frame(width: width, height: (width * 1.5).rounded())
            .overlay {
                Art(url: veraGridPoster(effective.art), maxPixelSize: 640, name: effective.name)
            }
            .overlay {
                Image(systemName: "play.fill")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Dx.ivory)
                    .offset(x: 1)
                    .frame(width: VeraSize.touch, height: VeraSize.touch)
                    .background(Dx.ground.opacity(0.60), in: .circle)
                    .overlay(Circle().strokeBorder(Dx.ivory, lineWidth: 1.5))
                    .accessibilityHidden(true)
            }
            .overlay(alignment: .topLeading) {
                if item.newEpisodes > 0 {
                    Badge(text: "NEW", tone: .filled)
                        .padding(VeraSpace.sm)
                }
            }
            .overlay(alignment: .bottom) {
                if item.progress > 0 {
                    ProgressLine(value: item.progress)
                }
            }
            .background(Dx.placeholder)
            .veraCard(VeraRadius.poster)
    }

    @ViewBuilder
    private var continueMenuActions: some View {
        continuePrimaryActions
        Divider()
        continueDestructiveAction
    }

    @ViewBuilder
    private var continuePrimaryActions: some View {
        let shown = effective
        NavigationLink(value: Route.title(shown.ref)) {
            Label("Details", systemImage: "info.circle")
        }
        Button {
            let who = stremio.viewer?.id
            let next = !shown.watched
            Task {
                let outcome = await stremio.homeMarkWatched(who: who, title: shown, watched: next)
                guard who == nil || stremio.viewer?.id == who else { return }
                switch outcome {
                case .done:
                    VeraHaptics.confirm()
                    stremio.show(next ? "\(shown.name) marked as watched" : "\(shown.name) marked as not watched") {
                        Task {
                            let back = await stremio.homeMarkWatched(who: who, title: shown, watched: !next, undo: true)
                            if back != .done && (who == nil || stremio.viewer?.id == who) {
                                stremio.show("Couldn't undo. Try again in a moment.")
                            }
                        }
                    }
                case .openTitle:
                    stremio.pendingTitle = shown.ref
                case .failed:
                    stremio.show("Couldn't change watched status")
                }
            }
        } label: {
            Label(shown.watched ? "Mark as not watched" : "Mark as watched", systemImage: "checkmark")
        }
    }

    @ViewBuilder
    private var continueDestructiveAction: some View {
        let shown = effective
        Button(role: .destructive) {
            let who = stremio.viewer?.id
            Task {
                let ok = await stremio.homeRemoveContinue(who: who, id: shown.id)
                if !ok && (who == nil || stremio.viewer?.id == who) {
                    stremio.show("Couldn't remove it. Try again.")
                }
            }
        } label: {
            Label("Remove from row", systemImage: "xmark")
        }
    }
}

/**
 * Android-matched Airing This Week card:
 * 16:9 art with NEW EPISODE badge and show name at the foot, then episode info and timing below the card.
 */
struct HomeAiringCard: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var item: Airing
    var width: CGFloat = 240

    private var episodeLine: String {
        let base = "S\(item.season) · E\(item.episode)\(item.more > 0 ? " +\(item.more)" : "")"
        return item.title.isEmpty ? base : "\(base) · \(item.title)"
    }

    private var timingLine: String {
        [item.whenText, item.countdown].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.xs) {
            Color.clear
                .frame(width: width, height: (width * 9 / 16).rounded())
                .overlay {
                    Art(url: URL(string: item.still ?? item.background ?? ""), maxPixelSize: 1024, name: item.name)
                }
                .overlay { BottomShade() }
                .overlay(alignment: .topLeading) {
                    if item.out {
                        Badge(text: "NEW EPISODE", tone: .filled)
                            .padding(VeraSpace.sm)
                    }
                }
                .overlay(alignment: .bottomLeading) {
                    Text(item.name)
                        .veraFont(.card)
                        .foregroundStyle(Dx.ivory)
                        .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                        .padding(VeraSpace.sm)
                }
                .background(Dx.placeholder)
                .veraCard(VeraRadius.poster)
                .padding(.bottom, VeraSpace.xs)

            Text(episodeLine)
                .veraFont(.meta)
                .foregroundStyle(Dx.text)
                .lineLimit(textSize.isAccessibilitySize ? 2 : 1)

            if !timingLine.isEmpty {
                Text(timingLine)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
            }
        }
        .frame(width: width, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

/**
 * Shelf for a pinned Mood row: exact RowHeader 44pt layout with title + chevron opening HomeSeeAllView,
 * plus trailing ⋮ row menu.
 */
struct HomeMoodShelf<Content: View, More: View>: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var title: String
    var onSeeAll: () -> Void
    @ViewBuilder var content: Content
    @ViewBuilder var more: More

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 0) {
                Button {
                    VeraHaptics.tick()
                    onSeeAll()
                } label: {
                    HStack(spacing: VeraSpace.xs) {
                        Text(title)
                            .veraFont(.header)
                            .foregroundStyle(Dx.text)
                            .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                            .multilineTextAlignment(.leading)
                            .accessibilityAddTraits(.isHeader)
                        Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Dx.muted).accessibilityHidden(true)
                    }
                    .frame(minHeight: VeraSize.touch)
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.98))
                .accessibilityHint("See all")

                Spacer(minLength: 0)

                Menu { more } label: {
                    Image(systemName: "ellipsis")
                        .rotationEffect(.degrees(90))
                        .font(.system(size: 17, weight: .semibold))
                        .foregroundStyle(Dx.muted)
                        .frame(width: VeraSize.touch, height: VeraSize.touch)
                        .contentShape(.rect)
                }
                .accessibilityLabel("Options for \(title)")
                .padding(.trailing, -VeraSpace.gutter)
            }
            .padding(.horizontal, VeraSpace.gutter)

            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: VeraSpace.posterGap) { content }.scrollTargetLayout()
            }
            .contentMargins(.horizontal, VeraSpace.gutter, for: .scrollContent)
            .scrollTargetBehavior(.viewAligned)
            .scrollIndicators(.hidden)
        }
    }
}

/** Home's footer: Edit Home secondary button and one line underneath (matches Android VeraEditHomeEnd) */
struct HomeEditEnd: View {
    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            NavigationLink(value: Route.customiseHome) {
                Label("Edit Home", systemImage: "slider.horizontal.3")
            }
            .buttonStyle(VeraButtonStyle(kind: .secondary))

            Text("Reorder or hide rows.")
                .veraFont(.small)
                .foregroundStyle(Dx.muted)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.sm)
    }
}
