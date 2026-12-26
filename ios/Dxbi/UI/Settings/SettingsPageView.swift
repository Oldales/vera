import SwiftUI

/** One Settings section page (Look & sound, Home, Streams, Player, Episodes, Subtitles & audio, …) */
struct SettingsPageView: View {
    var page: String

    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @Environment(\.horizontalSizeClass) private var horizontalSize
    @Environment(\.verticalSizeClass) private var verticalSize

    @State private var sheetTarget: SettingSheetTarget?

    private var needsGate: Bool {
        stremio.viewer == nil || (stremio.viewer?.kids == true && !stremio.profilesLane.kidsUnlocked)
    }

    private var loaded: [Setting]? { stremio.profilesLane.settings }

    private var byKey: [String: Setting] {
        Dictionary((loaded ?? []).map { ($0.key, $0) }, uniquingKeysWith: { _, latest in latest })
    }

    private var section: SettingsSectionSpec? {
        SettingsCatalog.sections(with: loaded ?? []).first { $0.name == page }
    }

    private var portraitSubtitles: Bool {
        page == "Subtitles & audio" && horizontalSize == .compact && verticalSize == .regular
    }

    private var subSize: Int {
        (stremio.stremioSettingValue("subtitlesSize") as? NSNumber)?.intValue ?? 100
    }

    private var subBold: Bool {
        (stremio.stremioSettingValue("subtitlesBold") as? NSNumber)?.boolValue == true
    }

    private var subTextHex: String? { stremio.stremioSettingValue("subtitlesTextColor") as? String }
    private var subBgHex: String? { stremio.stremioSettingValue("subtitlesBackgroundColor") as? String }
    private var subOutlineHex: String? { stremio.stremioSettingValue("subtitlesOutlineColor") as? String }

    var body: some View {
        if page == "AI & API keys" {
            ApiKeysView()
        } else {
            pageBody
        }
    }

    private var pageBody: some View {
        Group {
            if needsGate {
                KidsPinGateView(
                    reason: "Settings need the parental PIN.",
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
                sectionBody(section)
            } else {
                ScrollView {
                    EmptyState(symbol: "slider.horizontal.3", title: page, text: "Nothing to configure in this section right now.")
                }
                .screenBackground()
            }
        }
        .navigationTitle(page)
        .navigationBarTitleDisplayMode(.inline)
        .task(id: "\(stremio.profilesLane.generation):\(stremio.veraTag(stremio.viewer) ?? "")") {
            guard !needsGate, loaded == nil else { return }
            await stremio.refreshSettings(leaveOut: DxbiSettingsView.leaveOut)
        }
        .onChange(of: Json.encode(stremio.profileSettings)) { _, _ in
            stremio.profilesLane.reconcileStremio(stremio.profileSettings)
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

    private func sectionBody(_ section: SettingsSectionSpec) -> some View {
        let visibleGroups = section.groups.compactMap { group -> (group: SettingsGroupSpec, items: [Setting])? in
            let items = group.keys.compactMap(setting(for:))
            if items.isEmpty && !(group.name == SettingsCatalog.subtitleStyleGroup && !portraitSubtitles) { return nil }
            return (group, items)
        }

        return VStack(spacing: 0) {
            if portraitSubtitles {
                SubtitlePreviewCard(sizePct: subSize, bold: subBold, textHex: subTextHex, bgHex: subBgHex, outlineHex: subOutlineHex)
                SettingsHairline(leading: 0)
            }
            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    ForEach(Array(visibleGroups.enumerated()), id: \.offset) { index, entry in
                        if let heading = entry.group.name {
                            SettingsGroupHeading(title: heading, first: index == 0)
                        } else {
                            Spacer().frame(height: VeraSpace.xs)
                        }
                        if entry.group.name == SettingsCatalog.subtitleStyleGroup && !portraitSubtitles {
                            SubtitlePreviewCard(sizePct: subSize, bold: subBold, textHex: subTextHex, bgHex: subBgHex, outlineHex: subOutlineHex)
                                .padding(.bottom, VeraSpace.sm)
                        }
                        ForEach(Array(entry.items.enumerated()), id: \.element.id) { rowIndex, s in
                            SettingRowView(
                                setting: s,
                                isFirst: rowIndex == 0,
                                blocked: SettingsCatalog.whyBlocked(s.key, in: byKey),
                                status: SettingsCatalog.statusChip(for: s.key, byKey: byKey, stremio: stremio),
                                note: SettingsCatalog.aiStatusLine(of: s),
                                onToggle: { SettingsActions.pick(s, json: $0 ? "true" : "false", stremio: stremio) },
                                onOpen: {
                                    if !SettingsActions.handleDirectLink(s, stremio: stremio) {
                                        openSheet(for: s.key)
                                    }
                                },
                                onInfo: { openSheet(for: s.key) }
                            )
                        }
                    }
                }
                .frame(maxWidth: 680, alignment: .leading)
                .frame(maxWidth: .infinity)
                .padding(.bottom, VeraSpace.xxxl)
            }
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
