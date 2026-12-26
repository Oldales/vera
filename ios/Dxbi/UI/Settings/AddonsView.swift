import SwiftUI

struct AddonsView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @State private var list = "installed"
    @State private var link = ""
    @State private var busy: String?

    private var needsGate: Bool {
        stremio.viewer == nil || (stremio.viewer?.kids == true && !stremio.profilesLane.kidsUnlocked)
    }

    var body: some View {
        Group {
            if needsGate {
                KidsPinGateView(
                    reason: "Addons need the parental PIN.",
                    onUnlocked: { stremio.loadAddons() },
                    onCancel: { dismiss() }
                )
            } else {
                addonsList
            }
        }
        .navigationTitle("Addons")
        .onAppear { if !needsGate { stremio.loadAddons() } }
        .onChange(of: list) { _, l in if !needsGate, l != "installed" { stremio.loadRemoteAddons(l) } }
    }

    private var addonsList: some View {
        VeraList {
            Section {
                Picker("List", selection: $list) {
                    Text("Installed").tag("installed")
                    Text("Official").tag("official")
                    Text("Community").tag("community")
                }
                .pickerStyle(.segmented)
                .listRowBackground(Color.clear)
            }
            if list == "installed" {
                VeraSection("Add from a link") {
                    HStack {
                        TextField(
                            "Addon link",
                            text: $link,
                            prompt: Text(verbatim: "https://…/manifest.json").foregroundStyle(Dx.quiet)
                        )
                            .keyboardType(.URL)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                        Button("Install") { act("link") { await stremio.install(link: link) } }
                            .disabled(link.isEmpty || busy != nil)
                    }
                }
            }
            Section {
                let addons = list == "installed" ? stremio.installedAddons : stremio.remoteAddons
                if list != "installed" && stremio.remoteAddonsLoading && addons.isEmpty { Loading() }
                ForEach(addons) { addon in row(addon) }
            }
        }
    }

    private func row(_ addon: Addon) -> some View {
        let installed = addon.installed || stremio.installedAddons.contains { $0.transportUrl == addon.transportUrl }
        return HStack(spacing: VeraSpace.md) {
            AsyncImage(url: URL(string: addon.logo ?? "")) { phase in
                if let i = phase.image { i.resizable().scaledToFit() } else { Image(systemName: "puzzlepiece.extension").foregroundStyle(Dx.muted) }
            }
            .frame(width: 40, height: 40)
            .background(Dx.raised, in: .rect(cornerRadius: VeraRadius.control))
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text(addon.name).veraFont(.card)
                Text(addon.description).veraFont(.meta).foregroundStyle(Dx.muted).lineLimit(2)
            }
            Spacer()
            if busy == addon.transportUrl {
                ProgressView().tint(Dx.muted)
            } else if installed {
                Menu {
                    if addon.configurable, let url = addon.configureURL { Link(destination: url) { Label("Configure", systemImage: "gearshape") } }
                    if !addon.isProtected {
                        Button(role: .destructive) { act(addon.transportUrl) { await stremio.uninstall(addon) } } label: { Label("Uninstall", systemImage: "trash") }
                    }
                } label: { Image(systemName: "ellipsis").foregroundStyle(Dx.muted).frame(width: VeraSize.touch, height: VeraSize.touch).contentShape(.rect) }
                    .accessibilityLabel("Options for \(addon.name)")
            } else {
                Chip(text: "Get") { act(addon.transportUrl) { await stremio.install(addon) } }
            }
        }
    }

    private func act(_ key: String, _ work: @escaping () async -> String?) {
        busy = key
        Task {
            let problem = await work()
            busy = nil
            if let problem { stremio.show(problem) } else if key == "link" { link = ""; stremio.show("Installed") }
            stremio.loadAddons()
        }
    }
}
