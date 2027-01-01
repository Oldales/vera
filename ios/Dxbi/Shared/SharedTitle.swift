import Foundation

/** The title page (lane 2) */
extension VeraShared {
    /**
     * A title's details from the addons themselves, sooner than the page has them: first as this viewer last saw it, then
     * the addons' answer, then with missing episode pictures filled in. What the viewer watched and where they left off is
     * the page's to say (`stremio.details`).
     */
    func details(_ type: String, _ id: String) -> AsyncStream<Details> {
        listen("details", ["type": type, "id": id]) { ($0 as? JSON).map(Details.init) }
    }

    /** Writers, awards, cast with photos, networks and studios, posters for the top of the page, and the release */
    func about(_ type: String, _ id: String) async -> TitleAbout? {
        (await ask("about", ["type": type, "id": id]) as? JSON).map(TitleAbout.init)
    }

    /** Scores first, then the critics' and viewers' reviews */
    func reviews(_ type: String, _ id: String) -> AsyncStream<Reviews> {
        listen("reviews", ["type": type, "id": id]) { ($0 as? JSON).map(Reviews.init) }
    }

    /** More Like This, the title's own collection, and its trailers */
    func more(_ type: String, _ id: String) async -> MoreLike? {
        (await ask("more", ["type": type, "id": id]) as? JSON).map(MoreLike.init)
    }

    /** The trailers and extras on their own: well before `more` */
    func trailers(_ type: String, _ id: String) async -> [TitleClip]? {
        (await ask("trailers", ["type": type, "id": id]) as? [Any])?.compactMap { ($0 as? JSON).map(TitleClip.init) }
    }

    /**
     * A season pack (type "other"): its files as seasons and episodes, read from their names and folders. Specials are season
     * 0 and come last. nil when it couldn't be read
     */
    func pack(_ videos: [Video]) async -> [PackFile]? {
        let asked = videos.map { Self.object(["id": $0.id, "title": $0.title, "season": $0.season, "episode": $0.episode]) }
        return (await ask("pack", ["videos": asked]) as? [Any])?.compactMap { ($0 as? JSON).map(PackFile.init) }
    }

    /** `videos` with names and pictures their addon left out (TVDB, with a key). As they were when there are none */
    func filled(_ videos: [Video], of id: String) async -> [Video] {
        let asked = videos.map { video -> JSON in
            Self.object(["id": video.id, "title": video.title, "season": video.season, "episode": video.episode, "thumbnail": video.thumbnail, "released": video.released])
        }
        guard let found = await ask("filled", ["id": id, "videos": asked]) as? JSON else { return videos }
        return videos.map { video in
            guard let new = found.object(video.id) else { return video }
            var video = video
            video.title = new.text("title") ?? video.title
            video.thumbnail = new.text("thumbnail") ?? video.thumbnail
            return video
        }
    }

    /**
     * Whether series `id` is a season of a longer show some catalogs also list on its own, whose page opens instead.
     * `wait: false` answers from what is known already, so a page is never held back for the network.
     */
    func split(_ id: String, wait: Bool = true) async -> SplitAnswer {
        SplitAnswer(await ask("split", ["id": id, "wait": wait]) as? JSON ?? [:])
    }

    /** The split series' own episode behind a longer show's episode `videoId`: some addons only have streams for that one */
    func splitEpisode(of show: String, _ videoId: String) async -> SplitEpisode? {
        guard let o = await ask("splitEpisode", ["id": show, "videoId": videoId]) as? JSON, let id = o.text("id"), let video = o.text("videoId") else { return nil }
        return SplitEpisode(id: id, videoId: video)
    }

    /** "In theaters · Digital Jan 4": nil when a film is simply out. `streams` nil: not asked for yet; `settled`: all addons answered */
    func releaseBadge(_ about: TitleAbout, streams: [StreamOption]?, settled: Bool) async -> ReleaseBadge? {
        guard let release = about.release else { return nil }
        return (await ask("releaseBadge", ["release": release, "streams": Self.signals(streams), "settled": settled]) as? JSON).map(ReleaseBadge.init)
    }

    private static func signals(_ streams: [StreamOption]?) -> [JSON]? {
        streams.map { $0.map { ["source": $0.source, "clip": $0.clip, "pending": $0.pending] as JSON } }
    }

    /** "Coming Jan 9", for where Play is when a title isn't out (VeraTitleMetadata.comingWhen). nil: it has Play */
    func coming(_ details: Details, type: String, status: String?, about: TitleAbout?, streams: [StreamOption]?, settled: Bool) async -> String? {
        let series = type != "movie"
        let episodes = details.videos.map { Self.object(["season": $0.season, "released": $0.released, "upcoming": $0.upcoming]) }
        return await ask("coming", [
            "type": type, "status": status ?? (series ? about?.status : nil), "released": details.released ?? about?.released,
            "year": details.title?.year, "episodes": episodes, "release": about?.release, "streams": Self.signals(streams), "settled": settled,
        ]) as? String
    }

