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
 * Android-matched Continue Watching card (DESIGN.md section 5):
 * Poster-width 2:3 art with centered play circle, NEW badge, progress line inside the rounded clip,
 * and two equal-width 44pt+ action halves below it (Info and ⋮). Tapping the art resumes playback.
 */
struct HomeContinueTile: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.veraWidth) private var screen
    var item: Continue

    private var episode: String? { episodeLabel(item.videoId) }

    private var continueMeta: String {
        let detail = episode ?? (item.progress > 0 ? "\(Int((item.progress * 100).rounded()))% in" : "Up next")
        return [item.title.type == "movie" ? "Film" : "Series", detail].joined(separator: " · ")
    }

    private var resumeLabel: String {
        [
            item.progress > 0 ? "Resume" : "Play",
            item.title.name,
            episode,
            item.newEpisodes > 0 ? "\(item.newEpisodes) new" : nil,
        ].compactMap { $0 }.joined(separator: ", ")
    }

    var body: some View {
        let width = VeraSize.poster(screen)
        VStack(spacing: 0) {
            NavigationLink(value: Route.title(TitleRef(type: item.title.type, id: item.title.id, name: item.title.name, play: true))) {
                posterArt(width: width)
                    .zoomSource(item.title.id)
            }
            .buttonStyle(VeraPressStyle())
            .accessibilityLabel(resumeLabel)
            .holdMenu(item.title.name, meta: continueMeta) {
                continueMenuActions
            }

            HStack(spacing: 0) {
                NavigationLink(value: Route.title(item.title.ref)) {
                    Image(systemName: "info.circle")
                        .font(.system(size: VeraSize.icon, weight: .medium))
                        .foregroundStyle(Dx.muted)
                        .frame(maxWidth: .infinity, minHeight: VeraSize.touch)
                        .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.92))
                .accessibilityLabel("Details: \(item.title.name)")

                Menu {
                    continueMenuActions
                } label: {
                    Image(systemName: "ellipsis")
                        .rotationEffect(.degrees(90))
                        .font(.system(size: VeraSize.icon, weight: .medium))
                        .foregroundStyle(Dx.muted)
                        .frame(maxWidth: .infinity, minHeight: VeraSize.touch)
                        .contentShape(.rect)
                }
                .accessibilityLabel("More for \(item.title.name)")
            }
            .frame(width: width)
        }
        .frame(width: width)
    }

    private func posterArt(width: CGFloat) -> some View {
        Color.clear
            .frame(width: width, height: (width * 1.5).rounded())
            .overlay {
                Art(url: veraGridPoster(item.title.art), maxPixelSize: 640, name: item.title.name)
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
        NavigationLink(value: Route.title(item.title.ref)) {
            Label("Details", systemImage: "info.circle")
        }
        Button(role: .destructive) {
            stremio.removeFromContinue(item.title.id)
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
                        .lineLimit(1)
                        .padding(VeraSpace.sm)
                }
                .background(Dx.placeholder)
                .veraCard(VeraRadius.poster)
                .padding(.bottom, VeraSpace.xs)

            Text(episodeLine)
                .veraFont(.meta)
                .foregroundStyle(Dx.text)
                .lineLimit(1)

            if !timingLine.isEmpty {
                Text(timingLine)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .lineLimit(1)
            }
        }
        .frame(width: width, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}
