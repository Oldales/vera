import Foundation
import Observation

/** What `phone.veraTitle` says about the open title for the current viewer */
struct TitleAccess: Equatable {
    /** nil when it may open; else "yes" (not rated for them), "hidden", or "pending" */
    var block: String?
    var viewer: String
    var hidden: Bool
    var allowed: Bool
    var canAllow: Bool

    init(_ o: JSON) {
        // (an answer without a readable "block" isn't a yes: it waits like "pending", as in Details)
        let raw = o.text("block") ?? "pending"
        block = raw == "no" ? nil : raw
        viewer = o.text("viewer") ?? ""
        hidden = o.bool("hidden")
        allowed = o.bool("allowed")
        canAllow = o.bool("canAllow")
    }

    /**
     * Why a title may not open, nil when it may. The page's details and `phone.veraTitle` both say; either one's no is a no.
     * "pending" isn't an answer yet: then it's the page's details that count, which go on changing, while `phone.veraTitle`
     * is asked once. On a kids profile nothing said yet is "pending", never a yes: Android's `details.vera.block ?: pending`
     */
    static func block(details: Details?, access: TitleAccess?, kids: Bool) -> String? {
        let said = [details?.veraBlock, access?.block].compactMap { $0 }
        if let no = said.first(where: { $0 != "pending" }) { return no }
        if let details, details.veraBlock != nil || !details.veraViewer.isEmpty { return details.veraBlock }
        if let access { return access.block }
        return kids ? "pending" : nil
    }
}

/** Which of a season's episodes are listed. The raw values are kept on the phone */
enum EpisodeFilter: String, CaseIterable {
    case all = "All episodes"
    case notWatched = "Not watched"
    case downloaded = "Downloaded"
}

enum EpisodeOrder: String, CaseIterable {
    case firstToLast = "First to last"
    case lastToFirst = "Last to first"
}

/**
 * An episode of a longer show whose streams were asked for under the id it has in its season's own series, since the show's id
 * had none. The page keeps showing `parent` (Android's `OpenTarget.streamAlias`)
 */
struct StreamAlias: Equatable {
    var show: String
    var split: String
    var parent: String
}

/** How a change made for a viewer ended */
enum TitleSaved: Equatable {
    case done
    /** It wasn't kept: that's said */
    case failed
    /** Someone else is watching by now. It isn't theirs, so nothing is said */
    case gone
}

/** A stream the viewer picked for `videoId` didn't play. `count`: the same one can fail twice */
struct PickFailed: Equatable {
    var videoId: String
    var count: Int
}

/** The title page's own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class TitleLane: LaneState {
    /** What `VeraShared.about` said, for a page that's opened again */
    private var abouts: [String: TitleAbout] = [:]
    fileprivate(set) var streamAlias: StreamAlias?
    fileprivate(set) var pickFailed: PickFailed?
    var pages = TitlePages()
    /** Titles a title's page or a grid showed: one that opens from there has its poster and facts at once */
    @ObservationIgnored private var seen: [String: Title] = [:]
    /** Hidden from the viewer's lists since the app opened: rows and grids that are already here leave them out */
    private(set) var hidden: Set<String> = []

    func forget() {
        abouts = [:]
        streamAlias = nil
        pickFailed = nil
        seen = [:]
        hidden = []
    }

    func hide(_ id: String, _ on: Bool) {
        if on { hidden.insert(id) } else { hidden.remove(id) }
    }

    func see(_ titles: [Title]) { for title in titles { seen[title.id] = title } }
    fileprivate func shown(_ id: String) -> Title? { seen[id] }

    func about(_ type: String, _ id: String) -> TitleAbout? { abouts["\(type):\(id)"] }
    func keep(_ about: TitleAbout, type: String, id: String) { abouts["\(type):\(id)"] = about }

    /** The filter and order each viewer left a show with */
    func episodePrefs(viewer: String?, titleId: String) -> (EpisodeFilter, EpisodeOrder) {
        let kept = UserDefaults.standard
        let filter = kept.string(forKey: Self.key("epFilter", viewer, titleId)).flatMap(EpisodeFilter.init) ?? .all
        let order = kept.string(forKey: Self.key("epOrder", viewer, titleId)).flatMap(EpisodeOrder.init) ?? .firstToLast
        return (filter, order)
    }

    func keepEpisodePrefs(viewer: String?, titleId: String, filter: EpisodeFilter, order: EpisodeOrder) {
        let kept = UserDefaults.standard
        // (nothing kept says the same as the first of each)
        kept.set(filter == .all ? nil : filter.rawValue, forKey: Self.key("epFilter", viewer, titleId))
        kept.set(order == .firstToLast ? nil : order.rawValue, forKey: Self.key("epOrder", viewer, titleId))
    }

    /** Removes every viewer's saved episode filter and order (sign-out or account change) */
    nonisolated static func clearEpisodePrefs(defaults: UserDefaults = .standard) {
        for key in defaults.dictionaryRepresentation().keys
        where key.hasPrefix("title.epFilter.") || key.hasPrefix("title.epOrder.") {
            defaults.removeObject(forKey: key)
        }
    }

    private static func key(_ what: String, _ viewer: String?, _ titleId: String) -> String { "title.\(what).\(viewer ?? ""):\(titleId)" }
}

