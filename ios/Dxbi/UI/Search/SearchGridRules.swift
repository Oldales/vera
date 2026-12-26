import Foundation

/** One of the viewer's own choices, as a chip, and the grid without it */
struct SearchGridChip: Identifiable {
    var id: String
    var label: String
    var without: BrowseGrid
}

/** An order a grid can be in, and what it's called each way round */
struct SearchGridSort: Identifiable, Hashable {
    var id: String
    var label: String
    var down: String
    var up: String

    func way(_ reverse: Bool) -> String { reverse ? up : down }

    static let all: [SearchGridSort] = [
        SearchGridSort(id: "popular", label: "Popular", down: "Most popular first", up: "Least popular first"),
        SearchGridSort(id: "votes", label: "Most watched", down: "Most watched first", up: "Least watched first"),
        SearchGridSort(id: "newest", label: "Newest", down: "Newest first", up: "Oldest first"),
        SearchGridSort(id: "rated", label: "Highest rated", down: "Highest first", up: "Lowest first"),
        SearchGridSort(id: "az", label: "Title", down: "A to Z", up: "Z to A"),
    ]

    /** Without a TMDB key only what the addons' own lists can do */
    static func offered(keyed: Bool) -> [SearchGridSort] {
        keyed ? all : all.filter { $0.id == "popular" || $0.id == "newest" }
    }

    static func of(_ id: String) -> SearchGridSort { all.first { $0.id == id } ?? all[0] }
}

/** What can be chosen besides genres and decades, by the words the page knows it by */
enum SearchGridWords {
    static let types: [(id: String, label: String)] = [(id: "all", label: "All"), (id: "movie", label: "Films"), (id: "series", label: "Series")]
    static let ratings: [Int] = [0, 6, 7, 8]
    static let languages: [(id: String, label: String)] = [
        (id: "en", label: "English"), (id: "ja", label: "Japanese"), (id: "ko", label: "Korean"), (id: "other", label: "Other"),
    ]
    static let lengths: [(id: String, label: String)] = [
        (id: "any", label: "Any"), (id: "short", label: "Under 90 min"), (id: "medium", label: "90–150 min"), (id: "long", label: "Over 150 min"),
    ]

    static func rating(_ value: Int) -> String { value == 0 ? "Any" : "\(value)+" }
    static func language(_ id: String) -> String { languages.first { $0.id == id }?.label ?? id }
    static func length(_ id: String) -> String { lengths.first { $0.id == id }?.label ?? "Length" }

    /** The tabs over a grid; none when there's nothing to choose between */
    static func tabs(_ here: [String]) -> [(id: String, label: String)] {
        here.count > 1 ? types.filter { here.contains($0.id) } : []
    }
}

/**
 * The choices on a Browse grid, by the same rules as Android's (`SearchSessionReducer.kt`, `SearchGridUi.kt`, `VeraSearchSheet.kt`).
 * What they do to the titles is the engine's.
 */
extension BrowseGrid {
    /** What a tap on a genre leads to */
    typealias Pick = SearchChoices.Pick

    /** The addon's list a Home row shows */
    var ownList: String? { fields.object("base")?.text("catalog") }
    /** An addon's list: TMDB's filters don't apply to it, and it can't be turned around */
    var addonList: Bool { fields.text("catalog") != nil }
    var person: String? { fields.object("person")?.text("name") }

    func with(_ change: (inout JSON) -> Void) -> BrowseGrid {
        var next: JSON = fields
        change(&next)
        return BrowseGrid(next)
    }

    func pick(_ genre: String) -> Pick? { genres[genre].flatMap(Pick.init(rawValue:)) }

    /** From this type's genres, or the name it came with from another type */
    func genreName(_ id: String, _ known: [(id: String, name: String)]) -> String? {
        known.first { $0.id == id }?.name ?? fields.object("genreNames")?.text(id)
    }

    /** The chosen ones, in the order of the list; those it doesn't have come last */
    func chosenGenres(_ known: [(id: String, name: String)]) -> [String] {
        let chosen: [String: Int] = genres
        let listed: [String] = known.map(\.id).filter { chosen[$0] != nil }
        return listed + chosen.keys.filter { !listed.contains($0) }.sorted()
    }

    // MARK: - What is on

    /** The filter button's number (Android's `searchChoiceCount`) */
    var choiceCount: Int {
        var n: Int = decades.isEmpty ? 0 : 1
        n += languages.count
        if rating > 0 { n += 1 }
        if length != "any" { n += 1 }
        if !hideWatched { n += 1 }
        if unreleased { n += 1 }
        n += genres.count
        if addonList && name == nil { n += 1 }
        if fields.object("person") != nil { n += 1 }
        return n
    }

    /** Reset has something to do */
    func changed(from opened: (type: String, sort: String)) -> Bool {
        choiceCount > 0 || reverse || type != opened.type || sort != opened.sort
    }

    /** The same list with the same choices, whatever else the engine keeps in it */
    func sameChoices(as other: BrowseGrid) -> Bool {
        type == other.type && sort == other.sort && reverse == other.reverse && genres == other.genres
            && Set(decades) == Set(other.decades) && Set(languages) == Set(other.languages)
            && rating == other.rating && length == other.length
            && hideWatched == other.hideWatched && unreleased == other.unreleased
            && name == other.name
    }

