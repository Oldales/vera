import SwiftUI

/**
 * Customise Home (matches Android's VeraCustomiseHome.kt):
 * Reorder and hide/show BOTH Vera's personalized rows (Films for you, Series for you, New for you,
 * pinned Mood rows) and addon catalog rows via drag handles, one-tap Move to top, and eye toggles.
 * Parental PIN gated when the profile is locked.
 */
struct CustomiseHomeView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @Environment(\.dynamicTypeSize) private var textSize

    private struct RowItem: Identifiable, Hashable {
        var key: String
        var name: String
        var subtitle: String
        var isVera: Bool
        var catalogIndex: Int = 0
        var id: String { key }
    }

    private struct PinnedMood: Identifiable, Hashable {
        var id: String
        var name: String
        var kind: String
    }

    @State private var lockState: Bool? = nil
    @State private var pinText = ""
    @State private var pinError: String?
    @State private var pinBusy = false
    @State private var forYouEnabled = true
    @State private var pinnedMoods: [PinnedMood] = []
    @State private var rows: [RowItem] = []

    private var baseRows: [RowItem] {
        var vera: [RowItem] = []
        if !stremio.kidsNow {
            let fyNote = forYouEnabled ? "Vera" : "Vera · Off in Settings"
            vera.append(RowItem(key: HomeRowEntry.forYouMovieKey, name: "Films for you", subtitle: "Films · \(fyNote)", isVera: true))
            vera.append(RowItem(key: HomeRowEntry.forYouSeriesKey, name: "Series for you", subtitle: "Series · \(fyNote)", isVera: true))
            vera.append(RowItem(key: HomeRowEntry.newForYouKey, name: "New for you", subtitle: "Films & Series · \(fyNote)", isVera: true))
        }
        var seenMoods: Set<String> = []
        for mood in pinnedMoods where seenMoods.insert(mood.id).inserted {
            vera.append(RowItem(key: HomeRowEntry.moodRowKey(mood.id), name: mood.name, subtitle: "Mood · \(mood.kind) · Vera", isVera: true))
        }
        if let loadedMoods = stremio.homeLane.moodRows?.rows {
            for mood in loadedMoods where seenMoods.insert(mood.id).inserted {
                let kind = mood.filterType == "movie" ? "Films" : mood.filterType == "series" ? "Series" : "All"
                vera.append(RowItem(key: HomeRowEntry.moodRowKey(mood.id), name: mood.name, subtitle: "Mood · \(kind) · Vera", isVera: true))
            }
        }
        var seenKeys: Set<String> = Set(vera.map(\.key))
        var catalogs: [RowItem] = []
        for r in stremio.allRows where seenKeys.insert(r.key).inserted {
            let kind = r.type == "movie" ? "Films" : r.type == "series" ? "Series" : r.type.capitalized
            let title = stremio.layout.names[r.key] ?? r.name
            catalogs.append(RowItem(key: r.key, name: title, subtitle: "\(kind) · \(r.addon)", isVera: false, catalogIndex: r.index))
        }
        return vera + catalogs
    }

    private func computeOrdered(_ layout: HomeLayout) -> [RowItem] {
        let all = baseRows
        let canonicalVera = all.filter(\.isVera).map(\.key)
        return HomeRowOrder.arrange(
            all,
            layout: layout,
            keyOf: \.key,
            catalogRankOf: { item, i in item.catalogIndex * 10 + i },
            canonicalVeraOrder: canonicalVera,
            filterHidden: false
        )
    }

    var body: some View {
        Group {
            if lockState == true {
                pinGateView
            } else if lockState == nil {
                Loading()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .screenBackground()
            } else {
                editorList
            }
        }
        .navigationTitle("Customise Home")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if lockState == false {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("Reset") {
                        VeraHaptics.tick()
                        let fresh = HomeLayout()
                        rows = computeOrdered(fresh)
                        stremio.saveHomeLayoutQuiet(fresh)
                    }
                    .foregroundStyle(Dx.muted)
                    .accessibilityHint("Resets Home rows to the default order")
                }
            }
        }
        .task(id: stremio.viewer?.id) {
            let who = stremio.viewer?.id
            rows = computeOrdered(stremio.layout)
            lockState = stremio.kidsNow ? true : nil
            if let locked = await stremio.homeLocked() {
                if locked {
                    let unlocked = (await stremio.homeUnlock(pin: nil))?.bool("ok") == true
                    lockState = !unlocked
                } else {
                    lockState = false
                }
            } else {
                lockState = true
                stremio.show("Vera isn't ready yet. Try again in a moment.")
                dismiss()
                return
            }
            async let settingsTask = stremio.settings()
            async let moodsTask = stremio.homeMoodsState(who: who)
            let (settings, moodsState) = await (settingsTask, moodsTask)
            if let fy = settings.first(where: { $0.key == "forYou" }) {
                forYouEnabled = fy.isOn
            }
            if let moodsState {
                let pinnedIds = moodsState.strings("pinnedHome")
                let customById = Dictionary(moodsState.objects("custom").map { ($0.string("id"), $0) }, uniquingKeysWith: { a, _ in a })
                let sharedMoods = VeraShared.shared.isHere ? await VeraShared.shared.moods(moodsState) : []
                let sharedById = Dictionary(sharedMoods.map { ($0.id, $0) }, uniquingKeysWith: { a, _ in a })
                pinnedMoods = pinnedIds.compactMap { id -> PinnedMood? in
                    if let m = sharedById[id] {
                        let t = m.grid.type
                        return PinnedMood(id: id, name: m.name, kind: t == "movie" ? "Films" : t == "series" ? "Series" : "All")
                    }
                    if let c = customById[id] {
                        let t = c.string("type")
                        return PinnedMood(id: id, name: c.string("name"), kind: t == "movie" ? "Films" : t == "series" ? "Series" : "All")
                    }
                    return nil
                }
            }
            rows = computeOrdered(stremio.layout)
        }
        .onDisappear {
            stremio.flushHomeLayoutSave()
        }
    }

    private var editorList: some View {
        VeraList {
            Section {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, item in
                    let isHidden = stremio.layout.hidden.contains(item.key)
                    HStack(spacing: VeraSpace.sm) {
                        VStack(alignment: .leading, spacing: VeraSpace.hair) {
                            Text(item.name)
                                .veraFont(.card)
                                .foregroundStyle(isHidden ? Dx.quiet : Dx.text)
                                .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                            Text(item.subtitle)
                                .veraFont(.meta)
                                .foregroundStyle(Dx.muted)
                                .lineLimit(textSize.isAccessibilitySize ? 2 : 1)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)

                        if index > 0 {
                            Button {
                                VeraHaptics.tick()
                                moveRow(from: index, to: 0)
                            } label: {
                                Image(systemName: "arrow.up.to.line")
                                    .font(.system(size: 16, weight: .medium))
                                    .foregroundStyle(Dx.muted)
                                    .frame(width: VeraSize.touch, height: VeraSize.touch)
                                    .contentShape(.rect)
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("Move \(item.name) to top")
                        }

                        Button {
                            VeraHaptics.tick()
                            toggleHidden(item.key)
                        } label: {
                            Image(systemName: isHidden ? "eye.slash" : "eye")
                                .font(.system(size: 17, weight: .medium))
                                .foregroundStyle(isHidden ? Dx.quiet : Dx.text)
                                .frame(width: VeraSize.touch, height: VeraSize.touch)
                                .contentShape(.rect)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(isHidden ? "Show \(item.name)" : "Hide \(item.name)")
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityActions {
                        if index > 0 {
                            Button("Move up") { moveRow(from: index, to: index - 1) }
                            Button("Move to top") { moveRow(from: index, to: 0) }
                        }
                        if index < rows.count - 1 {
                            Button("Move down") { moveRow(from: index, to: index + 1) }
                        }
                        Button(isHidden ? "Show" : "Hide") { toggleHidden(item.key) }
                    }
                    .deleteDisabled(true)
                }
                .onMove { from, to in
                    rows.move(fromOffsets: from, toOffset: to)
                    persistOrder()
                }
            } header: {
                Text("Drag rows to reorder, jump one to the top, or hide them. Continue Watching and Airing always come first.")
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .textCase(nil)
                    .padding(.bottom, VeraSpace.xs)
            }
        }
        .environment(\.editMode, .constant(.active))
    }

    private var pinGateView: some View {
        ScrollView {
            VStack(spacing: VeraSpace.lg) {
                LumiMark(symbol: "lock.fill")
                Text("Settings need the parental PIN.")
                    .veraFont(.editorial)
                    .foregroundStyle(Dx.ivory)
                    .multilineTextAlignment(.center)
                SecureField("Parental PIN", text: $pinText)
                    .keyboardType(.numberPad)
                    .veraField()
                    .accessibilityLabel("Parental PIN")
                if let pinError {
                    Text(pinError)
                        .veraFont(.small)
                        .foregroundStyle(Dx.danger)
                        .multilineTextAlignment(.center)
                }
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: VeraSpace.md) { pinGateButtons }
                    VStack(spacing: VeraSpace.sm) { pinGateButtons }
                }
            }
            .frame(maxWidth: 360)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.xxxl)
            .frame(maxWidth: .infinity)
        }
        .screenBackground()
    }

    @ViewBuilder
    private var pinGateButtons: some View {
        VeraButton(label: "Cancel", wide: true) { dismiss() }
        VeraButton(label: "Unlock", kind: .primary, wide: true) {
            guard !pinBusy else { return }
            pinBusy = true
            pinError = nil
            Task {
                defer { pinBusy = false }
                let res = await stremio.homeUnlock(pin: pinText)
                if res?.bool("ok") == true {
                    lockState = false
                } else {
                    pinError = CustomiseHomePin.errorMessage(for: res)
                }
            }
        }
    }

    private func moveRow(from: Int, to: Int) {
        guard rows.indices.contains(from), rows.indices.contains(to), from != to else { return }
        let moved = rows.remove(at: from)
        rows.insert(moved, at: to)
        persistOrder()
    }

    private func persistOrder() {
        var next = stremio.layout
        next.order = HomeRowOrder.mergeOrder(existingOrder: next.order, visibleKeys: rows.map(\.key))
        stremio.saveHomeLayoutQuiet(next)
    }

    private func toggleHidden(_ key: String) {
        var next = stremio.layout
        if next.hidden.contains(key) { next.hidden.remove(key) } else { next.hidden.insert(key) }
        stremio.saveHomeLayoutQuiet(next)
    }
}

/** Pure parental-PIN error formatting matching Android's `veraPinLockoutMessage` (`VeraProfileRules.kt`). */
enum CustomiseHomePin {
    static func errorMessage(for res: JSON?) -> String {
        if res?.bool("locked") == true {
            let ms = res?.int("retryAfterMs") ?? 0
            let secs = ((ms > 0 ? ms : 30_000) + 999) / 1000
            return "Too many tries. Wait \(secs)s."
        }
        return res?.text("error") ?? "That isn't the parental PIN."
    }
}
