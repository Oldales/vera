import SwiftUI

/** One of the scores at the top of a title's page: IMDb, Rotten Tomatoes, Metacritic, TMDB, in that order */
struct TitleRating: Identifiable, Equatable {
    /** For VoiceOver */
    var source: String
    /** What stands in for its mark while the app has no picture of it */
    var short: String
    var value: String
    /** The mark's file name (Android's vera_rating_….png) */
    var mark: String?
    var id: String { source }

    static func all(imdb: String?, tmdb: String?, scores: [Score]) -> [TitleRating] {
        func score(_ source: String) -> String? { scores.first { $0.source == source }?.value }
        var out: [TitleRating] = []
        if let value = (imdb ?? score("imdb")), !value.isEmpty { out.append(TitleRating(source: "IMDb", short: "IMDb", value: value, mark: "vera_rating_imdb")) }
        if let value = score("tomatoes"), !value.isEmpty {
            let percent = Double(value.trimmingCharacters(in: CharacterSet(charactersIn: "% ")))
            out.append(TitleRating(source: "Rotten Tomatoes", short: "RT", value: value, mark: percent.map { $0 >= 60 ? "vera_rating_rt_fresh" : "vera_rating_rt_rotten" }))
        }
        if let value = score("metacritic"), !value.isEmpty { out.append(TitleRating(source: "Metacritic", short: "MC", value: value)) }
        if let value = tmdb ?? score("tmdb"), !value.isEmpty { out.append(TitleRating(source: "TMDB", short: "TMDB", value: value, mark: "vera_rating_tmdb")) }
        return out
    }
}

/**
 * The top of a title's page (VeraDetailHero.kt): its picture, which dissolves into the page's own colour, the logo, the facts
 * and the scores. The scores' line is held from the start, and they fade in together.
 */
struct TitleHeroView: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize

    var title: Title
    var picture: URL?
    /** The poster it was opened from: it grew into the page, and stays under [picture] until that's here */
    var poster: UIImage?
    /** [picture] is a tall one: its upper part shows, where the faces are */
    var tall: Bool
    var width: CGFloat
    var height: CGFloat
    var logo: URL?
    /** No other logo is coming */
    var logoSettled: Bool
    /** [picture] has the title printed on it: no logo goes over that. Its place stays */
    var worded: Bool
    var certification: String?
    var ratings: [TitleRating]
    var ratingsShown: Bool
    var badge: ReleaseBadge?
    /** The details didn't come: what is known stands back */
    var failed: Bool

    private var facts: String {
        [title.year, title.runtime.map(TitleWords.shortRuntime), title.genres.prefix(2).joined(separator: ", ")]
            .compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var body: some View {
        VStack(spacing: VeraSpace.sm) {
            TitleWhiteLogo(title: title, url: logo, settled: logoSettled)
                .frame(maxWidth: min(width - VeraSpace.gutter * 2, 360))
                .opacity(worded ? 0 : 1)
                .accessibilityHidden(worded)
                .overlay {
                    if worded {
                        Color.clear.accessibilityElement().accessibilityLabel(title.name).accessibilityAddTraits(.isHeader)
                    }
                }
                .padding(.bottom, VeraSpace.xs)
            factsLine
            if !failed { ratingsLine }
            if let badge { ReleasePill(badge: badge) }
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.bottom, VeraSpace.sm)
        // (at the largest text sizes the words need more than the picture's height)
        .padding(.top, height * 0.3)
        .frame(width: width)
        .frame(minHeight: height, alignment: .bottom)
        .opacity(failed ? 0.55 : 1)
        .background(alignment: .top) { art.opacity(failed ? 0.55 : 1) }
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: failed)
    }

    private var art: some View {
        let height = self.height
        // (-1 is the picture's top, 1 its foot, as on Android)
        let part: CGFloat = tall ? -0.58 : -0.2
        return Color.clear
            .frame(width: width, height: height)
            .overlay(alignment: .top) {
                if let poster { Image(uiImage: poster).resizable().aspectRatio(contentMode: .fill).frame(width: width) }
            }
            .overlay(alignment: .top) {
                Art(url: picture, maxPixelSize: 1024, waiting: Color.clear)
                    .alignmentGuide(.top) { d in max(d.height - height, 0) * (1 + part) / 2 }
            }
            .clipped()
            .mask {
                LinearGradient(
                    stops: [
                        .init(color: Dx.ivory, location: 0),
                        .init(color: Dx.ivory, location: 0.48),
                        .init(color: Dx.ivory.opacity(0.52), location: 0.76),
                        .init(color: Dx.ivory.opacity(0.12), location: 0.92),
                        .init(color: Color.clear, location: 1),
                    ],
                    startPoint: .top,
                    endPoint: .bottom
                )
            }
            // (the clock and the bar's buttons read on any picture)
            .overlay(alignment: .top) {
                LinearGradient(colors: [Dx.ground.opacity(0.56), Color.clear], startPoint: .top, endPoint: .bottom).frame(height: 110)
            }
            .visualEffect { [reduceMotion] content, proxy in
                let y = proxy.frame(in: .scrollView(axis: .vertical)).minY
                let covered = min(max(-y / (height * 0.72), 0), 1)
                return content
                    .scaleEffect(y > 0 && !reduceMotion ? 1 + y / height : 1, anchor: .bottom)
                    .offset(y: y < 0 && !reduceMotion ? -y * 0.24 : 0)
                    .opacity(reduceMotion ? 1 : 1 - covered * 0.85)
            }
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    @ViewBuilder
    private var factsLine: some View {
        let row = textSize.isAccessibilitySize ? AnyLayout(VStackLayout(spacing: VeraSpace.xs)) : AnyLayout(HStackLayout(spacing: VeraSpace.sm))
        row {
            // (the line is held while the facts are on their way)
            Text(facts.isEmpty ? " " : facts)
                .veraFont(.meta)
                .foregroundStyle(Dx.secondary)
                .multilineTextAlignment(.center)
                .lineLimit(textSize.isAccessibilitySize ? nil : 1)
                .accessibilityHidden(facts.isEmpty)
            if let certification, !certification.isEmpty {
                Text(certification)
                    .veraFont(.micro)
                    .foregroundStyle(Dx.secondary)
                    .lineLimit(1)
                    .padding(.horizontal, VeraSpace.xs)
                    .padding(.vertical, VeraSpace.hair)
                    .overlay(RoundedRectangle(cornerRadius: VeraRadius.micro).strokeBorder(Dx.borderStrong))
                    .accessibilityLabel("Rated \(certification)")
            }
        }
    }

    private var ratingsLine: some View {
        ZStack {
            HStack(spacing: VeraSpace.md) {
                ForEach([54, 47, 38, 60] as [CGFloat], id: \.self) { tile in
                    RoundedRectangle(cornerRadius: VeraRadius.micro).fill(Dx.placeholder).frame(width: tile, height: 18)
                }
            }
            .opacity(ratingsShown ? 0 : 1)
            .accessibilityHidden(true)
            HStack(spacing: VeraSpace.md) {
                ForEach(ratings) { rating in
                    HStack(spacing: VeraSpace.xs) {
                        if let mark = rating.mark, let picture = UIImage(named: mark) {
                            let size = TitleHeroRules.markSize(picture.size)
                            Image(uiImage: picture).resizable().frame(width: size.width, height: size.height)
                        } else {
                            Text(rating.short).veraFont(.micro).foregroundStyle(Dx.secondary)
                        }
                        Text(rating.value).veraFont(.label).foregroundStyle(Dx.text)
                    }
                    .lineLimit(1)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("\(rating.source) \(rating.value)")
                }
            }
            .opacity(ratingsShown ? 1 : 0)
            .accessibilityHidden(!ratingsShown)
        }
        // (four of them have no room for the largest text sizes)
        .dynamicTypeSize(...DynamicTypeSize.xxxLarge)
        .frame(minHeight: 20)
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.reveal)), value: ratingsShown)
    }
}

