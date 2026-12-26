import Foundation

/** The other parts of the app */
extension VeraShared {
    /**
     * `titles` without those this viewer may not see: hidden ones, and on a Kids profile those that are too old for it or
     * whose age can't be found out. It says nothing about 18+ (as on Android, the page's check before playing does that).
     * For lists the page gives: what comes from here is already so.
     */
    func allowed(_ titles: [Title]) async -> [Title] {
        guard let kept = await ask("allowed", ["titles": titles.map { ["id": $0.id, "type": $0.type, "name": $0.name] as JSON }]) as? [Any] else { return [] }
        let ids = Set(kept.compactMap { ($0 as? JSON).map { $0.string("type") + ":" + $0.string("id") } })
        return titles.filter { ids.contains($0.type + ":" + $0.id) }
    }

    /** Where the intro, the recap and the credits are, for the player (lane 6): nearer sources first, so ask while it starts */
    func skipTimes(_ type: String, _ id: String, videoId: String) -> AsyncStream<[SkipTime]> {
        listen("skipTimes", ["type": type, "id": id, "videoId": videoId]) { answer in
            (answer as? [Any])?.compactMap { ($0 as? JSON).flatMap(SkipTime.init) }
        }
    }

    /** Shows and films to take a profile picture from (lane 4) */
    func avatarShows(_ words: String) async -> [AvatarShow]? {
        (await ask("avatarShows", ["words": words]) as? [Any])?.compactMap { ($0 as? JSON).map(AvatarShow.init) }
    }

    /** The people and characters in one of them */
    func avatarFaces(_ show: AvatarShow) async -> [AvatarFace]? {
        (await ask("avatarFaces", ["key": show.key, "name": show.name]) as? [Any])?.compactMap { ($0 as? JSON).map(AvatarFace.init) }
    }

    /** Why a Library category can't be called `name`, in words; nil when it can (lane 5). `others`: the names there are, without its own */
    func categoryProblem(_ name: String, others: [String]) async -> String? {
        await ask("categoryProblem", ["name": name, "others": others]) as? String
    }
}

struct SkipTime: Equatable {
    /** "intro", "recap", "credits" or "preview" */
    var kind: String
    /** Seconds */
    var start: Double
    /** nil: until the end */
    var end: Double?

    init?(_ o: JSON) {
        guard let kind = o.text("type"), !o.isNull("start") else { return nil }
        self.kind = kind
        start = o.double("start")
        end = o.isNull("end") ? nil : o.double("end")
    }
}

struct AvatarShow: Identifiable, Hashable {
    var key: String
    var name: String
    var picture: String
    var id: String { key }

    init(_ o: JSON) {
        key = o.string("key")
        name = o.string("name")
        picture = o.string("poster")
    }
}

struct AvatarFace: Identifiable, Hashable {
    var name: String
    var picture: String
    var id: String { picture }

    init(_ o: JSON) {
        name = o.string("name")
        picture = o.string("image")
    }
}