/** A title's page and its streams (lane 2) */
extension Stremio {
    /**
     * The page's `VeraPickFailed`: a stream the viewer picked themselves couldn't play. The page of [videoId] opens its list
     * again, to pick another
     */
    func veraPickFailed(_ videoId: String) {
        guard !videoId.isEmpty else { return }
        titleLane.pickFailed = PickFailed(videoId: videoId, count: (titleLane.pickFailed?.count ?? 0) + 1)
    }

    private func path(_ resource: String, _ type: String, _ id: String) -> JSON {
        ["resource": resource, "type": type, "id": id, "extra": [Any]()]
    }

    func isCanonicalMovieId(_ type: String, _ id: String) -> Bool {
        guard type == "movie" else { return false }
        return id.wholeMatch(of: /tt\d+/) != nil || id.wholeMatch(of: /tmdb:\d+/) != nil
    }

    /** What the card that was tapped had of it, for the page's first moment. All of these are the viewer's own lists */
    func preview(_ id: String) -> Title? {
        if let title = titleLane.shown(id) { return title }
        let lists: [[Title]] = [
            billboard, rows.flatMap(\.items), forYou?.items ?? [], myList.flatMap(\.items), library, search.flatMap(\.items), discover?.items ?? [],
        ]
        for list in lists {
            if let title = list.first(where: { $0.id == id }) { return title }
        }
        return continueWatching.first { $0.title.id == id }?.title
    }

    /**
     * A title's details, and the streams for [videoId] (a canonical film's streams are its own; others wait for an episode or
     * defaultVideoId). [again]: closed first, or Stremio keeps the answer it has. Done once it has been asked
     */
    @discardableResult
    func open(_ type: String, _ id: String, videoId: String? = nil, again: Bool = false) -> Task<Void, Never> {
        titleLane.streamAlias = nil
        titleLane.pages.ask(id)
        return Task {
            if again { await ask("unload", ["field": "meta_details"]) }
            let streamsFor = videoId ?? (isCanonicalMovieId(type, id) ? id : nil)
            let args: JSON = [
                "metaPath": path("meta", type, id),
                "streamPath": streamsFor.map { path("stream", type, $0) } ?? NSNull(),
                "guessStream": streamsFor == nil && type != "series",
            ]
            await ask("load", ["field": "meta_details", "model": "MetaDetails", "args": args])
        }
    }

    /**
     * Some addons only have an episode of a longer show under its season's own series. When [videoId] of [show] came back with
     * no streams, they're asked for with that id, once; false when there's nothing more to ask
     */
    func openSplitStreams(show: String, videoId: String, shared: VeraShared = .shared) async -> Bool {
        let alias = titleLane.streamAlias
        guard shared.isHere, alias?.show != show || alias?.parent != videoId,
              let split = await shared.splitEpisode(of: show, videoId), split.videoId != videoId,
              // (another episode or title since)
              !Task.isCancelled, details?.metaId == show, details?.videoId == videoId else { return false }
        let opening = open("series", show, videoId: split.videoId)
        // (before it's asked: the page shows [videoId] all along)
        titleLane.streamAlias = StreamAlias(show: show, split: split.videoId, parent: videoId)
        await opening.value
        return true
    }

