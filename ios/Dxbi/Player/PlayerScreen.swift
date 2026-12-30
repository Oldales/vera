import AVFoundation
import AVKit
import MediaPlayer
import SwiftUI
import UIKit

/**
 * The player: mpv's picture, Android-parity controls, touch gestures, unified settings sheet
 * (`PlayerSettingsSheet`), skip capsule, Up Next countdown card, and first-time gestures guide.
 */
struct PlayerScreen: View {
    @Environment(Stremio.self) private var stremio
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let playback: Playback

    @State private var visible = true
    @State private var locked = false
    @State private var unlockShown = false
    @State private var activeSheet: PlayerControlsModel.SheetPage?
    @State private var guideShown = false
    @State private var guideResumes = false
    @State private var guideTask: Task<Void, Never>?
    @State private var hideTask: Task<Void, Never>?
    @State private var unlockTask: Task<Void, Never>?
    @State private var rebufferShown = false
    @State private var rebufferTask: Task<Void, Never>?
    @State private var rebufferShownAt: Date?
    @State private var seekPreview: Double?
    @State private var seekStartPos: Double = 0
    @State private var heldSpeed: Double?
    @State private var level: (icon: String, value: Double, left: Bool)?
    @State private var levelTask: Task<Void, Never>?
    @State private var doubleTapAccum: (seconds: Int, forward: Bool)?
    @State private var doubleTapTask: Task<Void, Never>?
    @State private var scrubbing: Double?
    @State private var now = Date()

    private let clock = Timer.publish(every: 1, on: .main, in: .common).autoconnect()
    private var accentColor: Color { Color(playback.accent) }
    private var accentInkColor: Color {
        var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
        playback.accent.getRed(&r, green: &g, blue: &b, alpha: &a)
        let rgb = (UInt32((r * 255).rounded()) << 16) | (UInt32((g * 255).rounded()) << 8) | UInt32((b * 255).rounded())
        return Dx.ink(on: rgb)
    }