/** "In theaters · Digital Jan 14", under a film's scores */
private struct ReleasePill: View {
    var badge: ReleaseBadge

    var body: some View {
        let words = badge.warns ? Dx.warn : Dx.secondary
        HStack(spacing: VeraSpace.xs) {
            Image(systemName: badge.warns ? "film" : "info.circle").font(.system(size: 12, weight: .semibold)).accessibilityHidden(true)
            Text(badge.label).veraFont(.micro).multilineTextAlignment(.center)
        }
        .foregroundStyle(words)
        .padding(.horizontal, VeraSpace.md)
        .padding(.vertical, VeraSpace.xs)
        .background(badge.warns ? Dx.warn.opacity(0.14) : Dx.fill, in: .capsule)
        .overlay(Capsule().strokeBorder(badge.warns ? Dx.warn.opacity(0.36) : Dx.border))
    }
}

/**
 * A title's logo, readable over its picture (TitleLogoInk): a plain dark one is painted white, a solid dark box gives way to
 * the title in words. The first logo that shows stays: a better one found later would only flicker.
 */
struct TitleWhiteLogo: View {
    @Environment(\.dynamicTypeSize) private var textSize
    var title: Title
    var url: URL?
    /** No other logo is coming */
    var settled: Bool
    var maxHeight: CGFloat = 116

    @State private var drawn: UIImage?
    /** The logo that couldn't be used: words stand in for it */
    @State private var refused: URL?
    @State private var late = false

    private var inWords: Bool { drawn == nil && (late || (settled && (url == nil || url == refused))) }

    var body: some View {
        ZStack(alignment: .bottom) {
            if let drawn {
                Image(uiImage: drawn)
                    .resizable()
                    .scaledToFit()
                    .frame(maxHeight: maxHeight, alignment: .bottom)
                    .accessibilityLabel(title.name)
                    .accessibilityAddTraits(.isHeader)
            } else {
                Text(title.name)
                    .veraFont(.hero)
                    .foregroundStyle(Dx.ivory)
                    .multilineTextAlignment(.center)
                    .lineLimit(textSize.isAccessibilitySize ? 6 : 4)
                    .minimumScaleFactor(0.5)
                    .opacity(inWords ? 1 : 0)
                    .accessibilityAddTraits(.isHeader)
            }
        }
        .frame(minHeight: maxHeight * 0.45, alignment: .bottom)
        // (words that give way to a logo at once are a flicker: they wait a moment for it)
        .task(id: title.id) {
            late = false
            try? await Task.sleep(for: .milliseconds(300))
            if !Task.isCancelled { late = true }
        }
        .task(id: url) {
            guard drawn == nil, let url else { return }
            let loaded = await VeraImageCache.shared.load(url, maxPixelSize: 1024)
            let made = await Task.detached(priority: .userInitiated) { loaded.flatMap { TitleLogoInk.process($0).image } }.value
            guard !Task.isCancelled else { return }
            if let made { drawn = made } else { refused = url }
        }
        .onChange(of: title.id) {
            drawn = nil
            refused = nil
        }
    }
}
