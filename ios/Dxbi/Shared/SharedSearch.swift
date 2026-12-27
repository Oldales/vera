import Foundation

/** Search: typed words, and Browse's grids (lane 3) */
extension VeraShared {
    // MARK: - Typed words

    /**
     * The titles for `words`, best first, a split series merged into its longer show. The first ones come as soon as one
     * addon answers; ratings, genres and what's watched follow. `again`: Try again, or back online. Ask again for each
     * change of the words and leave the loop before: it waits out quick typing itself. `aiLists`: also ask the addons'
     * AI search lists, which can take 20 seconds (a setting on Android, off unless switched on).
     */
    func search(_ words: String, again: Bool = false, aiLists: Bool = false) -> AsyncStream<SearchFound> {
        listen("search", ["words": words, "again": again, "aiLists": aiLists]) { ($0 as? JSON).map(SearchFound.init) }
    }

    /** What's shown of `found` with these choices on: without what was hidden since, and nothing when another viewer is watching */
    func searchPage(_ found: SearchFound, _ choices: SearchChoices) async -> SearchPage {
        SearchPage(await ask("searchPage", ["found": found.raw, "choices": choices.fields]) as? JSON ?? [:])
    }

    /** "Close to what you typed", for words nothing was found for: at most three */
    func closeTo(_ words: String) async -> [Title] {
        (await ask("closeTo", ["words": words]) as? [Any])?.compactMap { ($0 as? JSON).map(Title.init) } ?? []
    }

    // MARK: - Browse

    /** A Browse of its own, from `start`, or nil: from where this viewer's Search was left */
    func browse(_ start: BrowseGrid? = nil) -> BrowseSession { BrowseSession(self, start) }

    /** The moods in the viewer's order, their own among them. `saved`: what `phone.veraMoodState` answers; nil: the built-in ones */
    func moods(_ saved: JSON?) async -> [SearchMood] {
        (await ask("moods", ["saved": saved]) as? [Any])?.compactMap { ($0 as? JSON).map(SearchMood.init) } ?? []
    }

    /** A mood was changed, or what its titles are found with: the grids kept for coming back to are forgotten */
    func moodsChanged() { tell("moodsChanged") }

    /** New releases, Hidden gems, Popular now and Top rated: those this account can load */
    func spotlights() async -> [SearchSpotlight] {
        (await ask("spotlights") as? [Any])?.compactMap { ($0 as? JSON).map(SearchSpotlight.init) } ?? []
    }

    /** The studios and networks on Search's first screen, for `type` "all", "movie" or "series" */
    func brands(_ type: String) async -> [SearchBrand] {
        (await ask("brands", ["type": type]) as? [Any])?.compactMap { ($0 as? JSON).map(SearchBrand.init) } ?? []
    }

    /** A mood's or genre's picture. `small`: the simpler drawing for a small size */
    func icon(_ name: String, small: Bool = false) async -> SearchIcon? {
        (await ask("icon", ["name": name, "small": small]) as? JSON).map(SearchIcon.init)
    }

    /** `icon`'s name for a genre */
    func genreIcon(_ genre: String) async -> String { await ask("genreIcon", ["name": genre]) as? String ?? "tvmovie" }

    /** Everything someone was in or made. `role`: "Actor", "Director"… */
    func grid(person id: Int?, name: String, role: String? = nil, photo: String? = nil) async -> BrowseGrid? {
        (await ask("personGrid", ["id": id, "name": name, "role": role, "photo": photo]) as? JSON).map(BrowseGrid.init)
    }

    /** A network's series, or a company's films and series */
    func grid(studio id: Int?, _ kind: TitleBrand.Kind, name: String, logo: String? = nil, country: String? = nil) async -> BrowseGrid? {
        (await ask("studioGrid", ["id": id, "kind": kind.rawValue, "name": name, "logo": logo, "country": country]) as? JSON).map(BrowseGrid.init)
    }

    /** See all of a Home row: its `discover` link, its name, and its addon's */
    func grid(row link: String, name: String, addon: String) async -> BrowseGrid? {
        (await ask("rowGrid", ["link": link, "name": name, "addon": addon]) as? JSON).map(BrowseGrid.init)
    }
}

// MARK: - Typed words

struct FoundTitle: Identifiable, Hashable {
    var title: Title
    /** "Season 7", on a longer show that stands in for one season's own listing */
    var label: String?
    /** The episode its page opens at, for the same */
    var openVideoId: String?
    var rating: Double?
    /** From TMDB, by name: what the genre choice goes by */
    var genres: [String]
    var id: String { title.type + ":" + title.id }

