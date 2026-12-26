import Observation
import SwiftUI

/** Device-wide setting for Settings → Look & sound → Poster titles & years (mirrors Android's `VeraLook.posterLabels`). */
@MainActor
@Observable
final class VeraPosterLabels {
    static let shared = VeraPosterLabels()
    static let key = "posterLabels"

    private let defaults: UserDefaults

    var show: Bool {
        didSet {
            guard show != oldValue else { return }
            defaults.set(show, forKey: Self.key)
        }
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        self.show = defaults.bool(forKey: Self.key)
    }
}

/** Optional title + 4-digit year caption under posters (mirrors Android's `VeraPosterCaption`). */
struct VeraPosterCaption: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var name: String
    var year: String?

    static func fourDigitYear(_ raw: String?) -> String? {
        guard let raw else { return nil }
        let head = String(raw.prefix(4))
        return head.count == 4 && head.allSatisfy(\.isNumber) ? head : nil
    }

    private var maxTitleLines: Int {
        if textSize >= .accessibility3 { return 3 }
        if textSize.isAccessibilitySize { return 2 }
        return 1
    }

    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.hair) {
            Text(name)
                .veraFont(.label)
                .foregroundStyle(Dx.text)
                .lineLimit(maxTitleLines)
                .multilineTextAlignment(.leading)
            if let yr = Self.fourDigitYear(year) {
                Text(yr)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .lineLimit(1)
            }
        }
        .padding(.horizontal, VeraSpace.hair)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

extension View {
    /** A card's edge: its corners, the hairline (ivory when it's the one picked) and what a hold lifts */
    func veraCard(_ radius: CGFloat = VeraRadius.grid, picked: Bool = false) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius)
        return clipShape(shape)
            .overlay(shape.strokeBorder(picked ? Dx.ivory : Dx.hairline, lineWidth: picked ? 2 : 1))
            .contentShape([.interaction, .contextMenuPreview], shape)
    }
}

/** The shade under words on a picture: down to the ground, in steps that show no edge (as Android's bottomScrim) */
struct BottomShade: View {
    var strength: Double = 0.92

    private func stop(_ at: CGFloat, _ share: Double) -> Gradient.Stop { Gradient.Stop(color: Dx.ground.opacity(share * strength), location: at) }

    var body: some View {
        LinearGradient(stops: [stop(0.30, 0), stop(0.52, 0.18), stop(0.72, 0.50), stop(0.88, 0.82), stop(1, 1)], startPoint: .top, endPoint: .bottom)
            .allowsHitTesting(false)
    }
}

/** Seen already */
struct WatchedTick: View {
    var body: some View {
        Image(systemName: "checkmark")
            .font(.system(size: 11, weight: .bold))
            .foregroundStyle(Dx.ink)
            .frame(width: 22, height: 22)
            .background(Dx.ivory, in: .circle)
            .padding(VeraSpace.xs + VeraSpace.hair)
    }
}

/**
 * A title's poster, 2:3. In a row it's as wide as Vera's rows have them on this screen; in a grid ([fills]) as wide as its
 * column. On a Top 10 row it has its number.
 */
struct PosterCard: View {
    @Environment(\.veraWidth) private var screen
    var title: Title
    var fills = false
    var rank: Int?
    var progress: Double?
    /** nil: follows Settings → Look & sound → Poster titles & years; false when the caller draws its own caption */
    var showLabels: Bool? = nil

    private var labelsOn: Bool { showLabels ?? VeraPosterLabels.shared.show }

