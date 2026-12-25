import SwiftUI

/**
 * A film or show: its art at the top in the art's own colour, the logo, Play (one
 * tap: dx.bi picks the stream), then the seasons and episodes. The art stays put as the page scrolls
 * up over it, fading and blurring away.
 */
struct TitleView: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var scenePhase
    var ref: TitleRef

    @State private var choices: StreamChoices?
    /** Play was pressed for this video: dx.bi's pick plays as soon as it's sure */
    @State private var waitingFor: String?
    @State private var streamsOpen = false
    @State private var season: Int?
    @State private var lastStreamsKey = ""
    @State private var tint = Dx.raised
    @State private var reviews: Reviews?
    @State private var reviewsOpen = false
    @State private var moreText = false
    @State private var autoPlayed = false
    @State private var openedAt: Date? = nil
    @State private var activeDwellMs: Int = 0
    /** The cast with photos (TMDB, with a key in Vera settings), else nil */
    @State private var cast: [JSON]?

    private var details: Details? { stremio.details?.metaId == ref.id ? stremio.details : nil }
    /** Vera: this title may not play for the viewer (a kids profile's rating, or they hid it), or isn't cleared yet */
    private var blocked: Bool { details?.veraBlock != nil }
    private var title: Title { details?.title ?? Title(id: ref.id, type: ref.type, name: ref.name) }
    private var current: StreamChoices? {
        guard let c = choices, let v = details?.videoId, c.videoId == v else { return nil }
        return c
    }

    var body: some View {
        GeometryReader { g in
            if let block = details?.veraBlock {
                notFor(block)
            } else {
                page(width: g.size.width)
            }
        }
        .onChange(of: details?.veraBlock, initial: true) { old, block in
            if block != nil || old != nil { blockChanged(block) }
        }
        // the art's colour above, the ground below (what shows past either end of the page)
        .background {
            VStack(spacing: 0) {
                blocked ? Dx.ground : tint
                Dx.ground
            }
            .ignoresSafeArea()
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .topBarTrailing) {
                if !blocked, let link = shareLink { ShareLink(item: link) { Image(systemName: "square.and.arrow.up") } }
            }
        }
        .sheet(isPresented: $streamsOpen) {
            StreamsSheet(choices: current, heading: title.name, subheading: episodeLine) { option, target in
                play(option, in: target)
            }
        }
        .sheet(isPresented: $reviewsOpen) { ReviewsView(title: title, reviews: reviews) }
        .onAppear {
            activeDwellMs = 0
            if !ref.play && scenePhase == .active { openedAt = Date() }
        }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active {
                if !ref.play && openedAt == nil { openedAt = Date() }
            } else if let started = openedAt {
                activeDwellMs += max(0, Int(Date().timeIntervalSince(started) * 1000))
                openedAt = nil
            }
        }
        .onDisappear {
            if let started = openedAt, !ref.play {
                activeDwellMs += max(0, Int(Date().timeIntervalSince(started) * 1000))
            }
            openedAt = nil
            let ms = activeDwellMs
            activeDwellMs = 0
            if !ref.play && ms >= 400 {
                stremio.veraNoteDwell(type: ref.type, id: ref.id, name: title.name, ms: ms)
            }
        }
        .task(id: ref.id) {
            if stremio.details?.metaId != ref.id { stremio.open(ref.type, ref.id) }
            if ref.play, !autoPlayed, isCanonicalMovieId, stremio.viewer != nil, stremio.viewer?.kids == false, !blocked {
                autoPlayed = true
                start(nil)
            }
            reviews = await stremio.reviews(ref.type, ref.id)
        }
        .task(id: "\(ref.id)-\(details?.state == .ready)") {
            guard let d = details, d.state == .ready else { return }
            let names: [JSON] = d.directors.prefix(3).map { ["name": $0, "role": "Director"] } + d.cast.prefix(13).map { ["name": $0, "role": ""] }
            cast = await stremio.cast(ref.type, imdbId ?? "", names: names)
        }
        .task(id: title.background ?? title.poster) {
            if let c = await ArtColour.of(title.backdrop) { withAnimation(VeraMotion.out(VeraMotion.slow)) { tint = c } }
        }
        // a series: the episode they're on, ready before Play is pressed
        .onChange(of: details?.state == .ready, initial: true) { whenReady() }
        // The episode picked shows in its season (back from the player, the page picks the next one
        // when the last was finished: dxbi-engine.js afterPlaying)
        .onChange(of: details?.videoId) { _, id in
            guard let d = details, let v = d.videos.first(where: { $0.id == id }), let s = v.season else { return }
            season = s
        }
        // dx.bi's reading of the streams, again as more addons answer
        .task(id: "\(details?.streamsKey ?? "")-\(ref.play || waitingFor != nil)-\(blocked)") {
            guard !blocked, let key = details?.streamsKey, details?.videoId != nil else { return }
            let direct = ref.play || waitingFor != nil
            if key == lastStreamsKey && !direct { return }
            lastStreamsKey = key
            choices = await stremio.streams(immediate: direct)
            justPlayIfSure()
        }
        .task(id: blocked ? nil : waitingFor) {
            guard waitingFor != nil, !blocked else { return }
            try? await Task.sleep(for: .seconds(6))
            if let c = current, c.justPlay, waitingMatches(c), let pick = c.picked { play(pick) }
        }
        .onChange(of: details?.videoId) { _, resolved in
            if ref.type != "series", waitingFor == ref.id, let resolved, !resolved.isEmpty, resolved != ref.id {
                waitingFor = resolved
                justPlayIfSure()
            }
        }
        .onChange(of: current?.videoId) { _, resolved in
            if ref.type != "series", waitingFor == ref.id, let resolved, !resolved.isEmpty, resolved != ref.id {
                waitingFor = resolved
                justPlayIfSure()
            }
        }
    }

    private func page(width: CGFloat) -> some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 0) {
                header(width: width)
                VStack(alignment: .leading, spacing: VeraSpace.rowBottom) {
                    if ref.type == "series" { episodes(width: width) }
                    extras
                }
                .padding(.vertical, VeraSpace.xxl)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Dx.ground)
            }
        }
        .scrollIndicators(.hidden)
        .ignoresSafeArea(edges: .top)
    }

    // MARK: - Not for this viewer

    /** In place of the whole page (no Play, streams, episodes or menu): as on Android (VeraNotFor, DetailScreen.kt) */
    private func notFor(_ block: String) -> some View {
        let viewer = details?.veraViewer ?? ""
        let who = viewer.isEmpty ? "this profile" : viewer
        return VStack(spacing: VeraSpace.md) {
            if block == "pending" {
                ProgressView().controlSize(.large).tint(Dx.muted)
                Text("Checking what this title is rated…").foregroundStyle(Dx.muted)
            } else {
                LumiMark(symbol: block == "hidden" ? "eye.slash" : "lock.fill")
                Text(block == "hidden" ? "Hidden on \(who)" : "Not for \(who)").veraFont(.editorial).foregroundStyle(Dx.ivory)
                Text(block == "hidden" ? "This title was hidden on this profile." : "This title isn't rated for this profile.")
                    .foregroundStyle(Dx.muted)
            }
            VeraButton(label: "Go back") { dismiss() }
                .padding(.top, VeraSpace.sm)
        }
        .multilineTextAlignment(.center)
        .padding(.horizontal, VeraSpace.gutter)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    /** Blocked: whatever was open or waiting to play stops. Cleared: what the page was opened for goes on. */
    private func blockChanged(_ block: String?) {
        if let block {
            streamsOpen = false
            reviewsOpen = false
            choices = nil
            lastStreamsKey = ""
            if block != "pending" { waitingFor = nil }
            return
        }
        guard details != nil else { return }
        if waitingFor != nil {
            streamsOpen = true
        } else {
            whenReady()
        }
    }

    // MARK: - Playing

    /** The page has its details: the season and episode they're on, and Play when it was opened to play */
    private func whenReady() {
        guard !blocked, let d = details, d.state == .ready else { return }
        if ref.type == "series" {
            if season == nil { season = nextVideo(d)?.season ?? d.seasons.first }
            if d.videoId == nil, let v = nextVideo(d) { stremio.open(ref.type, ref.id, videoId: v.id) }
        }
        if ref.play && !autoPlayed {
            autoPlayed = true
            start(nextVideo(d)?.id)
        }
    }

    private var isCanonicalMovieId: Bool {
        guard ref.type == "movie" else { return false }
        return ref.id.wholeMatch(of: /tt\d+/) != nil || ref.id.wholeMatch(of: /tmdb:\d+/) != nil
    }

    /** What Play starts: the episode they're in the middle of, else the first one that's out */
    private func nextVideo(_ d: Details) -> Video? {
        guard ref.type == "series" else { return nil }
        // (the one picked first: the page moves it on to the next episode after one is finished)
        return d.videos.first { $0.id == d.videoId } ?? d.videos.first { $0.id == d.resumeVideoId } ?? d.videos.first { ($0.season ?? 0) > 0 && !$0.upcoming } ?? d.videos.first
    }

    private func start(_ videoId: String?) {
        guard !blocked else { return }
        let target = videoId ?? details?.videoId ?? ref.id
        if ref.type == "series", let videoId, videoId != details?.videoId {
            choices = nil
            stremio.open(ref.type, ref.id, videoId: videoId)
        }
        waitingFor = target
        streamsOpen = true
        justPlayIfSure()
    }

    private func waitingMatches(_ c: StreamChoices) -> Bool {
        if waitingFor == c.videoId { return true }
        return ref.type != "series" && waitingFor == ref.id && !(c.videoId ?? "").isEmpty && (details?.videoId == nil || details?.videoId == c.videoId)
    }

    /** Just press Play: the stream chosen last time plays at once, anything else once every addon has answered */
    private func justPlayIfSure() {
        guard !blocked, let c = current, c.justPlay, waitingMatches(c), let pick = c.picked else { return }
        if c.sameAsLastTime || c.settled { play(pick) }
    }

    private func play(_ option: StreamOption, in target: Stremio.Target = .player) {
        guard !blocked else { return }
        waitingFor = nil
        streamsOpen = false
        stremio.play(option, in: target)
    }

    private var playLabel: String {
        guard let d = details else { return "Play" }
        if ref.type == "series", let v = nextVideo(d), let s = v.season, let e = v.episode {
            let resuming = v.id == d.resumeVideoId && d.resumeMs > 0
            return "\(resuming ? "Resume" : "Play") S\(s), E\(e)"
        }
        return d.resumeMs > 0 && d.resumeVideoId == ref.id ? "Resume" : "Play"
    }

    private var episodeLine: String? {
        guard let d = details, let v = d.videos.first(where: { $0.id == d.videoId }), let s = v.season, let e = v.episode else { return nil }
        return "S\(s), E\(e) · \(v.title)"
    }

    /** The title's IMDb id (tt…): Stremio's own id for most titles. (Its "imdb" link is the IMDb rating.) */
    private var imdbId: String? {
        ref.id.wholeMatch(of: /tt\d+/) != nil ? ref.id : nil
    }

    private var shareLink: URL? {
        imdbId.flatMap { URL(string: "https://www.imdb.com/title/\($0)/") }
    }

    // MARK: - The top: art, logo, Play

    private func header(width: CGFloat) -> some View {
        let artHeight = width * 0.9
        return VStack(spacing: VeraSpace.md) {
            // the art is behind (below); this space shows it, with the logo low on it
            Color.clear
                .frame(width: width, height: artHeight)
                .overlay(alignment: .bottom) {
                    TitleLogo(title: title, maxHeight: 110)
                        .frame(maxWidth: min(width * 0.75, 380))
                        .padding(.bottom, -10)
                }
            VStack(spacing: VeraSpace.md) {
                Text(([typeName(title.type)] + title.genres.prefix(3)).joined(separator: " · "))
                    .veraFont(.meta)
                    .foregroundStyle(Dx.secondary)
                    .padding(.top, VeraSpace.sm)
                buttons
                if let d = title.description {
                    Button { withAnimation(VeraMotion.standard(VeraMotion.ui)) { moreText.toggle() } } label: {
                        Text(d)
                            .foregroundStyle(Dx.secondary)
                            .lineLimit(moreText ? nil : 3)
                            .multilineTextAlignment(.leading)
                            .frame(maxWidth: .infinity, alignment: .leading)
                    }
                    .buttonStyle(.plain)
                }
                facts
                if let scores = reviews?.scores, !scores.isEmpty { scoreRow(scores) }
            }
            .padding(.horizontal, VeraSpace.gutter)
            .padding(.bottom, VeraSpace.xxl)
        }
        .background(alignment: .top) {
            // The page scrolls up over the art, which stays where it is and fades and
            // blurs as it's covered (and grows when the page is pulled down)
            Art(url: title.backdrop)
                .frame(width: width, height: artHeight)
                .clipped()
                .overlay(LinearGradient(stops: [.init(color: Dx.ground.opacity(0.3), location: 0), .init(color: tint.opacity(0), location: 0.3), .init(color: tint, location: 1)], startPoint: .top, endPoint: .bottom))
                .visualEffect { content, proxy in
                    let y = proxy.frame(in: .scrollView(axis: .vertical)).minY
                    let covered = min(max(-y / (artHeight * 0.8), 0), 1)
                    return content
                        .scaleEffect(y > 0 ? 1 + y / artHeight : 1, anchor: .bottom)
                        .offset(y: y < 0 ? -y : 0)
                        .blur(radius: covered * 14)
                        .opacity(1 - covered)
                }
        }
        // the art's colour runs down to the end of the scores, where the seasons start on the ground
        .background(tint)
    }

    private var buttons: some View {
        let inList = title.inLibrary
        return HStack(spacing: VeraSpace.md) {
            VeraButton(label: playLabel, icon: "play.fill", kind: .primary, wide: true) { start(details.flatMap(nextVideo)?.id) }
                .disabled(details?.state != .ready)
            CircleButton(icon: inList ? "checkmark" : "plus", label: inList ? "Remove from Library" : "Add to Library") {
                stremio.setInLibrary(!inList)
                stremio.show(inList ? "Removed from your Library" : "Added to your Library")
            }
            Menu {
                Button { stremio.setWatched(!title.watched) } label: {
                    Label(title.watched ? "Mark as Unwatched" : "Mark as Watched", systemImage: title.watched ? "eye.slash" : "eye")
                }
                if let trailer = title.trailer, let url = URL(string: "https://www.youtube.com/watch?v=\(trailer)") {
                    Link(destination: url) { Label("Trailer", systemImage: "film") }
                }
                Button { reviewsOpen = true } label: { Label("Reviews", systemImage: "star") }
                if details?.videoId != nil {
                    Button { streamsOpen = true } label: { Label("Choose a Stream", systemImage: "list.bullet") }
                }
                if stremio.viewer?.kids == false, let pick = current?.picked {
                    Button { play(pick, in: .otherApp) } label: { Label("Play with External Player", systemImage: "arrow.up.forward.app") }
                    Button { play(pick, in: .download) } label: { Label("Download", systemImage: "arrow.down.circle") }
                }
            } label: {
                CircleFace(icon: "ellipsis")
            }
            .accessibilityLabel("More")
        }
        .frame(maxWidth: 400)
    }

    private var facts: some View {
        HStack(spacing: VeraSpace.sm) {
            Text([title.year, title.runtime].compactMap { $0 }.joined(separator: " · "))
            if title.watched { Badge(text: "WATCHED") }
            Spacer(minLength: 0)
        }
        .veraFont(.meta)
        .foregroundStyle(Dx.secondary)
    }

    private func scoreRow(_ scores: [Score]) -> some View {
        Button { reviewsOpen = true } label: {
            ScrollView(.horizontal) {
                HStack(spacing: VeraSpace.lg) {
                    ForEach(scores.prefix(5)) { s in
                        VStack(alignment: .leading, spacing: 0) {
                            Text(s.value).veraFont(.card)
                            Text(s.name).veraFont(.meta).foregroundStyle(Dx.secondary)
                        }
                    }
                    Image(systemName: "chevron.right").foregroundStyle(Dx.secondary).accessibilityHidden(true)
                }
            }
            .scrollIndicators(.hidden)
        }
        .buttonStyle(.plain)
    }

    // MARK: - Episodes

    @ViewBuilder
    private func episodes(width: CGFloat) -> some View {
        if let d = details, !d.videos.isEmpty {
            let shown = d.videos.filter { $0.season == (season ?? d.seasons.first) }
            VStack(alignment: .leading, spacing: 0) {
                Menu {
                    Picker("Season", selection: Binding(get: { season ?? d.seasons.first ?? 1 }, set: { season = $0 })) {
                        ForEach(d.seasons, id: \.self) { s in Text(s == 0 ? "Specials" : "Season \(s)").tag(s) }
                    }
                } label: {
                    HStack(spacing: VeraSpace.sm) {
                        let s = season ?? d.seasons.first ?? 1
                        Text(s == 0 ? "Specials" : "Season \(s)").veraFont(.header)
                        Image(systemName: "chevron.down").font(.system(size: 13, weight: .semibold)).foregroundStyle(Dx.muted).accessibilityHidden(true)
                    }
                    .foregroundStyle(Dx.text)
                    .frame(minHeight: VeraSize.touch)
                }
                .padding(.horizontal, VeraSpace.gutter)
                ScrollViewReader { proxy in
                    ScrollView(.horizontal) {
                        LazyHStack(alignment: .top, spacing: VeraSpace.md) {
                            ForEach(shown) { v in episodeButton(v, width: min(width * 0.72, 340), d: d).id(v.id) }
                        }
                        .scrollTargetLayout()
                    }
                    .contentMargins(.horizontal, VeraSpace.gutter, for: .scrollContent)
                    .scrollTargetBehavior(.viewAligned)
                    .scrollIndicators(.hidden)
                    // the episode they're on, in view (once the episodes are there, and again on its season)
                    .task(id: "\(shown.count)-\(season ?? -1)-\(d.videoId ?? "")") {
                        guard let v = nextVideo(d), shown.contains(where: { $0.id == v.id }) else { return }
                        try? await Task.sleep(for: .milliseconds(250))
                        withAnimation(VeraMotion.standard(VeraMotion.move)) { proxy.scrollTo(v.id, anchor: .leading) }
                    }
                }
            }
        }
    }

    private func episodeButton(_ v: Video, width: CGFloat, d: Details) -> some View {
        Button { start(v.id) } label: {
            EpisodeCard(video: v, width: width, fallbackArt: title.backdrop, playing: v.id == nextVideo(d)?.id)
        }
        .buttonStyle(VeraPressStyle())
        .holdMenu(v.title.ifEmpty(title.name), meta: [v.season, v.episode].contains(nil) ? "" : "S\(v.season ?? 0), E\(v.episode ?? 0)") {
            Button { start(v.id) } label: { Label("Play", systemImage: "play.fill") }
            Button {
                choices = nil
                stremio.open(ref.type, ref.id, videoId: v.id)
                streamsOpen = true
            } label: { Label("Choose a Stream", systemImage: "list.bullet") }
            Divider()
            if v.watched {
                Button { stremio.setWatched(video: v.id, false) } label: { Label("Mark as Unwatched", systemImage: "eye.slash") }
            } else {
                Button { stremio.setWatched(video: v.id, true) } label: { Label("Mark as Watched", systemImage: "eye") }
            }
            if (v.episode ?? 0) > 1 {
                Button { stremio.setWatched(video: v.id, true, upTo: true) } label: { Label("Mark Up to Here as Watched", systemImage: "checkmark.circle") }
            }
        }
    }

    // MARK: - Cast, crew

    @ViewBuilder
    private var extras: some View {
        if let d = details, !(d.cast.isEmpty && d.directors.isEmpty) || cast?.isEmpty == false {
            VStack(alignment: .leading, spacing: 0) {
                RowHeader(title: "Cast & Crew")
                ScrollView(.horizontal) {
                    HStack(alignment: .top, spacing: VeraSpace.sm) {
                        if let cast, !cast.isEmpty {
                            ForEach(Array(cast.enumerated()), id: \.offset) { _, p in person(name: p.string("name"), role: p.text("role"), photo: p.text("photo")) }
                        } else if let d = details {
                            ForEach(d.directors.prefix(3), id: \.self) { person(name: $0, role: "Director", photo: nil) }
                            ForEach(d.cast.prefix(15), id: \.self) { person(name: $0, role: nil, photo: nil) }
                        }
                    }
                    .padding(.horizontal, VeraSpace.gutter)
                }
                .scrollIndicators(.hidden)
            }
        }
    }

    /** Someone in it: tapping them searches for them, as on the desktop */
    private func person(name: String, role: String?, photo: String?) -> some View {
        Button { stremio.searchFor(name) } label: {
            VStack(spacing: VeraSpace.xs) {
                ZStack {
                    Text(name.split(separator: " ").compactMap(\.first).prefix(2).map(String.init).joined())
                        .veraFont(.editorial)
                        .foregroundStyle(Dx.muted)
                    if let photo, let url = URL(string: photo) {
                        AsyncImage(url: url) { phase in
                            if let image = phase.image { image.resizable().scaledToFill() }
                        }
                    }
                }
                .frame(width: 76, height: 76)
                .background(Dx.raised)
                .clipShape(.circle)
                .overlay(Circle().strokeBorder(Dx.hairline))
                Text(name).veraFont(.label).lineLimit(2).multilineTextAlignment(.center).padding(.top, VeraSpace.xs)
                if let role, !role.isEmpty { Text(role).veraFont(.meta).foregroundStyle(Dx.muted).lineLimit(2).multilineTextAlignment(.center) }
            }
            .frame(width: 92)
        }
        .buttonStyle(VeraPressStyle())
    }
}