    /** The alias the open title's streams were asked under, nil when under their own id */
    private var aliasNow: StreamAlias? {
        guard let alias = titleLane.streamAlias, details?.metaId == alias.show, details?.videoId == alias.split else { return nil }
        return alias
    }

    /** The episode (or film) the open title's streams are for, as its page shows it */
    var shownVideoId: String? { aliasNow?.parent ?? details?.videoId }

    /** The open title in My List, or out of it */
    func setInLibrary(_ add: Bool) async -> TitleSaved {
        let who = viewer?.id, stamp = titleViewerStamp(), title = details?.title
        let undoChange = title.flatMap { noteTitleInList($0, inList: add, for: who, stamp: stamp) }
        do {
            _ = try await page.call("library", ["add": add])
        } catch {
            print("[dx.bi] library failed: \(error.localizedDescription)")
            undoChange?.undo()
            return sameTitleViewer(stamp) ? .failed : .gone
        }
        guard sameTitleViewer(stamp) else { return .gone }
        refreshExtras()
        return .done
    }

    /** Adds a title that isn't open (Home's +): Stremio wants the whole title, so it's opened first */
    func setInLibrary(_ title: Title, _ add: Bool) {
        let who = viewer?.id, stamp = titleViewerStamp()
        open(title.type, title.id)
        Task {
            for _ in 0..<40 where !(details?.metaId == title.id && details?.state == .ready) {
                try? await Task.sleep(for: .milliseconds(150))
            }
            guard sameTitleViewer(stamp), details?.metaId == title.id else {
                if sameTitleViewer(stamp) { show("Couldn't reach Stremio. Try again.") }
                return
            }
            let undoChange = noteTitleInList(title, inList: add, for: who, stamp: stamp)
            do {
                _ = try await page.call("library", ["add": add])
            } catch {
                print("[dx.bi] library failed: \(error.localizedDescription)")
                undoChange?.undo()
                return
            }
            guard sameTitleViewer(stamp) else { return }
            refreshExtras()
        }
    }

    /** The open title watched or not, for who's watching at the tap: the page marks nothing once that's someone else */
    func setWatched(_ watched: Bool) async -> TitleSaved {
        let who = viewer?.id, stamp = titleViewerStamp(), title = details?.title
        let answer = await ask("watched", ["value": watched, "viewer": WatchProgress.wireViewer(who)])
        return marked(answer, title, watched, for: who, stamp: stamp)
    }

    /** Grids that were kept show it too, once the page has marked it (Android's VeraSearchMemory.onTitleWatched) */
    func marked(_ answer: Any?, _ title: Title?, _ watched: Bool, for who: String?, stamp: TitleViewerStamp) -> TitleSaved {
        guard sameTitleViewer(stamp) else { return .gone }
        guard let answer = answer as? JSON, answer.bool("ok") else { return .failed }
        guard let id = answer.text("titleId") ?? title?.id, !id.isEmpty else { return .done }
        let whole = answer["watched"] == nil ? watched : answer.bool("watched")
        let type = answer.text("titleType") ?? title?.type ?? ""
        let target = title.map { $0.id == id ? $0 : Title(id: id, type: type, name: $0.name) } ?? Title(id: id, type: type, name: "")
        noteTitleWatched(target, watched: whole, for: who, stamp: stamp)
        return .done
    }

    /** RecSys v3: passive title-page dwell and explicit taste signals (non-kids viewers) */
    func veraNoteDwell(type: String, id: String, name: String, ms: Int) {
        guard let v = viewer, !v.kids, ms >= 400, id.hasPrefix("tt") else { return }
        let vid = v.id
        Task {
            _ = await dx("phone.veraForYouSignal", vid, ["kind": "dwell", "type": type, "id": id, "name": name, "ms": ms])
        }
    }

    func veraNoteSignal(kind: String, type: String, id: String, name: String) {
        guard let v = viewer, !v.kids, id.hasPrefix("tt") else { return }
        let vid = v.id
        Task {
            _ = await dx("phone.veraForYouSignal", vid, ["kind": kind, "type": type, "id": id, "name": name])
        }
    }

    /** The open title's streams, described by dx.bi, with Just press Play's pick */
    func streams(immediate: Bool = false) async -> StreamChoices? {
        await streams(immediate: immediate, fromStart: false, resuming: false)
    }