    /** The streams a list shows, in order. `quality` ("4K") and `provider` nil: any; `ready`: only those that start at once */
    func sorted(_ streams: [StreamOption], by order: StreamOrder, quality: String? = nil, provider: String? = nil, ready: Bool = false) async -> [StreamOption] {
        let asked = streams.map { s -> JSON in
            ["index": s.index, "provider": s.provider, "instant": s.instant, "res": s.res, "hdr": s.hdr, "dv": s.dv, "size": s.size, "seeds": s.seeds,
             "source": s.source, "veraRank": s.veraRank, "veraPrefer": s.veraPrefer]
        }
        guard let sorted = await ask("sorted", ["streams": asked, "by": order.rawValue, "quality": quality, "provider": provider, "ready": ready]) as? [Any] else { return streams }
        let byIndex = Dictionary(streams.map { ($0.index, $0) }, uniquingKeysWith: { first, _ in first })
        return sorted.compactMap { ($0 as? NSNumber).flatMap { byIndex[$0.intValue] } }
    }

    /** Someone in a title, by TMDB's id when it's known */
    func person(_ ref: PersonRef) async -> PersonInfo? {
        (await ask("person", ["id": ref.id, "name": ref.name]) as? JSON).map(PersonInfo.init)
    }

    /** A network or a production company */
    func studio(_ kind: TitleBrand.Kind, id: Int?, name: String) async -> StudioInfo? {
        (await ask("studio", ["kind": kind.rawValue, "id": id, "name": name]) as? JSON).map(StudioInfo.init)
    }

    static func object(_ fields: [String: Any?]) -> JSON { fields.compactMapValues { $0 } }
}

/** Where a file of a season pack belongs */
struct PackFile: Equatable {
    var id: String
    var season: Int?
    var episode: Int?

    init(_ o: JSON) {
        id = o.string("id")
        season = o.isNull("season") ? nil : o.int("season")
        episode = o.isNull("episode") ? nil : o.int("episode")
    }
}

struct TitlePerson: Identifiable, Hashable {
    var name: String
    var character: String?
    var photo: String?
    var tmdb: Int?
    var id: String { "\(tmdb.map(String.init) ?? name):\(character ?? "")" }

    init(_ o: JSON) {
        name = o.string("name")
        character = o.text("character")
        photo = o.text("photo")
        tmdb = o.isNull("id") ? nil : o.int("id")
    }
}

/** A pill under the story: a network or a production company */
struct TitleBrand: Identifiable, Hashable {
    enum Kind: String { case network, company }
    var tmdb: Int?
    var kind: Kind
    var name: String
    var logo: String?
    var id: String { kind.rawValue + name }

    init(_ o: JSON) {
        tmdb = o.isNull("id") ? nil : o.int("id")
        kind = o.string("kind") == "network" ? .network : .company
        name = o.string("name")
        logo = o.text("logo")
    }
}

struct TitleAbout {
    /** A tall picture with no words on it, for the top of the page. `thumb`: a small copy to look at first */
    struct Poster: Hashable {
        var url: String
        var thumb: String
    }

    var writers: [String]
    var creators: [String]
    /** The people behind it with photos: a film's directors, a series' creators */
    var directorPeople: [TitlePerson]
    var creatorPeople: [TitlePerson]
    var cast: [TitlePerson]
    var status: String?
    var released: String?
    var country: String?
    var awards: String?
    var certification: String?
    var tmdbScore: String?
    var logo: String?
    var anime: Bool
    /** Best first */
    var heroPosters: [Poster]
    /** TMDB's poster file names ("abc.jpg"), and whether each has words on it */
    var wordedPosters: [String: Bool]
    /** By season number */
    var seasonPosters: [Int: String]
    /** "Network", "Networks", "Studio" or "Production", and what's under it. At most four */
    var brandsHeading: String
    var brands: [TitleBrand]
    /** A film's release dates, for `releaseBadge` */
    var release: JSON?

    init(_ o: JSON) {
        let people = { (key: String) in o.objects(key).map(TitlePerson.init) }
        writers = o.strings("writers")
        creators = o.strings("creators")
        directorPeople = people("directorItems")
        creatorPeople = people("creatorItems")
        cast = people("cast")
        status = o.text("status")
        released = o.text("released")
        country = o.text("country")
        awards = o.text("awards")
        certification = o.text("certification")
        tmdbScore = o.text("tmdbScore")
        logo = o.text("logo")
        anime = o.bool("anime")
        heroPosters = o.objects("heroPosters").map { Poster(url: $0.string("url"), thumb: $0.text("thumb") ?? $0.string("url")) }
        wordedPosters = (o.object("posterText") ?? [:]).compactMapValues { ($0 as? NSNumber)?.boolValue }
        seasonPosters = Dictionary((o.object("seasonPosters") ?? [:]).compactMap { key, url in
            Int(key).flatMap { season in (url as? String).map { (season, $0) } }
        }, uniquingKeysWith: { first, _ in first })
        brandsHeading = o.string("brandsHeading")
        brands = o.objects("brands").map(TitleBrand.init)
        release = o.object("release")
    }
}

