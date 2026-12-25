import SwiftUI

/**
 * Home: a tall billboard to swipe through (logo, what it is, Play and +), then
 * Continue Watching, dx.bi's own rows and the addons' catalogs in the viewer's order.
 */
struct HomeView: View {
    @Environment(Stremio.self) private var stremio
    @State private var party = false
    @State private var kind: String?
    @State private var pastBillboard = false
    /** The title tapped on the billboard (a swipe there has to stay a swipe, so it's no link) */
    @State private var opened: TitleRef?

    var body: some View {
        GeometryReader { g in
            let width = g.size.width
            let wide = width > g.size.height
            let tall = stremio.billboard.isEmpty ? 90 : wide ? g.size.height * 0.92 : min(g.size.height * 0.74, width * 1.55)
            ScrollView {
                LazyVStack(alignment: .leading, spacing: VeraSpace.rowBottom) {
                    if !stremio.billboard.isEmpty {
                        Billboard(titles: stremio.billboard, opened: $opened, height: tall)
                    } else {
                        name(under: g.safeAreaInsets.top)
                    }
                    if types.count > 1 { kinds }
                    if !stremio.continueWatching.isEmpty && kind == nil {
                        Shelf(title: "Continue Watching", gap: VeraSpace.md) {
                            ForEach(stremio.continueWatching) { item in
                                ContinueTile(item: item, width: min(max(width * 0.68, 260), 360))
                            }
                        }
                    }
                    ForEach(Array(stremio.myList.enumerated()), id: \.offset) { _, row in
                        if kind == nil, !row.items.isEmpty { titleRow(row.name, row.items, see: .library) }
                    }
                    if kind == nil, let forYou = stremio.forYou { titleRow(forYou.name, forYou.items) }
                    if kind == nil, !stremio.airing.isEmpty {
                        Shelf(title: "New Episodes This Week", gap: VeraSpace.md) {
                            ForEach(stremio.airing) { item in
                                NavigationLink(value: Route.title(TitleRef(type: "series", id: item.id, name: item.name))) {
                                    AiringCard(item: item, width: min(max(width * 0.7, 260), 380))
                                }
                                .buttonStyle(VeraPressStyle())
                            }
                        }
                    }
                    let rows = stremio.rows.filter { kind == nil || $0.type == kind }
                    ForEach(Array(rows.enumerated()), id: \.element.id) { i, row in
                        if row.state == .ready && !row.items.isEmpty {
                            // Top 10: the first row is numbered
                            titleRow(row.heading, row.items, rank: i == 0, see: row.discover.map { .browse(link: $0, name: row.heading) })
                        } else if row.state == .loading {
                            ShelfPlaceholder(title: row.heading)
                        }
                    }
                    if stremio.rows.isEmpty && stremio.ready {
                        EmptyState(symbol: "puzzlepiece.extension", title: "Nothing to show yet", text: "Install addons to fill Home: open Profile, then Addons.")
                    }
                }
                .padding(.bottom, VeraSpace.xxxl)
                // (level with the bar's buttons, and it leaves with the billboard)
                .overlay(alignment: .topLeading) {
                    if !stremio.billboard.isEmpty { name(under: g.safeAreaInsets.top) }
                }
            }
            .scrollIndicators(.hidden)
            // the billboard shows through the top bar; once it's scrolled away, rows
            // fade out under the title instead of running into it
            .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y > max(tall - 140, VeraSize.touch) } action: { _, past in
                pastBillboard = past
            }
            .dxScrollEdgeEffectHidden(!pastBillboard)
            .ignoresSafeArea(edges: .top)
        }
        .screenBackground()
        .navigationTitle("Home")
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackgroundVisibility(.hidden, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text("Home").veraFont(.header).foregroundStyle(Dx.ivory).opacity(pastBillboard ? 1 : 0).accessibilityAddTraits(.isHeader).accessibilityHidden(!pastBillboard)
            }
            ToolbarItem(placement: .topBarTrailing) {
                Button { party = true } label: { Image(systemName: "person.2.fill") }.accessibilityLabel("Watch party")
            }
        }
        .navigationDestination(item: $opened) { TitleView(ref: $0) }
        .sheet(isPresented: $party) { PartyView() }
        .refreshable { stremio.refreshExtras() }
        .onChange(of: stremio.veraCacheViewer) { oldId, newId in if oldId != nil && oldId != newId { kind = nil; opened = nil; party = false } }
    }

    /** The page's name, until the bar says it */
    private func name(under top: CGFloat) -> some View {
        Text("Home").veraFont(.screen).foregroundStyle(Dx.ivory).accessibilityAddTraits(.isHeader)
            .frame(minHeight: VeraSize.touch)
            .opacity(pastBillboard ? 0 : 1)
            .accessibilityHidden(pastBillboard)
            .padding(.leading, VeraSpace.gutter)
            .padding(.top, max(top - VeraSize.bar, 0))
    }

    private var types: [String] { ["movie", "series", "anime"].filter { t in stremio.rows.contains { $0.type == t } } }

    /** Movies · Series chips */
    private var kinds: some View {
        ChipRow {
            ForEach(types.prefix(4), id: \.self) { t in
                let on = kind == t
                Chip(text: t == "movie" ? "Movies" : t == "series" ? "TV Shows" : typeName(t), on: on, tail: on ? .clear : .none) {
                    withAnimation(VeraMotion.standard(VeraMotion.ui)) { kind = on ? nil : t }
                }
            }
        }
    }

    private func titleRow(_ name: String, _ items: [Title], rank: Bool = false, see: Route? = nil) -> some View {
        Shelf(title: name, see: see) {
            ForEach(Array(items.prefix(rank ? 10 : 30).enumerated()), id: \.element.id) { i, title in
                NavigationLink(value: Route.title(title.ref)) {
                    PosterCard(title: title, rank: rank ? i + 1 : nil)
                        .zoomSource(title.id)
                }
                .buttonStyle(VeraPressStyle())
                .titleMenu(title)
            }
        }
    }
}

