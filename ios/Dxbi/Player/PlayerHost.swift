import SwiftUI
import WebKit
import UIKit

/**
 * The player's own screen, sideways. Shown over the app (which stays upright underneath) rather than
 * as a SwiftUI cover: a cover turned the whole app sideways with it, and the title page came back
 * laid out wrong when it turned upright again.
 */
final class PlayerHost: UIHostingController<AnyView> {

    private static weak var shown: PlayerHost?
    /** On its way out, but still coming up: it goes once it's there */
    private static weak var leaving: PlayerHost?
    /** Stremio's page: it goes with the player (see PageBox) */
    private static weak var page: WKWebView?
    private static var held: PlayerControlsModel.HeldOrientation = .free
    private static var currentMask: UIInterfaceOrientationMask = .allButUpsideDown
    private static var orientationObserver: NSObjectProtocol?

    override var supportedInterfaceOrientations: UIInterfaceOrientationMask { Self.currentMask }
    override var preferredInterfaceOrientationForPresentation: UIInterfaceOrientation {
        Self.currentMask == .portrait ? .portrait : .landscapeRight
    }
    override var prefersStatusBarHidden: Bool { true }
    override var prefersHomeIndicatorAutoHidden: Bool { true }

    /**
     * The page goes under all the player draws. First in the list of views isn't enough: SwiftUI puts its own under it, and
     * the page, as wide as an upright screen, then showed as a faint edge across a sideways picture
     */
    @MainActor
    private static func lend(_ page: WKWebView, to host: PlayerHost) {
        PageBox.lend(page, to: host.view)
        page.layer.zPosition = -1
    }

    @MainActor
    private static func bringBack(_ page: WKWebView) {
        page.layer.zPosition = 0
        PageBox.bringBack(page)
    }

    @MainActor
    private static func mask(for held: PlayerControlsModel.HeldOrientation) -> UIInterfaceOrientationMask {
        switch held {
        case .free: return .allButUpsideDown
        case .portrait: return .portrait
        case .landscape: return .landscape
        }
    }

    @MainActor
    private static func startOrientationWatch() {
        guard orientationObserver == nil else { return }
        UIDevice.current.beginGeneratingDeviceOrientationNotifications()
        orientationObserver = NotificationCenter.default.addObserver(
            forName: UIDevice.orientationDidChangeNotification,
            object: nil,
            queue: .main
        ) { _ in
            MainActor.assumeIsolated { handlePhysicalRotation() }
        }
    }

    @MainActor
    private static func stopOrientationWatch() {
        guard let observer = orientationObserver else { return }
        NotificationCenter.default.removeObserver(observer)
        orientationObserver = nil
        UIDevice.current.endGeneratingDeviceOrientationNotifications()
    }

    /**
     * Matches Android `PhoneControls.kt:198`: when the user tapped Upright while holding the phone sideways,
     * turning the phone upright releases the manual hold so physical rotation works again. A manual Landscape
     * hold stays locked until Upright is tapped, because iOS has no public API to check Portrait Orientation Lock
     * and releasing `.landscape` while Portrait Lock is on would snap the video back upright.
     */
    @MainActor
    private static func handlePhysicalRotation() {
        guard shown != nil, held == .portrait else { return }
        let dev = UIDevice.current.orientation
        let next = PlayerControlsModel.releaseHeldOrientation(
            held,
            devicePortrait: dev == .portrait,
            deviceLandscape: dev.isLandscape
        )
        guard next != held else { return }
        held = next
        currentMask = mask(for: held)
        AppDelegate.orientations = currentMask
        shown?.setNeedsUpdateOfSupportedInterfaceOrientations()
    }

