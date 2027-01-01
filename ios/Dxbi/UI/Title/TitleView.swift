import SwiftUI

/** What can be open over a title's page: one at a time */
enum TitleSheet: String, Identifiable {
    case streams, quality, reviews, more, info, category, downloads, pin
    var id: String { rawValue }
}

/**
 * A film or show: its picture at the top with its logo, Play (one tap: dx.bi picks the stream), what it's about, then a show's
 * seasons and episodes (VeraFilmPage.kt, VeraSeriesPage.kt).
 *
 * Two answers fill it. Stremio's (`details`) says what's watched, where they left off and which streams there are; the shared
 * engine's (`own`) may be sooner with the words and the episodes. Everything the extras fill has its place held from the start,
 * so nothing already on screen moves.
 */
struct TitleView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.pushRoute) private var pushRoute
    var ref: TitleRef

    /** An answer, and the viewer and title it's for: one for another is never used */
    private struct Kept<Value> {
        var page: String
        var value: Value
    }

    /** A change that waits until Stremio has this title open again */
    private struct Waiting {
        let ask = UUID()
        /** Who it's for, and on what: never done on another */
        var page: String
        var act: () -> Void
    }

    /** The longer show this series turned out to be a season of: the page is that show's then */
    @State private var show: SplitSeries?
    /** Whether that was looked at: once for a page */
    @State private var judged = false

    /** This page among those on screen (TitlePages) */
    @State private var mark = UUID()
    /** Stremio's last whole answer for it, and why it may not open. Stremio holds one title at a time: while another is open over
     *  this page, and until its own is back, the page stays as it was left, except on a kids profile (TitleMemory) */
    @State private var memory = TitleMemory()
    /** Stremio was asked for it from here: only then is it asked again */
    @State private var openedOnce = false
    /** What the card it was opened from had of it, and that card's poster: there until the page's own picture is */
    @State private var preview: Title?
    @State private var poster: UIImage?
    /** Asked for before Stremio's answer was back: done as soon as it is */
    @State private var onLive: Waiting?

    @State private var own: Kept<Details>?
    @State private var ownEnded = ""
    @State private var aboutAnswered = ""
    @State private var reviews: Kept<Reviews?>?
    @State private var cast: Kept<[TitlePerson]>?
    /** Names and pictures for the episodes whose addon has none */
    @State private var found: Kept<[String: Video]>?
    /** Where a season pack's files belong. nil inside: asked, and it couldn't be read */
    @State private var pack: Kept<[PackFile]?>?
    @State private var badge: Kept<ReleaseBadge?>?
    /** "Coming Jan 9": it isn't out, and that takes Play's place */
    @State private var comingAt: Kept<String?>?
    /** The day in UTC, as the releases are: a page left open over midnight has Play again for what comes out then */
    @State private var today = Int(Date().timeIntervalSince1970 / 86_400)
    /** nil inside: asked, and nobody could say */
    @State private var more: Kept<MoreLike?>?
    /** The trailers on their own: they're here well before `more` */
    @State private var clips: Kept<[TitleClip]>?
    @State private var thumbs: Kept<ThumbVisit>?
    /** Whether their earlier answer was in as the rows showed: one that comes later doesn't push them down */
    @State private var ratedInTime: Kept<Bool>?

    @State private var sheet: TitleSheet?
    /** Where to go once the sheet is gone */
    @State private var goingTo: Route?
    @State private var pinError: String?

    @State private var choices: StreamChoices?
    /** What `choices` was read for */
    @State private var read = StreamsRead()
    /** Goes up to have the streams read again when no addon said anything new */
    @State private var streamsAsk = 0
    /** The page had no answer about the streams: said, with a way to ask again */
    @State private var streamsFailed = false
    /** The episode being asked for under its season's own series */
    @State private var splitAsking: String?
    /** Play was pressed: dx.bi's pick plays as soon as it's sure */
    @State private var pressed = PlayWait()
    /** The last stream played was a Restart's: one picked in its place starts from the beginning too */
    @State private var playedFromStart = false
    /** The Play that may still be looking for its stream: called off when they leave */
    @State private var playRequest = 0
    /** A stream they picked didn't play: the list opens again once the player is gone */
    @State private var reopening: PickFailed?
    @State private var downloading = false
    /** What the question about its quality is for */
    @State private var asking: DownloadAsk?
    /** "Choose the source myself": its streams open once that question is gone */
    @State private var choosing: String?
    /** The download whose stream is being looked for was asked for here */
    @State private var askedHere = false
    @State private var autoPlayed = false
    /** The episode the page was opened at was picked: once, what they pick later stays */
    @State private var pickedAsked = false

    @State private var season: Int?
    @State private var seasonsOpen = false
    @State private var tabs = TitleTabs()
    @State private var episodeFilter = EpisodeFilter.all
    @State private var episodeOrder = EpisodeOrder.firstToLast

    /** The shape of the top, decided as the page opens */
    @State private var tall: Bool?
    /** About came after the page: what it fills keeps its place, also when there turns out to be nothing for it */
    @State private var aboutLate = false
    @State private var tint = Dx.raised
    /** Pictures for the top that didn't load */
    @State private var lostArt: Set<URL> = []
    @State private var pastTop = false
    /** The page the scores were waited for long enough on */
    @State private var ratingsWaited = ""

    @State private var asks = 0
    @State private var waited = ""
    @State private var retrying = false
    @State private var retryFresh = false
    @State private var failHidden = false
    @State private var network: TitleNetworkWatcher?

    @State private var openedAt: Date?
    @State private var dwellMs = 0

    // MARK: - Whose page it is

    private var id: String { show?.show ?? ref.id }
    private var episodic: Bool { ref.type == "series" || ref.type == "other" }
    /** Who's watching, and whether that's a kids profile now: another page when either changes */
    private var viewerKey: String { stremio.veraTag(stremio.viewer) ?? "" }
    private var pageKey: String { "\(viewerKey)|\(id)" }
    private var last: Details? { memory.details(page: pageKey) }
    private var access: TitleAccess? { memory.access(page: pageKey) }
    /** The page's key for everything that Try again asks anew */
    private var askKey: String { "\(pageKey)|\(asks)" }
    private var isHere: Bool { VeraShared.shared.isHere }

    private func mine<Value>(_ kept: Kept<Value>?) -> Value? { kept?.page == pageKey ? kept?.value : nil }

    /** Stremio's answer, with the episode as the page shows it (Stremio.shownVideoId) */
    private var details: Details? {
        guard var details = stremio.details, details.metaId == id else { return nil }
        details.videoId = stremio.shownVideoId
        return TitleIdentity.shown(details, own: mine(own), ownSettled: ownSettled, id: id)
    }
    private var ownSettled: Bool { !isHere || ownEnded == askKey }
    /** Stremio has another title's details up: its list and its marks would be that one's */
    private var otherTitle: Bool {
        guard let details = stremio.details, details.metaId == id else { return false }
        return TitleIdentity.core(details, own: mine(own), ownSettled: ownSettled, id: id) == .other
    }

    /** The engine's answer, unless it's about another title than Stremio's */
    private var fitting: Details? {
        guard let own = mine(own), let core = stremio.details, core.metaId == id else { return mine(own) }
        return TitleIdentity.fills(core, own: own, id: id) ? own : nil
    }

    private var about: TitleAbout? { stremio.titleLane.about(ref.type, id) }
    private var aboutKnown: Bool { !isHere || about != nil || aboutAnswered == askKey }

    /** Why it may not open for this viewer: asked on every read, so a saved answer never shows it (TitleAccess.block) */
    private var block: String? {
        // The viewer can turn 18+ off while this page still has an earlier answer.
        let rules = stremio.homeLane.rules
        let maySeeAdult = stremio.viewer?.kids == false && rules?.viewerId == stremio.viewer?.id &&
            (rules?.kidsAge ?? 0) <= 0 && rules?.adultContent == true && stremio.profilesLane.adultOn != false
        if !maySeeAdult && (details?.adultMarked == true || last?.adultMarked == true ||
            mine(own)?.adultMarked == true || stremio.homeLane.adultMarkedIds.contains("\(ref.type):\(id)")) {
            return "yes"
        }
        return TitleAccess.block(
            details: details ?? last,
            access: access,
            kids: TitleMemory.closed(kids: stremio.viewer?.kids, cacheViewer: stremio.veraCacheViewer)
        )
    }
    private var blocked: Bool { block != nil }

    /** What Play goes by: where they left off is only Stremio's to say, so its answer is waited for, unless it failed */
    private var playable: Details? { source.flatMap(packed) }

    private var source: Details? {
        if let details, details.state == .ready { return details }
        if details?.state == .failed, let own = mine(own), own.state == .ready { return own }
        return last
    }

    /** A library addon's season pack: its files are asked where they belong (AddonFiles.kt) before any of them shows */
    private var isPack: Bool { ref.type == "other" && isHere }
    private var packFiles: [Video] {
        guard isPack else { return [] }
        if let source { return source.videos }
        if let own = mine(own), own.state == .ready { return own.videos }
        return []
    }
    private var packWaits: Bool { !packFiles.isEmpty && mine(pack) == nil }

    /** [d] with its files as seasons and episodes. nil until that's known: until then there's no saying what Play starts */
    private func packed(_ d: Details) -> Details? {
        guard isPack, !d.videos.isEmpty else { return d }
        guard let answer = mine(pack) else { return nil }
        guard let files = answer else { return d }
        var d = d
        d.videos = TitleWords.packed(d.videos, as: files)
        return d
    }

    /** Stremio has this title open: what changes "the title that's open" would change another one otherwise */
    private var live: Bool { details?.state == .ready && !otherTitle && stremio.titleLane.pages.asked == id }

    private func whenLive(_ act: @escaping () -> Void) {
        if live { return act() }
        onLive = Waiting(page: pageKey, act: act)
        // (it couldn't be asked again before: once more, for this)
        if details?.state == .failed { stremio.open(ref.type, id, videoId: pickedVideoId, again: true) }
    }

    private func doWaiting() {
        guard live, let waiting = onLive else { return }
        onLive = nil
        if waiting.page == pageKey { waiting.act() }
    }

    /** What was waiting didn't happen: said, never left out quietly. Not to the next viewer: it wasn't theirs */
    private func notSaved() {
        guard let waiting = onLive else { return }
        onLive = nil
        if waiting.page == pageKey { stremio.show(Self.unsaved) }
    }

    private static let unsaved = "Couldn't save that. Try again."

    /** What the page says it is: the first answer there is */
    private var words: Details? {
        if let playable { return playable }
        if let own = mine(own), own.state == .ready, let sorted = packed(own) { return sorted }
        // (its words are there already; its files aren't sorted yet)
        guard packWaits, var d = source ?? mine(own) else { return details }
        d.videos = []
        return d
    }

    private var title: Title {
        var named = Title(id: id, type: ref.type, name: show?.name ?? ref.name)
        if let preview, preview.id == id { named = TitleWords.mergeTitle(loaded: preview, preview: named) }
        return TitleWords.mergeTitle(loaded: words?.title, preview: TitleWords.mergeTitle(loaded: fitting?.title, preview: named))
    }

    private var videos: [Video] { TitleWords.filled(words?.videos ?? [], with: mine(found) ?? [:]) }

    /** The streams, when they're the ones of the film or episode picked */
    private var answered: StreamChoices? {
        guard let c = choices, let v = details?.videoId, c.videoId == v else { return nil }
        return c
    }
    /** The same, but nothing while they're asked for once more: an empty list isn't the last word then */
    private var current: StreamChoices? { splitAsking != nil && splitAsking == details?.videoId ? nil : answered }
    private var nothingFound: Bool { answered?.settled == true && answered?.items.isEmpty == true }

    // MARK: - When its addons can't be reached

    private var pageSrc: DetailAnswerRules.Src { DetailAnswerRules.src(details?.state) }
    private var ownSrc: DetailAnswerRules.Src {
        if !isHere { return .failed }
        if mine(own)?.state == .ready { return .ready }
        return ownEnded == askKey ? .failed : .asking
    }
    private var failed: Bool {
        // (a page that was whole stays, also when it can't be asked again)
        last == nil && DetailAnswerRules.failLayout(core: pageSrc, own: ownSrc, retrying: retrying, fresh: retryFresh, waited: waited == askKey)
    }
    private var retryHeld: Bool {
        retrying && DetailAnswerRules.retryHolds(core: pageSrc, own: ownSrc, fresh: retryFresh, waited: waited == askKey)
    }

    // MARK: - The screen

    var body: some View { extras }

    private var screen: some View {
        GeometryReader { g in
            if let block {
                notFor(block, height: g.size.height)
            } else {
                page(width: g.size.width, height: g.size.height + g.safeAreaInsets.top + g.safeAreaInsets.bottom, bar: g.safeAreaInsets.top)
            }
        }
        .background { ambient.ignoresSafeArea() }
        // (always there: Back, held, lists the pages by it. The bar itself says it once the logo has gone by)
        .navigationTitle(blocked ? "" : title.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbarBackgroundVisibility(.hidden, for: .navigationBar)
        .toolbar {
            ToolbarItem(placement: .principal) {
                Text(blocked ? "" : title.name)
                    .veraFont(.header)
                    .foregroundStyle(Dx.ivory)
                    .lineLimit(1)
                    .opacity(pastTop && !blocked ? 1 : 0)
                    .accessibilityHidden(!pastTop || blocked)
            }
            ToolbarItem(placement: .topBarTrailing) {
                if !blocked, let link = shareLink {
                    ShareLink(item: link, message: Text(title.name)) { Image(systemName: "square.and.arrow.up") }
                        .accessibilityLabel("Share")
                }
            }
        }
        .sheet(item: $sheet, onDismiss: {
            if let page = goingTo {
                goingTo = nil
                pushRoute?(page)
                return
            }
            guard let video = choosing else { return }
            choosing = nil
            openStreams(video, download: true)
        }) { sheetView($0) }
        .onChange(of: stremio.libraryLane.downloadBusy == nil) { _, done in
            if done { askedHere = false }
        }
        .onChange(of: sheet) { old, new in
            // (closed because who's watching isn't confirmed yet: Play goes on after that, see blockChanged)
            if old == .streams, new != .streams, block != "pending" {
                pressed.end()
                downloading = false
            }
            if old == .pin { pinError = nil }
        }
        .onChange(of: block, initial: true) { old, block in
            if block != nil || old != nil { blockChanged(block) }
        }
    }

    /** Opening it, how long it was looked at, and what each viewer left it with */
    private var opened: some View {
        screen
            .task(id: ref.id) { await openPage() }
            .onAppear {
                stremio.titleLane.pages.appear(mark)
                if failed, network == nil { watchNetwork() }
                if tall == nil {
                    preview = stremio.preview(ref.id)
                    // (only one that's here already: the page asks for its own picture)
                    if let art = preview?.art { poster = VeraImageCache.shared.cached(veraGridPoster(art), maxPixelSize: 640) }
                    tall = opensTall
                    aboutLate = !aboutKnown
                }
                // (none of them loaded: the phone was offline, most likely)
                if heroPicture == nil { lostArt = [] }
                dwellMs = 0
                if scenePhase == .active { openedAt = Date() }
                readEpisodePrefs()
            }
            .onChange(of: scenePhase) { _, phase in
                if phase == .active { openedAt = openedAt ?? Date() } else { stopDwell() }
            }
            .onDisappear {
                stremio.titleLane.pages.leave(mark)
                notSaved()
                // (one that found its stream isn't touched: the player over the page comes by here too)
                if playRequest > 0 { stremio.cancelPendingPlay(playRequest) }
                playRequest = 0
                network?.stop()
                network = nil
                stopDwell()
                if !ref.play { stremio.veraNoteDwell(type: ref.type, id: id, name: title.name, ms: dwellMs) }
                dwellMs = 0
                // (Stremio's page keeps one list of streams, and a tap says only which one of it: another title's may be
                // there by the time this page is back)
                forgetStreams()
                // (nothing plays over whatever they went on to)
                if stremio.playback == nil { pressed.end() }
                memory.left(kids: stremio.viewer?.kids)
            }
            .onChange(of: details?.shown, initial: true) { _, shown in
                guard shown != nil, let details else { return }
                memory.saw(details, page: pageKey, kids: stremio.viewer?.kids)
                doWaiting()
            }
            .onChange(of: live) { doWaiting() }
            // (someone else is watching: what was open or waiting here was the last viewer's)
            .onChange(of: viewerKey) { old, _ in
                guard !old.isEmpty else { return }
                onLive = nil
                sheet = nil
                pressed.end()
            }
            .onChange(of: pageSrc) { _, src in if src == .failed { notSaved() } }
            .task(id: onLive?.ask) {
                guard onLive != nil else { return }
                try? await Task.sleep(for: .seconds(DetailAnswerRules.waitSeconds))
                if !Task.isCancelled { notSaved() }
            }
            .onChange(of: stremio.titleLane.pages.mustAsk(mark, id)) { askAgain() }
            .onChange(of: pageKey) { readEpisodePrefs() }
            .onChange(of: episodeFilter) { keepEpisodePrefs() }
            .onChange(of: episodeOrder) { keepEpisodePrefs() }
            .onChange(of: words?.videos.isEmpty == false, initial: true) { openSeason() }
            .onChange(of: playable != nil, initial: true) { whenReady() }
    }

    /** The streams of the film or the episode picked, and Play waiting for them */
    private var playing: some View {
        opened
            // The episode picked shows in its season (back from the player, the page picks the next one
            // when the last was finished: dxbi-engine.js afterPlaying)
            .onChange(of: details?.videoId) { old, resolved in
                promoteWaiting(resolved)
                // (not over a season tapped before the first one was picked)
                if old == nil, season != nil { return }
                if let s = videos.first(where: { $0.id == resolved })?.season { season = s }
            }
            .onChange(of: current?.videoId) { _, resolved in promoteWaiting(resolved) }
            // dx.bi's reading of the streams, again as more addons answer
            .task(id: "\(details?.streamsKey ?? "")-\(ref.play || pressed.target != nil)-\(pressed.fromStart)-\(blocked)-\(streamsAsk)") {
                guard !blocked, let key = details?.streamsKey, details?.videoId != nil else { return }
                let direct = ref.play || pressed.target != nil
                if !ref.play, read.stands(key: key, for: pressed) { return }
                let fromStart = pressed.fromStart
                let answer = await stremio.streams(immediate: direct, fromStart: fromStart, resuming: pressed.resuming)
                guard !Task.isCancelled else { return }
                streamsFailed = answer == nil
                guard let answer else {
                    // (asked again at the next word from an addon, by Try again, or when Streams is opened again)
                    read.key = ""
                    choices = nil
                    return
                }
                read = StreamsRead(key: key, fromStart: fromStart)
                choices = answer
                justPlayIfSure()
            }
            .onChange(of: stremio.titleLane.pickFailed) { _, failed in
                guard let failed, !blocked, failed.videoId == details?.videoId else { return }
                downloading = false
                askStreamsAgain()
                reopening = failed
            }
            // (iOS won't open a sheet while the player is still going, and says nothing about it)
            .task(id: reopening) {
                guard reopening != nil else { return }
                var clear = false
                for _ in 0..<40 {
                    if stremio.playback == nil, let front = PlayerHost.front(), !(front is PlayerHost) { clear = true; break }
                    try? await Task.sleep(for: .milliseconds(150))
                    if Task.isCancelled { return }
                }
                reopening = nil
                // (something else is open by now)
                guard clear, !blocked, sheet == nil else { return }
                pressed = PlayWait(fromStart: playedFromStart)
                sheet = .streams
            }
            // Every addon answered and none has it: some only have it under its season's own series
            // (not by `current`: that's nothing while this asks, which would end the asking)
            .task(id: "\(details?.videoId ?? "")-\(nothingFound)") {
                guard ref.type == "series", nothingFound, let video = details?.videoId else { return }
                splitAsking = video
                if await stremio.openSplitStreams(show: id, videoId: video), details?.videoId == video {
                    // (its answer may be in already: read once more, never waited for)
                    forgetStreams()
                    streamsAsk += 1
                }
                if splitAsking == video { splitAsking = nil }
            }
            .task(id: blocked ? nil : pressed.target) {
                guard pressed.target != nil, !blocked else { return }
                try? await Task.sleep(for: .seconds(PlayWait.lateSeconds))
                guard !Task.isCancelled else { return }
                // (it stays late: a first stream that comes after this plays at once)
                pressed.late = true
                justPlayIfSure()
            }
    }

    /** The other answers the page is made of, and Try again */
    private var answers: some View {
        playing
            .task(id: askKey) {
                guard isHere else { return }
                let page = pageKey, ask = askKey
                for await next in VeraShared.shared.details(ref.type, id) {
                    if Task.isCancelled { return }
                    own = Kept(page: page, value: next)
                }
                if !Task.isCancelled { ownEnded = ask }
            }
            .task(id: askKey) {
                let page = pageKey
                if let answer = await stremio.veraTitle(ref.type, id), !Task.isCancelled { memory.heard(answer, page: page) }
            }
            .task(id: askKey) {
                let wait = DetailAnswerRules.waitSeconds, settle = DetailAnswerRules.refetchSettleSeconds, ask = askKey
                try? await Task.sleep(for: .seconds(settle))
                if Task.isCancelled { return }
                retryFresh = true
                try? await Task.sleep(for: .seconds(wait - settle))
                if !Task.isCancelled { waited = ask }
            }
            .onChange(of: pageSrc) { retryAnswered() }
            .onChange(of: ownSrc) { retryAnswered() }
            .onChange(of: retryHeld) { _, held in
                if held { return }
                retrying = false
                failHidden = false
            }
            .onChange(of: failed, initial: true) { _, failed in
                failHidden = false
                network?.stop()
                network = nil
                if failed { watchNetwork() }
            }
    }

    /** Asked again by itself once they're back online */
    private func watchNetwork() {
        let watcher = TitleNetworkWatcher()
        watcher.start { if self.failed { tryAgain() } }
        network = watcher
    }

    private var extras: some View {
        answers
            .task(id: askKey) {
                guard isHere else { return }
                let ask = askKey, type = ref.type, title = id
                let answer = await VeraShared.shared.about(type, title)
                guard !Task.isCancelled else { return }
                if let answer { stremio.titleLane.keep(answer, type: type, id: title) }
                aboutAnswered = ask
            }
            .task(id: askKey) { await readReviews() }
            // The scores show together: once everyone who has some has answered, or after a moment
            .task(id: pageKey) {
                let page = pageKey
                try? await Task.sleep(for: .seconds(DetailAnswerRules.ratingsWaitSeconds))
                if !Task.isCancelled { ratingsWaited = page }
            }
            .task(id: "\(pageKey)-\(words?.state == .ready)-\(aboutKnown)") { await readCast() }
            .task(id: "\(pageKey)-\(packFiles.count)") {
                let files = packFiles, page = pageKey
                guard !files.isEmpty else { return }
                let answer = await VeraShared.shared.pack(files)
                if !Task.isCancelled { pack = Kept(page: page, value: answer) }
            }
            .task(id: "\(pageKey)-\(words?.videos.count ?? 0)") {
                let asked = (words?.videos ?? []).filter { TitleWords.episodeUnnamed($0) || $0.thumbnail == nil }
                guard isHere, !asked.isEmpty else { return }
                let page = pageKey
                let answer = await VeraShared.shared.filled(words?.videos ?? [], of: id)
                guard !Task.isCancelled else { return }
                found = Kept(page: page, value: Dictionary(answer.map { ($0.id, $0) }, uniquingKeysWith: { first, _ in first }))
            }
            .task(id: "\(pageKey)-\(aboutKnown)-\(releaseKey)") {
                guard ref.type == "movie", let about else { return }
                let page = pageKey
                let answer = await VeraShared.shared.releaseBadge(about, streams: current?.items, settled: current?.settled ?? false)
                if !Task.isCancelled { badge = Kept(page: page, value: answer) }
            }
            .task(id: isHere) {
                while isHere, !Task.isCancelled {
                    let now = Date().timeIntervalSince1970
                    today = Int(now / 86_400)
                    try? await Task.sleep(for: .seconds(86_401 - now.truncatingRemainder(dividingBy: 86_400)))
                }
            }
            .task(id: comingKey) {
                let page = pageKey
                guard isHere, !started, let d = playable else { return comingAt = nil }
                let answer = await VeraShared.shared.coming(
                    d, type: ref.type, status: d.status ?? fitting?.status, about: about, streams: current?.items, settled: current?.settled ?? false
                )
                if !Task.isCancelled { comingAt = Kept(page: page, value: answer) }
            }
            .task(id: askKey) { await readMore() }
            .task(id: askKey) {
                guard isHere, mine(clips) == nil else { return }
                let page = pageKey
                let answer = await VeraShared.shared.trailers(ref.type, id)
                if !Task.isCancelled { clips = Kept(page: page, value: answer ?? []) }
            }
            .task(id: "\(pageKey)-\(canRate)") {
                guard canRate else { return }
                if let known = mine(thumbs) {
                    // (what they said before didn't come the last time: asked again as they're back)
                    if known.saved == nil { await known.read() }
                    return
                }
                let type = ref.type, title = id, name = self.title.name
                let visit = ThumbVisit { [stremio] kind in
                    // (asked before the page has its details: the name they give is the better one later)
                    let loaded = stremio.details.flatMap { $0.metaId == title ? $0.title?.name : nil }
                    return await stremio.thumb(kind, type: type, id: title, name: loaded ?? name)
                }
                thumbs = Kept(page: pageKey, value: visit)
                await visit.read()
            }
            // (it asks once they've settled at the top of the page, and never while they scroll)
            .task(id: "\(mine(thumbs)?.saved != nil)-\(finished)-\(pastTop)-\(sheet != nil)") {
                guard finished, !pastTop, sheet == nil, let visit = mine(thumbs), visit.saved != nil else { return }
                try? await Task.sleep(for: .milliseconds(350))
                if !Task.isCancelled { visit.offer(finished: finished) }
            }
            .onAppear { mine(thumbs)?.back() }
            // (the player over the page isn't leaving it: how it was is asked when the video is over)
            .onDisappear { if stremio.playback == nil { mine(thumbs)?.leave() } }
            .onChange(of: mine(thumbs)?.failed) { _, failed in
                if failed == true, mine(thumbs)?.saved != nil { stremio.show("Couldn't save rating. Try again.") }
            }
            .onChange(of: "\(pageKey)-\(rowsReady)", initial: true) {
                if rowsReady, mine(ratedInTime) == nil { ratedInTime = Kept(page: pageKey, value: rated) }
            }
            .task(id: heroPicture) { await readHero() }
    }

    // MARK: - Opening it

    private var opensTall: Bool {
        tall ?? DetailAnswerRules.tallHero(asks: isHere, titleWide: title.wide, background: title.background, about: about)
    }

    /** Back on it, and alone: another title was open since */
    private func askAgain() {
        guard openedOnce, stremio.titleLane.pages.mustAsk(mark, id) else { return }
        stremio.open(ref.type, id, videoId: memory.videoId(page: pageKey))
    }

    /** The page's details are asked for; a season listed as a series of its own opens its show there instead */
    private func openPage() async {
        if judged { return askAgain() }
        judged = true
        #if DEBUG && targetEnvironment(simulator)
        await stremio.loadFixtureDownloadsIfPresent()
        #endif
        let mayBeSeason = ref.type == "series" && !ref.play && isHere && ref.id.wholeMatch(of: /tt\d+/) != nil
        let known: SplitAnswer = await (mayBeSeason ? VeraShared.shared.split(ref.id, wait: false) : .own)
        if Task.isCancelled {
            judged = false
            return
        }
        if case .season(let season) = known { return open(season) }
        openedOnce = true
        if stremio.details?.metaId != ref.id || stremio.titleLane.pages.asked != ref.id { stremio.open(ref.type, ref.id) }
        if ref.play, !autoPlayed, stremio.isCanonicalMovieId(ref.type, ref.id), stremio.viewer?.kids == false, !blocked {
            autoPlayed = true
            start(nil)
        }
        guard mayBeSeason, known == .unknown, case .season(let season) = await VeraShared.shared.split(ref.id) else { return }
        // (not under someone who went on, or who is about to watch: the next time it opens there at once)
        if !Task.isCancelled, pressed.target == nil, sheet == nil, stremio.playback == nil { open(season) }
    }

    private func open(_ split: SplitSeries) {
        show = split
        openedOnce = true
        // (the season's poster isn't the show's)
        poster = nil
        season = split.season
        seasonsOpen = true
        let saved = TitleOpening.savedEpisode(of: ref.id, watching: stremio.continueWatching, library: stremio.libraryLane.all)
        stremio.open(ref.type, split.show, videoId: split.episode(asked: ref.videoId, saved: saved))
    }

    /** Opened at one season (Search), and not to play: its episodes at once, unless they've picked another by now */
    private func openSeason() {
        guard episodic, !ref.play, season == nil, let asked = TitleOpening.episode(ref, in: words?.videos ?? [])?.season else { return }
        season = asked
        seasonsOpen = true
    }

    /** The page has its details: the season and episode they're on, and Play when it was opened to play */
    private func whenReady() {
        guard !blocked, let d = playable else { return }
        // (before the one Stremio may still have picked, from the last time this show was open)
        let asked = episodic && !pickedAsked ? TitleOpening.episode(ref, in: d.videos) : nil
        pickedAsked = true
        if episodic {
            openSeason()
            if season == nil { season = (asked ?? nextVideo)?.season ?? d.seasons.first }
            if let v = asked ?? (details?.videoId == nil ? nextVideo : nil), v.id != details?.videoId {
                stremio.open(ref.type, id, videoId: v.id)
            }
        }
        if ref.play && !autoPlayed {
            autoPlayed = true
            start((asked ?? nextVideo)?.id)
        }
    }

    private func readReviews() async {
        let page = pageKey
        var answered = false
        if isHere {
            for await next in VeraShared.shared.reviews(ref.type, id) {
                if Task.isCancelled { return }
                reviews = Kept(page: page, value: next)
                answered = true
            }
        }
        if answered || Task.isCancelled { return }
        let answer = await stremio.reviews(ref.type, id)
        if !Task.isCancelled { reviews = Kept(page: page, value: answer) }
    }

    /** Photos and roles, when About hasn't given them */
    private func readCast() async {
        guard mine(cast) == nil, let d = words, d.state == .ready, aboutKnown, about?.cast.isEmpty != false else { return }
        let page = pageKey
        let names: [JSON] = d.directors.prefix(3).map { ["name": $0, "role": "Director"] } + d.cast.prefix(13).map { ["name": $0, "role": ""] }
        guard !names.isEmpty, let answer = await stremio.cast(ref.type, imdbId ?? "", names: names), !Task.isCancelled else { return }
        cast = Kept(page: page, value: answer.map { person in
            TitlePerson(VeraShared.object(["name": person.string("name"), "character": person.text("role"), "photo": person.text("photo")]))
        })
    }

    private func readMore() async {
        // (back from one of them: the row stays as it was, or the one they came from would be somewhere else)
        if let known = mine(more), known != nil { return }
        let page = pageKey
        let answer: MoreLike?
        if isHere {
            answer = await VeraShared.shared.more(ref.type, id)
        } else {
            answer = await stremio.moreLike(ref.type, id)
        }
        guard !Task.isCancelled else { return }
        if let answer { stremio.titleLane.see(answer.titles + (answer.collection?.parts.map(\.title) ?? [])) }
        more = Kept(page: page, value: answer)
    }

    private func stopDwell() {
        if let openedAt { dwellMs += max(0, Int(Date().timeIntervalSince(openedAt) * 1000)) }
        openedAt = nil
    }

    private func readEpisodePrefs() {
        (episodeFilter, episodeOrder) = stremio.titleLane.episodePrefs(viewer: stremio.viewer?.id, titleId: id)
    }

    private func keepEpisodePrefs() {
        stremio.titleLane.keepEpisodePrefs(viewer: stremio.viewer?.id, titleId: id, filter: episodeFilter, order: episodeOrder)
    }

    // MARK: - Try again

    private func retryAnswered() {
        if retrying && (pageSrc != .failed || ownSrc != .failed) { retryFresh = true }
    }

    /** What failed leaves first, then everything is asked again */
    private func tryAgain() {
        guard !retrying else { return }
        withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.accelerate(VeraMotion.exit))) { failHidden = true }
        retrying = true
        retryFresh = false
        lostArt = []
        asks += 1
        stremio.open(ref.type, id, videoId: details?.videoId, again: true)
    }

    // MARK: - The page

    private func page(width: CGFloat, height: CGFloat, bar: CGFloat) -> some View {
        let wide = width >= 600
        let isTall = opensTall && !wide && !failed
        let top: CGFloat = isTall ? min(max(height * 0.54, 390), 490) : wide ? min(max(width * 0.42, 326), height * 0.55) : 326
        return ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                TitleHeroView(
                    title: title,
                    picture: heroPicture,
                    poster: poster,
                    tall: isTall && about?.heroPosters.isEmpty == false,
                    width: width,
                    height: top,
                    logo: about?.logo.flatMap { URL(string: $0) } ?? title.logoURL,
                    logoSettled: aboutKnown,
                    worded: isTall && artWorded,
                    certification: about?.certification,
                    ratings: ratings,
                    ratingsShown: DetailAnswerRules.ratingsRevealed(aboutAnswered: aboutKnown, scoresAnswered: mine(reviews) != nil, timedOut: ratingsWaited == pageKey),
                    // (not said twice: "Coming ..." is on the button then)
                    badge: (mine(badge) ?? nil).flatMap { coming != nil && $0.upcoming ? nil : $0 },
                    failed: failed
                )
                if failed {
                    unreachable
                } else {
                    VStack(alignment: .leading, spacing: VeraSpace.lg) { below(bar: bar, height: height) }
                        .padding(.top, VeraSpace.xs)
                        .padding(.bottom, VeraSpace.xxxl + VeraSpace.lg)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            .coordinateSpace(.named(Self.whole))
        }
        .scrollPosition($tabs.place)
        .scrollIndicators(.hidden)
        .dxScrollEdgeEffectHidden(true)
        .ignoresSafeArea(edges: .top)
        // (once the logo reaches the bar, the page goes under it: Apple's own blur leaves the buttons there readable)
        .overlay(alignment: .top) {
            Dx.ground
                .frame(height: bar)
                .overlay(alignment: .bottom) { Dx.hairline.frame(height: 1).opacity(tabsPinned ? 0 : 1) }
                .frame(maxHeight: .infinity, alignment: .top)
                .ignoresSafeArea(edges: .top)
                .opacity(pastTop ? 1 : 0)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
        }
        // (its own copy, over the one in the page that goes on under it)
        .overlay(alignment: .top) {
            if tabsPinned { TitleSeriesTabBar(tabs: tabs).background(Dx.ground) }
        }
        .onChange(of: width, initial: true) { _, width in tabs.room(width) }
        .onScrollGeometryChange(for: CGFloat.self) { $0.contentOffset.y } action: { _, y in tabs.scrolled(to: y) }
        .onScrollPhaseChange { _, phase in
            if phase == .interacting { mine(thumbs)?.close() }
        }
        .onScrollGeometryChange(for: Bool.self) { $0.contentOffset.y > top - bar - 90 } action: { _, past in
            withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) { pastTop = past }
        }
    }

    /** The page from its very top, however far it's scrolled */
    private static let whole = "titlePage"

    /** A season is open, or its episodes are in none: the tabs are there */
    private var tabbed: Bool { episodic && !failed && !videos.isEmpty && (seasonsOpen || videos.allSatisfy { $0.season == nil }) }
    private var tabsPinned: Bool { tabs.pinned && tabbed }

    /**
     * A picture without words at the top; before that's known nothing (it would change under them), then the backdrop. One that
     * didn't load makes room for the next, and after the last for the title's own
     */
    private var heroPicture: URL? {
        var own: [URL] = [title.backdrop, title.art].compactMap { $0 }
        if opensTall, !failed {
            let posters: [URL] = (about?.heroPosters ?? []).compactMap { URL(string: $0.url) }
            if let poster = posters.first(where: { !lostArt.contains($0) }) { return poster }
            if !aboutKnown { return nil }
            if !posters.isEmpty { own.reverse() }
        }
        return own.first { !lostArt.contains($0) }
    }

    /** The top is the title's own poster, with the title printed on it */
    private var artWorded: Bool {
        guard let picture = heroPicture, about?.heroPosters.contains(where: { $0.url == picture.absoluteString }) != true else { return false }
        return TitleHeroRules.worded(picture, about: about) == true
    }

    /** The page takes its picture's colour. A picture without one may not be there at all */
    private func readHero() async {
        guard let picture = heroPicture else { return }
        let colour = await ArtColour.of(picture)
        if Task.isCancelled { return }
        if let colour {
            withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.slow))) { tint = colour }
            return
        }
        let image = await VeraImageCache.shared.load(picture, maxPixelSize: 1024)
        if !Task.isCancelled, image == nil { lostArt.insert(picture) }
    }

    private var ratings: [TitleRating] {
        TitleRating.all(imdb: title.imdb, tmdb: about?.tmdbScore, scores: mine(reviews)??.scores ?? [])
    }

    @ViewBuilder
    private func below(bar: CGFloat, height: CGFloat) -> some View {
        let ready = playable != nil
        let next = nextVideo
        let saved = self.saved(next?.id)
        TitlePlayRow(
            label: playLabel,
            ready: ready || saved?.state == .done,
            progress: resuming ? resumeProgress : nil,
            thumbs: mine(thumbs),
            coming: coming,
            onPlay: { start(next?.id) },
            onRestart: { start(next?.id, fromStart: true) }
        )
        TitleActionRow(
            inList: title.inLibrary,
            ready: ready,
            canCategorise: canCategorise,
            // (Downloads never open on a kids profile, nor before the page has said who's watching)
            downloads: stremio.viewer?.kids == false,
            download: saved,
            canDownload: ready && (!episodic || next != nil) && next?.upcoming != true && coming == nil,
            starting: askedHere && stremio.libraryLane.downloadBusy != nil,
            onList: { whenLive { toggleInList() } },
            onCategory: { sheet = .category },
            onDownload: { askDownload([next?.id ?? id], next.map { TitleDownloadRules.detail(of: $0) } ?? "Film") },
            onPlayDownloaded: { stremio.play(download: $0) },
            onStreams: { openStreams(next?.id) },
            onMore: { sheet = .more }
        )
        TitleStoryBlock(
            story: title.description,
            waiting: words?.state != .ready,
            makerRole: ref.type == "series" ? "Created by" : "Directed by",
            makers: makers,
            // (its line is there from the start while someone may still name them)
            holdsMaker: aboutLate || (ref.type == "movie" && !ready),
            makerWaiting: !aboutKnown || (ref.type == "movie" && !ready),
            onMaker: { search($0) }
        )
        if aboutLate || about?.brands.isEmpty == false {
            TitleBrandsRow(heading: about?.brandsHeading ?? "", brands: about?.brands ?? [], waiting: !aboutKnown)
        }
        if episodic { seriesPart(bar: bar, height: height) } else { rows }
    }

    @ViewBuilder
    private var unreachable: some View {
        if !failHidden && !retryHeld {
            let saved = stremio.kidsNow ? nil : stremio.savedDownload(of: id).flatMap { $0.state == .done ? $0 : nil }
            ReachFailure(
                text: "This title's details didn't load. Check your connection, then try again.",
                second: saved.map { item in ReachFailure.Second(label: "Play downloaded", icon: "play.fill") { stremio.play(download: item) } }
                    ?? (stremio.veraMayOpenDownloads ? ReachFailure.Second { sheet = .downloads } : nil),
                retry: { tryAgain() }
            )
            .transition(.opacity)
        }
    }

    @ViewBuilder
    private func seriesPart(bar: CGFloat, height: CGFloat) -> some View {
        let videos = self.videos
        let seasons = Array(Set(videos.compactMap(\.season))).sorted { a, b in a == 0 ? false : b == 0 ? true : a < b }
        if tabbed {
            VStack(alignment: .leading, spacing: VeraSpace.sm) {
                TitleSeriesTabBar(tabs: tabs)
                    .accessibilityHidden(tabs.pinned)
                    .onGeometryChange(for: CGFloat.self) { $0.frame(in: .named(Self.whole)).minY } action: { tabs.placed(at: $0, under: bar) }
                TitleTabPages(tabs: tabs, room: height - bar - VeraSize.touch - VeraSpace.sm) {
                    TitleEpisodesList(
                        title: title,
                        details: playable,
                        seasons: seasons,
                        season: seasons.isEmpty ? nil : season ?? nextVideo?.season ?? seasons.first,
                        videos: videos,
                        filter: $episodeFilter,
                        order: $episodeOrder,
                        onAllSeasons: { seasonsOpen = false },
                        onSeason: { season = $0 },
                        onPlay: { if !tabs.quiet { start($0.id) } },
                        onStreams: { openStreams($0.id) },
                        onDownload: { ids, what in if !tabs.quiet { askDownload(ids, what) } },
                        onWatched: { video, watched, upTo in whenLive { setWatched(video, watched, upTo: upTo) } }
                    )
                } extras: {
                    VStack(alignment: .leading, spacing: VeraSpace.lg) { rows }.padding(.top, VeraSpace.sm)
                }
            }
        } else {
            if !seasons.isEmpty {
                TitleSeasonsShelf(seasons: seasons, videos: videos, posters: about?.seasonPosters ?? [:], fallback: title.art) { picked in
                    season = picked
                    tabs.reset()
                    seasonsOpen = true
                }
            } else if words?.state == .ready, !packWaits {
                Text("No episodes available yet.").veraFont(.small).foregroundStyle(Dx.muted).padding(.horizontal, VeraSpace.gutter)
            } else {
                Loading()
            }
            if !packWaits, !DetailAnswerRules.seriesCastWaits(isSeries: true, details: words) { rows }
        }
    }

    @ViewBuilder
    private var castRow: some View {
        if !people.isEmpty {
            TitleCastRow(people: people, onAll: { if !tabs.quiet { sheet = .info } }, onPerson: { if !tabs.quiet { search($0.name) } })
        }
    }

    /**
     * How it was, the cast, the trailers, its collection and more like it. Each comes only when those over it are settled, so
     * none is pushed down: until then the last one's place says something is on its way
     */
    @ViewBuilder
    private var rows: some View {
        if canRate, finished || (mine(ratedInTime) ?? rated) {
            // (its place is there before the answer)
            if let visit = mine(thumbs) { TitleThumbsLine(visit: visit) } else { Color.clear.frame(height: VeraSize.touch) }
        }
        if rowsReady { castRow }
        let known = castSettled ? mine(more) : nil
        if castSettled, !trailers.isEmpty {
            TitleClipsRow(clips: trailers) { clip in
                guard !tabs.quiet, let link = clip.link else { return }
                stremio.veraNoteSignal(kind: "trailer", type: ref.type, id: id, name: title.name)
                openURL(link)
            }
        }
        if let known {
            if let set = collection { TitleCollectionRow(name: set.name, parts: set.parts) }
            // (nobody could say: nothing is promised)
            if let answer = known { TitleLikeRow(titles: like(answer), needsKey: answer.needsKey) }
        } else {
            TitleLikeRow(titles: nil, needsKey: false)
        }
    }

    private var ambient: some View {
        ZStack {
            Dx.ground
            if !blocked {
                RadialGradient(
                    stops: [
                        .init(color: tint.opacity(0.76), location: 0),
                        .init(color: tint.opacity(0.30), location: 0.50),
                        .init(color: tint.opacity(0.08), location: 0.82),
                        .init(color: Color.clear, location: 1),
                    ],
                    center: UnitPoint(x: 0.5, y: 0.16),
                    startRadius: 0,
                    endRadius: 520
                )
            }
        }
    }

    // MARK: - What's in it

    private var people: [TitlePerson] {
        if let known = about?.cast, !known.isEmpty { return known }
        if let known = mine(cast), !known.isEmpty { return known }
        guard let d = words else { return [] }
        return d.directors.prefix(3).map { TitlePerson(["name": $0, "character": "Director"]) } + d.cast.prefix(15).map { TitlePerson(["name": $0]) }
    }

    /** No one else is coming for the cast's row */
    private var castSettled: Bool { rowsReady && aboutKnown && words?.state == .ready }

    /** The quick ones stay when the whole answer comes: a row that's being looked at isn't swapped */
    private var trailers: [TitleClip] {
        if let quick = mine(clips), !quick.isEmpty { return quick }
        return (mine(more) ?? nil)?.clips ?? []
    }

    private var collection: (name: String, parts: [MoreLike.Part])? {
        guard let set = (mine(more) ?? nil)?.collection else { return nil }
        let parts = set.parts.filter { $0.title.id == id || !stremio.titleLane.hidden.contains($0.title.id) }
        return parts.count > 1 ? (name: set.name, parts: parts) : nil
    }

    /** Without the collection's own: they're in the row over it */
    private func like(_ answer: MoreLike) -> [Title] {
        let shown = Set(collection?.parts.map(\.title.id) ?? [])
        return answer.titles.filter { !shown.contains($0.id) && !stremio.titleLane.hidden.contains($0.id) }
    }

    private var finished: Bool {
        guard let d = playable else { return false }
        return title.watched || (ref.type == "series" && d.videos.contains(where: \.watched))
    }

    /** What For You learns from: films and series IMDb numbers, and never on a kids profile */
    private var canRate: Bool {
        stremio.viewer?.kids == false && !blocked && (ref.type == "movie" || ref.type == "series") && imdbId != nil
    }

    private var rated: Bool { mine(thumbs)?.saved?.choice != nil }

    /** Whether something is finished is only in Stremio's answer, and that puts a line over the cast: so the cast waits for it */
    private var rowsReady: Bool { !canRate || playable != nil || waited == askKey }

    private var makers: [TitlePerson] {
        if ref.type == "series" {
            if let known = about?.creatorPeople, !known.isEmpty { return known }
            return (about?.creators ?? []).map { TitlePerson(["name": $0]) }
        }
        if let known = about?.directorPeople, !known.isEmpty { return known }
        return (words?.directors ?? []).map { TitlePerson(["name": $0]) }
    }

    private var canCategorise: Bool { TitleWords.canCategorise(title, viewerId: stremio.viewer?.id) }

    private var episodeLine: String? {
        guard let picked = pickedVideoId else { return nil }
        return videos.first { $0.id == picked }.map(TitleWords.episodeLine)
    }

    /** The title's IMDb id (tt…): Stremio's own id for most titles. (Its "imdb" link is the IMDb rating.) */
    private var imdbId: String? { id.wholeMatch(of: /tt\d+/) != nil ? id : nil }
    private var shareLink: URL? { imdbId.flatMap { URL(string: "https://www.imdb.com/title/\($0)/") } }

    private func search(_ name: String) {
        sheet = nil
        stremio.searchFor(name)
    }

    // MARK: - What's open over it

    @ViewBuilder
    private func sheetView(_ sheet: TitleSheet) -> some View {
        switch sheet {
        case .streams:
            StreamsSheet(
                // (the list for going on isn't the one for a Restart: that one is on its way)
                choices: read.fits(pressed) ? current : nil,
                heading: downloading ? "Download: tap a stream" : title.name,
                subheading: downloading ? [title.name, episodeLine].compactMap { $0 }.joined(separator: " · ") : episodeLine,
                downloading: downloading,
                badge: mine(badge) ?? nil,
                // (nor is there anything to ask with when the title itself couldn't be read)
                failed: streamsFailed || (details?.state == .failed && details?.videoId == nil),
                onRetry: {
                    if details?.state == .failed { stremio.open(ref.type, id, videoId: pickedVideoId, again: true) }
                    askStreamsAgain()
                },
                onWrong: { option in
                    let page = pageKey
                    let saved = await stremio.veraWrongVideo(option)
                    if saved == .done, page == pageKey { askStreamsAgain() }
                    return saved
                }
            ) { option, target in play(option, in: target, picked: true) }
        case .quality:
            if let asking {
                DownloadQualitySheet(ask: asking) { quality in
                    let before = stremio.libraryLane.downloadStartSeq
                    stremio.startDownload(asking, quality: quality) { choosing = $0 }
                    askedHere = stremio.libraryLane.downloadStartSeq != before
                }
            }
        case .reviews:
            // (asked, and nobody had an answer: said, rather than waiting on)
            ReviewsView(title: title, reviews: mine(reviews).map { $0 ?? Reviews(["mdbError": "Couldn't get the reviews. Try again later."]) })
        case .more: moreSheet
        case .info:
            TitleInfoSheet(title: title, details: words, about: about, cast: people) { person in
                guard let page = person.page else { return search(person.name) }
                goingTo = page
                self.sheet = nil
            }
        case .category: CategoryPickerSheet(title: title, inList: title.inLibrary)
        case .downloads: VeraSheet(title: "Downloads") { DownloadsView() }
        case .pin: TitleAllowPinSheet(viewerName: viewerName, error: pinError) { allow(pin: $0) }
        }
    }

    private var moreSheet: some View {
        let access = self.access
        return TitleMoreSheet(
            title: title,
            ready: playable != nil,
            hidden: access?.hidden == true,
            allowed: access?.allowed == true,
            rows: MoreSheetRules.rows(
                rating: mine(thumbs)?.canEdit == true,
                canCategorise: canCategorise,
                // (the page has a row of them, when there are any)
                trailer: trailer != nil && trailers.isEmpty,
                otherApp: otherApp != nil,
                canAllow: access?.canAllow == true,
                canHide: access != nil
            ),
            share: shareLink,
            thumbs: mine(thumbs)
        ) { row in
            switch row {
            case .category: sheet = .category
            case .reviews: sheet = .reviews
            case .infoCredits: sheet = .info
            case .otherApp: otherApp?()
            default: sheet = nil
            }
            switch row {
            case .watched:
                let watched = !title.watched
                whenLive { setWatched(watched) }
            case .trailer: if let trailer { openURL(trailer) }
            case .allowKids: allowForKids()
            case .hide: hide(access?.hidden != true)
            default: break
            }
        }
    }

    private var trailer: URL? { title.trailer.flatMap(TitleClip.address) }

    /** Play in another app: never on a kids profile, nor before the page has said who's watching */
    private var otherApp: (() -> Void)? {
        if stremio.viewer?.kids == false, let pick = current?.picked { return { play(pick, in: .otherApp) } }
        return nil
    }

    // MARK: - Not for this viewer

    private var viewerName: String {
        [details?.veraViewer, access?.viewer, stremio.viewer?.name].compactMap { $0 }.first { !$0.isEmpty } ?? "this profile"
    }

    /** In place of the whole page (no Play, streams, episodes or menu): as on Android (VeraNotFor, DetailScreen.kt) */
    private func notFor(_ block: String, height: CGFloat) -> some View {
        ScrollView {
            VStack(spacing: VeraSpace.md) {
                if block == "pending" {
                    ProgressView().controlSize(.large).tint(Dx.muted)
                    Text("Checking what this title is rated…").veraFont(.body).foregroundStyle(Dx.muted)
                } else {
                    LumiMark(symbol: block == "hidden" ? "eye.slash" : "lock.fill")
                    Text(block == "hidden" ? "Hidden on \(viewerName)" : "Not for \(viewerName)")
                        .veraFont(.editorial)
                        .foregroundStyle(Dx.ivory)
                        .accessibilityAddTraits(.isHeader)
                    Text(block == "hidden" ? "This title was hidden on this profile." : "This title isn't rated for this profile.")
                        .veraFont(.body)
                        .foregroundStyle(Dx.muted)
                }
                ViewThatFits(in: .horizontal) {
                    // (side by side they share the width: at just its words' own, a label can lose its last letters)
                    HStack(spacing: VeraSpace.md) { notForButtons(block, wide: block != "pending") }
                    VStack(spacing: VeraSpace.sm) { notForButtons(block, wide: true) }
                }
                .frame(maxWidth: 400)
                .padding(.top, VeraSpace.sm)
            }
            .multilineTextAlignment(.center)
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.vertical, VeraSpace.xxxl)
            .frame(maxWidth: .infinity, minHeight: height)
        }
        .scrollBounceBehavior(.basedOnSize)
    }

    @ViewBuilder
    private func notForButtons(_ block: String, wide: Bool) -> some View {
        VeraButton(label: "Go back", kind: .primary, wide: wide) { dismiss() }
        if block == "yes" { VeraButton(label: "Allow with PIN", wide: wide) { allow(pin: nil) } }
        if block == "hidden" { VeraButton(label: "Unhide", wide: wide) { hide(false) } }
    }

    /** Blocked: whatever was open or waiting to play stops. Cleared: what the page was opened for goes on. */
    private func blockChanged(_ block: String?) {
        if let block {
            // (the PIN is asked for on a blocked page)
            if sheet != .pin { sheet = nil }
            forgetStreams()
            if block != "pending" { pressed.end() }
            return
        }
        guard details != nil else { return }
        if pressed.target != nil {
            sheet = .streams
        } else {
            whenReady()
        }
    }

    /** "Allow with PIN" on a kids profile: only lets this title through */
    private func allow(pin: String?) {
        let page = pageKey
        Task {
            let answer = await stremio.veraAllow(ref.type, id, pin: pin)
            guard page == pageKey else { return }
            guard let answer else {
                if sheet == .pin { pinError = "That didn't work. Try again." } else { stremio.show("That didn't work. Try again.") }
                return
            }
            if answer.bool("needPin") {
                sheet = .pin
            } else if answer.bool("wrongPin") {
                pinError = "That isn't the parental PIN."
            } else {
                sheet = nil
                await verdictChanged()
            }
        }
    }

    private func allowForKids() {
        let page = pageKey
        Task {
            let answer = await stremio.veraAllow(ref.type, id)
            guard page == pageKey else { return }
            guard let answer else { return stremio.show("That didn't work. Try again.") }
            memory.change(page: page) { $0.allowed = answer.bool("allowed") }
            stremio.show(answer.bool("allowed") ? "Kids profiles can open it now" : "Kids profiles go by its rating again")
        }
    }

    private func hide(_ hidden: Bool) {
        let page = pageKey, title = self.title
        Task {
            let saved = await stremio.veraHide(title, hidden: hidden)
            guard page == pageKey, saved != .gone else { return }
            guard saved == .done else { return stremio.show("That didn't work. Try again.") }
            // (the page they were on is gone when it was hidden from a kids profile)
            if block != nil { return await verdictChanged() }
            memory.change(page: page) { $0.hidden = hidden }
            stremio.show(hidden ? "Hidden from your lists" : "It shows in your lists again") {
                Task {
                    guard page == pageKey else { return }
                    switch await stremio.veraHide(title, hidden: !hidden) {
                    case .done: memory.change(page: page) { $0.hidden = !hidden }
                    case .failed: stremio.show("That didn't work. Try again.")
                    case .gone: break
                    }
                }
            }
        }
    }

    /** The page is asked again whether it may open: nothing here decides that */
    private func verdictChanged() async {
        let page = pageKey
        let answer = await stremio.veraTitle(ref.type, id)
        guard page == pageKey else { return }
        memory.heard(answer, page: page)
        // (another title may be open over it by now: then it's asked again once they're back)
        if stremio.titleLane.pages.asked == id { stremio.open(ref.type, id, videoId: details?.videoId, again: true) }
    }

    // MARK: - My List, and what's watched

    // Each says it worked only once it did, and only to the viewer who asked.

    private func toggleInList() {
        let add = !title.inLibrary, page = pageKey
        Task {
            guard said(await stremio.setInLibrary(add)) else { return }
            VeraHaptics.confirm()
            stremio.show(add ? "Added to your Library" : "Removed from your Library") {
                guard page == pageKey else { return }
                // (Stremio changes the title that's open)
                guard live else { return stremio.show("Open it again to change that") }
                Task { _ = said(await stremio.setInLibrary(!add)) }
            }
        }
    }

    private func setWatched(_ watched: Bool) {
        let visit = mine(thumbs)
        Task {
            guard said(await stremio.setWatched(watched)) else { return }
            visit?.markWatched(watched)
            stremio.show(watched ? "Marked as watched" : "Marked as not watched")
        }
    }

    private func setWatched(_ video: Video, _ watched: Bool, upTo: Bool) {
        Task { _ = said(await stremio.setWatched(video: video.id, watched, upTo: upTo)) }
    }

    /** Whether it was kept. When it wasn't, that's said here */
    private func said(_ saved: TitleSaved) -> Bool {
        if saved == .failed { stremio.show(Self.unsaved) }
        return saved == .done
    }

    // MARK: - Playing

    /** What Play starts: the episode they're in the middle of, else the first one that's out */
    private var pickedVideoId: String? { details?.videoId ?? memory.videoId(page: pageKey) }

    private var nextVideo: Video? {
        guard episodic, let d = playable else { return nil }
        // (the one picked first: the page moves it on to the next episode after one is finished)
        if let picked = d.videos.first(where: { $0.id == pickedVideoId }) ?? TitleOpening.episode(ref, in: d.videos) { return picked }
        return d.videos.first { $0.id == d.resumeVideoId }
            ?? d.videos.first { ($0.season ?? 0) > 0 && !$0.upcoming } ?? d.videos.first
    }

    /** What Continue Watching has of it, for the button until the page's own answer */
    private var kept: Continue? { stremio.continueWatching.first { $0.title.id == id } }

    private var coming: String? { started ? nil : mine(comingAt) ?? nil }
    /** They're in it, have seen it or have it here: whatever its dates say, there's something to play */
    private var started: Bool {
        kept != nil || resuming || finished || title.watched || saved(nextVideo?.id)?.state == .done
            || playable?.videos.contains { $0.watched || ($0.progress ?? 0) > 0 } == true
    }
    /** The release and the streams as they are now: what's in them, not only how many, since both can change in place */
    private var releaseKey: Int {
        var facts = Hasher()
        for key in ["status", "theatricalDate", "onlineDate"] { facts.combine(about?.release?.text(key)) }
        facts.combine(about?.release?.bool("theatricalConfirmed"))
        for s in current?.items ?? [] { facts.combine(s.source); facts.combine(s.clip); facts.combine(s.pending) }
        facts.combine(current == nil)
        facts.combine(current?.settled)
        facts.combine(today)
        return facts.finalize()
    }
    private var comingKey: String {
        let d = playable
        var facts = Hasher()
        for v in d?.videos ?? [] { facts.combine(v.season); facts.combine(v.released); facts.combine(v.upcoming) }
        facts.combine(d?.title?.year)
        facts.combine(about?.status)
        facts.combine(about?.released)
        return "\(pageKey)-\(started)-\(d?.videos.count ?? -1)-\(d?.status ?? fitting?.status ?? "")-\(d?.released ?? "")-\(about != nil)-\(facts.finalize())-\(releaseKey)"
    }

    private var resuming: Bool {
        guard let d = playable else { return (kept?.progress ?? 0) > 0 }
        return d.resumeMs > 0 && (episodic ? nextVideo?.id == d.resumeVideoId : d.resumeVideoId == nil || d.resumeVideoId == id)
    }

    private var resumeProgress: Double {
        guard let d = playable else { return kept?.progress ?? 0 }
        return d.durationMs > 0 ? min(max(d.resumeMs / d.durationMs, 0), 1) : 0
    }

    private var playLabel: String {
        let verb = resuming ? "Resume" : "Play"
        let left = resuming ? playable.flatMap { TitleWords.remainingText(resumeMs: $0.resumeMs, durationMs: $0.durationMs) } : nil
        if episodic {
            let episode = playable == nil ? episodeLabel(kept?.videoId) : nextVideo.flatMap { v in v.season.flatMap { s in v.episode.map { "S\(s) E\($0)" } } }
            return [[verb, episode].compactMap { $0 }.joined(separator: " "), left].compactMap { $0 }.joined(separator: " · ")
        }
        if !resuming && title.watched { return "Watch again" }
        return [verb, left].compactMap { $0 }.joined(separator: " · ")
    }

    /** The film's download, or the episode's. None on a kids profile */
    private func saved(_ videoId: String?) -> Downloads.Item? {
        guard !stremio.kidsNow, !episodic || videoId != nil else { return nil }
        return stremio.savedDownload(of: id, videoId: episodic ? videoId : nil)
    }

    /** Picks an episode, when it isn't the one the page has */
    private func pick(_ videoId: String?) {
        guard episodic, let videoId, videoId != details?.videoId else { return }
        forgetStreams()
        stremio.open(ref.type, id, videoId: videoId)
    }

    private func forgetStreams() {
        choices = nil
        read.key = ""
        streamsFailed = false
    }

    private func askStreamsAgain() {
        read.key = ""
        streamsFailed = false
        streamsAsk += 1
    }

    private func openStreams(_ videoId: String?, download: Bool = false) {
        guard !blocked else { return }
        pick(videoId)
        if streamsFailed { askStreamsAgain() }
        downloading = download
        // (a list opened by hand isn't Restart's, also when a Play was still waiting: one read for it is read again)
        pressed.end()
        sheet = .streams
    }

    /** Downloads a film, an episode or what's left of a season: at the quality they always use, or the one they pick now */
    private func askDownload(_ videoIds: [String], _ detail: String) {
        guard !blocked else { return }
        // (a second one would call off the first)
        if let busy = stremio.libraryLane.downloadBusy { return stremio.show(busy) }
        let before = stremio.libraryLane.downloadStartSeq
        stremio.requestDownload(type: ref.type, metaId: id, videoIds: videoIds, title: title.name, detail: detail) { openStreams($0, download: true) }
        // (nothing starts for what's there already)
        askedHere = stremio.libraryLane.downloadStartSeq != before
        // (this page asks: Downloads, which may be open under it, would as well)
        guard let ask = stremio.libraryLane.downloadAsk else { return }
        stremio.libraryLane.downloadAsk = nil
        stremio.libraryLane.downloadOnChoose = nil
        asking = ask
        sheet = .quality
    }

    private func start(_ videoId: String?, fromStart: Bool = false) {
        guard !blocked else { return }
        let target = videoId ?? details?.videoId ?? id
        if let item = saved(target), item.state == .done { return stremio.play(download: item, fromStart: fromStart) }
        // (read before another episode is picked: it's about the one they were on. With Just press Play the pick is its own)
        let justPlays = current.map { $0.videoId == target && $0.justPlay } ?? false
        let leftOff = !fromStart && !justPlays && resuming && (!episodic || target == playable?.resumeVideoId)
        pick(videoId)
        if streamsFailed { askStreamsAgain() }
        downloading = false
        pressed = PlayWait(target: target, fromStart: fromStart, resuming: leftOff)
        sheet = .streams
        justPlayIfSure()
    }

    /** A film opened before its streams' own id was known: Play waits for that one now */
    private func promoteWaiting(_ resolved: String?) {
        guard !episodic, pressed.target == id, let resolved, !resolved.isEmpty, resolved != id else { return }
        pressed.target = resolved
        justPlayIfSure()
    }

    private func waitingMatches(_ c: StreamChoices) -> Bool {
        if pressed.target == c.videoId { return true }
        return !episodic && pressed.target == id && !(c.videoId ?? "").isEmpty && (details?.videoId == nil || details?.videoId == c.videoId)
    }

    /** Just press Play: the stream chosen last time plays at once, anything else once it's sure (PlayWait.sure) */
    private func justPlayIfSure() {
        guard !blocked, let c = current, c.justPlay, waitingMatches(c), read.fits(pressed), let pick = c.picked else { return }
        if pressed.sure(sameAsLastTime: c.sameAsLastTime, settled: c.settled) { play(pick) }
    }

    /**
     * Only through Stremio+Play.swift: the last 18+ check is there. [picked]: tapped in the list. That's the viewer's own
     * choice unless it's the one Play would take: then the next best stands in when it won't play
     */
    private func play(_ option: StreamOption, in target: Stremio.Target = .player, picked: Bool = false) {
        guard !blocked else { return }
        let fromStart = pressed.fromStart
        playedFromStart = fromStart && target != .download
        sheet = nil
        pressed.end()
        let request = stremio.play(option, in: target, manual: picked && option.index != current?.pick, fromStart: fromStart)
        // (a download that was asked for goes on after they leave)
        playRequest = target == .download ? 0 : request
    }
}