struct TitleClip: Identifiable, Hashable {
    /** YouTube's id */
    var key: String
    var name: String
    /** "Trailer", "Teaser", "Clip"… */
    var type: String
    var id: String { key }

    init(_ o: JSON) {
        key = o.string("key")
        name = o.string("name")
        type = o.string("type")
    }
}

struct MoreLike {
    struct Part: Identifiable, Hashable {
        var title: Title
        /** Under its name: its year, or "Coming Jul 2027" */
        var line: String
        /** The title whose page this is */
        var current: Bool
        var upcoming: Bool
        var id: String { title.id }
    }

    /** Best first; none of them is in the collection */
    var titles: [Title]
    var clips: [TitleClip]
    /** "Dune Collection" and its parts in order; nil when it belongs to none */
    var collection: (name: String, parts: [Part])?
    /** A TMDB key would find more */
    var needsKey: Bool

    init(_ o: JSON) {
        titles = o.objects("like").map(Title.init)
        clips = o.objects("videos").map(TitleClip.init)
        collection = o.object("collection").map { c in
            (name: c.string("name"), parts: c.objects("items").map { Part(title: Title($0), line: $0.string("line"), current: $0.bool("current"), upcoming: $0.bool("upcoming")) })
        }
        needsKey = !o.isNull("tmdb") && !o.bool("tmdb")
    }
}

/** What `split` found out about a series */
enum SplitAnswer: Equatable {
    /** Not known yet: open its own page */
    case unknown
    /** A show of its own */
    case own
    case season(SplitSeries)

    init(_ o: JSON) {
        switch o.string("state") {
        case "own": self = .own
        case "split": self = SplitSeries(o).map { SplitAnswer.season($0) } ?? .unknown
        default: self = .unknown
        }
    }
}

/** A season listed as a series of its own */
struct SplitSeries: Equatable {
    /** The longer show's id and, when it's known, its name */
    var show: String
    var name: String?
    var season: Int
    /** The show's episode this season starts with */
    var first: String
    /** The show's episode for each of this series' own */
    var episodes: [String: String]

    init?(_ o: JSON) {
        guard let show = o.text("parent"), let first = o.text("video") else { return nil }
        self.show = show
        self.first = first
        name = o.text("name")
        season = o.int("season")
        episodes = (o.object("map") ?? [:]).compactMapValues { $0 as? String }
    }

    /** Where the show's page opens: the episode asked for, else the saved one, else the season's first */
    func episode(asked: String?, saved: String?) -> String {
        asked.flatMap { episodes[$0] } ?? saved.flatMap { episodes[$0] } ?? first
    }
}

struct SplitEpisode: Equatable {
    var id: String
    var videoId: String
}

struct ReleaseBadge: Equatable {
    /** "In theaters · CAM only" */
    var label: String
    /** The sentence behind it */
    var detail: String
    /** Something to know before pressing Play, rather than a plain fact */
    var warns: Bool
    /** It isn't out at all */
    var upcoming: Bool

    init(_ o: JSON) {
        label = o.string("label")
        detail = o.string("detail")
        warns = o.string("tone") == "AMBER"
        upcoming = o.string("kind") == "UPCOMING"
    }
}

/** The stream list's orders. The raw values are the Android app's names */
enum StreamOrder: String, CaseIterable {
    case match = "Match", best = "Best", seeds = "Seeds", largest = "Largest", smallest = "Smallest", addon = "Addon"

    var label: String {
        switch self {
        case .match: "Best match"
        case .best: "Best quality"
        case .seeds: "Most seeds"
        case .largest: "Largest first"
        case .smallest: "Smallest first"
        case .addon: "Addon order"
        }
    }
}

struct PersonInfo {
    var id: Int
    var name: String
    /** "Acting", "Directing"… */
    var department: String
    var birthday: String?
    var deathday: String?
    var place: String?
    var bio: String?
    var photo: String?

    init(_ o: JSON) {
        id = o.int("id")
        name = o.string("name")
        department = o.string("department")
        birthday = o.text("birthday")
        deathday = o.text("deathday")
        place = o.text("place")
        bio = o.text("bio")
        photo = o.text("photo")
    }
}

struct StudioInfo {
    var id: Int
    var network: Bool
    var name: String
    var headquarters: String?
    var country: String?
    var description: String?
    var logo: String?

    init(_ o: JSON) {
        id = o.int("id")
        network = o.string("kind") == "network"
        name = o.string("name")
        headquarters = o.text("headquarters")
        country = o.text("country")
        description = o.text("description")
        logo = o.text("logo")
    }
}
