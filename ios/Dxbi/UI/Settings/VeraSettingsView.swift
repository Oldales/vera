import SwiftUI

/** Settings index: search + Android's grouped sections, read from what the page sends */
struct DxbiSettingsView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss

    @State private var query = ""
    @State private var sheetTarget: SettingSheetTarget?

    /** API keys: hidden in their row and their box until Show is pressed (checked by settings-keys.test.mjs) */
    nonisolated static let secret: Set<String> = ["tmdbKey", "tvdbKey", "mdblistKey", "veraOpenRouterKey"]

    /** Settings for the web page, desktop or features not on iPhone yet */
    nonisolated private static let webOnly: Set<String> = [
        "liteMode", "builtInTheme", "previews", "ratings", "animeTitles", "wideContinue", "librarySort", "trailers",
        "addonTools", "posterAccent", "crispPosters", "streamTools", "streamRows", "splash", "introSound",
        "uiSounds", "focusColour", "videoRowsOnly", "newEpisodes", "accent", "tvTorrents",
        "trailerDelay", "watchedTitles", "myList",
        "veraVectorMoods", "veraVectorMoreLike",
    ]

    nonisolated static var leaveOut: Set<String> { webOnly }

    private var needsGate: Bool {
        stremio.viewer == nil || (stremio.viewer?.kids == true && !stremio.profilesLane.kidsUnlocked)
    }

    private var loaded: [Setting]? { stremio.profilesLane.settings }

    private var byKey: [String: Setting] {
        Dictionary((loaded ?? []).map { ($0.key, $0) }, uniquingKeysWith: { _, latest in latest })
    }

    private var allSections: [SettingsSectionSpec] {
        SettingsCatalog.sections(with: loaded ?? []).filter { section in
            section.keys.contains { setting(for: $0) != nil }
        }
    }

    var body: some View {
        Group {
            if needsGate {
                KidsPinGateView(
                    reason: "Settings need the parental PIN.",
                    onUnlocked: { Task { await stremio.refreshSettings(leaveOut: Self.leaveOut) } },
                    onCancel: { dismiss() }
                )
            } else if stremio.profilesLane.settingsLoadFailed && loaded == nil {
                ScrollView {
                    ReachFailure(
                        title: "Settings didn't load",
                        text: "Vera's page didn't answer. Check your connection and try again."
                    ) {
                        Task { await stremio.refreshSettings(leaveOut: Self.leaveOut) }
                    }
                }
                .screenBackground()
            } else if loaded == nil {
                Loading(text: "Loading settings…")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .screenBackground()
            } else {
                content
            }
        }
        .navigationTitle("Settings")
        .navigationBarTitleDisplayMode(.inline)
        .task(id: "\(stremio.profilesLane.generation):\(stremio.veraTag(stremio.viewer) ?? "")") {
            guard !needsGate else { return }
            await stremio.refreshSettings(leaveOut: Self.leaveOut)
        }
        .onChange(of: Json.encode(stremio.profileSettings)) { _, _ in
            stremio.profilesLane.reconcileStremio(stremio.profileSettings)
        }
        .onChange(of: stremio.profileWriteSession) { _, _ in sheetTarget = nil }
        .onChange(of: needsGate) { _, gated in if gated { sheetTarget = nil } }
        .sheet(item: $sheetTarget) { target in
            if !needsGate, target.isCurrent(in: stremio), let s = setting(for: target.key) {
                sheet(for: s, target: target)
            }
        }
    }

    private var content: some View {
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let results = trimmed.isEmpty ? [] : SettingsCatalog.search(query: trimmed, sections: allSections) { setting(for: $0) }

        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                SettingsSearchBar(query: $query)
                if trimmed.isEmpty {
                    let visibleGroups = SettingsCatalog.indexGroups.compactMap { group -> (group: SettingsIndexGroup, sections: [SettingsSectionSpec])? in
                        let items = group.sectionNames.compactMap { name in allSections.first { $0.name == name } }
                        return items.isEmpty ? nil : (group, items)
                    }
                    ForEach(Array(visibleGroups.enumerated()), id: \.element.group.id) { index, entry in
                        SettingsGroupHeading(title: entry.group.title, first: index == 0)
                        ForEach(Array(entry.sections.enumerated()), id: \.element.id) { rowIndex, section in
                            NavigationLink(value: section.name == "AI & API keys" ? Route.apiKeys : Route.settingsPage(section.name)) {
                                SettingsSectionRow(
                                    section: section,
                                    isFirst: rowIndex == 0,
                                    chips: SettingsCatalog.sectionChips(for: section.name, byKey: byKey, stremio: stremio)
                                )
                            }
                            .buttonStyle(VeraPressStyle(scale: 0.982))
                        }
                    }
                } else if results.isEmpty {
                    EmptyState(
                        symbol: "magnifyingglass",
                        title: "No settings match “\(trimmed)”",
                        text: "Try another word, or clear the search to browse sections."
                    )
                } else {
                    ForEach(Array(results.enumerated()), id: \.element.section.id) { index, entry in
                        SettingsGroupHeading(title: entry.section.name, first: index == 0)
                        ForEach(Array(entry.hits.enumerated()), id: \.element.id) { rowIndex, s in
                            SettingRowView(
                                setting: s,
                                isFirst: rowIndex == 0,
                                blocked: SettingsCatalog.whyBlocked(s.key, in: byKey),
                                status: SettingsCatalog.statusChip(for: s.key, byKey: byKey, stremio: stremio),
                                note: SettingsCatalog.aiStatusLine(of: s),
                                onToggle: { pick(s, $0 ? "true" : "false") },
                                onOpen: { open(s) },
                                onInfo: { openSheet(for: s.key) }
                            )
                        }
                    }
                }
            }
            .frame(maxWidth: 680, alignment: .leading)
            .frame(maxWidth: .infinity)
            .padding(.bottom, VeraSpace.xxxl)
        }
        .scrollDismissesKeyboard(.interactively)
        .screenBackground()
    }

    private func setting(for key: String) -> Setting? {
        SettingsCatalog.nativeSetting(key, stremio: stremio) ?? byKey[key]
    }

    private func pick(_ s: Setting, _ json: String) {
        SettingsActions.pick(s, json: json, stremio: stremio)
    }

    private func open(_ s: Setting) {
        if SettingsActions.handleDirectLink(s, stremio: stremio) { return }
        openSheet(for: s.key)
    }

    private func openSheet(for key: String) {
        guard !needsGate else { return }
        sheetTarget = SettingSheetTarget(key: key, session: stremio.profileWriteSession)
    }

    @ViewBuilder
    private func sheet(for s: Setting, target: SettingSheetTarget) -> some View {
        SettingsActions.sheet(for: s, target: target, blocked: SettingsCatalog.whyBlocked(s.key, in: byKey), stremio: stremio)
    }
}

