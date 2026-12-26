import SwiftUI

struct SearchView: View {
    private struct Who: Equatable { var id: String?; var tag: String? }

    @Environment(Stremio.self) private var stremio
    @State private var query = ""
    @State private var searched = ""
    @State private var sheetTab: SearchSheetTab?
    @State private var showDownloads = false
    @State private var openDiscover = false

    private var lane: SearchLane { stremio.searchLane }
    private var recentKey: String? { guard let id = stremio.viewer?.id, !id.isEmpty else { return nil }; return "recentSearches.\(id)" }

    var body: some View {
        ScrollView {
            if searched.isEmpty {
                searchHome
            } else if lane.usingShared || lane.sharedPending {
                SearchTypedView(
                    lane: lane,
                    onOpenTitle: { title in
                        lane.recordRecent(searched, opened: title)
                        stremio.noteSearchOpen(title)
                    },
                    onOpenPerson: { person in
                        if query.trimmingCharacters(in: .whitespacesAndNewlines).caseInsensitiveCompare(person.name) != .orderedSame {
                            query = person.name
                            run()
                        } else {
                            stremio.show("Full credits for \(person.name) arrive with Browse grids")
                        }
                    },
                    onOpenGenre: { genre, type in
                        if stremio.discoverForGenre(type: type, genre: genre.name) {
                            openDiscover = true
                        } else {
                            stremio.show("No \(type == "movie" ? "film" : "series") catalog available for \(genre.name)")
                        }
                    },
                    onOpenSheet: { tab in sheetTab = tab },
                    onRetry: { lane.retry(stremio: stremio) },
                    onOpenDownloads: stremio.veraMayOpenDownloads ? { showDownloads = true } : nil
                )
            } else {
                legacyResults
            }
        }
        .padding(.bottom, VeraSpace.section)
        .screenBackground()
        .navigationTitle("Search")
        .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always), prompt: "Films, shows, people")
        .onSubmit(of: .search, run)
        // a name tapped on a title's page
        .onChange(of: stremio.pendingSearch, initial: true) { _, q in
            guard let q else { return }
            stremio.pendingSearch = nil
            query = q
            run()
        }
        .onChange(of: query) { _, q in
            let trimmed = q.trimmingCharacters(in: .whitespacesAndNewlines)
            if trimmed.isEmpty || (trimmed.count < 2 && trimmed != searched) {
                searched = ""
                lane.clearQuery()
            }
        }
        .onChange(of: Who(id: stremio.viewer?.id, tag: stremio.veraCacheViewer), initial: true) { old, new in
            // (another viewer, or theirs made a kids profile; the one kept here from last time is known before the page says who)
            if old.tag != nil && old.tag != new.tag { query = ""; searched = "" }
            if old.tag != nil && old.tag != new.tag { sheetTab = nil; showDownloads = false; openDiscover = false }
            lane.syncViewer(id: new.id, tag: new.tag, stremio: stremio)
            if old.id == nil, new.id != nil, !searched.isEmpty { stremio.search(searched) }
            if old.id == nil, new.id != nil, !searched.isEmpty, VeraShared.shared.isHere {
                lane.runTypedSearch(searched, stremio: stremio)
            }
        }
        .onChange(of: stremio.ready) { _, ready in
            if ready, !searched.isEmpty { stremio.search(searched) }
            if ready {
                lane.loadConfig(stremio: stremio)
                if !searched.isEmpty, VeraShared.shared.isHere {
                    lane.runTypedSearch(searched, stremio: stremio)
                }
            }
        }
        .onAppear {
            lane.startMonitoring(stremio: stremio)
            lane.refreshPageIfNeeded()
        }
        .task(id: query) {
            // as they type, after a moment's pause
            let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
            guard q.count >= 2 else { return }
            try? await Task.sleep(for: .milliseconds(450))
            if !Task.isCancelled, q != searched {
                searched = q
                lane.runTypedSearch(q, stremio: stremio)
            }
        }
        .sheet(item: $sheetTab) { tab in
            SearchTypedSheet(lane: lane, tab: tab)
        }
        .sheet(isPresented: $showDownloads) {
            VeraSheet(title: "Downloads", detents: [.large]) {
                DownloadsView()
            }
        }
        .sheet(isPresented: $openDiscover) {
            VeraSheet(title: "Browse", detents: [.large]) {
                DiscoverView()
            }
        }
    }

    // MARK: - Search Home (Part 1: Browse card + Recents + hints; Part 2 adds Moods, genres & studios)

    private var searchHome: some View {
        VStack(alignment: .leading, spacing: 0) {
            browse
            if !lane.recents.isEmpty {
                recentSection
            }
            hints.padding(.top, VeraSpace.xxxl)
        }
        .padding(.horizontal, VeraSpace.gutter)
    }

    private var recentSection: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Recent")
                    .veraFont(.header)
                    .foregroundStyle(Dx.ivory)
                    .accessibilityAddTraits(.isHeader)
                Spacer()
                Button("Clear") {
                    VeraHaptics.tick()
                    let cleared = lane.clearRecents()
                    stremio.show("Recent searches cleared") {
                        lane.restoreRecents(cleared.previous, for: cleared.viewerId)
                    }
                }
                .veraFont(.label)
                .foregroundStyle(Dx.secondary)
                .frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch, alignment: .trailing)
            }
            .padding(.top, VeraSpace.lg)

            ForEach(Array(lane.recents.enumerated()), id: \.element.id) { index, entry in
                if index > 0 {
                    Divider().overlay(Dx.hairline).padding(.leading, 48)
                }
                Button {
                    VeraHaptics.tick()
                    query = entry.query
                    run()
                } label: {
                    HStack(spacing: VeraSpace.md) {
                        Image(systemName: "clock.arrow.circlepath")
                            .font(.system(size: VeraSize.icon - 2))
                            .foregroundStyle(Dx.muted)
                            .frame(width: 36)
                            .accessibilityHidden(true)
                        Text(entry.query)
                            .veraFont(.body)
                            .foregroundStyle(Dx.text)
                            .lineLimit(1)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .frame(minHeight: VeraSize.button)
                    .contentShape(.rect)
                }
                .buttonStyle(VeraPressStyle(scale: 0.98))
                .accessibilityLabel("Search \(entry.query)")
            }
        }
    }

    /** Legacy addon rows shown when the shared engine isn't in the app (`isHere == false`) */
    private var legacyResults: some View {
        LazyVStack(alignment: .leading, spacing: VeraSpace.rowBottom) {
            let rows = stremio.search.filter { !$0.items.isEmpty }
            ForEach(rows) { row in
                Shelf(title: row.heading, see: row.discover.map { .browse(link: $0, name: row.heading) }) {
                    ForEach(row.items) { title in
                        NavigationLink(value: Route.title(title.ref)) {
                            PosterCard(title: title).zoomSource(title.id)
                        }
                        .buttonStyle(VeraPressStyle())
                        .simultaneousGesture(TapGesture().onEnded { lane.recordRecent(searched, opened: title) })
                        .titleMenu(title)
                    }
                }
            }
            if rows.isEmpty {
                if stremio.searchLoading || stremio.search.contains(where: { $0.state == .loading }) {
                    Loading(text: "Searching…")
                } else {
                    EmptyState(symbol: "magnifyingglass", title: "Nothing called “\(searched)”.", text: "Check the spelling, or try fewer words.")
                }
            }
        }
    }

    /** The way to every catalog the addons have (it had a tab of its own before) */
    private var browse: some View {
        NavigationLink(value: Route.discover) {
            HStack(spacing: VeraSpace.md) {
                Image(systemName: "square.grid.2x2").font(.system(size: VeraSize.icon)).foregroundStyle(Dx.secondary).frame(width: 36)
                VStack(alignment: .leading, spacing: VeraSpace.hair) {
                    Text("Browse").veraFont(.card).foregroundStyle(Dx.text)
                    Text("Every catalog your addons have, by genre").veraFont(.meta).foregroundStyle(Dx.muted)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").font(.system(size: 13, weight: .semibold)).foregroundStyle(Dx.muted).accessibilityHidden(true)
            }
            .padding(VeraSpace.md)
            .background(Dx.surface)
            .veraCard()
        }
        .buttonStyle(VeraPressStyle())
        .padding(.top, VeraSpace.sm)
    }

    /** Nothing typed yet: what Search finds, as Stremio's desktop app says it */
    private var hints: some View {
        VStack(spacing: VeraSpace.section) {
            Text("You can search anything…").foregroundStyle(Dx.muted)
            HStack(alignment: .top, spacing: VeraSpace.md) {
                ForEach([("film.stack", "Movies, series & anime"), ("person.fill", "Actors, directors & writers"), ("tv", "Channels & TV from your addons")], id: \.0) { icon, label in
                    VStack(spacing: VeraSpace.md) {
                        Image(systemName: icon).font(.system(size: 28)).frame(height: 36)
                        Text(label).veraFont(.meta).multilineTextAlignment(.center)
                    }
                    .foregroundStyle(Dx.muted)
                    .frame(maxWidth: .infinity)
                }
            }
        }
        .frame(maxWidth: .infinity)
    }

    private func run() {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !q.isEmpty else { return }
        searched = q
        lane.recordRecent(q)
        lane.runTypedSearch(q, stremio: stremio)
    }
}

extension SearchSheetTab: Identifiable {
    var id: String { rawValue }
}