    init(_ o: JSON) {
        title = Title(o)
        label = o.text("label")
        openVideoId = o.text("openVideoId")
        rating = o.isNull("rating") ? nil : o.double("rating")
        genres = o.strings("tmdbGenres")
    }
}

struct SearchFound {
    enum State: String {
        /** Nothing to show yet */
        case loading
        /** There are titles; more can come (`waiting`) */
        case results
        /** Everyone answered, and nobody knows it */
        case empty
        /** Nobody answered */
        case failed
    }

    enum Facts: String { case none, loading, partial, done, failed }

    var words: String
    var state: State
    var titles: [FoundTitle]
    /** An addon is still looking */
    var waiting: Bool
    /** Only an addon's AI list is, which can take 20 seconds */
    var aiWaiting: Bool
    /** What there is isn't said to be all yet. An AI list isn't waited for */
    var holding: Bool { waiting && !aiWaiting }
    /** "IMDb suggestions didn't load.": after Try again, a source that still didn't */
    var missed: String?
    /** "2 addons couldn't search" */
    var notice: String?
    /** None of this profile's addons can search */
    var noAddons: Bool
    /** None of the returned titles match the words typed */
    var noneMatch: Bool
    /** How far the ratings and genres are */
    var facts: Facts
    /** As the engine gave it, to hand back */
    let raw: JSON

    init(_ o: JSON) {
        raw = o
        words = o.string("words")
        state = State(rawValue: o.string("state")) ?? .loading
        titles = o.objects("titles").map(FoundTitle.init)
        waiting = o.bool("waiting")
        aiWaiting = o.bool("aiWaiting")
        missed = o.text("missed")
        notice = o.text("notice")
        noAddons = o.bool("noAddons")
        noneMatch = o.bool("noneMatch")
        facts = Facts(rawValue: o.string("facts")) ?? .none
    }
}

/** What's chosen on typed results. A new search keeps only the order and Hide watched */
struct SearchChoices: Hashable {
    enum Order: String, CaseIterable {
        case best, rated, newest, oldest, az

        var label: String {
            switch self {
            case .best: "Best match"
            case .rated: "Highest rated"
            case .newest: "Newest"
            case .oldest: "Oldest"
            case .az: "A–Z"
            }
        }
    }

    /** What a tap on a genre goes through: only these, not these, either */
    enum Pick: Int { case only = 1, hidden = -1 }

    /** "all", "movie" or "series" */
    var type = "all"
    var order = Order.best
    /** Highest rated turned around */
    var reverse = false
    /** 1990 for the 1990s; 1900 for everything before 1930 */
    var decades: Set<Int> = []
    var genres: [String: Pick] = [:]
    /** At least this; 0: any */
    var rating = 0
    var hideWatched = false

    /** The filter button's number: the type and the order aren't in it */
    var count: Int { (decades.isEmpty ? 0 : 1) + genres.count + (rating > 0 ? 1 : 0) + (hideWatched ? 1 : 0) }

    var cleared: SearchChoices {
        var plain = SearchChoices()
        plain.type = type
        return plain
    }

    var fields: JSON {
        ["type": type, "sort": order.rawValue, "reverse": reverse, "decades": decades.sorted(), "genres": genres.mapValues(\.rawValue), "rating": rating, "hideWatched": hideWatched]
    }
}

struct SearchPage {
    /** The one shown large, when a name is just what was typed. It isn't in `titles` */
    var top: FoundTitle?
    var titles: [FoundTitle]
    /** How many Hide watched took out */
    var hiddenWatched: Int
    /** The genres to choose from, most titles first */
    var genres: [(name: String, count: Int)]

    var count: Int { titles.count + (top == nil ? 0 : 1) }

    init(_ o: JSON) {
        top = o.object("top").map(FoundTitle.init)
        titles = o.objects("titles").map(FoundTitle.init)
        hiddenWatched = o.int("hiddenWatched")
        genres = o.objects("genres").map { (name: $0.string("name"), count: $0.int("count")) }
    }
}

// MARK: - Browse

/** What a Browse grid shows: its list, and the choices on it. Change a choice and give it to `BrowseSession.show` */
struct BrowseGrid: Hashable {
    private(set) var fields: JSON

    init(_ fields: JSON) { self.fields = fields }

    /** "all", "movie" or "series". Use `BrowseSession.type` to change it: the genres have to follow */
    var type: String { fields.text("type") ?? "all" }
    /** The list it came from ("Cozy", "New releases", a person, a studio, a row); nil: plain Browse */
    var name: String? { fields.text("preset") }

