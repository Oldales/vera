import SwiftUI

/** Films and episodes saved to watch offline */
struct DownloadsView: View {
    @Environment(Stremio.self) private var stremio
    private var downloads: Downloads { Downloads.shared }

    var body: some View {
        VeraList {
            if downloads.items.isEmpty {
                EmptyState(symbol: "arrow.down.circle", title: "No Downloads", text: "Download a film or episode from its stream list (hold a stream) to watch it offline.")
                    .listRowBackground(Color.clear)
            }
            ForEach(downloads.items) { item in
                Button { if item.state == .done { stremio.play(download: item) } } label: { row(item) }
                    .buttonStyle(.plain)
                    .swipeActions {
                        Button(role: .destructive) { downloads.remove(item) } label: { Label("Delete", systemImage: "trash") }
                            // (the app's light tint made it a blank circle)
                            .tint(Dx.danger)
                    }
                    .holdMenu(item.title, meta: item.subtitle) {
                        if item.state == .done { Button { stremio.play(download: item) } label: { Label("Play", systemImage: "play.fill") } }
                        Button(role: .destructive) { downloads.remove(item) } label: { Label(item.state == .downloading ? "Cancel" : "Delete", systemImage: "trash") }
                    }
            }
        }
        .navigationTitle("Downloads")
    }

    private func row(_ item: Downloads.Item) -> some View {
        HStack(spacing: VeraSpace.md) {
            Art(url: item.art, maxPixelSize: 384)
                .frame(width: 112, height: 63)
                .clipShape(.rect(cornerRadius: VeraRadius.poster))
                .overlay {
                    if item.state == .done { Image(systemName: "play.circle.fill").font(.system(size: 28)).symbolRenderingMode(.palette).foregroundStyle(Dx.ink, Dx.ivory) }
                }
            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                Text(item.title).veraFont(.card).lineLimit(1)
                if !item.subtitle.isEmpty { Text(item.subtitle).veraFont(.meta).foregroundStyle(Dx.muted).lineLimit(1) }
                switch item.state {
                case .downloading:
                    ProgressLine(value: item.progress)
                    Text(item.expected > 0 ? "\(size(item.written)) of \(size(item.expected))" : "Starting…").veraFont(.meta).foregroundStyle(Dx.muted)
                case .done:
                    Text(size(max(item.written, item.expected))).veraFont(.meta).foregroundStyle(Dx.muted)
                case .failed:
                    Text("Couldn't download: swipe to delete, then try again").veraFont(.meta).foregroundStyle(Dx.danger)
                }
            }
        }
        .padding(.vertical, VeraSpace.xs)
        .contentShape(.rect)
    }

    private func size(_ bytes: Int64) -> String {
        ByteCountFormatter.string(fromByteCount: bytes, countStyle: .file)
    }
}
