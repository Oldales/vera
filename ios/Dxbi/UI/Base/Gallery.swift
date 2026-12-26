#if DEBUG && targetEnvironment(simulator)
import SwiftUI

/**
 * Every shared part of the base by itself, for its pictures and for a lane looking for one (ios/Tests: testGallery). Only in
 * a debug build for the simulator:
 *
 *     -VeraFixture <home.json> -VeraGallery type|controls|cards|overlays|lumi
 */
struct Gallery: View {
    enum Page: String, CaseIterable { case type, controls, cards, overlays, lumi }

    static var page: Page? { UserDefaults.standard.string(forKey: "VeraGallery").flatMap(Page.init) }

    @Environment(Stremio.self) private var stremio
    var page: Page
    @State private var on = true
    @State private var segment = 0
    @State private var words = ""
    @State private var sheet = false

    var body: some View {
        Stack {
            Group {
                switch page {
                case .type: ScrollView { type }
                case .controls: ScrollView { controls }
                case .cards: ScrollView { cards }
                case .overlays: overlays
                case .lumi: LumiStageGallery()
                }
            }
            .screenBackground()
            .navigationTitle("Gallery")
            .navigationBarTitleDisplayMode(.inline)
        }
        .sheet(isPresented: $sheet) { sheetPage }
    }

    // MARK: - Words and colours