    @MainActor
    static func setOrientation(_ mask: UIInterfaceOrientationMask, hold: PlayerControlsModel.HeldOrientation? = nil, request: UIInterfaceOrientationMask? = nil) {
        if let hold { held = hold }
        currentMask = mask
        AppDelegate.orientations = mask
        guard let host = shown else { return }
        host.setNeedsUpdateOfSupportedInterfaceOrientations()
        let desired = request ?? mask
        if desired != .allButUpsideDown {
            host.view.window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: desired)) { _ in }
        }
    }

    @MainActor
    static func toggleOrientation(currentlySideways: Bool) {
        let nextHold: PlayerControlsModel.HeldOrientation = currentlySideways ? .portrait : .landscape
        setOrientation(mask(for: nextHold), hold: nextHold, request: mask(for: nextHold))
        // (held upright already: iOS says nothing about that, as it hasn't changed. Once the picture has turned, turning the
        // phone turns it again)
        if nextHold == .portrait {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.6) { handlePhysicalRotation() }
        }
    }

    /**
     * [portrait] nil: follows physical rotation (`.allButUpsideDown`, starting sideways on fresh open), and keeps
     * any manual hold picked with the upright/sideways button when another stream or episode takes over in the same player.
     */
    @MainActor
    static func show(_ playback: Playback, stremio: Stremio, portrait: Bool? = nil) {
        let askedHold: PlayerControlsModel.HeldOrientation? = portrait.map { $0 ? .portrait : .landscape }
        // Seamless replacement: keep the already-presented player host up so stream retry,
        // Quality switch, and Play Next never flash the screen underneath.
        if let existing = shown, existing.presentingViewController != nil, !existing.isBeingDismissed {
            if let askedHold {
                setOrientation(mask(for: askedHold), hold: askedHold, request: mask(for: askedHold))
            } else {
                setOrientation(currentMask)
            }
            page = stremio.page.webView
            if let page, page.superview !== existing.view { lend(page, to: existing) }
            return
        }
        if let old = shown {
            if let page, page.superview === old.view { bringBack(page) }
            old.dismiss(animated: false)
        }
        held = askedHold ?? .free
        currentMask = mask(for: held)
        startOrientationWatch()
        let host = PlayerHost(rootView: AnyView(PlayerStage().environment(stremio).preferredColorScheme(.dark)))
        host.modalPresentationStyle = .fullScreen
        host.view.backgroundColor = .black
        shown = host
        page = stremio.page.webView
        present(host, playback: playback, tries: 0)
    }

    /** Presents `PlayerHost` directly on an active transition cover (e.g. simulator retry fixture). */
    @MainActor
    static func showTransition(stremio: Stremio) {
        guard stremio.playLane.transition != nil else { return }
        if let existing = shown, existing.presentingViewController != nil, !existing.isBeingDismissed {
            // (the app and the player must allow the same way round)
            AppDelegate.orientations = currentMask
            return
        }
        if let old = shown {
            if let page, page.superview === old.view { bringBack(page) }
            old.dismiss(animated: false)
        }
        held = .free
        currentMask = .allButUpsideDown
        startOrientationWatch()
        let host = PlayerHost(rootView: AnyView(PlayerStage().environment(stremio).preferredColorScheme(.dark)))
        host.modalPresentationStyle = .fullScreen
        host.view.backgroundColor = .black
        shown = host
        page = stremio.page.webView
        presentTransition(host, stremio: stremio, tries: 0)
    }

    @MainActor
    private static func presentTransition(_ host: PlayerHost, stremio: Stremio, tries: Int) {
        guard shown === host, host.presentingViewController == nil, stremio.playLane.transition != nil else { return }
        guard let top = Self.front() else {
            guard tries < 40 else {
                stremio.cancelTransition()
                return
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                presentTransition(host, stremio: stremio, tries: tries + 1)
            }
            return
        }
        AppDelegate.orientations = currentMask
        if let page { lend(page, to: host) }
        top.present(host, animated: true) {
            // (cancelled while it came up: the app is turning upright again)
            guard shown === host else { return }
            host.view.window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: .landscape)) { _ in }
        }
    }

    /**
     * iOS won't show it while something else is coming or going (the stream list closing as Play is
     * pressed): it waits for that, and tries again. After 6 seconds the video ends: it plays already, and would go on
     * with no screen to close it from
     */
    @MainActor
    private static func present(_ host: PlayerHost, playback: Playback, tries: Int) {
        guard shown === host, host.presentingViewController == nil else { return }
        guard let top = Self.front() else {
            guard tries < 40 else { return playback.finish(ended: false, error: "the player couldn't open") }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { present(host, playback: playback, tries: tries + 1) }
            return
        }
        // (apply the player's requested orientation once it's ready to present)
        AppDelegate.orientations = currentMask
        if let page { lend(page, to: host) }
        let startMask: UIInterfaceOrientationMask = held == .portrait ? .portrait : .landscape
        top.present(host, animated: true) {
            guard shown === host else { return }
            host.view.window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: startMask)) { _ in }
        }
    }

    /** The screen in front, once nothing is coming or going over it; nil: not now */
    @MainActor
    static func front() -> UIViewController? {
        guard leaving == nil, let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first,
              var top = scene.keyWindow?.rootViewController else { return nil }
        while let next = top.presentedViewController, !next.isBeingDismissed { top = next }
        let busy = top.transitionCoordinator != nil || top.isBeingDismissed || top.isBeingPresented || top.presentedViewController != nil
        return busy ? nil : top
    }

    @MainActor
    static func hide() {
        guard let host = shown else { return }
        // (its own way round stays as it is while it goes: an upright player leaves upright)
        shown = nil
        held = .free
        stopOrientationWatch()
        AppDelegate.orientations = .portrait
        let presenter = host.presentingViewController
        presenter?.setNeedsUpdateOfSupportedInterfaceOrientations()
        takeAway(host, from: presenter, tries: 0)
    }

    /**
     * iOS ignores a dismissal while the screen is still coming up (a stream that fails at once), which left it there, black,
     * with nothing on it: it waits for that. Asked of the screen under it: asked of the player itself, an alert over it
     * would go and the player stay
     */
    @MainActor
    private static func takeAway(_ host: PlayerHost, from presenter: UIViewController?, tries: Int) {
        if host.isBeingPresented, tries < 40 {
            leaving = host
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05) { takeAway(host, from: presenter, tries: tries + 1) }
            return
        }
        leaving = nil
        (presenter ?? host).dismiss(animated: true) {
            // the page back under the app's screens, unless another player has it already
            if let page, page.superview === host.view { bringBack(page) }
            presenter?.setNeedsUpdateOfSupportedInterfaceOrientations()
            // (another player is coming already: it says which way round)
            guard shown == nil else { return }
            (presenter?.view.window?.windowScene)?.requestGeometryUpdate(.iOS(interfaceOrientations: .portrait)) { _ in }
            if let presenter { settleBars(under: presenter, tries: 0) }
        }
    }

    /**
     * Once the app is upright again and landscape horizontal safe-area insets are gone, navigation bars are measured
     * anew so Back and Share return to 16 pt from the edges instead of keeping sideways insets (38 pt). Runs a follow-up
     * pass after the next layout cycle if any bar still reports wide margins.
     */
    @MainActor
    private static func settleBars(under root: UIViewController, tries: Int, settledPasses: Int = 0) {
        guard shown == nil, let window = root.view.window else { return }
        let portrait = window.bounds.height > window.bounds.width
        let sideInsetsCleared = window.safeAreaInsets.left == 0 && window.safeAreaInsets.right == 0
        guard portrait, sideInsetsCleared, root.transitionCoordinator == nil else {
            guard tries < 40 else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) {
                settleBars(under: root, tries: tries + 1, settledPasses: settledPasses)
            }
            return
        }
        var navs: [UINavigationController] = []
        var waiting = [root]
        while let one = waiting.popLast() {
            waiting += one.children
            if let nav = one as? UINavigationController { navs.append(nav) }
        }
        for nav in navs {
            let own = nav.additionalSafeAreaInsets
            nav.additionalSafeAreaInsets = UIEdgeInsets(top: own.top, left: own.left + 1, bottom: own.bottom, right: own.right + 1)
            nav.view.setNeedsLayout()
            nav.view.layoutIfNeeded()
            nav.additionalSafeAreaInsets = own
            nav.navigationBar.setNeedsLayout()
            nav.navigationBar.layoutIfNeeded()
            nav.view.setNeedsLayout()
            nav.view.layoutIfNeeded()
        }
        let stillWide = navs.contains { $0.navigationBar.layoutMargins.left > 24 || $0.navigationBar.layoutMargins.right > 24 }
        if settledPasses == 0 || (stillWide && settledPasses < 4) {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) {
                settleBars(under: root, tries: tries + 1, settledPasses: settledPasses + 1)
            }
        }
    }
}