/** Continue Watching: plays where they left off; ⋯ for the rest */
private struct ContinueTile: View {
    @Environment(Stremio.self) private var stremio
    var item: Continue
    var width: CGFloat

    var body: some View {
        NavigationLink(value: Route.title(TitleRef(type: item.title.type, id: item.title.id, name: item.title.name, play: true))) {
            ContinueCard(item: item, width: width)
                .zoomSource(item.title.id)
        }
        .buttonStyle(VeraPressStyle())
        .holdMenu(item.title.name, meta: [typeName(item.title.type), episodeLabel(item.videoId)].compactMap { $0 }.joined(separator: " · ")) {
            NavigationLink(value: Route.title(item.title.ref)) { Label("Details", systemImage: "info.circle") }
            Button(role: .destructive) { stremio.removeFromContinue(item.title.id) } label: { Label("Remove from Continue Watching", systemImage: "eye.slash") }
        }
    }
}

/**
 * The tall billboard at the top of Home: one title at a time, fading into the next (by itself every
 * few seconds, or with a swipe; either way the wait starts again). Tapping it opens the title; Play plays.
 */
private struct Billboard: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var titles: [Title]
    @Binding var opened: TitleRef?
    var height: CGFloat
    @State private var index = 0
    @State private var drag: CGFloat = 0

    private var current: Title { titles[min(index, titles.count - 1)] }

    var body: some View {
        ZStack(alignment: .bottom) {
            ZStack {
                ForEach(Array(titles.enumerated()), id: \.element.id) { i, title in
                    if i == index {
                        picture(title).transition(reduceMotion ? .opacity : .opacity.combined(with: .scale(scale: 1.04)))
                    }
                }
            }
            info(current)
                .id(current.id)
                .transition(.opacity)
            dots.padding(.bottom, 4)
        }
        .frame(height: height)
        .clipped()
        .offset(x: reduceMotion ? 0 : drag * 0.15)
        .contentShape(.rect)
        // a tap opens the title; a swipe only changes the slide (and Home still scrolls up and down)
        .onTapGesture { opened = current.ref }
        .simultaneousGesture(
            DragGesture(minimumDistance: 20)
                .onChanged { v in
                    if !reduceMotion && abs(v.translation.width) > abs(v.translation.height) {
                        drag = v.translation.width
                    }
                }
                .onEnded { v in
                    let swipe = v.translation.width
                    if reduceMotion { drag = 0 } else { withAnimation(VeraMotion.out(VeraMotion.ui)) { drag = 0 } }
                    guard abs(swipe) > 50, abs(swipe) > abs(v.translation.height) else { return }
                    go(swipe < 0 ? index + 1 : index - 1)
                }
        )
        // turns by itself; any change (a swipe too) starts the wait again
        .task(id: "\(index)-\(titles.count)") {
            try? await Task.sleep(for: .seconds(8))
            if !Task.isCancelled && titles.count > 1 { go(index + 1) }
        }
    }

    private func go(_ i: Int) {
        guard !titles.isEmpty else { return }
        let next = (i + titles.count) % titles.count
        if reduceMotion {
            index = next
        } else {
            withAnimation(VeraMotion.standard(VeraMotion.slow)) { index = next }
        }
    }

    private func picture(_ title: Title) -> some View {
        Color.clear
            .frame(maxWidth: .infinity)
            .frame(height: height)
            .overlay { Art(url: title.backdrop) }
            .clipped()
            .overlay(LinearGradient(stops: [.init(color: Dx.ground.opacity(0.35), location: 0), .init(color: Dx.ground.opacity(0), location: 0.25), .init(color: Dx.ground.opacity(0), location: 0.45), .init(color: Dx.ground, location: 0.92)], startPoint: .top, endPoint: .bottom))
    }

    private func info(_ title: Title) -> some View {
        VStack(spacing: VeraSpace.md) {
            Group {
                TitleLogo(title: title, maxHeight: 110)
                    .frame(maxWidth: 320)
                Text(([typeName(title.type), title.year].compactMap { $0 } + title.genres.prefix(2)).joined(separator: " · "))
                    .veraFont(.meta)
                    .foregroundStyle(Dx.secondary)
                if let d = title.description {
                    Text(d).veraFont(.small).foregroundStyle(Dx.secondary).lineLimit(2).multilineTextAlignment(.center).frame(maxWidth: 360)
                }
            }
            // (the words open the title too)
            .allowsHitTesting(false)
            HStack(spacing: VeraSpace.md) {
                NavigationLink(value: Route.title(TitleRef(type: title.type, id: title.id, name: title.name, play: true))) {
                    Label("Play", systemImage: "play.fill").frame(minWidth: 110)
                }
                .buttonStyle(VeraButtonStyle(kind: .primary))
                CircleButton(icon: title.inLibrary ? "checkmark" : "plus", label: title.inLibrary ? "In your Library" : "Add to Library") {
                    stremio.setInLibrary(title, !title.inLibrary)
                    stremio.show(title.inLibrary ? "Removed from your Library" : "Added to your Library")
                }
            }
            .padding(.top, VeraSpace.xs)
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.bottom, VeraSpace.xxxl)
    }

    private var dots: some View {
        HStack(spacing: VeraSpace.xs + VeraSpace.hair) {
            ForEach(titles.indices, id: \.self) { i in
                Capsule().fill(i == index ? Dx.ivory : Dx.borderStrong).frame(width: i == index ? 16 : 6, height: 6)
            }
        }
        .animation(VeraMotion.standard(VeraMotion.ui), value: index)
        .accessibilityHidden(true)
    }
}