    func chips(_ known: [(id: String, name: String)]) -> [SearchGridChip] {
        var out: [SearchGridChip] = []
        func add(_ id: String, _ label: String, _ change: (inout BrowseGrid) -> Void) {
            var next: BrowseGrid = self
            change(&next)
            out.append(SearchGridChip(id: id, label: label, without: next))
        }
        for id in chosenGenres(known) {
            let label: String = genreName(id, known) ?? id
            add("genre:" + id, pick(id) == .hidden ? "Not " + label : label) { $0.genres[id] = nil }
        }
        if let span = SearchDecades.chipLabel(for: Set(decades)) { add("decades", span) { $0.decades = [] } }
        for id in languages {
            add("language:" + id, SearchGridWords.language(id)) { $0.languages = $0.languages.filter { $0 != id } }
        }
        if rating > 0 { add("rating", SearchGridWords.rating(rating)) { $0.rating = 0 } }
        if length != "any" { add("length", SearchGridWords.length(length)) { $0.length = "any" } }
        if !hideWatched { add("watched", "Showing watched") { $0.hideWatched = true } }
        if unreleased { add("unreleased", "Not out yet") { $0.unreleased = false } }
        if let person { add("person", person) { $0 = $0.with { $0["person"] = nil } } }
        if addonList && name == nil { add("catalog", "Catalog") { $0 = $0.with { $0["catalog"] = nil } } }
        return out
    }

    /** The Genres line in the sheet: "Horror, not Comedy" */
    func genreLine(_ known: [(id: String, name: String)]) -> String {
        let names: [String] = chosenGenres(known).compactMap { id in
            guard let name = genreName(id, known) else { return nil }
            return pick(id) == .hidden ? "not " + name : name
        }
        let line: String = names.joined(separator: ", ")
        return line.isEmpty ? "Any" : line.prefix(1).uppercased() + line.dropFirst()
    }

    /** A genre asked for that this type hasn't got, when nothing matches: what to say about it */
    func missingGenre(_ known: [(id: String, name: String)]) -> String? {
        let names: JSON = fields.object("genreNames") ?? [:]
        let gone: String? = genres.keys.sorted().first { pick($0) == .only && names.text($0) != nil && !known.map(\.id).contains($0) }
        guard let gone, let genre = names.text(gone) else { return nil }
        switch type {
        case "series": return "Series have no \(genre) genre"
        case "all": return "\(genre) is a series genre: it's on Series"
        default: return "Films have no \(genre) genre"
        }
    }

    // MARK: - Changing them

    /** Clear all: the choices go; the list, its type and its order stay */
    func cleared(sort: String) -> BrowseGrid {
        with {
            $0["genres"] = JSON()
            $0["genreNames"] = nil
            $0["decades"] = [Int]()
            $0["languages"] = [String]()
            $0["rating"] = 0
            $0["length"] = "any"
            $0["hideWatched"] = true
            $0["unreleased"] = false
            $0["reverse"] = false
            $0["sort"] = sort
            $0["person"] = nil
            if ownList == nil { $0["catalog"] = nil }
        }
    }

    /** A genre tapped. `one`: only one at a time; else only it, not it, either */
    func tapped(genre id: String, one: Bool) -> BrowseGrid {
        var next: [String: Int] = genres
        if one {
            next = pick(id) == nil ? [id: Pick.only.rawValue] : [:]
        } else {
            switch pick(id) {
            case nil: next[id] = Pick.only.rawValue
            case .only: next[id] = Pick.hidden.rawValue
            case .hidden: next[id] = nil
            }
        }
        return with {
            $0["genres"] = next
            // (TMDB's genres aren't an addon's list's)
            if ownList == nil { $0["catalog"] = nil }
        }
    }

    func toggled(language id: String) -> BrowseGrid {
        var next: BrowseGrid = self
        next.languages = languages.contains(id) ? languages.filter { $0 != id } : languages + [id]
        return next
    }

    /** The chosen order can be tapped again to turn it around */
    func turns(keyed: Bool) -> Bool { keyed && !addonList }

    /** An order tapped, with `shown` the one on screen. nil: nothing happens */
    func tapped(sort id: String, shown: String, keyed: Bool) -> BrowseGrid? {
        let again: Bool = id == shown
        if again && !turns(keyed: keyed) { return nil }
        var next: BrowseGrid = with { fields in
            // (a mood's row on Home is ordered for this viewer until they choose an order themselves)
            guard var base = fields.object("base"), var mood = base.object("mood") else { return }
            mood["rankForYou"] = nil
            base["mood"] = mood
            fields["base"] = base
        }
        next.reverse = again ? !reverse : false
        if !again { next.sort = id }
        return next
    }

    /** This list for another type, unless it's one that is only for its own (`presetFrom`) */
    func opened(at type: String) -> BrowseGrid {
        guard fields.text("presetFrom") == nil else { return self }
        return with { $0["type"] = type }
    }
}

extension Title {
    /** A film and a series can have the same id */
    var gridKey: String { type + ":" + id }
}
