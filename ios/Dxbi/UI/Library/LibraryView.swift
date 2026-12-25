import SwiftUI

/** What's saved to their Stremio library (synced with their other devices) */
struct LibraryView: View {
    @Environment(Stremio.self) private var stremio
    @State private var type: String?

    var body: some View {
        ScrollView {
            VStack(spacing: VeraSpace.lg) {
                Picker("Type", selection: $type) {
                    Text("All").tag(String?.none)
                    Text("Movies").tag(String?.some("movie"))
                    Text("TV Shows").tag(String?.some("series"))
                }
                .pickerStyle(.segmented)
                .padding(.horizontal, VeraSpace.gutter)
                if stremio.library.isEmpty {
                    EmptyState(symbol: "rectangle.stack", title: "Your Library Is Empty", text: "Tap + on a title to keep it here.")
                } else {
                    PosterGrid(items: stremio.library) { stremio.libraryMore() }
                }
            }
            .padding(.bottom, VeraSpace.section)
        }
        .screenBackground()
        .navigationTitle("Library")
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if stremio.veraMayOpenDownloads {
                    NavigationLink(value: Route.downloads) { Image(systemName: "arrow.down.circle") }
                        .accessibilityLabel("Downloads")
                }
            }
        }
        .onAppear { stremio.loadLibrary(type) }
        .onChange(of: type) { _, t in stremio.loadLibrary(t) }
        .onChange(of: stremio.veraCacheViewer) { oldId, newId in if oldId != nil && oldId != newId { type = nil; stremio.loadLibrary() } }
    }
}