/** Shared handlers used by both Settings search results and individual section pages */
@MainActor
enum SettingsActions {
    static func pick(
        _ s: Setting,
        json: String,
        stremio: Stremio,
        expectedSession: ProfileWriteSession? = nil
    ) {
        let session = expectedSession ?? stremio.profileWriteSession
        let gen = session.generation
        let whoTag = session.viewerTag
        guard stremio.canWriteProfile(for: session) else { return }
        if GestureSettings.shared.save(s.key, on: json == "true") { return }
        let decoded = Json.decode(json)
        switch s.key {
        case "look.searchAi":
            SearchAiLists.shared.on = (decoded as? Bool) == true
        case "playIn":
            stremio.otherApp = decoded as? String
        case "look.startScreen":
            if let style = decoded as? String { VeraLumiLook.shared.startScreenStyle = style }
        case "look.accent":
            if let key = decoded as? String {
                Task {
                    guard stremio.canWriteProfile(for: session) else { return }
                    await stremio.veraSetAccent(key, expectedGeneration: gen, expectedViewerTag: whoTag)
                }
            }
        case "look.posterLabels":
            VeraPosterLabels.shared.show = (decoded as? Bool) == true
        case "viewer.adultContent":
            let on = (decoded as? Bool) == true
            Task {
                guard stremio.canWriteProfile(for: session) else { return }
                let ok = await stremio.saveAdultContent(on, expectedGeneration: gen, expectedViewerTag: whoTag)
                if !ok, stremio.sameProfileSession(gen, viewerTag: whoTag) {
                    stremio.show("Couldn't change Include adult (18+). Try again.")
                }
            }
        default:
            if s.key.hasPrefix("st.") {
                let stKey = String(s.key.dropFirst(3))
                stremio.setStremioSetting(
                    stKey,
                    value: decoded is NSNull ? nil : decoded,
                    expectedSession: session
                )
            } else {
                Task {
                    guard stremio.canWriteProfile(for: session) else { return }
                    let ok = await stremio.saveSettingChecked(
                        s.key,
                        json: json,
                        expectedGeneration: gen,
                        expectedViewerTag: whoTag
                    )
                    if !ok, stremio.sameProfileSession(gen, viewerTag: whoTag) {
                        stremio.show("Couldn't save \(SettingsCatalog.name(of: s)). Try again.")
                    }
                }
            }
        }
    }

    /** Handles direct action rows that don't open a sheet or push a route. Returns true if handled. */
    static func handleDirectLink(_ s: Setting, stremio: Stremio) -> Bool {
        if GestureSettings.shared.open(s.key) { return true }
        guard s.key == "go.forgetFails" else { return false }
        let gen = stremio.profilesLane.generation
        let whoTag = stremio.veraTag(stremio.viewer)
        Task {
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let result = await stremio.veraForgetPlayFails()
            guard stremio.sameProfileSession(gen, viewerTag: whoTag) else { return }
            let text: String
            if let result {
                let skipped = result.int("skipped")
                if skipped == 1 { text = "Forgotten: Play will try 1 skipped kind again" }
                else if skipped > 1 { text = "Forgotten: Play will try \(skipped) skipped kinds again" }
                else { text = "Forgotten: no kind of stream was being skipped" }
            } else {
                text = "Couldn't reach Vera's page: try again"
            }
            stremio.show(text)
        }
        return true
    }

    @ViewBuilder
    static func sheet(for s: Setting, target: SettingSheetTarget, blocked: String?, stremio: Stremio) -> some View {
        if s.key == "go.server" {
            StreamingServerSheet(session: target.session)
        } else if s.type == "select" && s.options.count > 12 {
            SettingLanguageSheet(setting: s) { json in
                pick(s, json: json, stremio: stremio, expectedSession: target.session)
            }
        } else if s.type == "select" {
            SettingChoiceSheet(setting: s) { json in
                pick(s, json: json, stremio: stremio, expectedSession: target.session)
            }
        } else if s.type == "toggle" {
            SettingInfoSheet(setting: s, blocked: blocked) { on in
                pick(s, json: on ? "true" : "false", stremio: stremio, expectedSession: target.session)
            }
        } else {
            SettingTextSheet(setting: s) { text in
                guard stremio.canWriteProfile(for: target.session) else { return false }
                return await stremio.saveSettingChecked(
                    s.key,
                    json: Json.encode(text),
                    expectedGeneration: target.session.generation,
                    expectedViewerTag: target.session.viewerTag
                )
            }
        }
    }
}
