import SwiftUI

struct SearchView: View {
    private struct Who: Equatable { var id: String?; var tag: String? }

    @Environment(Stremio.self) private var stremio
    @State private var query = ""
    @State private var searched = ""
    @State private var recentText = ""
    private var recentKey: String? { guard let id = stremio.viewer?.id, !id.isEmpty else { return nil }; return "recentSearches.\(id)" }

    private var recent: [String] { recentText.split(separator: "\n").map(String.init) }

    var body: some View {
        ScrollView {
            if searched.isEmpty {
                VStack(alignment: .leading, spacing: 0) {
                    browse
                    if !recent.isEmpty {
                        HStack {
                            Text("Recent Searches").veraFont(.header).accessibilityAddTraits(.isHeader)
                            Spacer()
                            Button("Clear") { recentText = ""; if let k = recentKey { UserDefaults.standard.removeObject(forKey: k) } }
                                .veraFont(.label).foregroundStyle(Dx.secondary).frame(minWidth: VeraSize.touch, minHeight: VeraSize.touch, alignment: .trailing)
                        }
                        .padding(.top, VeraSpace.lg)
                        ForEach(recent, id: \.self) { r in
                            Button { query = r; run() } label: {
                                Label { Text(r) } icon: { Image(systemName: "clock.arrow.circlepath").foregroundStyle(Dx.muted) }
                                    .frame(maxWidth: .infinity, minHeight: VeraSize.touch, alignment: .leading)
                                    .contentShape(.rect)
                            }
                            .buttonStyle(VeraPressStyle(scale: 0.98))
                        }
                    }
                    hints.padding(.top, VeraSpace.xxxl)
                }
                .padding(.horizontal, VeraSpace.gutter)
            } else {
                LazyVStack(alignment: .leading, spacing: VeraSpace.rowBottom) {
                    let rows = stremio.search.filter { !$0.items.isEmpty }
                    ForEach(rows) { row in
                        Shelf(title: row.heading, see: row.discover.map { .browse(link: $0, name: row.heading) }) {
                            ForEach(row.items) { title in
                                NavigationLink(value: Route.title(title.ref)) {
                                    PosterCard(title: title).zoomSource(title.id)
                                }
                                .buttonStyle(VeraPressStyle())
                                .titleMenu(title)
                            }
                        }
                    }
                    if rows.isEmpty {
                        if stremio.searchLoading || stremio.search.contains(where: { $0.state == .loading }) {
                            Loading()
                        } else {
                            EmptyState(symbol: "magnifyingglass", title: "Nothing called “\(searched)”.", text: "Check the spelling, or try fewer words.")
                        }
                    }
                }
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
        .onChange(of: query) { _, q in if q.isEmpty { searched = "" } }
        .onChange(of: Who(id: stremio.viewer?.id, tag: stremio.veraCacheViewer), initial: true) { old, new in
            recentText = recentKey.flatMap { UserDefaults.standard.string(forKey: $0) } ?? ""
            // (another viewer, or theirs made a kids profile; the one kept here from last time is known before the page says who)
            if old.tag != nil && old.tag != new.tag { query = ""; searched = "" }
            if old.id == nil, new.id != nil, !searched.isEmpty { stremio.search(searched) }
        }
        .onChange(of: stremio.ready) { _, ready in
            if ready, !searched.isEmpty { stremio.search(searched) }
        }
        .task(id: query) {
            // as they type, after a moment's pause
            let q = query.trimmingCharacters(in: .whitespaces)
            guard q.count >= 3 else { return }
            try? await Task.sleep(for: .milliseconds(600))
            if !Task.isCancelled, q != searched { searched = q; stremio.search(q) }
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
        let q = query.trimmingCharacters(in: .whitespaces)
        guard !q.isEmpty else { return }
        searched = q
        stremio.search(q)
        recentText = ([q] + recent.filter { $0 != q }).prefix(8).joined(separator: "\n")
        if let k = recentKey { UserDefaults.standard.set(recentText, forKey: k) }
    }
}
