import SwiftUI

// What comes under the top of a title's page (VeraDetailActions.kt): Play, the four round buttons, the story with who made it,
// who it was made for, and the cast.

/** Play, or Resume with how far they are; and Restart next to it */
struct TitlePlayRow: View {
    var label: String
    var ready: Bool
    /** How far into it they are; nil when it starts at the beginning */
    var progress: Double?
    /** The question how it was, for what can be rated by whoever is watching */
    var thumbs: ThumbVisit?
    /** "Coming Jan 9": it isn't out, and that takes Play's place */
    var coming: String?
    var onPlay: () -> Void
    var onRestart: () -> Void

    private var words: String { TitleWords.playWords(label, thumbs: thumbs?.showing == true, resuming: progress != nil) }

    var body: some View {
        Group {
            if let coming { comingPill(coming) } else { buttons }
        }
        .padding(.horizontal, VeraSpace.gutter)
        .frame(maxWidth: 520)
        .frame(maxWidth: .infinity)
    }

    /** Play's size, in a quiet colour, and nothing to tap */
    private func comingPill(_ words: String) -> some View {
        Text(words).veraFont(.control).lineLimit(1).minimumScaleFactor(0.6)
            .foregroundStyle(Dx.secondary)
            .padding(.horizontal, VeraSpace.lg)
            .frame(maxWidth: .infinity, minHeight: VeraSize.button)
            .background(Dx.fill, in: .capsule)
            .overlay(Capsule().strokeBorder(Dx.border))
    }

    private var buttons: some View {
        // (each brings its own space: the thumbs aren't always there)
        HStack(spacing: 0) {
            Button {
                VeraHaptics.tick()
                onPlay()
            } label: {
                HStack(spacing: VeraSpace.sm) {
                    if let progress, progress > 0.01 {
                        ProgressRing(progress: min(progress, 0.98), colour: Dx.ink, track: Dx.ink.opacity(0.22), line: 2.2).frame(width: 16, height: 16)
                    } else {
                        Image(systemName: "play.fill").font(.system(size: 16, weight: .semibold)).accessibilityHidden(true)
                    }
                    Text(words).veraFont(.control).lineLimit(1).minimumScaleFactor(0.6).accessibilityLabel(label)
                }
                .foregroundStyle(Dx.ink)
                .padding(.horizontal, VeraSpace.lg)
                .frame(maxWidth: .infinity, minHeight: VeraSize.button)
                .background(Dx.ivory, in: .capsule)
                .contentShape(.capsule)
            }
            .buttonStyle(VeraPressStyle(scale: 0.97))
            if let thumbs { TitleThumbs(visit: thumbs) }
            if progress != nil {
                CircleButton(icon: "arrow.counterclockwise", label: "Restart from beginning", action: onRestart).padding(.leading, VeraSpace.md)
            }
        }
        .disabled(!ready)
        .opacity(ready ? 1 : 0.45)
    }
}

/** Part of a circle, from the top round */
private struct ProgressRing: View {
    var progress: Double
    var colour: Color
    var track: Color
    var line: CGFloat

    var body: some View {
        ZStack {
            Circle().stroke(track, lineWidth: line)
            Circle()
                .trim(from: 0, to: min(max(progress, 0.05), 1))
                .stroke(colour, style: StrokeStyle(lineWidth: line, lineCap: .round))
                .rotationEffect(.degrees(-90))
        }
        .accessibilityHidden(true)
    }
}

/** The equal circles under Play: My List, Download, Streams, More. At the largest text sizes they scroll sideways */
struct TitleActionRow: View {
    @Environment(\.dynamicTypeSize) private var textSize

    var inList: Bool
    var ready: Bool
    var canCategorise: Bool
    /** Whether this viewer has downloads at all */
    var downloads: Bool
    var download: Downloads.Item?
    var canDownload: Bool
    /** Its stream is being looked for */
    var starting: Bool
    var onList: () -> Void
    var onCategory: () -> Void
    var onDownload: () -> Void
    var onPlayDownloaded: (Downloads.Item) -> Void
    var onStreams: () -> Void
    var onMore: () -> Void

    var body: some View {
        if textSize.isAccessibilitySize {
            ScrollView(.horizontal) {
                HStack(alignment: .top, spacing: VeraSpace.lg) { actions }.padding(.horizontal, VeraSpace.gutter)
            }
            .scrollIndicators(.hidden)
            // (an iPad has room for them all: under Play, not at the edge)
            .defaultScrollAnchor(.center, for: .alignment)
        } else {
            HStack(alignment: .top, spacing: 0) { actions }
                .padding(.horizontal, VeraSpace.md)
                .frame(maxWidth: 520)
                .frame(maxWidth: .infinity)
        }
    }

    @ViewBuilder
    private var actions: some View {
        let list = inList ? "In My List" : "My List"
        slot(list, enabled: ready) {
            if canCategorise {
                button(list, icon: inList ? "bookmark.fill" : "bookmark", on: inList, enabled: ready, action: onList)
                    .holdMenu(list) {
                        Button { onCategory() } label: { Label("Add to category", systemImage: "tag") }
                    }
            } else {
                button(list, icon: inList ? "bookmark.fill" : "bookmark", on: inList, enabled: ready, action: onList)
            }
        }
        if downloads { downloadSlot }
        slot("Streams", enabled: ready) { button("Streams", icon: "text.alignleft", enabled: ready, action: onStreams) }
        slot("More", enabled: true) { button("More", icon: "ellipsis", action: onMore) }
    }

