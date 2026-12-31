import SwiftUI

/**
 * Unified dark bottom settings sheet for the player, matching Android's `PhoneControls.kt`
 * (`player-settings.png`, `player-subtitles.png`, `player-audio.png`, `player-speed.png`,
 * `player-quality.png`, `player-picture.png`, `player-stream-info.png`) plus Episodes and
 * Sleep timer subpages.
 */
struct PlayerSettingsSheet: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.dynamicTypeSize) private var textSize

    let playback: Playback
    let sideways: Bool
    @Binding var page: PlayerControlsModel.SheetPage?
    var onDismiss: () -> Void

    @State private var dragOffset: CGFloat = 0
    @State private var selectedSeason: Int?
    /** The rows' own height, and the handle's with the page's title: the sheet is as high as both, up to its most */
    @State private var rowsHeight: CGFloat?
    @State private var topHeight: CGFloat = 0
    @State private var footHeight: CGFloat = 0
    /** Subtitles and Audio since they opened, and the language whose versions are shown */
    @State private var menus = LanguageMenus()
    @State private var openLanguage: String?

    private var accentColor: Color { Color(playback.accent) }

    var body: some View {
        GeometryReader { geo in
            let current = page ?? .main
            // (the sheet goes down to the screen's edge: its rows scroll over the home indicator, the last one stops above it)
            let edge = geo.safeAreaInsets.bottom
            let maxSheetHeight = geo.size.height * (sideways ? 0.84 : 0.60) + edge
            // (half the screen is too narrow for the largest text sizes: words would break in the middle)
            let widest = textSize.isAccessibilitySize ? min(geo.size.width * 0.70, 560) : min(geo.size.width * 0.50, 380)
            let sheetWidth: CGFloat? = sideways ? widest : nil

            ZStack(alignment: .bottom) {
                Color.black.opacity(0.55)
                    .ignoresSafeArea()
                    .onTapGesture { dismissSheet() }

                VStack(spacing: 0) {
                    VStack(spacing: 0) {
                        sheetHandle
                        if current != .main {
                            subpageHeader(for: current)
                        }
                    }
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { topHeight = $0 }
                    ScrollView {
                        rows(for: current)
                            .padding(.bottom, VeraSpace.md + (foot(for: current) == nil ? edge : 0))
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { rowsHeight = $0 }
                    }
                    .scrollIndicators(.hidden)
                    .scrollBounceBehavior(.basedOnSize)
                    .frame(height: min(rowsHeight ?? .infinity, max(0, maxSheetHeight - topHeight - (foot(for: current) == nil ? 0 : footHeight))))
                    // (each page starts at its top)
                    .id(current)
                    if let foot = foot(for: current) {
                        footRow(foot)
                            .padding(.bottom, max(edge, VeraSpace.xs))
                            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { footHeight = $0 }
                    }
                }
                .frame(maxWidth: sheetWidth ?? .infinity)
                .clipShape(sheetShape)
                .background { sheetShape.fill(Dx.surface) }
                .overlay { sheetShape.strokeBorder(Dx.hairline, lineWidth: 1).allowsHitTesting(false) }
                .offset(y: max(0, dragOffset))
                .gesture(
                    DragGesture(minimumDistance: 8)
                        .onChanged { value in
                            if value.translation.height > 0 {
                                dragOffset = value.translation.height
                            }
                        }
                        .onEnded { value in
                            if value.translation.height > 90 || value.predictedEndTranslation.height > 180 {
                                dismissSheet()
                            } else {
                                withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui))) {
                                    dragOffset = 0
                                }
                            }
                        }
                )
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .bottom)
            .ignoresSafeArea(edges: .bottom)
        }
        .onAppear { initSelectedSeason() }
        // (VoiceOver's two-finger Z)
        .accessibilityAction(.escape) { dismissSheet() }
        .onChange(of: page) { _, newPage in
            if newPage == .episodes { initSelectedSeason() }
        }
        .onChange(of: playback.isGuestInParty) { _, isGuest in
            if isGuest && page == .episodes { page = .main }
        }
        // (what other copies have, each time the page opens until something was found)
        .task(id: page == .audio) {
            if page == .audio { playback.borrowed.look() }
        }
        // (the numbers move while they're being looked at)
        .task(id: page == .info) {
            while page == .info, !Task.isCancelled {
                playback.refreshStreamStats()
                try? await Task.sleep(for: .seconds(1))
            }
        }
    }

    private var sheetShape: UnevenRoundedRectangle {
        UnevenRoundedRectangle(
            topLeadingRadius: VeraRadius.sheet,
            bottomLeadingRadius: 0,
            bottomTrailingRadius: 0,
            topTrailingRadius: VeraRadius.sheet
        )
    }

    /** The list that can be very long is made as it scrolls into view */
    @ViewBuilder
    private func rows(for current: PlayerControlsModel.SheetPage) -> some View {
        if current == .episodes {
            LazyVStack(alignment: .leading, spacing: 0) { pageContent(for: current) }
        } else {
            VStack(alignment: .leading, spacing: 0) { pageContent(for: current) }
        }
    }

    private func dismissSheet() {
        dragOffset = 0
        page = nil
        onDismiss()
    }

    private func initSelectedSeason() {
        guard selectedSeason == nil, !playback.availableEpisodes.isEmpty else { return }
        if let current = playback.availableEpisodes.first(where: { $0.id == playback.currentVideoId }),
           let s = current.season {
            selectedSeason = s
        } else {
            selectedSeason = playback.availableEpisodes.compactMap(\.season).sorted().first
        }
    }

    private var sheetHandle: some View {
        Capsule()
            .fill(Dx.borderStrong)
            .frame(width: 36, height: 4)
            .padding(.top, VeraSpace.sm + VeraSpace.hair)
            .padding(.bottom, VeraSpace.sm)
            .frame(maxWidth: .infinity)
            .contentShape(.rect)
            .accessibilityLabel("Dismiss settings")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { dismissSheet() }
    }

    /** The page's name, which goes back, and on Subtitles their switch */
    private func subpageHeader(for current: PlayerControlsModel.SheetPage) -> some View {
        HStack(spacing: 0) {
            backButton(from: current)
            if current == .subtitles { subtitleSwitch }
            if current == .audio, playback.borrowed.looking {
                ProgressView()
                    .controlSize(.small)
                    .tint(Dx.secondary)
                    .padding(.trailing, VeraSpace.lg)
                    .accessibilityLabel("Looking for more languages")
            }
        }
    }

    private func backButton(from current: PlayerControlsModel.SheetPage) -> some View {
        Button {
            VeraHaptics.tick()
            openLanguage = nil
            withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) {
                page = current.parent
            }
        } label: {
            HStack(spacing: VeraSpace.md) {
                Image(systemName: "arrow.left")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(Dx.text)
                Text(current.title)
                    .veraFont(.header)
                    .foregroundStyle(Dx.text)
                Spacer()
            }
            .padding(.horizontal, VeraSpace.lg)
            .frame(minHeight: VeraSize.touch)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.985))
        .accessibilityLabel("Back to \(current.parent?.title.isEmpty == false ? current.parent!.title : "Settings")")
    }

    @ViewBuilder
    private func pageContent(for current: PlayerControlsModel.SheetPage) -> some View {
        switch current {
        case .main: mainRows
        case .subtitles: subtitleRows(more: false)
        case .subtitlesMore: subtitleRows(more: true)
        case .subtitleStyle: subtitleStyleRows
        case .audio: audioRows(more: false)
        case .audioMore: audioRows(more: true)
        case .sound: soundRows
        case .speed: speedRows
        case .quality: qualityRows
        case .picture: pictureRows
        case .episodes: episodesRows
        case .sleepTimer: sleepTimerRows
        case .party: partyRows
        case .info: streamInfoRows
        }
    }

    // MARK: - Main menu

    @ViewBuilder
    private var mainRows: some View {
        sheetRow(icon: "captions.bubble", label: "Subtitles", value: playback.subtitleSummary) {
            menus.subtitles = nil
            navigate(to: .subtitles)
        }
        sheetRow(icon: "waveform", label: "Audio", value: playback.audioSummary) {
            menus.audio = nil
            navigate(to: .audio)
        }
        sheetRow(
            icon: "gauge.with.dots.needle.67percent",
            label: "Speed",
            value: playback.inWatchParty ? "Normal" : PlayerControlsModel.formatSpeed(playback.speed)
        ) {
            navigate(to: .speed)
        }
        if playback.qualities.count > 1 {
            sheetRow(icon: "sparkles.tv", label: "Quality", value: playback.currentQualityLabel) {
                navigate(to: .quality)
            }
        }
        sheetRow(
            icon: "aspectratio",
            label: "Picture",
            value: "\(playback.fit.rawValue) · \(playback.zoom.summaryName)"
        ) {
            navigate(to: .picture)
        }
        if !playback.availableEpisodes.isEmpty && !playback.isGuestInParty {
            sheetRow(
                icon: "list.bullet.rectangle",
                label: "Episodes",
                value: playback.formattedSubtitle
            ) {
                navigate(to: .episodes)
            }
        }
        sheetRow(
            icon: "moon",
            label: "Sleep timer",
            value: playback.sleepTimer.summaryLabel
        ) {
            navigate(to: .sleepTimer)
        }
        if let party = playback.party {
            sheetRow(icon: "person.2", label: "Watch party", value: party.code) {
                navigate(to: .party)
            }
        }
        sheetRow(icon: "info.circle", label: "Stream info", value: "") {
            navigate(to: .info)
        }
        if stremio.viewer?.kids == false {
            sheetRow(icon: "arrow.up.forward.square", label: "Play in another app", value: "", arrow: false) {
                dismissSheet()
                stremio.playExternally(playback)
            }
        }
    }

    private func navigate(to target: PlayerControlsModel.SheetPage) {
        VeraHaptics.tick()
        openLanguage = nil
        withAnimation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui))) {
            page = target
        }
    }

    // MARK: - Subtitles

    /** The languages, and the menu they have their rows on. A new menu each time the page opens from the settings */
    private var subtitleLanguages: (all: [MenuLanguage<PlayerControlsModel.RankedSubtitle>], menu: LanguageMenu) {
        let menu = menus.subtitles ?? LanguageMenu(wanted: playback.subtitleMenuLanguages)
        menus.subtitles = menu
        return (LanguageMenu.subtitles(playback.rankedSubtitles, wanted: menu.wanted, dubLanguage: playback.dubLanguage), menu)
    }

    @ViewBuilder
    private func subtitleRows(more: Bool) -> some View {
        let found = subtitleLanguages
        if found.all.isEmpty { emptyNote("No subtitles found") }
        languageRows(found.all, found.menu, more: more, to: .subtitlesMore, plays: \.selected) { choice in
            playback.pickSubtitle(choice.trackId, isAuto: choice.trackId == firstSubtitle, tapped: true)
        }
    }

    /** The menu's first row at its best: what Vera would show by itself */
    private var firstSubtitle: Int? {
        let found = subtitleLanguages
        return found.menu.main(found.all).first?.versions.first?.of.trackId
    }

    /** Subtitles on or off, next to the page's name */
    private var subtitleSwitch: some View {
        Toggle("Subtitles", isOn: Binding(get: { playback.subtitlesOn }, set: { on in
            VeraHaptics.tick()
            withAnimation(versionsMotion) { openLanguage = nil }
            playback.switchSubtitles(on, first: firstSubtitle)
        }))
        .labelsHidden()
        .tint(Dx.accent)
        .disabled(playback.subtitleTracks.isEmpty)
        .padding(.trailing, VeraSpace.lg)
    }

    @ViewBuilder
    private var subtitleStyleRows: some View {
        settingRow(name: "Size") {
            sizeSegmentControl
        }
        if playback.subtitlesOn {
            if playback.autoSyncPossible { autoSyncRow }
            settingRow(name: "Timing") {
                HStack(spacing: VeraSpace.sm) {
                    timingStepper
                    if playback.autoSyncOn && playback.autoSyncPossible ? playback.autoSyncHeld : playback.subtitleDelayMs != 0 {
                        Button("Reset") {
                            VeraHaptics.tick()
                            playback.resetSubtitleDelay()
                        }
                        .veraFont(.label)
                        .foregroundStyle(Dx.secondary)
                        .padding(.horizontal, VeraSpace.sm)
                        .frame(minHeight: VeraSize.chip)
                        .contentShape(.capsule)
                    }
                }
            }
        }
    }

    // MARK: - One row a language (Subtitles and Audio)

    private var versionsMotion: Animation? { VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)) }

    /** A tap plays the language's best version, a tap on the one that plays opens its versions. [more]: the page under More languages */
    @ViewBuilder
    private func languageRows<Track>(
        _ all: [MenuLanguage<Track>], _ menu: LanguageMenu, more: Bool, to morePage: PlayerControlsModel.SheetPage,
        plays: @escaping (Track) -> Bool, getting: Bool = false, status: @escaping (Track) -> VersionStatus? = { _ in nil },
        pick: @escaping (Track) -> Void
    ) -> some View {
        let playing = all.first { $0.versions.contains { plays($0.of) } }?.key
        let _ = menu.look(all, keep: playing)
        ForEach(more ? menu.more(all) : menu.main(all)) { language in
            let on = language.key == playing
            let open = on && openLanguage == language.key
            let said = language.versions.compactMap { status($0.of) }
            languageRow(
                language.name, on: on, versions: language.versions.count, open: open,
                status: said.contains(.getting) ? .getting : said.contains(.failed) && !on ? .failed : nil
            ) {
                switch LanguageMenu.tap(plays: on, getting: getting, count: language.versions.count) {
                case .play:
                    withAnimation(versionsMotion) { openLanguage = nil }
                    menu.look(all, keep: language.key)
                    pick(LanguageMenu.best(language.versions) { status($0) == .failed })
                case .keep:
                    if let playing = language.versions.first(where: { plays($0.of) }) { pick(playing.of) }
                case .versions:
                    withAnimation(versionsMotion) { openLanguage = open ? nil : language.key }
                case .nothing:
                    break
                }
            }
            if open {
                ForEach(Array(language.versions.enumerated()), id: \.offset) { _, version in
                    versionRow(version.title, version.detail, on: plays(version.of), status: status(version.of)) {
                        if !plays(version.of) || getting { pick(version.of) }
                    }
                }
                .transition(.opacity)
            }
        }
        let under = menu.more(all).count
        if !more, under > 0 {
            onwardRow("More languages", value: "\(under)", indent: Self.tickWidth) {
                menu.sort(all)
                navigate(to: morePage)
            }
        }
    }

    private static let tickWidth: CGFloat = 34

    private func languageRow(_ name: String, on: Bool, versions: Int, open: Bool, status: VersionStatus?, action: @escaping () -> Void) -> some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            HStack(spacing: 0) {
                Image(systemName: "checkmark")
                    .font(.system(size: 16, weight: .semibold))
                    .foregroundStyle(Dx.text)
                    .opacity(on ? 1 : 0)
                    .frame(width: Self.tickWidth, alignment: .leading)
                Text(name)
                    .veraFont(on ? .control : .small)
                    .foregroundStyle(Dx.text)
                    .lineLimit(textSize.isAccessibilitySize ? 3 : 2)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: VeraSpace.sm)
                if let status {
                    statusMark(status)
                } else if on, versions > 1 {
                    Text("\(versions)")
                        .veraFont(.label)
                        .foregroundStyle(Dx.secondary)
                        .padding(.trailing, VeraSpace.xs + 2)
                    Image(systemName: "chevron.down")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Dx.muted)
                        .rotationEffect(.degrees(open ? 180 : 0))
                }
            }
            .modifier(LanguageRowFrame())
        }
        .buttonStyle(VeraPressStyle(scale: 0.985))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(name)
        .accessibilityValue(status?.words ?? (on && versions > 1 ? (open ? "Versions shown" : "\(versions) versions") : ""))
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    /** Another copy's sound: on its way, or not to be had */
    @ViewBuilder
    private func statusMark(_ status: VersionStatus) -> some View {
        switch status {
        case .getting:
            ProgressView()
                .controlSize(.small)
                .tint(Dx.text)
        case .failed:
            Text(status.words)
                .veraFont(.label)
                .foregroundStyle(Dx.muted)
        }
    }

    /** One version, under its language: what sets it apart, then where it's from */
    private func versionRow(_ title: String, _ detail: String, on: Bool, status: VersionStatus?, action: @escaping () -> Void) -> some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            HStack(spacing: VeraSpace.sm) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                        .veraFont(on ? .control : .small)
                        .foregroundStyle(on ? Dx.text : Dx.secondary)
                    if !detail.isEmpty {
                        Text(detail)
                            .veraFont(.meta)
                            .foregroundStyle(Dx.muted)
                    }
                }
                .lineLimit(textSize.isAccessibilitySize ? 3 : 2)
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                if let status {
                    statusMark(status)
                } else {
                    Image(systemName: "checkmark")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(Dx.text)
                        .opacity(on ? 1 : 0)
                }
            }
            .padding(.leading, Self.tickWidth)
            .modifier(LanguageRowFrame())
        }
        .buttonStyle(VeraPressStyle(scale: 0.985))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel([title, detail].filter { !$0.isEmpty }.joined(separator: ", "))
        .accessibilityValue(status?.words ?? "")
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
    }

    /** A row that goes a page further, with what it's set to */
    private func onwardRow(_ label: String, value: String, indent: CGFloat = 0, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: VeraSpace.xs + 2) {
                Text(label)
                    .veraFont(.small)
                    .foregroundStyle(Dx.text)
                    .multilineTextAlignment(.leading)
                Spacer(minLength: VeraSpace.sm)
                Text(value)
                    .veraFont(.label)
                    .foregroundStyle(Dx.secondary)
                    .lineLimit(1)
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Dx.muted)
            }
            .padding(.leading, indent)
            .modifier(LanguageRowFrame())
        }
        .buttonStyle(VeraPressStyle(scale: 0.985))
    }

    // MARK: - What isn't a language, on a row of its own that stays at the sheet's end while the languages scroll

    private func foot(for current: PlayerControlsModel.SheetPage) -> PlayerControlsModel.SheetPage? {
        switch current {
        case .subtitles: .subtitleStyle
        case .audio: .sound
        default: nil
        }
    }

    private func footRow(_ target: PlayerControlsModel.SheetPage) -> some View {
        let size = PlayerControlsModel.subtitleSizeOptions.first { abs(playback.subtitleSizeFactor - $0.factor) < 0.05 }?.label ?? ""
        return VStack(spacing: 0) {
            Rectangle().fill(Dx.hairline).frame(height: 1)
            onwardRow(target.title, value: target == .sound ? playback.soundMode.label : size) { navigate(to: target) }
        }
    }

    private func emptyNote(_ text: String) -> some View {
        Text(text)
            .veraFont(.small)
            .foregroundStyle(Dx.secondary)
            .padding(.horizontal, VeraSpace.lg + VeraSpace.hair)
            .padding(.vertical, VeraSpace.sm)
    }

    /** Whether subtitles sync themselves, and how that goes */
    private var autoSyncRow: some View {
        Toggle(isOn: Binding(get: { playback.autoSyncOn }, set: { on in
            VeraHaptics.tick()
            playback.setAutoSync(on)
        })) {
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text("Auto-sync")
                    .veraFont(.small)
                    .foregroundStyle(Dx.text)
                Text(playback.autoSyncWords)
                    .veraFont(.meta)
                    .foregroundStyle(Dx.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .tint(Dx.accent)
        .padding(.leading, VeraSpace.lg + VeraSpace.hair)
        .padding(.trailing, VeraSpace.lg + VeraSpace.hair)
        .padding(.vertical, VeraSpace.xs)
        .frame(minHeight: VeraSize.touch)
    }

    private var sizeSegmentControl: some View {
        HStack(spacing: 0) {
            ForEach(PlayerControlsModel.subtitleSizeOptions, id: \.label) { opt in
                let chosen = abs(playback.subtitleSizeFactor - opt.factor) < 0.05
                Button {
                    VeraHaptics.tick()
                    playback.subtitleSizeFactor = opt.factor
                } label: {
                    Text(opt.label)
                        .veraFont(.label)
                        .foregroundStyle(chosen ? Dx.ink : Dx.text)
                        .frame(maxWidth: .infinity, minHeight: 32)
                        .background(chosen ? Dx.ivory : Color.clear, in: .capsule)
                        .contentShape(.capsule)
                }
                .buttonStyle(VeraPressStyle(scale: 0.96))
                .accessibilityLabel(opt.spoken)
                .accessibilityAddTraits(chosen ? .isSelected : [])
            }
        }
        .frame(maxWidth: textSize.isAccessibilitySize ? .infinity : 184)
        .frame(minHeight: 32)
        .fixedSize(horizontal: false, vertical: true)
        .overlay(Capsule().strokeBorder(Dx.borderStrong, lineWidth: 1))
        .clipShape(.capsule)
    }

    private var timingStepper: some View {
        HStack(spacing: 0) {
            Button {
                VeraHaptics.tick()
                playback.adjustSubtitleDelay(by: -PlayerControlsModel.subtitleDelayStepMs)
            } label: {
                Text("−")
                    .veraFont(.header)
                    .foregroundStyle(Dx.text)
                    .frame(minWidth: 40, minHeight: 32)
                    .contentShape(.rect)
            }
            .buttonStyle(VeraPressStyle(scale: 0.94))
            .accessibilityLabel("Earlier subtitles")

            Text(PlayerControlsModel.formatSubtitleDelay(ms: playback.subtitleDelayMs))
                .veraFont(.label)
                .foregroundStyle(Dx.text)
                .frame(minWidth: 66)
                .multilineTextAlignment(.center)

            Button {
                VeraHaptics.tick()
                playback.adjustSubtitleDelay(by: PlayerControlsModel.subtitleDelayStepMs)
            } label: {
                Text("+")
                    .veraFont(.header)
                    .foregroundStyle(Dx.text)
                    .frame(minWidth: 40, minHeight: 32)
                    .contentShape(.rect)
            }
            .buttonStyle(VeraPressStyle(scale: 0.94))
            .accessibilityLabel("Later subtitles")
        }
        .frame(minHeight: 32)
        .fixedSize(horizontal: false, vertical: true)
        .overlay(Capsule().strokeBorder(Dx.borderStrong, lineWidth: 1))
        .clipShape(.capsule)
    }

    // MARK: - Audio

    private var audioLanguages: (all: [MenuLanguage<AudioVersion>], menu: LanguageMenu) {
        let menu = menus.audio ?? LanguageMenu(wanted: playback.audioMenuLanguages)
        menus.audio = menu
        let borrowed = playback.borrowed!
        return (
            LanguageMenu.audio(
                playback.audioTracks, borrowed: { playback.isBorrowedTrack($0) },
                others: borrowed.possible ? borrowed.others(tracks: playback.tracks) : [], wanted: menu.wanted
            ),
            menu
        )
    }

    @ViewBuilder
    private func audioRows(more: Bool) -> some View {
        let found = audioLanguages
        if found.all.isEmpty { emptyNote("No other audio") }
        let borrowed = playback.borrowed!
        languageRows(
            found.all, found.menu, more: more, to: .audioMore,
            plays: { if case let .track(track, _) = $0 { track.selected } else { false } },
            getting: borrowed.getting != nil, status: { borrowed.status($0) }
        ) { version in
            switch version {
            case let .track(track, _): playback.pickAudio(track.id, lang: track.lang)
            case let .elsewhere(language): borrowed.pick(language)
            }
        }
        // (last: that's where they come, so no row moves when it's gone. While it looks, the spinner at the top says so)
        let note = more || borrowed.looking ? "" : borrowed.note
        if !note.isEmpty {
            Text(note)
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
                .padding(.leading, VeraSpace.lg + VeraSpace.hair + Self.tickWidth)
                .padding(.trailing, VeraSpace.lg)
                .padding(.vertical, VeraSpace.sm)
        }
    }

    @ViewBuilder
    private var soundRows: some View {
        ForEach(PlayerControlsModel.SoundMode.allCases) { mode in
            pickRow(
                tag: nil,
                label: mode.label,
                detail: mode.detail,
                detailLines: 2,
                selected: playback.soundMode == mode
            ) {
                playback.soundMode = mode
            }
        }
        footerNote("Sound sent to an AV receiver as Dolby or DTS is the receiver's to change.")
    }

    // MARK: - Speed

    @ViewBuilder
    private var speedRows: some View {
        if playback.inWatchParty {
            pickRow(tag: nil, label: "Normal", detail: "", selected: true) {}
            footerNote(PlayerControlsModel.partySpeedNote)
        } else {
            ForEach(PlayerControlsModel.speedChoices, id: \.self) { rate in
                pickRow(
                    tag: nil,
                    label: PlayerControlsModel.formatSpeed(rate),
                    detail: "",
                    selected: abs(playback.speed - rate) < 0.01
                ) {
                    playback.pickSpeed(rate)
                }
            }
            footerNote("Hold the video for 2x while you hold (if it's on in Settings → Player).")
        }
    }

    // MARK: - Quality

    @ViewBuilder
    private var qualityRows: some View {
        ForEach(playback.qualities) { q in
            pickRow(
                tag: nil,
                label: q.label,
                detail: q.formattedDetail,
                selected: q.current
            ) {
                dismissSheet()
                guard !q.current else { return }
                playback.switchQuality(to: q.link, label: q.label)
            }
        }
        footerNote("Another stream starts from this same moment.")
    }

    // MARK: - Picture

    @ViewBuilder
    private var pictureRows: some View {
        sectionHeading("Fit")
        ForEach(Playback.Fit.allCases) { fit in
            pickRow(
                tag: nil,
                label: fit.rawValue,
                detail: fit.about,
                selected: playback.fit == fit
            ) {
                playback.fit = fit
            }
        }
        sectionHeading("Zoom")
        ForEach(playback.zoomChoices) { z in
            pickRow(
                tag: nil,
                label: z.label,
                detail: "",
                selected: playback.zoom == z
            ) {
                playback.zoom = z
            }
        }
    }

    // MARK: - Episodes

    @ViewBuilder
    private var episodesRows: some View {
        let seasons = Array(Set(playback.availableEpisodes.compactMap(\.season))).sorted()
        if seasons.count > 1 {
            ScrollView(.horizontal) {
                HStack(spacing: VeraSpace.sm) {
                    ForEach(seasons, id: \.self) { season in
                        Chip(
                            text: season == 0 ? "Specials" : "Season \(season)",
                            on: selectedSeason == season
                        ) {
                            selectedSeason = season
                        }
                    }
                }
                .padding(.horizontal, VeraSpace.lg)
                .padding(.bottom, VeraSpace.xs)
            }
            .scrollIndicators(.hidden)
        }
        let filtered = playback.availableEpisodes.filter { ep in
            guard let s = selectedSeason, !seasons.isEmpty else { return true }
            return ep.season == s
        }
        ForEach(filtered) { ep in
            let isCurrent = ep.id == playback.currentVideoId
            let prefix = ep.episode.map { "E\($0) · " } ?? ""
            let detail = ep.upcoming
                ? "Coming soon"
                : (ep.watched ? "Watched" : (ep.progress.map { "\(Int($0 * 100))% watched" } ?? ""))
            pickRow(
                tag: isCurrent ? "Playing" : nil,
                label: prefix + ep.title,
                detail: detail,
                selected: isCurrent,
                enabled: !ep.upcoming
            ) {
                guard !ep.upcoming else { return }
                dismissSheet()
                playback.switchEpisode(ep)
            }
        }
    }

    // MARK: - Sleep timer

    @ViewBuilder
    private var sleepTimerRows: some View {
        let options = PlayerControlsModel.sleepTimerOptions(episodic: playback.episodic)
        ForEach(options) { opt in
            let isSelected = opt.mode == (playback.sleepTimer.isActive ? playback.sleepChoice : .off)
            pickRow(
                tag: nil,
                label: opt.label,
                detail: "",
                selected: isSelected
            ) {
                playback.setSleepTimer(opt.mode)
            }
        }
        if case .countdown(let rem) = playback.sleepTimer {
            footerNote("Playback will pause in \(PlayerControlsModel.formatClock(Double(rem))).")
        } else if case .endOfEpisode = playback.sleepTimer {
            footerNote("Playback will stop when this episode ends instead of playing the next.")
        }
    }

    // MARK: - Watch party

    @ViewBuilder
    private var partyRows: some View {
        if let party = playback.party {
            let peopleText = party.people.isEmpty ? "waiting for friends" : "with \(party.people.joined(separator: ", "))"
            Text("Code \(party.code) · \(peopleText)")
                .veraFont(.small)
                .foregroundStyle(Dx.secondary)
                .padding(.horizontal, VeraSpace.xl)
                .padding(.vertical, VeraSpace.sm)
            pickRow(tag: nil, label: "Leave the party", detail: "", selected: false) {
                playback.leaveParty()
                dismissSheet()
            }
        }
    }

    // MARK: - Stream info

    @ViewBuilder
    private var streamInfoRows: some View {
        let lines = playback.streamStats.formattedLines()
        Text(lines.joined(separator: "\n"))
            .veraFont(.small)
            .foregroundStyle(Dx.secondary)
            .padding(.horizontal, VeraSpace.xl)
            .padding(.vertical, VeraSpace.sm)
            // (short lines on their own would sit in the middle of the sheet)
            .frame(maxWidth: .infinity, alignment: .leading)
            .textSelection(.enabled)
    }

    // MARK: - Reusable row pieces

    private func sheetRow(icon: String, label: String, value: String, arrow: Bool = true, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: VeraSpace.md + VeraSpace.hair) {
                Image(systemName: icon)
                    .font(.system(size: 18, weight: .regular))
                    .foregroundStyle(Dx.text)
                    .frame(width: 22)
                // (with the largest text sizes what it's set to goes under its name)
                VStack(alignment: .leading, spacing: 2) {
                    Text(label)
                        .veraFont(.small)
                        .foregroundStyle(Dx.text)
                        .lineLimit(textSize.isAccessibilitySize ? 3 : 1)
                    if textSize.isAccessibilitySize, !value.isEmpty {
                        Text(value)
                            .veraFont(.label)
                            .foregroundStyle(Dx.secondary)
                            .lineLimit(2)
                    }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: VeraSpace.sm)
                if !textSize.isAccessibilitySize, !value.isEmpty {
                    Text(value)
                        .veraFont(.label)
                        .foregroundStyle(Dx.secondary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                }
                if arrow {
                    Image(systemName: "chevron.right")
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Dx.muted)
                }
            }
            .padding(.horizontal, VeraSpace.lg + VeraSpace.hair)
            .padding(.vertical, textSize.isAccessibilitySize ? VeraSpace.xs + 2 : 0)
            .frame(minHeight: VeraSize.touch)
            .contentShape(.rect)
        }
        .buttonStyle(VeraPressStyle(scale: 0.985))
    }

    private func pickRow(tag: String?, label: String, detail: String, detailLines: Int = 1, selected: Bool, enabled: Bool = true, action: @escaping () -> Void) -> some View {
        // (with the largest text sizes the tag goes under the name)
        let nameAndTag = textSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: VeraSpace.hair))
            : AnyLayout(HStackLayout(spacing: VeraSpace.sm))
        return Button {
            VeraHaptics.tick()
            action()
        } label: {
            HStack(spacing: 0) {
                ZStack {
                    if selected {
                        Image(systemName: "checkmark")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(Dx.text)
                    }
                }
                .frame(width: 34, alignment: .leading)

                VStack(alignment: .leading, spacing: 2) {
                    nameAndTag {
                        Text(label)
                            .veraFont(selected ? .control : .small)
                            .foregroundStyle(Dx.text)
                            .lineLimit(textSize.isAccessibilitySize ? 3 : 1)
                            .multilineTextAlignment(.leading)
                        if let tag {
                            Text(tag.uppercased())
                                .veraFont(.micro)
                                .foregroundStyle(accentColor)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 1)
                                .overlay(RoundedRectangle(cornerRadius: VeraRadius.micro).strokeBorder(accentColor.opacity(0.75), lineWidth: 1))
                        }
                    }
                    if !detail.isEmpty {
                        Text(detail)
                            .veraFont(.meta)
                            .foregroundStyle(Dx.secondary)
                            .lineLimit(textSize.isAccessibilitySize ? 3 : detailLines)
                            .multilineTextAlignment(.leading)
                    }
                }
                Spacer(minLength: 0)
            }
            .padding(.leading, VeraSpace.md + VeraSpace.hair)
            .padding(.trailing, VeraSpace.lg + VeraSpace.hair)
            .padding(.vertical, VeraSpace.xs + 2)
            .frame(minHeight: VeraSize.touch)
            .contentShape(.rect)
            .opacity(enabled ? 1 : 0.45)
        }
        .buttonStyle(VeraPressStyle(scale: 0.985))
        .disabled(!enabled)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }

    /** With the largest text sizes the name goes over its control: side by side neither has the room */
    @ViewBuilder
    private func settingRow<Control: View>(name: String, @ViewBuilder control: () -> Control) -> some View {
        let label = Text(name).veraFont(.small).foregroundStyle(Dx.text)
        Group {
            if textSize.isAccessibilitySize {
                VStack(alignment: .leading, spacing: VeraSpace.xs) {
                    label
                    control()
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, VeraSpace.xs)
            } else {
                HStack(spacing: 0) {
                    label.frame(width: 72, alignment: .leading)
                    control()
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(.leading, VeraSpace.lg + VeraSpace.hair)
        .padding(.trailing, VeraSpace.md + VeraSpace.hair)
        .frame(minHeight: VeraSize.touch)
    }

    private func sectionHeading(_ text: String) -> some View {
        Text(text.uppercased())
            .veraFont(.micro)
            .foregroundStyle(Dx.muted)
            .padding(.leading, VeraSpace.lg + VeraSpace.hair)
            .padding(.top, VeraSpace.md)
            .padding(.bottom, VeraSpace.xs)
    }

    private func footerNote(_ text: String) -> some View {
        Text(text)
            .veraFont(.meta)
            .foregroundStyle(Dx.muted)
            .padding(.horizontal, VeraSpace.xl)
            .padding(.vertical, VeraSpace.sm + VeraSpace.hair)
    }
}

/** The two menus with languages, as they were opened. A class, so a page being drawn can make its own */
private final class LanguageMenus {
    var subtitles: LanguageMenu?
    var audio: LanguageMenu?
}

private struct LanguageRowFrame: ViewModifier {
    func body(content: Content) -> some View {
        content
            .padding(.leading, VeraSpace.lg + VeraSpace.hair)
            .padding(.trailing, VeraSpace.lg + VeraSpace.hair)
            .padding(.vertical, VeraSpace.xs + 2)
            .frame(minHeight: VeraSize.touch)
            .contentShape(.rect)
    }
}