    var body: some View {
        GeometryReader { geo in
            let sideways = geo.size.width > geo.size.height
            // (the controls and the pills wait for the first picture, under the curtain: UI/Lumi/PlayerCurtain.swift)
            let pictureShown = playback.hasEverRendered
            let barVisible = PlayerCurtainRules.controlsShow(pictureShown: pictureShown, visible: visible, paused: playback.paused)
                && !locked && activeSheet == nil && !guideShown
            let upNextVisible = PlayerControlsModel.showUpNextCard(
                upNextDue: playback.upNext.isOpen,
                dismissed: playback.upNext.dismissed,
                controlsVisible: visible,
                locked: locked,
                sheetOpen: activeSheet != nil,
                guideOpen: guideShown
            )
            let skipVisible = PlayerControlsModel.showSkipPill(
                hasSegment: pictureShown && playback.segment != nil,
                locked: locked,
                sheetOpen: activeSheet != nil,
                guideOpen: guideShown,
                upNextVisible: upNextVisible
            )

            ZStack {
                Color.black.ignoresSafeArea()
                // (the whole screen, which the picture is on: what's left of it by the controls isn't what black bars go by)
                GeometryReader { screen in
                    videoStage
                        .scaleEffect(playback.pictureScale(on: screen.size))
                        .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: playback.zoom)
                        .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: playback.blackBars)
                        .onAppear { playback.screenSize = screen.size }
                        .onChange(of: screen.size) { _, size in playback.screenSize = size }
                }
                .clipped()
                .ignoresSafeArea()

                #if DEBUG && targetEnvironment(simulator)
                if playback.isFixturePlayback, let subLine = playback.fixtureSampleSubtitle, playback.subtitlesOn {
                    VStack {
                        Spacer()
                        Text(subLine)
                            .veraFont(.control)
                            .foregroundStyle(.white)
                            .padding(.horizontal, VeraSpace.sm)
                            .padding(.vertical, VeraSpace.xs)
                            .background(Color.black.opacity(0.75), in: .rect(cornerRadius: VeraRadius.micro))
                            .padding(.bottom, barVisible ? 104 : 24)
                    }
                    .allowsHitTesting(false)
                }
                #endif

                Gestures(handler: gestures)
                    .ignoresSafeArea()
                    // (VoiceOver can't tap the picture: while nothing is over it, it's the button that brings that back)
                    .accessibilityElement()
                    .accessibilityLabel(locked ? "Show the unlock button" : "Show the controls")
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { if locked { revealUnlock() } else { poke() } }
                    .accessibilityHidden(!pictureShown || barVisible || activeSheet != nil || guideShown || (locked && unlockShown))

                PlayerCurtain(playback: playback, controlsUp: barVisible)

                if rebufferShown && seekPreview == nil && activeSheet == nil && !guideShown {
                    rebufferOverlay(barVisible: barVisible)
                        .allowsHitTesting(false)
                        .transition(.opacity)
                }

                // (over the picture there's room for so much and no more: larger text than this has the sheets, which scroll)
                if barVisible {
                    controlsOverlay(sideways: sideways)
                        .dynamicTypeSize(...DynamicTypeSize.accessibility1)
                        .transition(.opacity)
                }

                overlays(sideways: sideways, upNextVisible: upNextVisible, skipVisible: skipVisible)
                    .dynamicTypeSize(...DynamicTypeSize.accessibility1)

                if activeSheet != nil {
                    PlayerSettingsSheet(
                        playback: playback,
                        sideways: sideways,
                        page: $activeSheet,
                        onDismiss: { poke() }
                    )
                    // (VoiceOver stays in it: what's behind can't be tapped either)
                    .accessibilityElement(children: .contain)
                    .accessibilityAddTraits(.isModal)
                    .transition(.opacity)
                }

                if guideShown {
                    PlayerGestureGuide(onDismiss: dismissGuide)
                        .accessibilityElement(children: .contain)
                        .accessibilityAddTraits(.isModal)
                        .transition(.opacity)
                }
            }
            .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: visible)
            .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: pictureShown)
            .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: activeSheet != nil)
            .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: guideShown)
            .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: rebufferShown)
            .onAppear {
                playback.upNextCardVisible = upNextVisible
                playback.setControlsBarVisible(barVisible, sideways: sideways)
            }
            .onChange(of: upNextVisible) { _, shown in playback.upNextCardVisible = shown }
            .onChange(of: barVisible) { _, shown in playback.setControlsBarVisible(shown, sideways: sideways) }
            .onChange(of: sideways) { _, isSideways in playback.setControlsBarVisible(barVisible, sideways: isSideways) }
        }
        // (the card takes the controls' place as it comes, and an open sheet's: under them nobody would see it)
        .onChange(of: playback.upNext.isOpen) { _, isOpen in
            guard isOpen else { return }
            let after = PlayerControlsModel.upNextArrives(
                scrubbing: scrubbing != nil, controlsVisible: visible, sheetOpen: activeSheet != nil
            )
            if !after.sheetOpen { activeSheet = nil }
            if visible, !after.controlsVisible {
                hideTask?.cancel()
                visible = false
            }
        }
        .statusBarHidden(true)
        .persistentSystemOverlays(.hidden)
        .onReceive(clock) { now = $0 }
        .onChange(of: playback.hasEverRendered && playback.buffering) { _, isBuffering in
            updateRebufferIndicator(isBuffering)
        }
        .onChange(of: playback.inWatchParty) { _, inParty in
            if inParty && guideResumes {
                guideResumes = false
                playback.mpv.play()
            }
        }
        .onAppear {
            SystemVolume.prepare()
            setupInitialState()
        }
        .onDisappear {
            guideTask?.cancel()
            hideTask?.cancel()
            unlockTask?.cancel()
            rebufferTask?.cancel()
            doubleTapTask?.cancel()
            levelTask?.cancel()
            playback.upNextCardVisible = false
        }
        .alert(
            "This stream couldn't play here",
            isPresented: Binding(
                get: { playback.otherAppOffer != nil },
                // (a moment later: SwiftUI may say it's closed before the button's own action, which would refuse the offer)
                set: { if !$0 { Task { @MainActor in playback.declineOtherAppOffer() } } }
            ),
            presenting: playback.otherAppOffer
        ) { offer in
            Button("Play in \(offer.app.name)") { playback.acceptOtherAppOffer() }
            Button("Close", role: .cancel) { playback.declineOtherAppOffer() }
        } message: { offer in
            Text(offer.reason)
        }
    }

    @ViewBuilder
    private var videoStage: some View {
        #if DEBUG && targetEnvironment(simulator)
        if playback.isFixturePlayback {
            FixtureVideoCanvas()
        } else {
            VideoSurface(mpv: playback.mpv)
        }
        #else
        VideoSurface(mpv: playback.mpv)
        #endif
    }

    private func setupInitialState() {
        #if DEBUG && targetEnvironment(simulator)
        if playback.isFixturePlayback {
            locked = playback.fixtureInitialLocked
            unlockShown = playback.fixtureInitialLocked
            guideShown = playback.fixtureInitialGuide
            activeSheet = playback.fixtureInitialSheet
            visible = playback.fixtureInitialControlsVisible && !locked && activeSheet == nil && !guideShown
            return
        }
        #endif
        let anyGestureOn = PlayerControlsModel.allGestures.contains { PlayerControlsModel.Prefs.gestureOn($0.key) }
        if !PlayerControlsModel.Prefs.guideSeen() && anyGestureOn {
            guideShown = true
            visible = false
            guideTask?.cancel()
            guideTask = Task { @MainActor in
                try? await Task.sleep(for: .milliseconds(1500))
                guard !Task.isCancelled else { return }
                if guideShown && !playback.inWatchParty && !playback.paused {
                    guideResumes = true
                    playback.mpv.pause()
                }
            }
        } else {
            poke()
        }
    }

    private func dismissGuide() {
        guideTask?.cancel()
        guideTask = nil
        GestureSettings.shared.guideDone()
        guideShown = false
        if guideResumes {
            guideResumes = false
            playback.mpv.play()
        }
        poke()
    }

    private func updateRebufferIndicator(_ isBuffering: Bool) {
        rebufferTask?.cancel()
        if isBuffering {
            if !rebufferShown {
                rebufferTask = Task {
                    try? await Task.sleep(for: .milliseconds(500))
                    guard !Task.isCancelled else { return }
                    rebufferShownAt = Date()
                    rebufferShown = true
                }
            }
        } else if rebufferShown {
            let held = rebufferShownAt.map { Date().timeIntervalSince($0) } ?? 0.6
            let remain = max(0, 0.6 - held)
            rebufferTask = Task {
                if remain > 0 { try? await Task.sleep(for: .seconds(remain)) }
                guard !Task.isCancelled else { return }
                rebufferShown = false
            }
        }
    }

    private func openSheet(_ page: PlayerControlsModel.SheetPage) {
        hideTask?.cancel()
        activeSheet = page
    }

    /** Shows the controls, and hides them again after 5 seconds of playing (matching Android `PhoneControls.poke`). */
    private func poke() {
        visible = true
        hideTask?.cancel()
        #if DEBUG && targetEnvironment(simulator)
        if playback.isFixturePlayback { return }
        #endif
        hideTask = Task {
            try? await Task.sleep(for: .seconds(5))
            if !Task.isCancelled, PlayerControlsModel.controlsLeave(
                paused: playback.paused, scrubbing: scrubbing != nil, sheetOpen: activeSheet != nil,
                guideOpen: guideShown, assisted: Self.assisted
            ) {
                visible = false
            }
        }
    }

    /** Someone who finds the buttons one by one, by ear or with a switch: none of them goes away meanwhile */
    private static var assisted: Bool { UIAccessibility.isVoiceOverRunning || UIAccessibility.isSwitchControlRunning }

    private func revealUnlock() {
        unlockShown = true
        unlockTask?.cancel()
        #if DEBUG && targetEnvironment(simulator)
        if playback.isFixturePlayback { return }
        #endif
        unlockTask = Task {
            try? await Task.sleep(for: .seconds(3))
            if !Task.isCancelled, !Self.assisted { unlockShown = false }
        }
    }

    // MARK: - Gestures (`PlayerGestures.kt` + `PlayerControlsSpec.lean` parity)

    private var gestures: Gestures.Handler {
        var h = Gestures.Handler()
        h.tap = { _, _ in
            guard activeSheet == nil, !guideShown else { return }
            switch PlayerControlsModel.onSingleTap(locked: locked, controlsVisible: visible) {
            case .showUnlock:
                revealUnlock()
            case .hideControls:
                hideTask?.cancel()
                visible = false
            case .showControls:
                poke()
            }
        }
        h.doubleTap = { x, width in
            guard activeSheet == nil, !guideShown else { return }
            let enabled = PlayerControlsModel.Prefs.gestureOn("doubleTap")
            let dir = PlayerControlsModel.doubleTapDirection(locked: locked, enabled: enabled, x: Double(x), width: Double(width))
            guard dir != .none else { return }
            let forward = dir == .forward
            let delta = forward ? 10 : -10
            playback.seekBy(Double(delta))
            VeraHaptics.tick()
            let nextTotal: Int
            if let existing = doubleTapAccum, existing.forward == forward {
                nextTotal = existing.seconds + 10
            } else {
                nextTotal = 10
            }
            doubleTapAccum = (nextTotal, forward)
            doubleTapTask?.cancel()
            doubleTapTask = Task {
                try? await Task.sleep(for: .milliseconds(900))
                if !Task.isCancelled { doubleTapAccum = nil }
            }
        }
        h.seek = { phase, dx, width, startY, height in
            guard activeSheet == nil, !guideShown, playback.duration > 0 else { return }
            guard PlayerControlsModel.Prefs.gestureOn("seek") else { return }
            switch phase {
            case .began:
                guard PlayerControlsModel.dragAllowed(locked: locked, startY: Double(startY), height: Double(height)) else { return }
                seekStartPos = playback.position
                seekPreview = seekStartPos
            case .changed:
                guard seekPreview != nil else { return }
                seekPreview = PlayerControlsModel.slideSeekTarget(
                    from: seekStartPos,
                    dx: Double(dx),
                    width: Double(width),
                    duration: playback.duration
                )
            default:
                if let target = seekPreview { playback.seekTo(target) }
                seekPreview = nil
            }
        }
        h.slide = { phase, dy, left, startY, height in
            guard activeSheet == nil, !guideShown else { return }
            let key = left ? "brightness" : "volume"
            guard PlayerControlsModel.Prefs.gestureOn(key) else { return }
            guard PlayerControlsModel.dragAllowed(locked: locked, startY: Double(startY), height: Double(height)) else {
                if phase != .changed { level = nil }
                return
            }
            if phase == .began {
                levelTask?.cancel()
                return
            }
            if phase != .changed {
                levelTask?.cancel()
                levelTask = Task {
                    try? await Task.sleep(for: .milliseconds(800))
                    if !Task.isCancelled { level = nil }
                }
                return
            }
            levelTask?.cancel()
            let span = max(Double(height) * 0.8, 220)
            if left {
                let b = min(max(Double(UIScreen.main.brightness) - Double(dy) / span, 0.01), 1.0)
                UIScreen.main.brightness = CGFloat(b)
                level = ("sun.max.fill", b, true)
            } else {
                let from = level.flatMap { $0.left ? nil : $0.value } ?? Double(SystemVolume.value)
                let v = min(max(from - Double(dy) / span, 0), 1)
                SystemVolume.set(Float(v))
                level = ("speaker.wave.2.fill", v, false)
            }
        }
        h.pinch = { scale in
            guard !locked, activeSheet == nil, !guideShown else { return }
            guard PlayerControlsModel.Prefs.gestureOn("pinch") else { return }
            switch PlayerControlsModel.pinchOutcome(scale: Double(scale)) {
            case .fill:
                guard playback.fit != .fill else { return }
                playback.fit = .fill
                playback.show("Zoomed to fill")
            case .fit:
                guard playback.fit != .fit else { return }
                playback.fit = .fit
                playback.show("Whole picture")
            case .none:
                break
            }
        }
        h.hold = { phase, dx in
            guard !locked, activeSheet == nil, !guideShown else { return }
            guard PlayerControlsModel.Prefs.gestureOn("hold") else { return }
            switch phase {
            case .began:
                let before = playback.speed
                guard playback.beginHoldSpeed(2.0) else { return }
                heldSpeed = before
                hideTask?.cancel()
                visible = false
                VeraHaptics.hold()
            case .changed:
                guard heldSpeed != nil else { return }
                let target = PlayerControlsModel.holdSpeedForDrag(dx: Double(dx))
                if abs(target - playback.speed) > 0.01 && playback.beginHoldSpeed(target) {
                    VeraHaptics.tick()
                }
            default:
                if let before = heldSpeed { playback.endHoldSpeed(before: before) }
                heldSpeed = nil
            }
        }
        return h
    }

    // MARK: - Controls (`PhoneControls.kt` parity)

    private func controlsOverlay(sideways: Bool) -> some View {
        ZStack {
            LinearGradient(
                stops: [
                    .init(color: .black.opacity(0.72), location: 0),
                    .init(color: .clear, location: 0.24),
                    .init(color: .clear, location: 0.60),
                    .init(color: .black.opacity(0.85), location: 1),
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea()
            .allowsHitTesting(false)

            VStack(spacing: 0) {
                topBar
                Spacer()
                centerTransport(sideways: sideways)
                Spacer()
                bottomBar(sideways: sideways)
            }
            .padding(.horizontal, sideways ? VeraSpace.xl : VeraSpace.md)
            .padding(.vertical, VeraSpace.sm)
        }
    }

    private var topBar: some View {
        HStack(alignment: .center, spacing: VeraSpace.xs) {
            barIconButton(systemName: "arrow.left", label: "Back", size: 48) {
                playback.finish(ended: false)
            }
            VStack(alignment: .leading, spacing: 2) {
                Text(playback.title)
                    .veraFont(.editorial)
                    .foregroundStyle(.white)
                    .lineLimit(1)
                if !playback.formattedSubtitle.isEmpty {
                    Text(playback.formattedSubtitle)
                        .veraFont(.small)
                        .foregroundStyle(.white.opacity(0.75))
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, VeraSpace.xs)
            Spacer(minLength: VeraSpace.sm)
            if playback.sleepTimer.isActive {
                Button {
                    openSheet(.sleepTimer)
                } label: {
                    HStack(spacing: VeraSpace.xs) {
                        Image(systemName: "moon.fill")
                            .font(.system(size: 12, weight: .semibold))
                        Text(playback.sleepTimer.summaryLabel)
                            .veraFont(.meta)
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, VeraSpace.sm + 2)
                    .padding(.vertical, VeraSpace.xs)
                    .frame(minHeight: 30)
                    .background(.white.opacity(0.16), in: .capsule)
                }
                .buttonStyle(VeraPressStyle())
                .accessibilityLabel("Sleep timer: \(playback.sleepTimer.summaryLabel)")
            }
            if let party = playback.party {
                Button {
                    openSheet(.party)
                } label: {
                    Label("\(party.people.count)", systemImage: "person.2.fill")
                        .veraFont(.label)
                        .foregroundStyle(.white)
                        .padding(.horizontal, VeraSpace.sm + 2)
                        .padding(.vertical, VeraSpace.xs)
                        .frame(minHeight: 32)
                        .background(.white.opacity(0.16), in: .capsule)
                }
                .buttonStyle(VeraPressStyle())
                .accessibilityLabel("Watch party, \(party.people.count) \(party.people.count == 1 ? "person" : "people")")
            }
            barIconButton(systemName: "gearshape", label: "Settings", size: 48) {
                openSheet(.main)
            }
            barIconButton(systemName: "lock.open", label: "Lock the screen", size: 48) {
                locked = true
                visible = false
                activeSheet = nil
                playback.show("Locked · tap the screen, then the lock, to unlock")
                if Self.assisted { revealUnlock() }
            }
        }
    }

    private func centerTransport(sideways: Bool) -> some View {
        HStack(spacing: sideways ? 56 : 36) {
            barIconButton(systemName: "gobackward.10", label: "Back 10 seconds", size: 52, iconSize: 30) {
                playback.seekBy(-10)
                poke()
            }
            Button {
                playback.togglePlayPause()
                poke()
            } label: {
                Image(systemName: playback.paused ? "play.fill" : "pause.fill")
                    .font(.system(size: 40, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(width: 76, height: 76)
                    .background(Color.black.opacity(0.35), in: .circle)
                    .contentTransition(reduceMotion ? .identity : .symbolEffect(.replace))
            }
            .buttonStyle(VeraPressStyle(scale: 0.92))
            .accessibilityLabel(playback.paused ? "Play" : "Pause")

            barIconButton(systemName: "goforward.10", label: "Forward 10 seconds", size: 52, iconSize: 30) {
                playback.seekBy(10)
                poke()
            }
        }
    }

    private func bottomBar(sideways: Bool) -> some View {
        let pos = scrubbing ?? seekPreview ?? playback.position
        let dur = playback.duration
        let part = PlayerControlsModel.partLabel(
            position: pos,
            duration: dur,
            segments: playback.parts.map { ($0.type, $0.start, $0.end) },
            episodic: playback.episodic,
            sideways: sideways
        )
        let sep = sideways ? "  ·  " : " · "
        let endsText: String = {
            guard playback.showClock, dur > 0 else { return "" }
            let left = max(0, dur - pos) / max(playback.speed, 0.1)
            let formatted = now.addingTimeInterval(left).formatted(date: .omitted, time: .shortened)
            return "ends \(formatted)"
        }()
        let extra = [part, endsText].filter { !$0.isEmpty }.map { "\(sep)\($0)" }.joined()
        let timeStr = dur > 0
            ? "\(PlayerControlsModel.formatClock(pos)) / \(PlayerControlsModel.formatClock(dur))"
            : PlayerControlsModel.formatClock(pos)

        return VStack(spacing: VeraSpace.xs) {
            HStack(spacing: 0) {
                HStack(spacing: 0) {
                    Text(timeStr)
                        .veraFont(.label)
                        .foregroundStyle(.white)
                        .lineLimit(1)
                    if !extra.isEmpty {
                        Text(extra)
                            .veraFont(.label)
                            .foregroundStyle(.white.opacity(0.72))
                            .lineLimit(1)
                            .truncationMode(.tail)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if let nextTitle = playback.nextTitle, playback.hasNext {
                    let nextA11y = nextTitle.isEmpty ? "Next episode" : "Next episode: \(nextTitle)"
                    if sideways {
                        Button {
                            playback.playNext()
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "forward.end.fill")
                                    .font(.system(size: 14, weight: .semibold))
                                Text("Next")
                                    .veraFont(.label)
                            }
                            .foregroundStyle(.white)
                            .padding(.leading, 10)
                            .padding(.trailing, 14)
                            .padding(.vertical, VeraSpace.xs)
                            .frame(minHeight: 34)
                            .background(.white.opacity(0.16), in: .capsule)
                            .frame(minHeight: 48)
                            .contentShape(.rect)
                        }
                        .buttonStyle(VeraPressStyle(scale: 0.94))
                        .accessibilityLabel(nextA11y)
                        .padding(.trailing, VeraSpace.sm)
                    } else {
                        barIconButton(systemName: "forward.end.fill", label: nextA11y, size: 48, iconSize: 22) {
                            playback.playNext()
                        }
                        .padding(.trailing, VeraSpace.xs)
                    }
                    Rectangle()
                        .fill(.white.opacity(0.22))
                        .frame(width: 1, height: 16)
                        .padding(.trailing, VeraSpace.xs)
                }

                // CC toggle with accent underline indicator when active (matching PhoneControls.kt)
                Button {
                    VeraHaptics.tick()
                    playback.toggleSubtitles()
                    poke()
                } label: {
                    ZStack {
                        Image(systemName: playback.subtitlesOn ? "captions.bubble.fill" : "captions.bubble")
                            .font(.system(size: 22, weight: .regular))
                            .foregroundStyle(.white)
                        if playback.subtitlesOn {
                            Capsule()
                                .fill(accentColor)
                                .frame(width: 16, height: 2.5)
                                .offset(y: 14)
                        }
                    }
                    .frame(width: 48, height: 48)
                    .contentShape(.circle)
                }
                .buttonStyle(VeraPressStyle(scale: 0.9))
                .accessibilityLabel(playback.subtitlesOn ? "Subtitles off" : "Subtitles on")

                barIconButton(
                    systemName: sideways ? "arrow.down.right.and.arrow.up.left" : "arrow.up.left.and.arrow.down.right",
                    label: sideways ? "Upright" : "Sideways",
                    size: 48,
                    iconSize: 21
                ) {
                    PlayerHost.toggleOrientation(currentlySideways: sideways)
                    poke()
                }
            }

            PlayerSeekBar(
                position: pos,
                duration: dur,
                accent: accentColor,
                segments: playback.parts
            ) { value, done in
                if done {
                    playback.seekTo(value)
                    scrubbing = nil
                    poke()
                } else {
                    scrubbing = value
                    hideTask?.cancel()
                }
            }
        }
    }

    private func barIconButton(
        systemName: String,
        label: String,
        size: CGFloat = 48,
        iconSize: CGFloat = 22,
        action: @escaping () -> Void
    ) -> some View {
        Button {
            VeraHaptics.tick()
            action()
        } label: {
            Image(systemName: systemName)
                .font(.system(size: iconSize, weight: .semibold))
                .foregroundStyle(.white)
                .frame(width: size, height: size)
                .contentShape(.circle)
        }
        .buttonStyle(VeraPressStyle(scale: 0.9))
        .accessibilityLabel(label)
    }

    // MARK: - Overlays

    private func rebufferOverlay(barVisible: Bool) -> some View {
        ProgressView()
            .controlSize(barVisible ? .large : .regular)
            .tint(accentColor)
            .frame(width: barVisible ? 76 : 52, height: barVisible ? 76 : 52)
            .background(Color.black.opacity(barVisible ? 0.68 : 0.55), in: .circle)
    }

    private func overlays(sideways: Bool, upNextVisible: Bool, skipVisible: Bool) -> some View {
        ZStack {
            // Top flash / speed hold / seek preview pills
            VStack(spacing: VeraSpace.sm) {
                if let text = heldSpeed != nil ? "\(PlayerControlsModel.formatSpeed(playback.speed))  ▶▶" : playback.flash {
                    Text(text)
                        .veraFont(.label)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14)
                        .padding(.vertical, 7)
                        .background(Color.black.opacity(0.75), in: .capsule)
                        .overlay(Capsule().strokeBorder(.white.opacity(0.14), lineWidth: 1))
                        .padding(.top, VeraSpace.md)
                        .transition(.opacity)
                }
                if let preview = seekPreview {
                    let delta = preview - seekStartPos
                    let sign = delta >= 0 ? "+" : "−"
                    Text("\(PlayerControlsModel.formatClock(preview))   \(sign)\(PlayerControlsModel.formatClock(abs(delta)))")
                        .veraFont(.header)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 18)
                        .padding(.vertical, 10)
                        .background(Color.black.opacity(0.78), in: .capsule)
                        .padding(.top, VeraSpace.sm)
                }
                Spacer()
                if let preview = seekPreview, !visible {
                    PlayerSeekBar(
                        position: preview,
                        duration: playback.duration,
                        accent: accentColor,
                        segments: playback.parts
                    ) { _, _ in }
                    .padding(.horizontal, VeraSpace.xl)
                    .padding(.bottom, 36)
                    .transition(.opacity)
                }
            }
            .allowsHitTesting(false)

            // Double-tap skip feedback
            if let dt = doubleTapAccum {
                HStack {
                    if dt.forward { Spacer() }
                    HStack(spacing: VeraSpace.xs) {
                        Image(systemName: dt.forward ? "goforward.10" : "gobackward.10")
                            .font(.system(size: 16, weight: .semibold))
                        Text("\(dt.forward ? "+" : "−")\(dt.seconds)s")
                            .veraFont(.control)
                    }
                    .foregroundStyle(.white)
                    .padding(.horizontal, VeraSpace.lg)
                    .padding(.vertical, VeraSpace.sm + 2)
                    .background(Color.black.opacity(0.72), in: .capsule)
                    if !dt.forward { Spacer() }
                }
                .padding(.horizontal, sideways ? 80 : 32)
                .allowsHitTesting(false)
                .transition(.opacity)
            }

            // Brightness / Volume level bar
            if let level {
                HStack {
                    if !level.left { Spacer() }
                    LevelBar(icon: level.icon, value: level.value)
                    if level.left { Spacer() }
                }
                .padding(.horizontal, 44)
                .allowsHitTesting(false)
                .transition(.opacity)
            }

            // Skip intro / recap / outro / Next episode pill (`player-skip.png`)
            if skipVisible, let segment = playback.segment {
                VStack {
                    Spacer()
                    HStack {
                        Spacer()
                        skipPill(segment: segment)
                    }
                    .padding(.trailing, sideways ? VeraSpace.xl : VeraSpace.lg)
                    .padding(.bottom, visible ? 94 : (sideways ? 22 : 26))
                }
                .transition(.opacity)
            }

            // Up Next countdown card (`player-next.png`)
            if upNextVisible, let next = playback.nextTitle {
                VStack {
                    Spacer()
                    HStack {
                        if sideways { Spacer() }
                        upNextCard(title: next, sideways: sideways)
                    }
                    .padding(.leading, sideways ? 0 : VeraSpace.lg)
                    .padding(.trailing, sideways ? VeraSpace.xl : VeraSpace.lg)
                    .padding(.bottom, sideways ? VeraSpace.xl : 18)
                }
                .transition(.opacity)
            }

            // Connection recovery banner
            if let banner = playback.connectionBanner {
                VStack {
                    Spacer()
                    HStack(spacing: VeraSpace.md) {
                        Text(banner)
                            .veraFont(.control)
                            .foregroundStyle(Dx.text)
                        Button("Close") { playback.finish(ended: false) }
                            .veraFont(.control)
                            .foregroundStyle(Dx.ivory)
                            .frame(minHeight: VeraSize.touch)
                    }
                    .padding(.horizontal, VeraSpace.lg)
                    .padding(.vertical, VeraSpace.xs)
                    .background(Color.black.opacity(0.78), in: .capsule)
                    .padding(.bottom, visible ? 110 : 44)
                }
                .transition(.opacity)
            }

            // Locked screen unlock circle (`player-locked.png`)
            if locked && unlockShown {
                VStack {
                    HStack {
                        Spacer()
                        Button {
                            VeraHaptics.tick()
                            locked = false
                            unlockShown = false
                            playback.show("Unlocked")
                            poke()
                        } label: {
                            Image(systemName: "lock.fill")
                                .font(.system(size: 22, weight: .semibold))
                                .foregroundStyle(accentInkColor)
                                .frame(width: 48, height: 48)
                                .background(accentColor, in: .circle)
                        }
                        .buttonStyle(VeraPressStyle(scale: 0.9))
                        .accessibilityLabel("Unlock the screen")
                    }
                    Spacer()
                }
                .padding(.horizontal, sideways ? VeraSpace.xl : VeraSpace.md)
                .padding(.vertical, VeraSpace.sm)
                .transition(.opacity)
            }
        }
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: playback.flash)
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: skipVisible)
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.ui)), value: upNextVisible)
    }

    private func skipPill(segment: Playback.Segment) -> some View {
        let isCredits = segment.type == "credits"
        let label = segment.label(hasNext: playback.hasNext, duration: playback.duration)
        let bg: Color = isCredits ? Dx.ivory : Color(hex: 0x16161B, alpha: 0.92)
        let ink: Color = isCredits ? Dx.ink : .white
        return Button {
            VeraHaptics.tick()
            playback.skip()
        } label: {
            HStack(spacing: 6) {
                Image(systemName: "forward.end.fill")
                    .font(.system(size: 14, weight: .semibold))
                Text(label)
                    .veraFont(.control)
                    .lineLimit(1)
            }
            .foregroundStyle(ink)
            .padding(.horizontal, VeraSpace.lg)
            .padding(.vertical, VeraSpace.xs)
            .frame(minHeight: 44)
            .background(bg, in: .capsule)
            .overlay(Capsule().strokeBorder(.white.opacity(0.16), lineWidth: 1))
            .shadow(color: .black.opacity(0.45), radius: 8, y: 4)
        }
        .buttonStyle(VeraPressStyle(scale: 0.95))
    }

    private func upNextCard(title: String, sideways: Bool) -> some View {
        let total = max(1, playback.upNext.total)
        let rem = max(0, playback.upNext.left)
        let progress = Double(rem) / Double(total)

        return VStack(alignment: .leading, spacing: VeraSpace.md) {
            HStack(spacing: VeraSpace.md) {
                ZStack {
                    if let art = playback.nextArt {
                        Art(url: art, maxPixelSize: 384)
                    } else {
                        Color(hex: 0x2B2446)
                    }
                    Color.black.opacity(0.42)
                    ZStack {
                        Circle()
                            .stroke(.white.opacity(0.24), lineWidth: 3)
                        Circle()
                            .trim(from: 0, to: progress)
                            .stroke(accentColor, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                            .rotationEffect(.degrees(-90))
                            .animation(VeraMotion.calm(reduceMotion, .linear(duration: 0.9)), value: rem)
                        Text("\(rem)")
                            .veraFont(.control)
                            .lineLimit(1)
                            .minimumScaleFactor(0.6)
                            .foregroundStyle(.white)
                    }
                    .frame(width: 38, height: 38)
                }
                .frame(width: sideways ? 112 : 100, height: sideways ? 63 : 56)
                .clipShape(.rect(cornerRadius: VeraRadius.grid))

                VStack(alignment: .leading, spacing: 3) {
                    HStack(spacing: 0) {
                        Text("UP NEXT")
                            .veraFont(.micro)
                            .foregroundStyle(accentColor)
                        if playback.paused {
                            Text(" · Paused")
                                .veraFont(.micro)
                                .foregroundStyle(Dx.muted)
                        }
                    }
                    Text(title.isEmpty ? "Next episode" : title)
                        .veraFont(.control)
                        .foregroundStyle(.white)
                        .lineLimit(2)
                }
                Spacer(minLength: 0)
            }

            HStack(spacing: VeraSpace.sm) {
                Button { playback.playNext(ended: true) } label: {
                    HStack(spacing: VeraSpace.xs) {
                        Image(systemName: "play.fill")
                            .font(.system(size: 13, weight: .bold))
                        Text("Play next")
                            .veraFont(.label)
                            .lineLimit(1)
                            .minimumScaleFactor(0.75)
                    }
                    .foregroundStyle(Dx.ink)
                    .frame(maxWidth: .infinity, minHeight: 44)
                    .background(Dx.ivory, in: .rect(cornerRadius: VeraRadius.control))
                }
                .buttonStyle(VeraPressStyle(scale: 0.96))

                Button {
                    VeraHaptics.tick()
                    playback.dismissUpNext()
                } label: {
                    Text("Watch credits")
                        .veraFont(.label)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .foregroundStyle(Dx.text)
                        .padding(.horizontal, VeraSpace.md + 2)
                        .frame(minHeight: 44)
                        .background(.white.opacity(0.12), in: .rect(cornerRadius: VeraRadius.control))
                }
                .buttonStyle(VeraPressStyle(scale: 0.96))
            }
        }
        .padding(14)
        .frame(maxWidth: sideways ? 352 : .infinity)
        .background(Color(hex: 0x16161B, alpha: 0.94), in: .rect(cornerRadius: VeraRadius.hero))
        .overlay(RoundedRectangle(cornerRadius: VeraRadius.hero).strokeBorder(.white.opacity(0.16), lineWidth: 1))
        .shadow(color: .black.opacity(0.55), radius: 14, y: 6)
    }
}

