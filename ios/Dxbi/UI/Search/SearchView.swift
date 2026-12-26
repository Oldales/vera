import SwiftUI

struct SearchView: View {
    private struct Who: Equatable { var id: String?; var tag: String? }

    @Environment(Stremio.self) private var stremio
    @State private var query = ""
    @State private var searched = ""
    @State private var sheetTab: SearchSheetTab?
    @State private var moodEditorOpen = false
    @State private var editingMood: JSON?
    @State private var pinningMood: SearchMood?

    private var lane: SearchLane { stremio.searchLane }
    private var recentKey: String? { guard let id = stremio.viewer?.id, !id.isEmpty else { return nil }; return "recentSearches.\(id)" }

    var body: some View {
        ScrollView {
            Group {
                if searched.isEmpty {
                    SearchHomeView(
                        lane: lane,
                        onSelectRecent: { text in
                            query = text
                            run()
                        },
                        onCreateMood: {
                            editingMood = nil
                            moodEditorOpen = true
                        },
                        onEditMood: { raw in
                            editingMood = raw
                            moodEditorOpen = true
                        },
                        onPinMood: { mood in
                            pinningMood = mood
                        }
                    )
                } else if lane.usingShared || lane.sharedPending {
                    SearchTypedView(
                        lane: lane,
                        onOpenTitle: { title in
                            lane.recordRecent(searched, opened: title)
                            stremio.noteSearchOpen(title)
                        },
                        onOpenPerson: { person in
                            query = person.name
                            run()
                        },
                        onOpenSheet: { tab in sheetTab = tab },
                        onRetry: { lane.retry(stremio: stremio) }
                    )
                } else {
                    legacyResults
                        .onChange(of: stremio.ready) { _, ready in
                            if ready, !searched.isEmpty { stremio.search(searched) }
                        }
                }
            }
            .padding(.bottom, VeraSpace.section)
        }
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
            if old.tag != nil && old.tag != new.tag {
                sheetTab = nil
                moodEditorOpen = false
                editingMood = nil
                pinningMood = nil
            }
            lane.syncViewer(id: new.id, tag: new.tag, stremio: stremio)
            if stremio.ready, new.id != nil { lane.loadHome(stremio: stremio) }
            if VeraShared.shared.isHere {
                if old.id == nil, new.id != nil, !searched.isEmpty { lane.runTypedSearch(searched, stremio: stremio) }
            } else {
                if old.id == nil, new.id != nil, !searched.isEmpty { stremio.search(searched) }
            }
        }
        .onChange(of: stremio.ready) { _, ready in
            guard ready else { return }
            lane.loadHome(stremio: stremio)
            if !searched.isEmpty, VeraShared.shared.isHere {
                lane.runTypedSearch(searched, stremio: stremio)
            }
        }
        .onAppear {
            lane.startMonitoring(stremio: stremio)
            lane.refreshPageIfNeeded()
            if stremio.ready && !lane.hasRichHome {
                lane.loadHome(stremio: stremio)
            }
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
        .sheet(isPresented: $moodEditorOpen, onDismiss: { editingMood = nil }) {
            SearchCreateMoodSheet(lane: lane, editing: editingMood) { createdId, savedName in
                if let savedName {
                    stremio.show(createdId != nil ? "\(savedName) created" : "\(savedName) updated")
                }
            }
        }
        .sheet(item: $pinningMood) { mood in
            SearchPinMoodSheet(lane: lane, mood: mood) { message in
                stremio.show(message)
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