    /** "popular", "votes", "newest", "rated" or "az" */
    var sort: String {
        get { fields.text("sort") ?? "popular" }
        set { fields["sort"] = newValue }
    }
    var reverse: Bool {
        get { fields.bool("reverse") }
        set { fields["reverse"] = newValue }
    }
    /** By the genre's id: 1 only these, -1 not these */
    var genres: [String: Int] {
        get { (fields.object("genres") ?? [:]).compactMapValues { ($0 as? NSNumber)?.intValue } }
        set { fields["genres"] = newValue }
    }
    /** 1990 for the 1990s; 1900 for everything before 1930 */
    var decades: [Int] {
        get { (fields["decades"] as? [Any] ?? []).compactMap { ($0 as? NSNumber)?.intValue ?? ($0 as? String).flatMap(Int.init) } }
        set { fields["decades"] = newValue }
    }
    /** "en", "ja"… */
    var languages: [String] {
        get { fields.strings("languages") }
        set { fields["languages"] = newValue }
    }
    /** At least this; 0: any */
    var rating: Int {
        get { fields.int("rating") }
        set { fields["rating"] = newValue }
    }
    /** "any", "short" (under 90 minutes), "medium" or "long" (over 150); films only */
    var length: String {
        get { fields.text("length") ?? "any" }
        set { fields["length"] = newValue }
    }
    var hideWatched: Bool {
        get { fields.isNull("hideWatched") || fields.bool("hideWatched") }
        set { fields["hideWatched"] = newValue }
    }
    var unreleased: Bool {
        get { fields.bool("unreleased") }
        set { fields["unreleased"] = newValue }
    }

    static func == (a: BrowseGrid, b: BrowseGrid) -> Bool { NSDictionary(dictionary: a.fields).isEqual(to: b.fields) }

    func hash(into hasher: inout Hasher) {
        hasher.combine(type)
        hasher.combine(name)
        hasher.combine(sort)
    }
}

struct BrowseState {
    var grid: BrowseGrid
    /** Nothing is chosen: Search's first screen shows, not a grid */
    var atHome: Bool
    /** The grid's name, the line under it, and its dot's colour (0xAARRGGBB) */
    var heading: (name: String, line: String, dot: UInt32?)
    var titles: [Title]
    var loading: Bool
    var more: Bool
    /** In words; the titles there already stay */
    var error: String?
    /** "About 1,200 titles"; nil while it isn't known */
    var count: String?
    /** How many Hide watched took out */
    var hidden: Int
    /** "all", "movie", "series": those this list has */
    var types: [String]
    /** The filter button's number */
    var choices: Int
    /** The genres to choose from for this type. `id` is what `BrowseGrid.genres` goes by */
    var genres: [(id: String, name: String)]
    /** One genre at a time: there's no TMDB key, or the list is an addon's own */
    var oneGenre: Bool
    /** There's a TMDB key: ratings, lengths and languages can be chosen */
    var keyed: Bool
    /** The order the titles are really in. The grid's own can be one that only TMDB has while TMDB doesn't answer */
    var order: (sort: String, reverse: Bool)
    /** The type and order `BrowseSession.reset` goes back to */
    var opened: (type: String, sort: String)
    /** What `BrowseSession.leaveList` leads to ("Browse"); nil when there's no list to leave */
    var leaveTo: String?
    /** The day a title comes out ("2027-03-14"), by "type:id" */
    var released: [String: String]

    init(_ o: JSON) {
        let shown = BrowseGrid(o.object("grid") ?? [:])
        grid = shown
        atHome = o.bool("atHome")
        let head = o.object("heading") ?? [:]
        heading = (name: head.string("title"), line: head.string("line"), dot: (head["dot"] as? NSNumber)?.uint32Value)
        let rows: [JSON] = o.objects("titles")
        titles = rows.map(Title.init)
        var days: [String: String] = [:]
        for row in rows { days[row.string("type") + ":" + row.string("id")] = row.text("released") }
        released = days
        loading = o.bool("loading")
        more = o.bool("more")
        error = o.text("error")
        count = o.text("count")
        hidden = o.int("hidden")
        types = o.strings("types")
        choices = o.int("choices")
        genres = o.objects("genres").map { (id: $0.string("id"), name: $0.string("name")) }
        keyed = o.bool("keyed")
        oneGenre = o.bool("oneGenre")
        let by = o.object("order")
        order = (sort: by?.text("sort") ?? shown.sort, reverse: by?.bool("reverse") ?? shown.reverse)
        let first = o.object("opened")
        opened = (type: first?.text("type") ?? shown.type, sort: first?.text("sort") ?? shown.sort)
        leaveTo = o.text("leaveTo")
    }
}

