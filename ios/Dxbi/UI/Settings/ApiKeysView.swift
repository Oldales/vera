import SwiftUI

/** Dedicated AI & API keys page: your keys (always masked), Encrypted API-key sync, AI picks, and similar story & taste */
struct ApiKeysView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    @State private var sheetTarget: SettingSheetTarget?

    private var needsGate: Bool {
        stremio.viewer == nil || (stremio.viewer?.kids == true && !stremio.profilesLane.kidsUnlocked)
    }

    private var loaded: [Setting]? { stremio.profilesLane.settings }

    private var byKey: [String: Setting] {
        Dictionary((loaded ?? []).map { ($0.key, $0) }, uniquingKeysWith: { _, latest in latest })
    }

    private var section: SettingsSectionSpec? {
        SettingsCatalog.sections.first { $0.name == "AI & API keys" }
    }

    var body: some View {
        Group {
            if needsGate {
                KidsPinGateView(
                    reason: "AI & API keys need the parental PIN.",
                    onUnlocked: { Task { await stremio.refreshSettings(leaveOut: DxbiSettingsView.leaveOut) } },
                    onCancel: { dismiss() }
                )
            } else if stremio.profilesLane.settingsLoadFailed && loaded == nil {
                ScrollView {
                    ReachFailure(
                        title: "Settings didn't load",
                        text: "Vera's page didn't answer. Check your connection and try again."
                    ) {
                        Task { await stremio.refreshSettings(leaveOut: DxbiSettingsView.leaveOut) }
                    }
                }
                .screenBackground()
            } else if loaded == nil {
                Loading(text: "Loading settings…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .screenBackground()
            } else if let section {
                keysBody(section)
            } else {
                ScrollView {
                    EmptyState(symbol: "key", title: "AI & API keys", text: "Nothing to configure right now.")
                }
                .screenBackground()
            }
        }
        .navigationTitle("AI & API keys")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: "\(stremio.profilesLane.generation):\(stremio.veraTag(stremio.viewer) ?? "")") {
            guard !needsGate else { return }
            await stremio.refreshSettings(leaveOut: DxbiSettingsView.leaveOut)
        }
        .onChange(of: stremio.profilesLane.generation) { _, _ in sheetTarget = nil }
        .onChange(of: stremio.veraTag(stremio.viewer)) { _, _ in sheetTarget = nil }
        .onChange(of: needsGate) { _, gated in if gated { sheetTarget = nil } }
        .sheet(item: $sheetTarget) { target in
            if !needsGate, target.isCurrent(in: stremio), let s = setting(for: target.key) {
                SettingsActions.sheet(for: s, target: target, blocked: SettingsCatalog.whyBlocked(s.key, in: byKey), stremio: stremio)
            }
        }
    }

    private func keysBody(_ section: SettingsSectionSpec) -> some View {
        let visibleGroups = section.groups.compactMap { group -> (group: SettingsGroupSpec, items: [Setting])? in
            let items = group.keys.compactMap(setting(for:))
            return items.isEmpty ? nil : (group, items)
        }

        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top, spacing: VeraSpace.sm) {
                    Image(systemName: "lock.shield")
                        .font(.system(size: 16, weight: .medium))
                        .foregroundStyle(Dx.muted)
                        .padding(.top, VeraSpace.hair)
                        .accessibilityHidden(true)
                    Text("None of these are needed; each one only adds extras. API keys stay on this device unless you turn on Encrypted API-key sync, and are never shared with Share your setup.")
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                }
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.top, VeraSpace.md)
                .padding(.bottom, VeraSpace.xs)

                ForEach(Array(visibleGroups.enumerated()), id: \.offset) { index, entry in
                    if let heading = entry.group.name {
                        SettingsGroupHeading(title: heading, first: index == 0)
                    }
                    ForEach(Array(entry.items.enumerated()), id: \.element.id) { rowIndex, s in
                        SettingRowView(
                            setting: s,
                            isFirst: rowIndex == 0,
                            blocked: SettingsCatalog.whyBlocked(s.key, in: byKey),
                            status: SettingsCatalog.statusChip(for: s.key, byKey: byKey, stremio: stremio),
                            note: SettingsCatalog.aiStatusLine(of: s),
                            onToggle: { SettingsActions.pick(s, json: $0 ? "true" : "false", stremio: stremio) },
                            onOpen: { openSheet(for: s.key) },
                            onInfo: { openSheet(for: s.key) }
                        )
                    }
                }
            }
            .frame(maxWidth: 680, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(.bottom, VeraSpace.xxxl)
        }
        .screenBackground()
    }

    private func setting(for key: String) -> Setting? {
        SettingsCatalog.nativeSetting(key, stremio: stremio) ?? byKey[key]
    }

    private func openSheet(for key: String) {
        guard !needsGate else { return }
        sheetTarget = SettingSheetTarget(
            key: key,
            generation: stremio.profilesLane.generation,
            viewerTag: stremio.veraTag(stremio.viewer)
        )
    }
}
