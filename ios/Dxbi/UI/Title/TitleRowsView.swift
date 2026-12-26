import SwiftUI

// The rows at the foot of a title's page: its trailers, the collection it's in, and more like it (VeraFilmPage.kt).

/** Trailers and other clips; one opens in YouTube */
struct TitleClipsRow: View {
    var clips: [TitleClip]
    var onPlay: (TitleClip) -> Void

    private let width: CGFloat = 192

    var body: some View {
        Shelf(title: "Trailers & Extras", gap: VeraSpace.md) {
            ForEach(TitleWords.lines(clips)) { line in
                let clip = line.value
                Button { onPlay(clip) } label: {
                    VStack(alignment: .leading, spacing: VeraSpace.hair) {
                        Color.clear
                            .frame(width: width, height: width * 9 / 16)
                            .overlay { Art(url: clip.picture, maxPixelSize: 640) }
                            .overlay {
                                Image(systemName: "play.fill")
                                    .font(.system(size: 15, weight: .bold))
                                    .foregroundStyle(Dx.ivory)
                                    .frame(width: 36, height: 36)
                                    .background(Dx.ground.opacity(0.62), in: .circle)
                            }
                            .background(Dx.placeholder)
                            .veraCard(VeraRadius.small)
                            .padding(.bottom, VeraSpace.xs)
                        Text(clip.name).veraFont(.label).foregroundStyle(Dx.text).lineLimit(1)
                        Text(clip.type.isEmpty ? "YouTube" : "\(clip.type) · YouTube").veraFont(.meta).foregroundStyle(Dx.muted).lineLimit(1)
                    }
                    .frame(width: width, alignment: .leading)
                }
                .buttonStyle(VeraPressStyle())
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(clip.name), opens YouTube")
                .accessibilityAddTraits(.isButton)
            }
        }
    }
}

extension TitleClip {
    /** YouTube's ids are eleven letters, digits, - and _: nothing else is ever put in an address */
    private static func known(_ key: String) -> String? { key.wholeMatch(of: /[A-Za-z0-9_-]{11}/) != nil ? key : nil }
    static func address(_ key: String) -> URL? { known(key).flatMap { URL(string: "https://www.youtube.com/watch?v=\($0)") } }
    var picture: URL? { Self.known(key).flatMap { URL(string: "https://img.youtube.com/vi/\($0)/hqdefault.jpg") } }
    var link: URL? { Self.address(key) }
}

/** The collection it's in, in order, with this title marked. It starts just before this one */
struct TitleCollectionRow: View {
    @Environment(\.veraWidth) private var screen
    @Environment(\.dynamicTypeSize) private var textSize
    var name: String
    var parts: [MoreLike.Part]

    var body: some View {
        let lines = TitleWords.lines(parts)
        ScrollViewReader { row in
            Shelf(title: name) {
                ForEach(lines) { line in
                    let part = line.value
                    Group {
                        if part.current {
                            face(part)
                        } else {
                            NavigationLink(value: Route.title(part.title.ref)) { face(part) }
                                .buttonStyle(VeraPressStyle())
                                .titleMenu(part.title)
                        }
                    }
                    .id(line.id)
                }
            }
            .onAppear {
                if let at = parts.firstIndex(where: \.current), at > 1 { row.scrollTo(lines[at - 1].id, anchor: .leading) }
            }
        }
    }

    private func face(_ part: MoreLike.Part) -> some View {
        VStack(alignment: .leading, spacing: VeraSpace.hair) {
            PosterCard(title: part.title, showLabels: false)
                .overlay { if part.current { RoundedRectangle(cornerRadius: VeraRadius.poster).strokeBorder(Dx.ivory, lineWidth: 1.5) } }
                .zoomSource(part.id)
                .padding(.bottom, VeraSpace.xs)
            Text(part.title.name)
                .veraFont(.label)
                .foregroundStyle(Dx.text)
                .lineLimit(textSize.isAccessibilitySize ? 3 : 1)
                .multilineTextAlignment(.leading)
            if !part.line.isEmpty { Text(part.line).veraFont(.meta).foregroundStyle(part.upcoming ? Dx.warn : Dx.muted).lineLimit(1) }
        }
        .frame(width: VeraSize.poster(screen), alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([part.title.name, part.line, part.current ? "you're on its page" : nil].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", "))
    }
}

/** What's like it. Its place is held while it's on its way */
struct TitleLikeRow: View {
    /** nil: not known yet */
    var titles: [Title]?
    var needsKey: Bool

    var body: some View {
        if let titles {
            if titles.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    RowHeader(title: "More Like This")
                    Text(needsKey ? "A TMDB key in Vera settings shows titles like this one here." : "Nothing like this one yet.")
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                        .padding(.horizontal, VeraSpace.gutter)
                }
            } else {
                Shelf(title: "More Like This") {
                    ForEach(TitleWords.lines(Array(titles.prefix(20)))) { line in
                        let title = line.value
                        NavigationLink(value: Route.title(title.ref)) { PosterCard(title: title).zoomSource(title.id) }
                            .buttonStyle(VeraPressStyle())
                            .titleMenu(title)
                    }
                }
            }
        } else {
            ShelfPlaceholder(title: "More Like This")
        }
    }
}