// MARK: - Segmented seek bar (`PhoneControls.kt` SeekBar parity)

private struct PlayerSeekBar: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var position: Double
    var duration: Double
    var accent: Color
    var segments: [Playback.Segment]
    var onScrub: (Double, Bool) -> Void

    @State private var draggingFraction: Double?
    @State private var lastSegmentIndex: Int = -1

    var body: some View {
        GeometryReader { geo in
            let w = max(geo.size.width, 1)
            let played = min(max(draggingFraction ?? (duration > 0 ? position / duration : 0), 0), 1)
            let held = draggingFraction != nil
            let trackHeight: CGFloat = held ? 6 : 4
            let thumbSize: CGFloat = held ? 20 : 14
            let gap: CGFloat = 3
            let minStep = Double(12 / w)
            let cuts = PlayerControlsModel.seekBarCuts(
                duration: duration,
                segments: segments.map { ($0.start, $0.end) },
                minStep: minStep
            )

            ZStack(alignment: .leading) {
                ForEach(0..<max(0, cuts.count - 1), id: \.self) { idx in
                    let a = cuts[idx]
                    let b = cuts[idx + 1]
                    let left = w * a
                    let segWidth = max(1, w * (b - a) - (b < 1 ? gap : 0))
                    let fillFrac = min(max((played - a) / max(b - a, 0.0001), 0), 1)

                    ZStack(alignment: .leading) {
                        Capsule().fill(.white.opacity(0.26))
                        if fillFrac > 0 {
                            Capsule().fill(accent).frame(width: segWidth * fillFrac)
                        }
                    }
                    .frame(width: segWidth, height: trackHeight)
                    .offset(x: left)
                }

                Circle()
                    .fill(accent)
                    .frame(width: thumbSize, height: thumbSize)
                    .offset(x: w * played - thumbSize / 2)

                if let f = draggingFraction, duration > 0 {
                    Text(PlayerControlsModel.formatClock(duration * f))
                        .veraFont(.control)
                        .foregroundStyle(.white)
                        .padding(.horizontal, VeraSpace.sm)
                        .padding(.vertical, 3)
                        .background(Color.black.opacity(0.75), in: .rect(cornerRadius: VeraRadius.small))
                        .offset(x: min(max(w * f - 32, 0), max(0, w - 72)), y: -30)
                }
            }
            .frame(width: w, height: 28, alignment: .leading)
            .contentShape(.rect)
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        guard duration > 0 else { return }
                        let f = min(max(Double(value.location.x / w), 0), 1)
                        draggingFraction = f
                        let segIdx = segmentIndex(for: f, in: cuts)
                        if lastSegmentIndex >= 0 && segIdx != lastSegmentIndex {
                            VeraHaptics.tick()
                        }
                        lastSegmentIndex = segIdx
                        onScrub(f * duration, false)
                    }
                    .onEnded { value in
                        guard duration > 0 else { return }
                        let f = min(max(Double(value.location.x / w), 0), 1)
                        draggingFraction = nil
                        lastSegmentIndex = -1
                        onScrub(f * duration, true)
                    }
            )
            .animation(VeraMotion.calm(reduceMotion, VeraMotion.out(VeraMotion.press)), value: held)
        }
        .frame(height: 28)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Seek position")
        .accessibilityValue("\(PlayerControlsModel.formatClock(position)) of \(PlayerControlsModel.formatClock(duration))")
        // (VoiceOver: a swipe up or down moves it 10 seconds, as the buttons do)
        .accessibilityAdjustableAction { direction in
            guard duration > 0 else { return }
            switch direction {
            case .increment: onScrub(min(duration, position + 10), true)
            case .decrement: onScrub(max(0, position - 10), true)
            @unknown default: break
            }
        }
    }

    private func segmentIndex(for fraction: Double, in cuts: [Double]) -> Int {
        var idx = 0
        for i in 1..<max(1, cuts.count - 1) where fraction >= cuts[i] { idx = i }
        return idx
    }
}

