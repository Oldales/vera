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
    /** Stremio's page: it goes with the player (see PageBox) */
    private static weak var page: WKWebView?
    private static var currentMask: UIInterfaceOrientationMask = .landscape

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
    static func setOrientation(_ mask: UIInterfaceOrientationMask) {
        currentMask = mask
        AppDelegate.orientations = mask
        guard let host = shown else { return }
        host.setNeedsUpdateOfSupportedInterfaceOrientations()
        host.view.window?.windowScene?.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
    }

    @MainActor
    static func toggleOrientation(currentlySideways: Bool) {
        setOrientation(currentlySideways ? .portrait : .landscape)
    }

    /**
     * [portrait] nil: sideways for a player that opens, and the way picked with the upright/sideways button for a
     * stream that takes over in the same player (as Android carries it to the next episode's)
     */
    @MainActor
    static func show(_ playback: Playback, stremio: Stremio, portrait: Bool? = nil) {
        let asked: UIInterfaceOrientationMask? = portrait.map { $0 ? .portrait : .landscape }
        // Seamless replacement: keep the already-presented player host up so stream retry,
        // Quality switch, and Play Next never flash the screen underneath.
        if let existing = shown, existing.presentingViewController != nil, !existing.isBeingDismissed {
            setOrientation(asked ?? currentMask)
            page = stremio.page.webView
            if let page, page.superview !== existing.view { lend(page, to: existing) }
            return
        }
        if let old = shown {
            if let page, page.superview === old.view { bringBack(page) }
            old.dismiss(animated: false)
        }
        currentMask = asked ?? .landscape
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
        currentMask = .landscape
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
        top.present(host, animated: true)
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
        top.present(host, animated: true)
    }

    /** The screen in front, once nothing is coming or going over it; nil: not now */
    @MainActor
    static func front() -> UIViewController? {
        guard let scene = UIApplication.shared.connectedScenes.compactMap({ $0 as? UIWindowScene }).first,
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
        AppDelegate.orientations = .portrait
        let presenter = host.presentingViewController
        presenter?.setNeedsUpdateOfSupportedInterfaceOrientations()
        host.dismiss(animated: true) {
            // the page back under the app's screens, unless another player has it already
            if let page, page.superview === host.view { bringBack(page) }
            presenter?.setNeedsUpdateOfSupportedInterfaceOrientations()
            (presenter?.view.window?.windowScene)?.requestGeometryUpdate(.iOS(interfaceOrientations: .portrait)) { _ in }
            if let presenter { settleBars(under: presenter, tries: 0) }
        }
    }

    /**
     * Once the app is upright again, its navigation bars are measured anew: they kept the room at the sides they had while
     * the screen was sideways (the title page's Back and Share stood 38 points in, not 16). A changed safe area is what makes
     * a bar do that; it's changed and put back before anything is drawn. Not upright after 3 seconds: left as it is
     */
    @MainActor
    private static func settleBars(under root: UIViewController, tries: Int) {
        guard shown == nil, let window = root.view.window else { return }
        guard window.bounds.height > window.bounds.width, root.transitionCoordinator == nil else {
            guard tries < 30 else { return }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.1) { settleBars(under: root, tries: tries + 1) }
            return
        }
        var waiting = [root]
        while let one = waiting.popLast() {
            waiting += one.children
            guard let nav = one as? UINavigationController else { continue }
            let own = nav.additionalSafeAreaInsets
            nav.additionalSafeAreaInsets = UIEdgeInsets(top: own.top, left: own.left + 1, bottom: own.bottom, right: own.right + 1)
            nav.view.layoutIfNeeded()
            nav.additionalSafeAreaInsets = own
            nav.navigationBar.setNeedsLayout()
            nav.view.layoutIfNeeded()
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
