import SwiftUI

/** Filter & Sort for a Browse grid (Android's `SearchSheet`). Each change shows behind the sheet at once */
struct SearchGridSheet: View {
    var model: SearchGridModel
    var tab: SearchSheetTab

    var body: some View {
        SearchChoicesSheet(tab: tab) {
            SearchGridFilters(model: model)
        } sort: {
            SearchGridOrders(model: model)
        } foot: {
            SearchGridFoot(model: model)
        }
    }
}

private struct SearchGridFoot: View {
    var model: SearchGridModel

    private var text: String {
        if let count = model.state?.count { return "\(count) · changes apply live" }
        return model.state?.error == nil && !model.failed ? "Counting… · changes apply live" : "Changes apply live"
    }

    var body: some View {
        SearchSheetFoot(text: text, changed: model.changed) { model.reset() }
    }
}

// MARK: - Filter

private struct SearchGridFilters: View {
    var model: SearchGridModel

    private var grid: BrowseGrid { model.grid }
    /** TMDB's own filters: not without its key, and not on an addon's list */
    private var full: Bool { model.keyed && !grid.addonList }
    private var hasGenres: Bool { grid.ownList == nil || !model.genres.isEmpty }

    var body: some View {
        if full {
            ratings
            SearchDecadesGroup(decades: Set(grid.decades)) { next in model.change { $0.decades = next.sorted() } }
            languages
            if grid.type == "movie" { length }
        } else {
            Text(model.keyed ? "An addon's own list: the other filters don't apply to it" : "Add a TMDB key in Vera settings for more filters")
                .veraFont(.small)
                .foregroundStyle(Dx.muted)
                .padding(.vertical, VeraSpace.lg)
        }
        SearchSheetSwitch(label: "Hide what I've watched", line: "Just for this profile", on: grid.hideWatched) { on in
            model.change { $0.hideWatched = on }
        }
        if full {
            SearchSheetSwitch(label: "Include unreleased", line: "With its release date", on: grid.unreleased) { on in
                model.change { $0.unreleased = on }
            }
        }
        if hasGenres { genres }
    }

    private var ratings: some View {
        SearchSheetGroup(label: "Minimum rating", first: true) {
            SearchFlowLayout(spacing: VeraSpace.sm) {
                ForEach(SearchGridWords.ratings, id: \.self) { value in
                    Chip(text: SearchGridWords.rating(value), on: grid.rating == value) { model.change { $0.rating = value } }
                }
            }
        }
    }

    private var languages: some View {
        SearchSheetGroup(label: "Languages") {
            SearchFlowLayout(spacing: VeraSpace.sm) {
                ForEach(SearchGridWords.languages, id: \.id) { language in
                    Chip(text: language.label, on: grid.languages.contains(language.id)) {
                        model.choose(grid.toggled(language: language.id))
                    }
                }
            }
        }
    }

    private var lengthChoice: Binding<String> {
        Binding(get: { grid.length }, set: { next in model.change { $0.length = next } })
    }

    @ViewBuilder
    private var length: some View {
        Divider().overlay(Dx.hairline)
        HStack(spacing: VeraSpace.sm) {
            Text("Length").veraFont(.body).foregroundStyle(Dx.text)
            Spacer(minLength: VeraSpace.sm)
            Menu {
                Picker("Length", selection: lengthChoice) {
                    ForEach(SearchGridWords.lengths, id: \.id) { item in Text(item.label).tag(item.id) }
                }
            } label: {
                ChipFace(text: SearchGridWords.length(grid.length), tail: .menu)
            }
            .accessibilityLabel("Length: \(SearchGridWords.length(grid.length))")
        }
        .frame(minHeight: 56)
    }

    @ViewBuilder
    private var genres: some View {
        Divider().overlay(Dx.hairline)
        NavigationLink {
            SearchGridGenres(model: model)
        } label: {
            SearchGenresLine(value: grid.genreLine(model.genres))
        }
        .buttonStyle(VeraPressStyle(scale: 0.98))
    }
}

/** The genres, in the sheet */
private struct SearchGridGenres: View {
    var model: SearchGridModel

    private var one: Bool { model.state?.oneGenre ?? false }

    var body: some View {
        VStack(spacing: 0) {
            ScrollView {
                VStack(alignment: .leading, spacing: 0) { list }
                    .padding(.horizontal, VeraSpace.gutter)
                    .padding(.bottom, VeraSpace.sm)
            }
            SearchGridFoot(model: model)
        }
        .background(Dx.surface.ignoresSafeArea())
        .navigationTitle("Genres")
        .navigationBarTitleDisplayMode(.inline)
    }

    @ViewBuilder
    private var list: some View {
        if model.genres.isEmpty {
            Loading(text: "Getting genres…")
        } else {
            Text(one ? "Tap one to show only that genre" : "Tap: only · again: hide · again: off")
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
                .padding(.top, VeraSpace.md)
                .padding(.bottom, VeraSpace.xs)
            ForEach(model.genres, id: \.id) { genre in row(genre.id, genre.name) }
        }
    }

    private func row(_ id: String, _ name: String) -> some View {
        let pick: SearchChoices.Pick? = model.grid.pick(id)
        let words: String? = pick == .only ? "Only" : pick == .hidden ? "Hidden" : nil
        return SearchGenreRow(name: name, pick: pick, one: one, note: one ? nil : words) { model.choose(genre: id) }
    }
}

// MARK: - Sort

private struct SearchGridOrders: View {
    var model: SearchGridModel

    var body: some View {
        let turns: Bool = model.grid.turns(keyed: model.keyed)
        ForEach(SearchGridSort.offered(keyed: model.keyed)) { sort in row(sort, turns) }
        if turns {
            Text("Tap the chosen one again to turn it around")
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
                .padding(.top, VeraSpace.md)
        }
    }

    private func row(_ sort: SearchGridSort, _ turns: Bool) -> some View {
        let order: (sort: String, reverse: Bool) = model.order
        return SearchSortRow(
            label: sort.label,
            on: order.sort == sort.id,
            turns: turns,
            reversed: order.reverse,
            way: sort.way(order.reverse)
        ) {
            model.choose(sort: sort.id)
        }
    }
}