    /** The same, for a Play that starts at the beginning or goes on where they left off */
    func streams(immediate: Bool, fromStart: Bool, resuming: Bool) async -> StreamChoices? {
        var options: JSON = [:]
        if immediate { options["direct"] = true }
        if fromStart { options["fromStart"] = true }
        if resuming { options["resuming"] = true }
        // (the page then answers as if they were the show's: what's saved and played next is the show's episode)
        if let alias = aliasNow { options["alias"] = ["id": alias.show, "from": alias.split, "to": alias.parent] }
        let answer = options.isEmpty ? await dx("phone.streams") : await dx("phone.streams", "meta_details", options)
        return (answer as? JSON).map(StreamChoices.init)
    }

    // MARK: - What a viewer may open

    // Each says who it's for: the page does nothing for a viewer who isn't watching any more (engine-rpc.js, dx)

    func veraTitle(_ type: String, _ id: String) async -> TitleAccess? {
        let stamp = titleViewerStamp()
        let answer = await dxForViewer(viewer?.id, "phone.veraTitle", type, id) as? JSON
        return sameTitleViewer(stamp) ? answer.map(TitleAccess.init) : nil
    }

    /** Hides a title from the viewer's lists, or shows it again */
    func veraHide(_ title: Title, hidden: Bool) async -> TitleSaved {
        guard let who = viewer?.id else { return .failed }
        let stamp = titleViewerStamp()
        let answer = await dxForViewer(who, "phone.veraHide", title.type, title.id, title.name, title.poster ?? "", hidden)
        guard sameTitleViewer(stamp) else { return .gone }
        guard let now = (answer as? JSON)?["hidden"] as? Bool else { return .failed }
        noteTitleHidden(title, hidden: now, for: who, stamp: stamp)
        refreshExtras()
        return now == hidden ? .done : .failed
    }

    /** Allows a title for kids profiles, or takes that back. On a kids profile it asks for the PIN: `needPin`, `wrongPin` */
    func veraAllow(_ type: String, _ id: String, pin: String? = nil) async -> JSON? {
        guard let who = viewer?.id else { return nil }
        let stamp = titleViewerStamp()
        let answer = await dxForViewer(who, "phone.veraAllow", type, id, pin ?? NSNull())
        return sameTitleViewer(stamp) ? answer as? JSON : nil
    }

    /** "Wrong video": this file stays out of the viewer's lists from now on */
    func veraWrongVideo(_ option: StreamOption) async -> TitleSaved {
        guard let who = viewer?.id else { return .failed }
        let stamp = titleViewerStamp()
        let want: JSON = ["play": option.play, "addon": option.addon, "filename": option.filename]
        let kept = await dxForViewer(who, "phone.veraStreamWrong", option.index, want) as? Bool == true
        guard sameTitleViewer(stamp) else { return .gone }
        return kept ? .done : .failed
    }

    // MARK: - Library categories

    /** [who]'s categories; nil when they couldn't be read */
    func libraryCategories(of who: String) async -> [LibraryCategory]? {
        guard !who.isEmpty else { return nil }
        let saves = libraryLane.categoriesSeq
        let list = Self.categories(await dxForViewer(who, "phone.veraLibraryCategories"), of: who, now: viewer?.id)
        if saves == libraryLane.categoriesSeq { keepInLibrary(list) }
        return list
    }

    /** The Library tab shows what a title page just read or saved */
    private func keepInLibrary(_ list: [LibraryCategory]?) {
        guard let list else { return }
        libraryLane.categories = list
        libraryLane.categoriesLoaded = true
    }

    /** Saves [list] in place of all of [who]'s categories: only ever one made from what was read */
    func saveLibraryCategories(_ list: [LibraryCategory], of who: String) async -> TitleSaved {
        guard viewer?.id == who else { return .gone }
        let stamp = titleViewerStamp()
        let mine = libraryLane.beginCategoriesSave()
        let answer = await dxForViewer(who, "phone.veraSaveLibraryCategories", LibraryCategory.json(list)) as? JSON
        guard sameTitleViewer(stamp) else { return .gone }
        guard let answer, answer.bool("ok") else {
            // (no answer doesn't mean it wasn't kept: the Library tab shows what there is now, unless a newer save says so)
            if mine == libraryLane.categoriesSeq { _ = await libraryCategories(of: who) }
            return sameTitleViewer(stamp) ? .failed : .gone
        }
        if mine == libraryLane.categoriesSeq { keepInLibrary(Self.categories(answer, of: who, now: who) ?? list) }
        return .done
    }

