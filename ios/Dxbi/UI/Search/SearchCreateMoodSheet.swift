import SwiftUI

/**
 * Create or Edit a custom "Your mood" shelf (matching Android's `VeraCreateMoodSheet` in `VeraMoodSheets.kt`).
 * Supports natural prompts (200 chars), starter chips, "Like these titles" seed anchors, Search by description toggle,
 * and collapsible Fine-tune drawer (length, discovery, sub-genres, avoid, color palette, Adult 18+ only gate).
 */
struct SearchCreateMoodSheet: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var lane: SearchLane
    var editing: JSON?
    var onSaved: (_ createdMoodId: String?, _ updatedName: String?) -> Void

    @State private var prompt = ""
    @State private var name = ""
    @State private var type = "all"
    @State private var length = "any"
    @State private var obscurity = "any"
    @State private var rating = 0.0
    @State private var discoveryTouched = false
    @State private var subgenres: Set<String> = []
    @State private var excludeGenres: Set<Int> = []
    @State private var avoidText = ""
    @State private var palette = ""
    @State private var seeds: [JSON] = []
    @State private var moodAdultOnly = false
    @State private var moodAdultOnlyTouched = false
    @State private var seedPickerOpen = false
    @State private var seedQuery = ""
    @State private var seedResults: [JSON] = []
    @State private var seedLoading = false
    @State private var fineTuneOpen = false
    @State private var saving = false
    @State private var error: String?
    @State private var scrollHeight: CGFloat?

    private var isEdit: Bool { !(editing?.string("id") ?? "").isEmpty }
    private var kids: Bool { stremio.viewer?.kids == true }
    private var moodKidsSafe: Bool { editing?.bool("kidsSafe") == true }
    private var initialMoodAdultOnly: Bool { editing?.bool("includeAdult") == true && !moodKidsSafe }
    private var aiEnabled: Bool { lane.moodsState?.aiEnabled == true }
    private var descriptionSearch: Bool? { lane.moodsState?.descriptionSearch }
    private var adultContent: Bool? { lane.moodsState?.adultContent }

    private var initialLength: String {
        let v = editing?.string("length") ?? ""
        return ["short", "medium", "long"].contains(v) ? v : "any"
    }
    private var initialObscurity: String {
        let v = editing?.string("obscurity") ?? ""
        return ["gems", "mainstream"].contains(v) ? v : "any"
    }
    private var initialRating: Double { editing?.double("rating") ?? 0 }
    private var initialSubgenres: Set<String> { Set(editing?.strings("subgenres") ?? []) }
    private var initialExclusions: Set<Int> {
        let raw = (editing?["excludeGenres"] as? [Any]) ?? []
        return Set(raw.compactMap { ($0 as? NSNumber)?.intValue }.filter { $0 > 0 })
    }
    private var initialAvoid: String { editing?.string("avoid") ?? "" }
    private var initialPalette: String { editing?.string("palette") ?? "" }
    private var initialSeeds: [JSON] { editing?.objects("seeds") ?? [] }

    private var adultUi: SearchMoodAdultState {
        SearchMoodAdultState.evaluate(
            kids: kids,
            moodKidsSafe: moodKidsSafe,
            isEdit: isEdit,
            adultContent: adultContent,
            initialMoodAdultOnly: initialMoodAdultOnly,
            moodAdultOnly: moodAdultOnly,
            moodAdultOnlyTouched: moodAdultOnlyTouched,
            creating: saving
        )
    }

    private var starterChips: [(label: String, prompt: String)] {
        SearchMoodCatalog.starterChips(kids: kids, suggestions: lane.moodsState?.suggestions ?? [])
    }

    private var fineTuneCount: Int {
        var count: Int = subgenres.count + excludeGenres.count
        if length != "any" { count += 1 }
        if obscurity != "any" || rating >= 7.3 { count += 1 }
        if !avoidText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty { count += 1 }
        if adultUi.countsAsActive { count += 1 }
        return count
    }

    private var canSubmit: Bool {
        guard !saving else { return false }
        if !seeds.isEmpty || !subgenres.isEmpty { return true }
        return prompt.trimmingCharacters(in: .whitespacesAndNewlines).count >= 2
    }

    private var intro: String {
        if isEdit { return "Tweak the vibe, anchor titles, exclusions or sub-genres." }
        if aiEnabled { return "Describe a vibe, try “like <title>” or “no horror” — Vera builds a multi-source shelf." }
        return "Describe a vibe, anchor titles, or exclusions to build a custom shelf."
    }

    private var sheetTitle: String {
        if isEdit, let n = editing?.text("name") { return "Edit “\(n)”" }
        return "Create a mood"
    }

    var body: some View {
        VeraSheet(
            title: sheetTitle,
            detents: [.large],
            done: !saving,
            contentHeight: scrollHeight
        ) {
            ScrollView {
                form
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.vertical, VeraSpace.md)
            }
            .scrollDismissesKeyboard(.interactively)
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, height in
                guard height > 0 else { return }
                let rounded = ceil(height)
                if abs(rounded - (scrollHeight ?? 0)) >= 2 { scrollHeight = rounded }
            }
        }
        .interactiveDismissDisabled(saving)
        .onAppear { populateFromEditing() }
        // (what is offered here can have changed since Search opened: the suggestions, 18+, Search by description)
        .task { await lane.refreshMoods(stremio: stremio) }
        .task(id: seedQuery) { await findSeeds() }
    }

    private var form: some View {
        VStack(alignment: .leading, spacing: VeraSpace.md) {
            Text(intro)
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
            promptPart
            field("Short label (optional)", example: "Auto-named from mood", text: $name, most: 24)
            typeRow
            seedsSection
            if !kids, let on = descriptionSearch { descriptionRow(on) }
            fineTuneSection
            if let error, !error.isEmpty {
                Text(error)
                    .veraFont(.small)
                    .foregroundStyle(Dx.danger)
            }
            saveButton
        }
    }

    @ViewBuilder
    private var promptPart: some View {
        field("What mood are you in?", example: starterChips.first?.prompt ?? "", text: $prompt, most: 200, lines: true)
        if !isEdit {
            SearchFlowLayout(spacing: VeraSpace.sm) {
                ForEach(Array(starterChips.enumerated()), id: \.offset) { _, chip in
                    Chip(text: chip.label) {
                        guard !saving else { return }
                        prompt = chip.prompt
                    }
                }
            }
        }
    }

    /** A text field under its name, with an example in it. [most]: how many letters it takes */
    private func field(_ label: String, example: String, text: Binding<String>, most: Int, lines: Bool = false) -> some View {
        let limited = Binding<String>(get: { text.wrappedValue }, set: { text.wrappedValue = String($0.prefix(most)) })
        return VStack(alignment: .leading, spacing: VeraSpace.sm) {
            Text(label)
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
                .accessibilityHidden(true)
            TextField("", text: limited, prompt: .veraPrompt(example), axis: lines ? .vertical : .horizontal)
                .lineLimit(lines ? 4 : 1)
                .disabled(saving)
                .veraField(vertical: lines ? VeraSpace.md : VeraSpace.sm)
                .accessibilityLabel(label)
        }
    }

    private func descriptionRow(_ on: Bool) -> some View {
        Toggle(isOn: Binding(get: { on }, set: { setDescriptionSearch($0) })) {
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text("Search by description")
                    .veraFont(.card)
                    .foregroundStyle(Dx.text)
                Text("Sends your Moods' descriptions to Vera's server and Cloudflare to find matching titles. For all of this profile's Moods.")
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
            }
        }
        .tint(Dx.accent)
        .disabled(saving)
        .padding(.top, VeraSpace.xs)
    }

    private func setDescriptionSearch(_ on: Bool) {
        VeraHaptics.tick()
        Task { error = await lane.setDescriptionSearch(on, stremio: stremio) }
    }

    private var saveButton: some View {
        Button(action: submit) {
            HStack(spacing: VeraSpace.sm) {
                if saving {
                    ProgressView().tint(Dx.ink)
                    Text(isEdit ? "Saving mood…" : "Building mood…")
                } else {
                    Text(isEdit ? "Save changes" : "Create mood")
                }
            }
        }
        .buttonStyle(VeraButtonStyle(kind: .primary, wide: true))
        .disabled(!canSubmit)
        .padding(.top, VeraSpace.sm)
    }

    private func findSeeds() async {
        let words = seedQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard seedPickerOpen, words.count >= 2 else {
            seedResults = []
            seedLoading = false
            return
        }
        seedLoading = true
        try? await Task.sleep(for: .milliseconds(260))
        guard !Task.isCancelled else { return }
        let found = await lane.searchMoodSeeds(query: words, kids: kids, stremio: stremio)
        guard !Task.isCancelled else { return }
        seedResults = found
        seedLoading = false
    }

    // MARK: - Type pills

    private var typeRow: some View {
        SearchFlowLayout(spacing: VeraSpace.sm) {
            ForEach([("all", "All"), ("movie", "Films"), ("series", "Series")], id: \.0) { k, label in
                Chip(text: label, on: type == k) {
                    guard !saving else { return }
                    type = k
                }
            }
        }
    }

    // MARK: - Anchor seeds ("Like these titles")

    private var seedsSection: some View {
        VStack(alignment: .leading, spacing: VeraSpace.sm) {
            Text("Like these titles (optional)")
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
            SearchFlowLayout(spacing: VeraSpace.sm) {
                ForEach(Array(seeds.enumerated()), id: \.offset) { _, seed in seedChip(seed) }
                if seeds.count < 3 {
                    Chip(text: seedPickerOpen ? "Close search" : "+ Add title") { toggleSeedPicker() }
                }
            }
            if seedPickerOpen && seeds.count < 3 { seedPicker }
        }
    }

    private func seedTitle(_ seed: JSON) -> String { seed.text("title") ?? seed.string("name") }

    private func seedChip(_ seed: JSON) -> some View {
        let title = seedTitle(seed)
        let key = seedKey(seed)
        return Chip(text: title, on: true, tail: .clear) {
            guard !saving else { return }
            seeds.removeAll { seedKey($0) == key }
        }
        .accessibilityLabel("Remove \(title)")
    }

    private func toggleSeedPicker() {
        guard !saving else { return }
        seedPickerOpen.toggle()
        if !seedPickerOpen {
            seedQuery = ""
            seedResults = []
        }
    }

    @ViewBuilder
    private var seedPicker: some View {
        TextField("", text: Binding(
            get: { seedQuery },
            set: { seedQuery = String($0.prefix(60)) }
        ), prompt: .veraPrompt("Search a movie or series"))
        .disabled(saving)
        .veraField()
        .accessibilityLabel("Search a movie or series")

        if seedLoading {
            Text("Searching TMDB…")
                .veraFont(.meta)
                .foregroundStyle(Dx.quiet)
        } else if !seedResults.isEmpty {
            VStack(spacing: 0) {
                ForEach(Array(seedResults.prefix(5).enumerated()), id: \.offset) { place, item in
                    if place > 0 { Divider().overlay(Dx.hairline) }
                    seedResult(item)
                }
            }
            .background(Dx.raised)
            .veraCard(VeraRadius.control)
        }
    }

    private func seedResult(_ item: JSON) -> some View {
        let key = seedKey(item)
        let already: Bool = seeds.contains { seedKey($0) == key }
        let series: Bool = item.string("media") == "tv" || item.string("type") == "series"
        let about: String = [item.text("year"), series ? "Series" : "Film"].compactMap { $0 }.joined(separator: " · ")
        return Button {
            pickSeed(item)
        } label: {
            HStack(spacing: VeraSpace.sm) {
                Text(seedTitle(item))
                    .veraFont(.label)
                    .foregroundStyle(already ? Dx.quiet : Dx.text)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(about)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
                    .lineLimit(1)
            }
            .padding(.horizontal, VeraSpace.md)
            .frame(minHeight: VeraSize.touch)
            .contentShape(.rect)
        }
        .disabled(already || saving)
        .buttonStyle(VeraPressStyle(scale: 0.98))
    }

    private func pickSeed(_ item: JSON) {
        VeraHaptics.tick()
        seeds = Array((seeds + [item]).prefix(3))
        seedQuery = ""
        seedResults = []
        if seeds.count >= 3 { seedPickerOpen = false }
    }

    // MARK: - Collapsible Fine-tune drawer

    private var fineTuneSection: some View {
        VStack(alignment: .leading, spacing: VeraSpace.md) {
            fineTuneHead
            if fineTuneOpen {
                lengthPart
                discoveryPart
                subgenrePart
                avoidPart
                palettePart
                if adultUi.visible { adultRow }
            }
        }
    }

    private var fineTuneHead: some View {
        Button {
            VeraHaptics.tick()
            withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) { fineTuneOpen.toggle() }
        } label: {
            HStack {
                Text(fineTuneCount > 0 ? "Fine-tune (\(fineTuneCount))" : "Fine-tune (length, vibes, avoid)")
                    .veraFont(.card)
                    .foregroundStyle(Dx.text)
                Spacer()
                Image(systemName: fineTuneOpen ? "chevron.up" : "chevron.down")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Dx.muted)
                    .accessibilityHidden(true)
            }
            .frame(minHeight: VeraSize.touch)
            .contentShape(.rect)
        }
        .disabled(saving)
        .buttonStyle(VeraPressStyle(scale: 0.98))
    }

    private var lengthPart: some View {
        fineTuneGroup("Length") {
            ForEach([("any", "Any"), ("short", "Under 90m"), ("medium", "90–150m"), ("long", "> 150m")], id: \.0) { key, label in
                Chip(text: label, on: length == key) {
                    guard !saving else { return }
                    length = key
                }
            }
        }
    }

    private var discoveryChoice: String {
        if obscurity == "gems" { return "gems" }
        return rating >= 7.3 ? "acclaimed" : "balanced"
    }

    private var discoveryPart: some View {
        fineTuneGroup("Discovery") {
            ForEach([("balanced", "Balanced"), ("gems", "Hidden gems"), ("acclaimed", "Acclaimed 7.5+")], id: \.0) { key, label in
                Chip(text: label, on: discoveryChoice == key) { chooseDiscovery(key) }
            }
        }
    }

    private func chooseDiscovery(_ key: String) {
        guard !saving else { return }
        discoveryTouched = true
        obscurity = key == "gems" ? "gems" : "any"
        rating = key == "acclaimed" ? 7.5 : 0
    }

    private var subgenrePart: some View {
        fineTuneGroup("Sub-genres & Vibes (TMDB · AniList · TVDB)") {
            ForEach(SearchMoodCatalog.visibleSubgenres(kids: kids)) { sub in
                Chip(text: sub.label, on: subgenres.contains(sub.key)) { toggleSubgenre(sub.key) }
            }
        }
    }

    private func toggleSubgenre(_ key: String) {
        guard !saving else { return }
        if subgenres.contains(key) {
            subgenres.remove(key)
        } else if subgenres.count < 6 {
            subgenres.insert(key)
        }
    }

    @ViewBuilder
    private var avoidPart: some View {
        fineTuneGroup("Avoid") {
            ForEach(SearchMoodCatalog.avoidGenres, id: \.id) { id, label in
                avoidChip(id, label)
            }
        }
        field("Anything else to avoid? (optional)", example: "e.g. no gore, no slapstick", text: $avoidText, most: 80)
    }

    /** Red when it's on: these are kept out (Android's) */
    private func avoidChip(_ id: Int, _ label: String) -> some View {
        let on: Bool = excludeGenres.contains(id)
        return Button {
            guard !saving else { return }
            VeraHaptics.tick()
            if on { excludeGenres.remove(id) } else { excludeGenres.insert(id) }
        } label: {
            Text("No \(label)")
                .veraFont(.label)
                .foregroundStyle(on ? Dx.danger : Dx.text)
                .padding(.horizontal, VeraSpace.md + VeraSpace.hair)
                .frame(minHeight: VeraSize.chip)
                .background(on ? Dx.danger.opacity(0.2) : Dx.fill, in: .capsule)
                .overlay(Capsule().strokeBorder(on ? Dx.danger.opacity(0.45) : Color.clear))
                .frame(minHeight: VeraSize.touch)
                .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle())
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var palettePart: some View {
        VStack(alignment: .leading, spacing: 0) {
            fineTuneLabel("Color")
            SearchFlowLayout(spacing: VeraSpace.xs) {
                ForEach(SearchMoodSwatch.all) { swatchButton($0) }
            }
        }
    }

    private func swatchButton(_ swatch: SearchMoodSwatch) -> some View {
        let on: Bool = palette == swatch.key
        return Button {
            guard !saving else { return }
            VeraHaptics.tick()
            palette = swatch.key
        } label: {
            Circle()
                .fill(swatch.color)
                .frame(width: 28, height: 28)
                .overlay(Circle().strokeBorder(on ? Dx.ivory : Dx.borderStrong, lineWidth: on ? 2 : 1))
                .overlay {
                    if on {
                        Image(systemName: "checkmark")
                            .font(.system(size: 13, weight: .bold))
                            .foregroundStyle(Dx.ink)
                    }
                }
                .frame(width: VeraSize.touch, height: VeraSize.touch)
                .contentShape(.rect)
        }
        .disabled(saving)
        .buttonStyle(VeraPressStyle(scale: 0.94))
        .accessibilityLabel("\(swatch.name) colour")
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    /** This mood only: the viewer's own Include adult (18+) is in Settings */
    private var adultRow: some View {
        Toggle(isOn: Binding(get: { adultUi.checked }, set: { chooseAdultOnly($0) })) {
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text("Adult (18+) only")
                    .veraFont(.card)
                    .foregroundStyle(adultUi.enabled ? Dx.text : Dx.muted)
                Text(adultUi.caption)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)
            }
        }
        .tint(Dx.accent)
        .disabled(!adultUi.enabled)
    }

    private func chooseAdultOnly(_ on: Bool) {
        VeraHaptics.tick()
        moodAdultOnly = on
        moodAdultOnlyTouched = true
    }

    private func fineTuneGroup<Chips: View>(_ label: String, @ViewBuilder chips: () -> Chips) -> some View {
        VStack(alignment: .leading, spacing: VeraSpace.xs) {
            fineTuneLabel(label)
            SearchFlowLayout(spacing: VeraSpace.sm) { chips() }
        }
    }

    private func fineTuneLabel(_ text: String) -> some View {
        Text(text)
            .veraFont(.meta)
            .foregroundStyle(Dx.muted)
            .padding(.top, VeraSpace.xs)
    }

    // MARK: - State setup & submit

    private func populateFromEditing() {
        guard let editing else { return }
        prompt = editing.string("line")
        name = editing.string("name")
        let t = editing.string("type")
        type = (t == "movie" || t == "series" || t == "all") ? t : "all"
        length = initialLength
        obscurity = initialObscurity
        rating = initialRating
        subgenres = initialSubgenres
        excludeGenres = initialExclusions
        avoidText = initialAvoid
        palette = initialPalette
        seeds = initialSeeds
        moodAdultOnly = initialMoodAdultOnly
        fineTuneOpen = isEdit
    }

    private func seedKey(_ s: JSON) -> String {
        let m = (s.string("media") == "tv" || s.string("type") == "series") ? "tv" : "movie"
        let id = s.int("tmdbId") > 0 ? s.int("tmdbId") : s.int("id")
        return "\(m):\(id)"
    }

    private func buildOpts() -> JSON {
        var opts: JSON = ["type": type]
        if isEdit { opts["baseUpdatedAt"] = (editing?["updatedAt"] as? NSNumber)?.int64Value ?? 0 }
        if let includeAdult = adultUi.includeAdultForSave {
            opts["includeAdult"] = includeAdult
        }
        if length != initialLength { opts["length"] = length }
        if discoveryTouched && (!isEdit || obscurity != initialObscurity) { opts["obscurity"] = obscurity }
        if discoveryTouched && (!isEdit || rating != initialRating) { opts["rating"] = rating }
        if subgenres != initialSubgenres { opts["subgenres"] = Array(subgenres).sorted() }
        if excludeGenres != initialExclusions { opts["excludeGenres"] = Array(excludeGenres).sorted() }
        let trimmedAvoid = avoidText.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmedAvoid != initialAvoid.trimmingCharacters(in: .whitespacesAndNewlines) {
            opts["avoid"] = trimmedAvoid
        }
        if palette != initialPalette { opts["palette"] = palette }
        if seeds.map({ seedKey($0) }) != initialSeeds.map({ seedKey($0) }) {
            opts["seeds"] = seeds.prefix(3).map { savedSeed($0) }
        }
        return opts
    }

    private func savedSeed(_ seed: JSON) -> JSON {
        let id: Int = seed.int("tmdbId") > 0 ? seed.int("tmdbId") : seed.int("id")
        let media: String = seed.text("media") ?? (seed.string("type") == "series" ? "tv" : "movie")
        var kept: JSON = ["id": id, "media": media, "title": seedTitle(seed)]
        if let genres = seed["genreIds"] { kept["genreIds"] = genres }
        if let year = seed.text("year") { kept["year"] = year }
        return kept
    }

    private func submit() {
        guard canSubmit else { return }
        VeraHaptics.tick()
        saving = true
        error = nil
        let words = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let label = name.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            if isEdit { await saveEdit(words, label) } else { await create(words, label) }
            saving = false
        }
    }

    private func saveEdit(_ words: String, _ label: String) async {
        guard let id = editing?.text("id") else { return }
        var patch: JSON = buildOpts()
        patch["prompt"] = words
        if !label.isEmpty { patch["name"] = label }
        let done = await lane.updateMood(id: id, patch: patch, stremio: stremio)
        finish(error: done.error) { onSaved(nil, done.name) }
    }

    private func create(_ words: String, _ label: String) async {
        let done = await lane.createMood(prompt: words, name: label, type: type, opts: buildOpts(), kids: kids, stremio: stremio)
        finish(error: done.error) { if let id = done.moodId { onSaved(id, done.name) } }
    }

    private func finish(error said: String?, _ saved: () -> Void) {
        if let said {
            error = said
        } else {
            saved()
            dismiss()
        }
    }
}
