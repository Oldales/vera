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
        (length != "any" ? 1 : 0)
            + ((obscurity != "any" || rating >= 7.3) ? 1 : 0)
            + subgenres.count
            + excludeGenres.count
            + (avoidText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? 0 : 1)
            + (adultUi.countsAsActive ? 1 : 0)
    }

    private var canSubmit: Bool {
        !saving && (prompt.trimmingCharacters(in: .whitespacesAndNewlines).count >= 2 || !seeds.isEmpty || !subgenres.isEmpty)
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
                VStack(alignment: .leading, spacing: VeraSpace.md) {
                    Text(
                        isEdit
                            ? "Tweak the vibe, anchor titles, exclusions or sub-genres."
                            : aiEnabled
                                ? "Describe a vibe, try “like <title>” or “no horror” — Vera builds a multi-source shelf."
                                : "Describe a vibe, anchor titles, or exclusions to build a custom shelf."
                    )
                    .veraFont(.meta)
                    .foregroundStyle(Dx.muted)

                    TextField("", text: Binding(
                        get: { prompt },
                        set: { prompt = String($0.prefix(200)) }
                    ), prompt: .veraPrompt("What mood are you in?"), axis: .vertical)
                    .lineLimit(2...4)
                    .disabled(saving)
                    .veraField(vertical: VeraSpace.md)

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

                    TextField("", text: Binding(
                        get: { name },
                        set: { name = String($0.prefix(24)) }
                    ), prompt: .veraPrompt("Short label (optional)"))
                    .disabled(saving)
                    .veraField()

                    typeRow

                    seedsSection

                    if !kids, let descOn = descriptionSearch {
                        Toggle(isOn: Binding(
                            get: { descOn },
                            set: { next in
                                VeraHaptics.tick()
                                Task {
                                    error = await lane.setDescriptionSearch(next, stremio: stremio)
                                }
                            }
                        )) {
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

                    fineTuneSection

                    if let error, !error.isEmpty {
                        Text(error)
                            .veraFont(.small)
                            .foregroundStyle(Dx.danger)
                    }

                    Button {
                        submit()
                    } label: {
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
                .padding(.horizontal, VeraSpace.gutter)
                .padding(.vertical, VeraSpace.md)
            }
            .onScrollGeometryChange(for: CGFloat.self) { $0.contentSize.height } action: { _, height in
                guard height > 0 else { return }
                let rounded = ceil(height)
                if abs(rounded - (scrollHeight ?? 0)) >= 2 { scrollHeight = rounded }
            }
        }
        .interactiveDismissDisabled(saving)
        .onAppear { populateFromEditing() }
        .task(id: seedQuery) {
            let trimmed = seedQuery.trimmingCharacters(in: .whitespacesAndNewlines)
            guard seedPickerOpen, trimmed.count >= 2 else {
                seedResults = []
                seedLoading = false
                return
            }
            seedLoading = true
            try? await Task.sleep(for: .milliseconds(260))
            guard !Task.isCancelled else { return }
            seedResults = await lane.searchMoodSeeds(query: trimmed, kids: kids, stremio: stremio)
            seedLoading = false
        }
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
                ForEach(Array(seeds.enumerated()), id: \.offset) { _, s in
                    let title = s.text("title") ?? s.string("name")
                    let key = seedKey(s)
                    Chip(text: title, on: true, tail: .clear) {
                        guard !saving else { return }
                        seeds.removeAll { seedKey($0) == key }
                    }
                    .accessibilityLabel("Remove \(title)")
                }
                if seeds.count < 3 {
                    Chip(text: seedPickerOpen ? "Close search" : "+ Add title") {
                        guard !saving else { return }
                        seedPickerOpen.toggle()
                        if !seedPickerOpen {
                            seedQuery = ""
                            seedResults = []
                        }
                    }
                }
            }

            if seedPickerOpen && seeds.count < 3 {
                TextField("", text: Binding(
                    get: { seedQuery },
                    set: { seedQuery = String($0.prefix(60)) }
                ), prompt: .veraPrompt("Search a movie or series"))
                .disabled(saving)
                .veraField()

                if seedLoading {
                    Text("Searching TMDB…")
                        .veraFont(.meta)
                        .foregroundStyle(Dx.quiet)
                } else if !seedResults.isEmpty {
                    VStack(spacing: 0) {
                        ForEach(Array(seedResults.prefix(5).enumerated()), id: \.offset) { idx, item in
                            let rTitle = item.text("title") ?? item.string("name")
                            let rYear = item.text("year")
                            let rKind = (item.string("media") == "tv" || item.string("type") == "series") ? "Series" : "Film"
                            let already = seeds.contains { seedKey($0) == seedKey(item) }
                            if idx > 0 { Divider().overlay(Dx.hairline) }
                            Button {
                                guard !saving && !already else { return }
                                VeraHaptics.tick()
                                seeds = Array((seeds + [item]).prefix(3))
                                seedQuery = ""
                                seedResults = []
                                if seeds.count >= 3 { seedPickerOpen = false }
                            } label: {
                                HStack(spacing: VeraSpace.sm) {
                                    Text(rTitle)
                                        .veraFont(.label)
                                        .foregroundStyle(already ? Dx.quiet : Dx.text)
                                        .lineLimit(1)
                                        .frame(maxWidth: .infinity, alignment: .leading)
                                    Text([rYear, rKind].compactMap { $0 }.joined(separator: " · "))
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
                    }
                    .background(Dx.raised)
                    .veraCard(VeraRadius.control)
                }
            }
        }
    }

    // MARK: - Collapsible Fine-tune drawer

    private var fineTuneSection: some View {
        VStack(alignment: .leading, spacing: VeraSpace.md) {
            Button {
                VeraHaptics.tick()
                withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) {
                    fineTuneOpen.toggle()
                }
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

            if fineTuneOpen {
                // Length
                fineTuneLabel("Length")
                SearchFlowLayout(spacing: VeraSpace.sm) {
                    ForEach([("any", "Any"), ("short", "Under 90m"), ("medium", "90–150m"), ("long", "> 150m")], id: \.0) { k, label in
                        Chip(text: label, on: length == k) {
                            guard !saving else { return }
                            length = k
                        }
                    }
                }

                // Discovery
                fineTuneLabel("Discovery")
                SearchFlowLayout(spacing: VeraSpace.sm) {
                    ForEach([("balanced", "Balanced"), ("gems", "Hidden gems"), ("acclaimed", "Acclaimed 7.5+")], id: \.0) { k, label in
                        let on: Bool = {
                            switch k {
                            case "gems": return obscurity == "gems"
                            case "acclaimed": return obscurity != "gems" && rating >= 7.3
                            default: return obscurity != "gems" && rating < 7.3
                            }
                        }()
                        Chip(text: label, on: on) {
                            guard !saving else { return }
                            discoveryTouched = true
                            switch k {
                            case "gems": obscurity = "gems"; rating = 0
                            case "acclaimed": obscurity = "any"; rating = 7.5
                            default: obscurity = "any"; rating = 0
                            }
                        }
                    }
                }

                // Sub-genres & Vibes
                fineTuneLabel("Sub-genres & Vibes (TMDB · AniList · TVDB)")
                SearchFlowLayout(spacing: VeraSpace.sm) {
                    ForEach(SearchMoodCatalog.visibleSubgenres(kids: kids)) { sg in
                        let on = subgenres.contains(sg.key)
                        Chip(text: sg.label, on: on) {
                            guard !saving else { return }
                            if on {
                                subgenres.remove(sg.key)
                            } else if subgenres.count < 6 {
                                subgenres.insert(sg.key)
                            }
                        }
                    }
                }

                // Avoid
                fineTuneLabel("Avoid")
                SearchFlowLayout(spacing: VeraSpace.sm) {
                    ForEach(SearchMoodCatalog.avoidGenres, id: \.id) { gid, label in
                        let on = excludeGenres.contains(gid)
                        Chip(text: "No \(label)", on: on) {
                            guard !saving else { return }
                            if on { excludeGenres.remove(gid) } else { excludeGenres.insert(gid) }
                        }
                    }
                }
                TextField("", text: Binding(
                    get: { avoidText },
                    set: { avoidText = String($0.prefix(80)) }
                ), prompt: .veraPrompt("Anything else to avoid? (optional)"))
                .disabled(saving)
                .veraField()

                // Palette swatches
                fineTuneLabel("Color")
                SearchFlowLayout(spacing: VeraSpace.md) {
                    ForEach(SearchMoodSwatch.all) { swatch in
                        let on = palette == swatch.key
                        Button {
                            guard !saving else { return }
                            VeraHaptics.tick()
                            palette = swatch.key
                        } label: {
                            Circle()
                                .fill(swatch.color)
                                .frame(width: 28, height: 28)
                                .overlay {
                                    Circle().strokeBorder(on ? Dx.ivory : Dx.borderStrong, lineWidth: on ? 2 : 1)
                                }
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
                }

                // Per-mood Adult (18+) only switch
                if adultUi.visible {
                    Toggle(isOn: Binding(
                        get: { adultUi.checked },
                        set: { next in
                            VeraHaptics.tick()
                            moodAdultOnly = next
                            moodAdultOnlyTouched = true
                        }
                    )) {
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
            }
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
        if isEdit, let updatedAt = (editing?["updatedAt"] as? NSNumber)?.int64Value {
            opts["baseUpdatedAt"] = updatedAt
        }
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
        if seeds.map(seedKey) != initialSeeds.map(seedKey) {
            opts["seeds"] = seeds.prefix(3).map { s -> JSON in
                var entry: JSON = [
                    "id": s.int("tmdbId") > 0 ? s.int("tmdbId") : s.int("id"),
                    "media": s.text("media") ?? (s.string("type") == "series" ? "tv" : "movie"),
                    "title": s.text("title") ?? s.string("name"),
                ]
                if let gids = s["genreIds"] { entry["genreIds"] = gids }
                if let yr = s.text("year") { entry["year"] = yr }
                return entry
            }
        }
        return opts
    }

    private func submit() {
        guard canSubmit else { return }
        VeraHaptics.tick()
        saving = true
        error = nil
        var opts = buildOpts()
        let trimmedPrompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedName = name.trimmingCharacters(in: .whitespacesAndNewlines)

        Task {
            if isEdit, let editId = editing?.text("id") {
                opts["prompt"] = trimmedPrompt
                if !trimmedName.isEmpty { opts["name"] = trimmedName }
                let res = await lane.updateMood(id: editId, patch: opts, stremio: stremio)
                saving = false
                if let err = res.error {
                    error = err
                } else {
                    dismiss()
                    onSaved(nil, res.name)
                }
            } else {
                let res = await lane.createMood(prompt: trimmedPrompt, name: trimmedName, type: type, opts: opts, kids: kids, stremio: stremio)
                saving = false
                if let err = res.error {
                    error = err
                } else {
                    dismiss()
                    onSaved(res.moodId, res.name)
                }
            }
        }
    }
}