    @ViewBuilder
    private var downloadSlot: some View {
        if starting {
            slot("Starting…", enabled: true) {
                ProgressView().tint(Dx.text).downloadFace()
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("Starting the download")
            }
        } else if let download {
            let label = TitleDownloadRules.word(download.state, progress: download.progress)
            let going = download.state == .downloading || download.state == .waiting
            slot(label, enabled: true) {
                Menu {
                    TitleDownloadChoices(item: download, onPlay: onPlayDownloaded)
                    TitleDownloadRemoval(item: download)
                } label: {
                    if going {
                        ProgressRing(progress: download.progress, colour: Dx.accent, track: Dx.fillStrong, line: 2.5)
                            .frame(width: 24, height: 24)
                            .downloadFace()
                    } else {
                        TitleCircle(icon: download.state == .done ? "checkmark" : download.state == .paused ? "pause.fill" : "exclamationmark", on: download.state == .done)
                    }
                }
                .accessibilityLabel(download.state == .downloading ? "Downloading, \(label)" : "Download: \(label)")
            }
        } else {
            slot("Download", enabled: canDownload) { button("Download", icon: "arrow.down.to.line", enabled: canDownload, action: onDownload) }
        }
    }

    /** A circle and what it's called under it */
    private func slot<Face: View>(_ label: String, enabled: Bool, @ViewBuilder face: () -> Face) -> some View {
        VStack(spacing: VeraSpace.sm) {
            face()
            Text(label).veraFont(.meta).foregroundStyle(enabled ? Dx.secondary : Dx.quiet).lineLimit(1).accessibilityHidden(true)
        }
        .frame(maxWidth: textSize.isAccessibilitySize ? nil : .infinity)
    }

    private func button(_ label: String, icon: String, on: Bool = false, enabled: Bool = true, action: @escaping () -> Void) -> some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            TitleCircle(icon: icon, on: on, enabled: enabled)
        }
        .buttonStyle(VeraPressStyle(scale: 0.93))
        .disabled(!enabled)
        .accessibilityLabel(label)
    }
}

private extension View {
    /** On a round button like TitleCircle's */
    func downloadFace() -> some View {
        frame(width: VeraSize.button, height: VeraSize.button)
            .background(Dx.raised, in: .circle)
            .overlay(Circle().strokeBorder(Dx.border))
            .contentShape(.circle)
    }
}

/** A round button's face; ivory while it's on */
private struct TitleCircle: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var icon: String
    var on = false
    var enabled = true

    var body: some View {
        Image(systemName: icon)
            .font(.system(size: 18, weight: .semibold))
            .foregroundStyle(on ? Dx.ink : enabled ? Dx.text : Dx.quiet)
            .frame(width: VeraSize.button, height: VeraSize.button)
            .background(on ? Dx.ivory : Dx.raised, in: .circle)
            .overlay(Circle().strokeBorder(Dx.border))
            .contentShape(.circle)
            .animation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui)), value: on)
    }
}

/** What it's about, three lines of it until it's tapped, and who made it. Tiles hold their places while they're on their way */
struct TitleStoryBlock: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var story: String?
    var waiting: Bool
    var makerRole: String
    var makers: [TitlePerson]
    /** The makers' line keeps its place with nobody on it */
    var holdsMaker: Bool
    var makerWaiting: Bool
    var onMaker: (String) -> Void

    @State private var open = false
    /** How tall it is in three lines, and in all: "more" is there when that isn't the same */
    @State private var short: CGFloat = 0
    @State private var full: CGFloat = 0

    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.md) {
            if let story, !story.isEmpty {
                let longer = full > short + 1
                Button {
                    withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) { open.toggle() }
                } label: {
                    VStack(alignment: .leading, spacing: VeraSpace.xs) {
                        words(story)
                            .lineLimit(open ? nil : 3)
                            .background {
                                // (both heights, drawn behind it and never seen)
                                ZStack {
                                    words(story).lineLimit(3).fixedSize(horizontal: false, vertical: true)
                                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { short = $0 }
                                    words(story).fixedSize(horizontal: false, vertical: true)
                                        .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { full = $0 }
                                }
                                .hidden()
                            }
                        if longer { Text(open ? "less" : "more").veraFont(.label).foregroundStyle(Dx.muted) }
                    }
                    .contentShape(.rect)
                }
                .buttonStyle(.plain)
                .allowsHitTesting(longer)
                .accessibilityLabel(story)
            } else if waiting {
                VStack(alignment: .leading, spacing: VeraSpace.sm) {
                    tile(nil)
                    tile(nil)
                    tile(220)
                }
            }
            if !makers.isEmpty || holdsMaker {
                ZStack(alignment: .leading) {
                    if let first = makers.first {
                        PersonLink(person: first) { onMaker(first.name) } label: {
                            (Text("\(makerRole) ").foregroundStyle(Dx.muted) + Text(makers.prefix(2).map(\.name).joined(separator: ", ")).foregroundStyle(Dx.secondary))
                                .veraFont(.meta)
                                .multilineTextAlignment(.leading)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .transition(.opacity)
                    } else if makerWaiting {
                        tile(120).transition(.opacity)
                    }
                }
                .frame(minHeight: 16, alignment: .leading)
                .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.reveal)), value: makers.isEmpty)
            }
        }
        .frame(maxWidth: 700, alignment: .leading)
        .padding(.horizontal, VeraSpace.gutter)
    }

    private func words(_ story: String) -> some View {
        Text(story).veraFont(.small).foregroundStyle(Dx.text).multilineTextAlignment(.leading).frame(maxWidth: .infinity, alignment: .leading)
    }

    private func tile(_ width: CGFloat?) -> some View {
        RoundedRectangle(cornerRadius: VeraRadius.micro)
            .fill(Dx.placeholder)
            .frame(maxWidth: width ?? .infinity)
            .frame(height: 12)
            .accessibilityHidden(true)
    }
}