/**
 * One Browse: a Search tab keeps one, and a grid opened from a title page has its own. It's on while `states` is read, once;
 * coming back to a list it had shows its pages at once. Another viewer opening Vera ends it: make a new one then.
 */
final class BrowseSession {
    private let id = UUID().uuidString
    private let shared: VeraShared
    let states: AsyncStream<BrowseState>

    init(_ shared: VeraShared, _ start: BrowseGrid?) {
        self.shared = shared
        // (the engine doesn't read the name: a made-up account can answer by it)
        states = shared.listen("browse", ["session": id, "grid": start?.fields, "name": start?.name]) { ($0 as? JSON).map(BrowseState.init) }
    }

    /** Another list, or the same with other choices */
    func show(_ grid: BrowseGrid) { act("show", ["grid": grid.fields]) }
    /** All, Films or Series, with the choices that exist there too */
    func type(_ type: String) { act("type", ["type": type]) }
    /** Reset in the filter sheet: the choices off, the list stays */
    func reset() { act("reset") }
    /** The list's own chip taken off: plain Browse with the choices kept */
    func leaveList() { act("leaveList") }
    /** Back to Search's first screen */
    func home() { act("home") }
    /** The next page. Nothing once `states` says there's no more, which it also does after three empty pages in a row */
    func more() { act("more") }
    func retry() { act("retry") }

    private func act(_ what: String, _ args: [String: Any?] = [:]) {
        shared.tell("browse", args.merging(["session": id, "do": what]) { old, _ in old })
    }
}

struct SearchMood: Identifiable, Hashable {
    var id: String
    var name: String
    var line: String
    /** For `icon` */
    var icon: String
    /** 0xAARRGGBB: the drawing's colour, and what it's on */
    var light: UInt32
    var ground: UInt32
    /** The viewer's own */
    var custom: Bool
    var favorite: Bool
    /** It has a row on Home */
    var pinned: Bool
    /** Whether this mood has films and/or series (Pin sheet disables unsupported types) */
    var supportsMovies: Bool
    var supportsSeries: Bool
    var grid: BrowseGrid

    init(_ o: JSON) {
        id = o.string("id")
        name = o.string("name")
        line = o.string("line")
        icon = o.string("icon")
        light = o.colour("light")
        ground = o.colour("ground")
        custom = o.bool("custom")
        favorite = o.bool("favorite")
        pinned = o.bool("pinned")
        supportsMovies = o.isNull("supportsMovies") ? true : o.bool("supportsMovies")
        supportsSeries = o.isNull("supportsSeries") ? true : o.bool("supportsSeries")
        grid = BrowseGrid(o.object("grid") ?? [:])
    }
}

struct SearchSpotlight: Identifiable, Hashable {
    /** "new", "gems", "popular" or "rated" */
    var id: String
    var name: String
    var line: String
    var dark: UInt32
    var light: UInt32
    var grid: BrowseGrid
    /** What the page is asked with for the card's posters, without a type */
    var filter: BrowseGrid

    init(_ o: JSON) {
        id = o.string("id")
        name = o.string("name")
        line = o.string("line")
        filter = BrowseGrid(o.object("filter") ?? [:])
        dark = o.colour("dark")
        light = o.colour("light")
        grid = BrowseGrid(o.object("grid") ?? [:])
    }
}

struct SearchBrand: Identifiable, Hashable {
    var id: String
    var name: String
    var line: String
    var network: Bool
    var logo: String
    /** Draw the logo white: it's dark on its own */
    var whiteLogo: Bool
    var ground: UInt32
    var light: UInt32
    var grid: BrowseGrid

    init(_ o: JSON) {
        id = o.string("id")
        name = o.string("name")
        line = o.string("line")
        network = o.bool("network")
        logo = o.string("logo")
        whiteLogo = o.bool("whiteLogo")
        ground = o.colour("ground")
        light = o.colour("light")
        grid = BrowseGrid(o.object("grid") ?? [:])
    }
}

/** A drawing on a 24 × 24 square, as SVG paths */
struct SearchIcon: Hashable {
    /** Filled softly, under the lines */
    var fill: [String]
    /** Drawn as lines, `stroke` wide */
    var line: [String]
    /** Filled fully, on top */
    var solid: [String]
    var stroke: Double

    init(_ o: JSON) {
        fill = o.strings("fill")
        line = o.strings("line")
        solid = o.strings("solid")
        stroke = o.double("stroke")
    }
}

private extension Dictionary where Key == String, Value == Any {
    /** 0xAARRGGBB */
    func colour(_ key: String) -> UInt32 { (self[key] as? NSNumber)?.uint32Value ?? 0 }
}