/** Reactive player stage hosted inside `PlayerHost`: renders either live `Playback` or a seamless transition cover. */
private struct PlayerStage: View {
    @Environment(Stremio.self) private var stremio

    private var empty: Bool {
        StreamRetry.shouldHideHost(hasPlayback: stremio.playback != nil, hasTransition: stremio.playLane.transition != nil)
    }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let playback = stremio.playback {
                PlayerScreen(playback: playback).id(playback.id)
            } else if let transition = stremio.playLane.transition {
                PlayerTransitionCover(transition: transition)
            }
        }
        .onAppear {
            if empty { PlayerHost.hide() }
        }
        .onChange(of: empty) { _, isEmpty in
            if isEmpty { PlayerHost.hide() }
        }
    }
}

/** Solid-black in-player cover held during stream replacement, Quality switch, or Play Next. */
private struct PlayerTransitionCover: View {
    @Environment(Stremio.self) private var stremio
    let transition: PlayLane.Transition

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            VStack(spacing: VeraSpace.lg) {
                ProgressView()
                    .controlSize(.large)
                    .tint(Dx.text)
                Text(transition.label)
                    .veraFont(.header)
                    .foregroundStyle(Dx.text)
                    .multilineTextAlignment(.center)
                Button("Cancel") {
                    stremio.cancelTransition(transition.token)
                }
                .veraFont(.control)
                .foregroundStyle(Dx.text)
                .padding(.horizontal, VeraSpace.lg)
                .frame(minHeight: VeraSize.touch)
                .dxGlass(interactive: true, in: .capsule)
                .accessibilityLabel("Cancel \(transition.label)")
            }
            .padding(VeraSpace.xl)
        }
        .statusBarHidden(true)
        .persistentSystemOverlays(.hidden)
    }
}