/** The network, studio or companies, as pills. Their place is held while they're on their way */
struct TitleBrandsRow: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var heading: String
    var brands: [TitleBrand]
    var waiting: Bool

    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            Text(heading.ifEmpty("Production"))
                .veraFont(.label)
                .foregroundStyle(Dx.muted)
                .opacity(brands.isEmpty ? 0 : 1)
                .accessibilityHidden(brands.isEmpty)
                .padding(.horizontal, VeraSpace.gutter)
            ScrollView(.horizontal) {
                HStack(spacing: VeraSpace.sm) {
                    if brands.isEmpty {
                        ForEach(0..<3, id: \.self) { _ in
                            RoundedRectangle(cornerRadius: VeraRadius.control).fill(Dx.placeholder).frame(width: 92, height: 40).frame(minHeight: VeraSize.touch)
                        }
                        .opacity(waiting ? 1 : 0)
                        .accessibilityHidden(true)
                    }
                    ForEach(TitleWords.lines(brands)) { pill($0.value) }
                }
                .padding(.horizontal, VeraSpace.gutter)
            }
            .scrollIndicators(.hidden)
            .scrollDisabled(brands.isEmpty)
        }
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.reveal)), value: brands.isEmpty)
    }

    /** Its page is the shared engine's, by the id it has at TMDB */
    @ViewBuilder
    private func pill(_ brand: TitleBrand) -> some View {
        if let id = brand.tmdb, VeraShared.shared.isHere {
            NavigationLink(value: Route.studio(StudioRef(name: brand.name, id: id, network: brand.kind == .network))) { face(brand) }
                .buttonStyle(VeraPressStyle())
        } else {
            face(brand)
        }
    }

    private func face(_ brand: TitleBrand) -> some View {
        TitleBrandFace(name: brand.name, logo: brand.logo)
            .frame(minHeight: VeraSize.touch)
            .contentShape(.rect)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(brand.name)
    }
}

extension TitlePerson {
    /** The page of someone TMDB knows. nil for a name alone (an addon's cast), or without the shared engine */
    @MainActor
    var page: Route? {
        guard VeraShared.shared.isHere, let id = tmdb, id > 0 else { return nil }
        return Route.person(PersonRef(name: name, id: id))
    }
}

/** Opens someone's page; [search] looks for who has none */
struct PersonLink<Face: View>: View {
    var person: TitlePerson
    var search: () -> Void
    @ViewBuilder var label: Face

    var body: some View {
        if let page = person.page {
            NavigationLink(value: page) { label }.buttonStyle(VeraPressStyle())
        } else {
            Button {
                VeraHaptics.tick()
                search()
            } label: {
                label
            }
            .buttonStyle(VeraPressStyle())
        }
    }
}

/** The cast in a row; its heading opens all of them with the facts */
struct TitleCastRow: View {
    var people: [TitlePerson]
    var onAll: () -> Void
    var onPerson: (TitlePerson) -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            Button {
                VeraHaptics.tick()
                onAll()
            } label: {
                HStack {
                    Text("Cast & Crew").veraFont(.header).foregroundStyle(Dx.text)
                    Spacer()
                    Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Dx.muted).accessibilityHidden(true)
                }
                .frame(minHeight: VeraSize.touch)
                .padding(.horizontal, VeraSpace.gutter)
                .contentShape(.rect)
            }
            .buttonStyle(VeraPressStyle(scale: 0.98))
            .accessibilityAddTraits(.isHeader)
            .accessibilityHint("All of the cast, and more about it")
            ScrollView(.horizontal) {
                LazyHStack(alignment: .top, spacing: VeraSpace.md) {
                    ForEach(TitleWords.lines(people)) { line in
                        PersonLink(person: line.value) { onPerson(line.value) } label: { TitlePersonCircle(person: line.value) }
                    }
                }
                .padding(.horizontal, VeraSpace.gutter)
            }
            .scrollIndicators(.hidden)
        }
    }
}