    var body: some View {
        let width = fills ? nil : VeraSize.poster(screen)
        let card = Color.clear
            .aspectRatio(2 / 3, contentMode: .fit)
            .frame(width: width, height: width.map { $0 * 1.5 })
            .overlay { Art(url: veraGridPoster(title.art), maxPixelSize: 640, name: title.name).opacity(title.watched ? 0.68 : 1) }
            .overlay(alignment: .bottomLeading) {
                if let rank {
                    Text("\(rank)")
                        .font(.custom(VeraType.screen.name, fixedSize: 44))
                        .foregroundStyle(Dx.ivory)
                        .padding(.horizontal, VeraSpace.sm)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background { BottomShade() }
                }
            }
            .overlay(alignment: .topTrailing) { if title.watched { WatchedTick() } }
            .overlay(alignment: .bottom) { if let progress, progress > 0 { ProgressLine(value: progress) } }
            .background(Dx.placeholder)
            .veraCard(fills ? VeraRadius.grid : VeraRadius.poster)

        Group {
            if labelsOn {
                VStack(alignment: .leading, spacing: VeraSpace.xs) {
                    card
                    VeraPosterCaption(name: title.name, year: title.year)
                }
                .frame(width: width, alignment: .leading)
            } else {
                card
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([rank.map { "Number \($0)" }, title.name, title.watched ? "Watched" : nil].compactMap { $0 }.joined(separator: ", "))
    }
}

/** A poster that isn't here yet, in the same place */
struct PosterPlaceholder: View {
    @Environment(\.veraWidth) private var screen
    var body: some View {
        let width = VeraSize.poster(screen)
        RoundedRectangle(cornerRadius: VeraRadius.poster).fill(Dx.placeholder).frame(width: width, height: width * 1.5)
    }
}

/**
 * A wide card: a picture with words at its foot, on a shade. It grows with the words when the text is large. [progress] runs
 * along its bottom edge.
 */
struct WideCard<Words: View>: View {
    var art: URL?
    var width: CGFloat
    /** How tall, as a share of the width */
    var ratio: CGFloat = 9 / 16
    var progress: Double?
    @ViewBuilder var words: Words

    var body: some View {
        words
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(VeraSpace.md)
            .padding(.top, width * ratio * 0.4)
            .frame(width: width, alignment: .leading)
            .frame(minHeight: width * ratio, alignment: .bottom)
            .background { Art(url: art, maxPixelSize: 1024).overlay { BottomShade() } }
            .overlay(alignment: .bottom) { if let progress, progress > 0 { ProgressLine(value: progress) } }
            .background(Dx.placeholder)
            .veraCard()
            .accessibilityElement(children: .combine)
    }
}

/** Continue Watching: wide art with the logo, and how far they got */
struct ContinueCard: View {
    var item: Continue
    var width: CGFloat

    var body: some View {
        let title = item.title
        WideCard(art: title.backdrop, width: width, ratio: 0.62, progress: item.progress) {
            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                TitleLogo(title: title, maxHeight: width * 0.18, type: .editorial, alignment: .leading)
                    .frame(maxWidth: width * 0.62, alignment: .leading)
                Text([episodeLabel(item.videoId), item.newEpisodes > 0 ? "\(item.newEpisodes) new" : nil].compactMap { $0 }.joined(separator: " · ").ifEmpty(typeName(title.type)))
                    .veraFont(.meta)
                    .foregroundStyle(Dx.secondary)
            }
        }
    }
}

/** New episodes this week: the episode's picture, the show and when */
struct AiringCard: View {
    var item: Airing
    var width: CGFloat

    var body: some View {
        WideCard(art: URL(string: item.still ?? item.background ?? ""), width: width) {
            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                Text(item.name).veraFont(.card).foregroundStyle(Dx.text).lineLimit(1)
                HStack(spacing: VeraSpace.xs) {
                    Text(item.out ? "New episode" : item.countdown).foregroundStyle(item.out ? Dx.accent : Dx.text)
                    Text("· S\(item.season) E\(item.episode)\(item.more > 0 ? " +\(item.more)" : "") · \(item.whenText)").foregroundStyle(Dx.secondary)
                }
                .veraFont(.meta)
                .lineLimit(1)
            }
        }
    }
}

/** An episode: its picture, and its words under it */
struct EpisodeCard: View {
    var video: Video
    var width: CGFloat
    var fallbackArt: URL?
    var playing = false

    private var name: String {
        guard let n = video.episode else { return video.title.ifEmpty("Special") }
        return video.title.isEmpty || video.title == "Episode \(n)" ? "Episode \(n)" : "\(n). \(video.title)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Color.clear
                .frame(width: width, height: (width * 9 / 16).rounded())
                .overlay { Art(url: URL(string: video.thumbnail ?? "") ?? fallbackArt, maxPixelSize: 1024).opacity(video.watched ? 0.68 : 1) }
                .clipped()
                .overlay(alignment: .topTrailing) { if video.watched { WatchedTick() } }
                .overlay(alignment: .bottom) { if let p = video.progress, p > 0, !video.watched { ProgressLine(value: p) } }
            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                Text(name).veraFont(.card).foregroundStyle(Dx.text).lineLimit(1)
                Text(facts.ifEmpty(" ")).veraFont(.meta).foregroundStyle(Dx.muted).lineLimit(1)
                Text(video.overview ?? "").veraFont(.small).foregroundStyle(Dx.secondary).lineLimit(3, reservesSpace: true)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(VeraSpace.md)
        }
        .frame(width: width)
        .background(Dx.surface)
        .veraCard(picked: playing)
        .opacity(video.upcoming ? 0.6 : 1)
        .accessibilityElement(children: .combine)
    }

    private var facts: String {
        if video.watched && !video.upcoming { return "Watched" }
        return video.releaseDate.map { video.upcoming ? $0.formatted(.dateTime.day().month(.abbreviated)) : $0.formatted(.dateTime.year().month(.abbreviated).day()) } ?? ""
    }
}

extension String {
    func ifEmpty(_ fallback: String) -> String { isEmpty ? fallback : self }
}

/** "S1 E3" from Stremio's video id (tt0000:1:3) */
func episodeLabel(_ videoId: String?) -> String? {
    guard let parts = videoId?.split(separator: ":"), parts.count >= 3, let s = Int(parts[parts.count - 2]), let e = Int(parts[parts.count - 1]) else { return nil }
    return "S\(s) E\(e)"
}

func typeName(_ type: String) -> String {
    switch type {
    case "movie": "Movie"
    case "series": "TV Show"
    case "anime": "Anime"
    case "channel": "Channel"
    case "tv": "Live TV"
    default: type.capitalized
    }
}
