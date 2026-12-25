import SwiftUI

/** Profile: who is watching, the account, addons, settings, Customise Home */
struct ProfileView: View {
    @Environment(Stremio.self) private var stremio
    @State private var veraWho = false

    var body: some View {
        VeraList {
            Section {
                HStack(spacing: VeraSpace.lg) {
                    if let viewer = stremio.viewer { ViewerFace(viewer: viewer, size: 56) }
                    VStack(alignment: .leading, spacing: VeraSpace.hair) {
                        if let name = stremio.viewer?.name, !name.isEmpty { Text(name).veraFont(.sheet).foregroundStyle(Dx.ivory) }
                        Text(stremio.account?.email ?? "Not signed in").foregroundStyle(Dx.secondary).lineLimit(1).truncationMode(.middle)
                        Text(stremio.account?.signedIn == true ? "Stremio account" : "Using Vera without an account").veraFont(.meta).foregroundStyle(Dx.muted)
                    }
                }
                .padding(.vertical, VeraSpace.sm)
                .accessibilityElement(children: .combine)
            }
            Section {
                Button { veraWho = true } label: { Label("Who's Watching?", systemImage: "person.2.fill") }
            }
            Section {
                if stremio.viewer?.kids == false {
                    NavigationLink(value: Route.addons) { Label("Addons", systemImage: "puzzlepiece.extension.fill") }
                }
                if stremio.veraMayOpenDownloads {
                    NavigationLink(value: Route.downloads) { Label("Downloads", systemImage: "arrow.down.circle.fill") }
                }
                NavigationLink(value: Route.stats) { Label("Your Stats", systemImage: "chart.bar.fill") }
                if stremio.viewer?.kids == false {
                    NavigationLink(value: Route.customiseHome) { Label("Customise Home", systemImage: "square.stack.3d.up.fill") }
                    NavigationLink(value: Route.settings) { Label("Vera Settings", systemImage: "slider.horizontal.3") }
                    NavigationLink(value: Route.syncServer) { Label("Sync server", systemImage: "icloud") }
                    NavigationLink(value: Route.syncVault) { Label("Encrypted API-key sync", systemImage: "key") }
                    NavigationLink(value: Route.deleteData) { Label("Delete my data", systemImage: "trash") }
                }
                NavigationLink(value: Route.playback) { Label("Playback", systemImage: "play.rectangle.fill") }
            }
            Section {
                NavigationLink(value: Route.report) { Label("Report a Problem", systemImage: "exclamationmark.bubble.fill") }
            }
            Section {
                if stremio.account?.signedIn == true {
                    if stremio.viewer?.kids == false {
                        Button("Sign Out", role: .destructive) {
                            stremio.signOut()
                        }
                    }
                } else if stremio.viewer?.kids == false {
                    Button("Sign In") {
                        stremio.guest = false
                    }
                }
            } footer: {
                SectionNote("Vera \(Page.version) · Not affiliated with Stremio.")
            }
        }
        .navigationTitle("Profile")
        .fullScreenCover(isPresented: $veraWho) { WhoIsWatchingView { veraWho = false }.environment(stremio) }
    }
}