// MARK: - First-time gestures guide (`player-gestures.png`)

private struct PlayerGestureGuide: View {
    var onDismiss: () -> Void

    private var activeGestures: [PlayerControlsModel.GestureSpec] {
        let enabled = PlayerControlsModel.allGestures.filter { PlayerControlsModel.Prefs.gestureOn($0.key) }
        return enabled.isEmpty ? PlayerControlsModel.allGestures.filter(\.defaultOn) : enabled
    }

    var body: some View {
        ZStack {
            Color.black.opacity(0.84)
                .ignoresSafeArea()
            // (a phone on its side is short: with large text or every gesture on it scrolls, or Got it is out of reach)
            ViewThatFits(in: .vertical) {
                words
                ScrollView { words }
            }
        }
    }

    private var words: some View {
        VStack(alignment: .leading, spacing: VeraSpace.lg) {
            VStack(alignment: .leading, spacing: VeraSpace.xs) {
                Text("Gestures in the player")
                    .veraFont(.screen)
                    .foregroundStyle(Dx.ivory)
                Text("Change them in Settings → Player.")
                    .veraFont(.small)
                    .foregroundStyle(Dx.secondary)
            }

            VStack(alignment: .leading, spacing: VeraSpace.md + 2) {
                ForEach(activeGestures) { item in
                    HStack(alignment: .top, spacing: VeraSpace.md + 2) {
                        Image(systemName: item.icon)
                            .font(.system(size: 18, weight: .medium))
                            .foregroundStyle(.white)
                            .frame(width: 40, height: 40)
                            .background(.white.opacity(0.12), in: .circle)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(item.label)
                                .veraFont(.control)
                                .foregroundStyle(.white)
                            Text(item.description)
                                .veraFont(.small)
                                .foregroundStyle(Dx.secondary)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
            }

            VeraButton(label: "Got it", kind: .primary, wide: true) {
                onDismiss()
            }
            .padding(.top, VeraSpace.sm)
        }
        .frame(maxWidth: 420)
        .padding(VeraSpace.xxl)
    }
}

#if DEBUG && targetEnvironment(simulator)
/** Deterministic cinema test frame matching Android's lab player look for simulator UI tests (never shipped in release). */
private struct FixtureVideoCanvas: View {
    var body: some View {
        GeometryReader { geo in
            let aspect: CGFloat = 16.0 / 9.0
            let isTall = geo.size.height > geo.size.width / aspect
            let frameWidth = isTall ? geo.size.width : geo.size.height * aspect
            let frameHeight = isTall ? geo.size.width / aspect : geo.size.height
            ZStack {
                Color.black
                ZStack {
                    Color(hex: 0x3D3A60)
                    Circle()
                        .fill(Color(hex: 0x4E4A7D))
                        .frame(width: frameHeight * 1.45, height: frameHeight * 1.45)
                        .offset(x: frameWidth * 0.24, y: frameHeight * 0.14)
                }
                .frame(width: frameWidth, height: frameHeight)
                .clipped()
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}
#endif

/** mpv's picture */
private struct VideoSurface: UIViewRepresentable {
    let mpv: MPV
    func makeUIView(context: Context) -> Surface { Surface(layer: mpv.layer) }
    func updateUIView(_ view: Surface, context: Context) {}

    final class Surface: UIView {
        let metal: CALayer
        init(layer: CALayer) {
            metal = layer
            super.init(frame: .zero)
            backgroundColor = .black
            self.layer.addSublayer(layer)
        }
        required init?(coder: NSCoder) { fatalError() }
        override func layoutSubviews() {
            super.layoutSubviews()
            CATransaction.begin()
            CATransaction.setDisableActions(true)
            metal.frame = bounds
            CATransaction.commit()
        }
    }
}

/** The phone's volume (only Apple's volume slider can change it) */
@MainActor
enum SystemVolume {
    private static let view = MPVolumeView(frame: CGRect(x: -100, y: -100, width: 10, height: 10))
    private static var slider: UISlider? { view.subviews.compactMap { $0 as? UISlider }.first }

    static var value: Float { AVAudioSessionVolume.current }

    /** Put in place before the first swipe (its slider only appears once it's in a window) */
    static func prepare() {
        if view.superview == nil { UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.keyWindow }.first?.addSubview(view) }
    }

    static func set(_ value: Float) {
        prepare()
        guard let slider else { return }
        slider.setValue(value, animated: false)
        slider.sendActions(for: .valueChanged)
    }
}

private enum AVAudioSessionVolume {
    static var current: Float { AVAudioSession.sharedInstance().outputVolume }
}

/**
 * The player's touch gestures, in UIKit: a single tap has to wait to know it isn't a double tap, and
 * drags have to be told apart by direction, which SwiftUI's gestures don't do well together.
 */
private struct Gestures: UIViewRepresentable {
    struct Handler {
        var tap: (CGFloat, CGFloat) -> Void = { _, _ in }
        var doubleTap: (CGFloat, CGFloat) -> Void = { _, _ in }
        /** A drag across: phase, dx, width, startY, height */
        var seek: (UIGestureRecognizer.State, CGFloat, CGFloat, CGFloat, CGFloat) -> Void = { _, _, _, _, _ in }
        /** A drag up or down: phase, dy delta, left side, startY, height */
        var slide: (UIGestureRecognizer.State, CGFloat, Bool, CGFloat, CGFloat) -> Void = { _, _, _, _, _ in }
        var pinch: (CGFloat) -> Void = { _ in }
        /** Holding: how far the finger has slid sideways since it started */
        var hold: (UIGestureRecognizer.State, CGFloat) -> Void = { _, _ in }
    }

    var handler: Handler

    func makeCoordinator() -> Coordinator { Coordinator() }

    func makeUIView(context: Context) -> UIView {
        let view = UIView()
        view.backgroundColor = .clear
        let c = context.coordinator
        let double = UITapGestureRecognizer(target: c, action: #selector(Coordinator.double(_:)))
        double.numberOfTapsRequired = 2
        let single = UITapGestureRecognizer(target: c, action: #selector(Coordinator.single(_:)))
        single.require(toFail: double)
        let pan = UIPanGestureRecognizer(target: c, action: #selector(Coordinator.pan(_:)))
        let pinch = UIPinchGestureRecognizer(target: c, action: #selector(Coordinator.pinch(_:)))
        let hold = UILongPressGestureRecognizer(target: c, action: #selector(Coordinator.hold(_:)))
        hold.minimumPressDuration = 0.45
        pan.require(toFail: hold)
        for g in [double, single, pan, pinch, hold] as [UIGestureRecognizer] { view.addGestureRecognizer(g) }
        return view
    }

    func updateUIView(_ view: UIView, context: Context) { context.coordinator.handler = handler }

    @MainActor
    final class Coordinator: NSObject {
        var handler = Handler()
        private var axis: Int = 0 // 1 across, 2 up and down
        private var startPoint: CGPoint = .zero
        private var last: CGPoint = .zero
        private var holdStart: CGFloat = 0

        @objc func single(_ g: UITapGestureRecognizer) {
            guard let v = g.view else { return }
            handler.tap(g.location(in: v).x, v.bounds.width)
        }

        @objc func double(_ g: UITapGestureRecognizer) {
            guard let v = g.view else { return }
            handler.doubleTap(g.location(in: v).x, v.bounds.width)
        }

        @objc func pan(_ g: UIPanGestureRecognizer) {
            guard let v = g.view else { return }
            let t = g.translation(in: v)
            switch g.state {
            case .began:
                axis = 0
                startPoint = g.location(in: v)
                last = .zero
            case .changed:
                if axis == 0 {
                    guard abs(t.x) >= 16 || abs(t.y) >= 16 else { return }
                    axis = abs(t.x) > abs(t.y) ? 1 : 2
                    if axis == 1 {
                        handler.seek(.began, 0, v.bounds.width, startPoint.y, v.bounds.height)
                    } else {
                        handler.slide(.began, 0, startPoint.x < v.bounds.width / 2, startPoint.y, v.bounds.height)
                    }
                }
                if axis == 1 {
                    handler.seek(.changed, t.x, v.bounds.width, startPoint.y, v.bounds.height)
                } else {
                    handler.slide(.changed, t.y - last.y, startPoint.x < v.bounds.width / 2, startPoint.y, v.bounds.height)
                }
                last = t
            default:
                if axis == 1 {
                    handler.seek(.ended, t.x, v.bounds.width, startPoint.y, v.bounds.height)
                } else if axis == 2 {
                    handler.slide(.ended, 0, startPoint.x < v.bounds.width / 2, startPoint.y, v.bounds.height)
                }
                axis = 0
            }
        }

        @objc func pinch(_ g: UIPinchGestureRecognizer) {
            if g.state == .ended { handler.pinch(g.scale) }
        }

        @objc func hold(_ g: UILongPressGestureRecognizer) {
            guard let v = g.view else { return }
            let x = g.location(in: v).x
            switch g.state {
            case .began:
                holdStart = x
                handler.hold(.began, 0)
            case .changed: handler.hold(.changed, x - holdStart)
            default: handler.hold(.ended, 0)
            }
        }
    }
}

/** Brightness (left) and volume (right): a tall bar on its own side */
private struct LevelBar: View {
    var icon: String
    var value: Double
    var body: some View {
        VStack(spacing: 10) {
            GeometryReader { g in
                Capsule().fill(.white.opacity(0.25))
                    .overlay(alignment: .bottom) { Capsule().fill(.white).frame(height: g.size.height * min(max(value, 0), 1)) }
            }
            .frame(width: 8, height: 150)
            Image(systemName: icon).font(.system(size: 13, weight: .semibold)).foregroundStyle(.white)
        }
        .padding(.vertical, 16)
        .padding(.horizontal, 14)
        .background(Color.black.opacity(0.72), in: .capsule)
        .overlay(Capsule().strokeBorder(.white.opacity(0.14), lineWidth: 1))
    }
}