    /** The categories in an answer from the page, unless they're another viewer's. No list in it isn't an empty one: nil */
    static func categories(_ answer: Any?, of who: String, now: String?) -> [LibraryCategory]? {
        guard let answer = answer as? JSON, let list = answer["list"] as? [Any], now == who else { return nil }
        let owner = answer.string("viewer")
        return owner.isEmpty || owner == who ? LibraryCategory.list(from: list) : nil
    }

    // MARK: - Around the title

    /**
     * What the viewer thought of a title ("rating"), or their new answer ("like", "clearLike", …). Nil when it couldn't be
     * read or saved, and always for a kids profile: theirs teach nothing
     */
    func thumb(_ kind: String, type: String, id: String, name: String) async -> ThumbAnswer? {
        guard let v = viewer, !v.kids else { return nil }
        let answer = await dx("phone.veraForYouSignal", v.id, ["kind": kind, "type": type, "id": id, "name": name])
        guard viewer?.id == v.id, let said = answer as? JSON, said.bool("ok"), said["rating"] != nil else { return nil }
        return ThumbAnswer(choice: Thumb.allCases.first { $0.signal == said.string("rating") }, ignored: said.int("ignored"))
    }

    /** The page's own More Like This, while the shared engine isn't there. Not for a kids profile: the engine's list has their ages */
    func moreLike(_ type: String, _ id: String) async -> MoreLike? {
        guard let v = viewer, !v.kids else { return nil }
        guard var o = await ask("dx", ["method": "phone.veraMore", "args": [type, id]], timeout: 25) as? JSON, viewer?.id == v.id else { return nil }
        if var set = o.object("collection") {
            set["items"] = set.objects("items").map { part -> JSON in
                var part = part
                part["line"] = part.bool("upcoming") ? "Coming \(part.text("year") ?? "soon")" : part.text("year")
                return part
            }
            o["collection"] = set
        }
        return MoreLike(o)
    }

    func reviews(_ type: String, _ id: String) async -> Reviews? {
        (await ask("dx", ["method": "phone.reviews", "args": [type, id]], timeout: 40) as? JSON).map(Reviews.init)
    }

    /** The cast with their photos (TMDB, with a key in Vera settings), or nil */
    func cast(_ type: String, _ imdb: String, names: [JSON]) async -> [JSON]? {
        (await ask("dx", ["method": "phone.cast", "args": [type, imdb, names]], timeout: 25) as? [Any])?.compactMap { $0 as? JSON }
    }

    /** One video of the open title watched or not (a film: its own id); [upTo]: and the episodes before it in its season */
    func setWatched(video id: String, _ watched: Bool, upTo: Bool = false) async -> TitleSaved {
        let who = viewer?.id, stamp = titleViewerStamp(), title = details?.title
        let answer = await ask("videoWatched", ["id": id, "value": watched, "upTo": upTo, "viewer": WatchProgress.wireViewer(who)])
        return marked(answer, title, watched, for: who, stamp: stamp)
    }

    /** A title's download, or only its episode [videoId]'s: a finished one first */
    func savedDownload(of titleId: String, videoId: String? = nil) -> Downloads.Item? {
        let found = Downloads.shared.visibleItems.filter {
            $0.payload.string("veraTitle") == titleId && (videoId == nil || $0.payload.text("videoId") == videoId)
        }
        return found.first { $0.state == .done } ?? found.first
    }
}

extension Details {
    /** What a page shows of it: a new one is kept for when another title is open over that page */
    struct Shown: Equatable {
        var title: Title?
        var cast: [String]
        var videos: [Video]
        var videoId: String?
        var resumeVideoId: String?
        var resumeMs: Double
        var block: String?
    }

    var shown: Shown? {
        guard state == .ready else { return nil }
        return Shown(title: title, cast: cast, videos: videos, videoId: videoId, resumeVideoId: resumeVideoId, resumeMs: resumeMs, block: veraBlock)
    }
}