    private var type: some View {
        VStack(alignment: .leading, spacing: VeraSpace.md) {
            Wordmark(size: 40)
            ForEach(VeraType.allCases, id: \.self) { style in
                Text("\(String(describing: style).capitalized) 2h 05m").veraFont(style)
            }
            Text("A paragraph in the body style, long enough to turn over, so the height between its lines can be seen.").foregroundStyle(Dx.secondary)
            let swatches: [(String, Color)] = [
                ("ground", Dx.ground), ("surface", Dx.surface), ("raised", Dx.raised), ("ivory", Dx.ivory), ("text", Dx.text), ("secondary", Dx.secondary),
                ("muted", Dx.muted), ("quiet", Dx.quiet), ("accent", Dx.accent), ("ok", Dx.ok), ("danger", Dx.danger), ("imdb", Dx.imdb),
            ]
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: VeraSpace.sm), count: 4), spacing: VeraSpace.sm) {
                ForEach(swatches, id: \.0) { name, colour in
                    VStack(spacing: VeraSpace.xs) {
                        RoundedRectangle(cornerRadius: VeraRadius.small).fill(colour).frame(height: 36).overlay(RoundedRectangle(cornerRadius: VeraRadius.small).strokeBorder(Dx.border))
                        Text(name).veraFont(.meta).foregroundStyle(Dx.muted)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(VeraSpace.gutter)
    }

    // MARK: - Buttons, chips, badges

    private var controls: some View {
        VStack(alignment: .leading, spacing: VeraSpace.lg) {
            VeraButton(label: "Play", icon: "play.fill", kind: .primary, wide: true) {}
            HStack(spacing: VeraSpace.md) {
                VeraButton(label: "Downloads", icon: "arrow.down.circle") {}
                VeraButton(label: "Delete", kind: .destructive) {}
            }
            HStack(spacing: VeraSpace.md) {
                VeraButton(label: "Not yet", kind: .primary) {}.disabled(true)
                CircleButton(icon: "plus", label: "Add") {}
                CircleButton(icon: "ellipsis", label: "More") {}
            }
            HStack(spacing: VeraSpace.sm) {
                Chip(text: "All", on: on) { on.toggle() }
                Chip(text: "Films", on: !on, tail: on ? .none : .clear) { on.toggle() }
                ChipFace(text: "Any Quality", tail: .menu)
            }
            HStack(spacing: VeraSpace.xs) {
                Badge(text: "4K", tone: .filled)
                Badge(text: "HDR")
                Badge(text: "TORRENT", tone: .quiet)
                Badge(text: "INSTANT", tone: .ok)
                Badge(text: "NOT CACHED", tone: .warn)
                Badge(text: "CAM", tone: .danger)
            }
            Picker("Type", selection: $segment) {
                Text("All").tag(0)
                Text("Films").tag(1)
                Text("Series").tag(2)
            }
            .pickerStyle(.segmented)
            TextField("Dune, sci-fi, 90s thriller", text: $words, prompt: Text.veraPrompt("Dune, sci-fi, 90s thriller")).veraField()
            Toggle("Show poster labels", isOn: $on).tint(Dx.accent)
            ProgressLine(value: 0.4)
            HStack(spacing: VeraSpace.md) {
                ForEach(["#3f7a68", "#F4F1EA", "#4B8FE6"], id: \.self) { colour in
                    ViewerFace(viewer: Viewer(["id": colour, "name": "Sam", "colour": colour]), size: 48)
                }
            }
            Loading(text: "Finding streams…")
        }
        .padding(VeraSpace.gutter)
    }

    // MARK: - Cards and rows

    private var titles: [Title] { stremio.rows.first { !$0.items.isEmpty }?.items ?? [] }

    /** A poster without art whose longest word has to shrink to stay on one line */
    private var longWordPoster: Title { Title(id: "gallery:no-art", type: "movie", name: "Winter Constellations") }

    private var galleryPosters: [Title] {
        var list = titles
        list.insert(longWordPoster, at: min(2, list.count))
        return list
    }

    private var cards: some View {
        LazyVStack(alignment: .leading, spacing: VeraSpace.rowBottom) {
            Shelf(title: "Posters", see: .library) {
                ForEach(Array(galleryPosters.enumerated()), id: \.element.id) { i, title in
                    PosterCard(title: seen(title, i == 1), rank: i == 1 ? 3 : nil, progress: i == 0 ? 0.4 : nil).titleMenu(title)
                }
            } more: {
                Button { } label: { Label("Move up", systemImage: "arrow.up") }
                Button { } label: { Label("Hide row", systemImage: "eye.slash") }
            }
            ShelfPlaceholder(title: "On its way")
            Shelf(title: "Wide cards", gap: VeraSpace.md) {
                ForEach(stremio.continueWatching) { ContinueCard(item: $0, width: 260) }
                ForEach(stremio.airing) { AiringCard(item: $0, width: 260) }
            }
            Shelf(title: "Episodes", gap: VeraSpace.md) {
                ForEach([1, 2, 3], id: \.self) { n in
                    EpisodeCard(video: episode(n), width: 260, fallbackArt: titles.first?.backdrop, playing: n == 1)
                }
            }
            RowHeader(title: "A grid", see: .library)
            PosterGrid(items: galleryPosters)
        }
        .padding(.vertical, VeraSpace.sm)
    }

    private func seen(_ title: Title, _ watched: Bool) -> Title {
        var title = title
        title.watched = watched
        return title
    }

    private func episode(_ n: Int) -> Video {
        Video([
            "id": "gallery:1:\(n)", "title": ["The night shift", "Low tide", ""][n - 1], "season": 1, "episode": n, "released": "2025-03-0\(n)T00:00:00Z",
            "overview": "What happens in it, in a few plain words that run on for long enough to need a second line.",
            "watched": n == 2, "progress": n == 1 ? 40 : 0,
        ])
    }

    // MARK: - What comes over a screen

    private var overlays: some View {
        VeraList {
            VeraSection("Opens") {
                Button("Open the sheet") { sheet = true }
                Button("Show a message") { stremio.show("Added to your Library") }
                Button("Show a message with Undo") { stremio.show("Removed from your Library") { stremio.show("Back in your Library") } }
            }
            Section {
                EmptyState(symbol: "rectangle.stack", title: "Make it yours.", text: "Films and series you save are kept here.") {
                    VeraButton(label: "Find titles", kind: .primary) {}
                    VeraButton(label: "Downloads") {}
                }
            }
        }
    }

    private var sheetPage: some View {
        VeraSheet(title: "The Long Orbit", meta: "Film · 2025") {
            VeraList {
                VeraSection("On a sheet") {
                    Label("Mark as watched", systemImage: "eye")
                    Label("Your rating", systemImage: "star")
                    Button("Say something here") { stremio.show("Removed from Continue Watching") {} }
                }
            }
        }
    }
}
#endif
