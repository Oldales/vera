import SwiftUI
import UIKit
import WebKit

@main
struct DxbiApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    @State private var stremio: Stremio

    init() {
        // Posters and backdrops: kept so rows scroll and the app opens without fetching them again
        URLCache.shared = URLCache(memoryCapacity: 80 << 20, diskCapacity: 600 << 20)
        #if DEBUG && targetEnvironment(simulator)
        // (a test's made-up account: Engine/Fixture.swift)
        VeraFixture.prepare()
        #endif
        let stremio = Stremio()
        #if DEBUG && targetEnvironment(simulator)
        stremio.pendingTitle = VeraFixture.title
        #endif
        _stremio = State(initialValue: stremio)
    }

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(stremio)
                .preferredColorScheme(.dark)
                .tint(.white)
        }
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate {
    /** Upright, apart from the player, which turns the phone sideways */
    static var orientations: UIInterfaceOrientationMask = .portrait

    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        Self.orientations
    }

    /** Downloads finished while the app was away: iOS wakes it to hear about them */
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        MainActor.assumeIsolated { Downloads.shared.backgroundDone = completionHandler }
    }
}

enum AppTab: Hashable { case home, discover, library, search }

/** Where a tab's stack can go */
enum Route: Hashable {
    case title(TitleRef)
    /** A row's See All: a Discover link and the row's name */
    case browse(link: String, name: String)
    case library
}

struct RootView: View {
    @Environment(Stremio.self) private var stremio
    @State private var tab = AppTab.home
    @State private var update: Updates.Release?
    @Environment(\.scenePhase) private var scenePhase
    // Vera: "Who's watching?" once at start when there's more than one viewer (UI/VeraWho.swift)
    @State private var veraWho = false
    @State private var veraWhoAsked = false
    /** The screens may show: nobody has to choose, or someone has. Until then a cover stands in for them, so the Home kept
        from last time (maybe a viewer's behind a PIN) never shows first */
    @State private var veraWhoClear = false
    /** Which asking an answer belongs to: one from before a sign-out, or after someone chose, is dropped */
    @State private var veraWhoRun = 0
    @State private var veraWhoSettled = false
    // Vera: "What's new", once on the first open after an update (UI/WhatsNewView.swift)
    @State private var news: WhatsNew.News?

    /** Past the welcome screen: signed in, or browsing without an account */
    private var inside: Bool { stremio.account?.signedIn == true || stremio.guest }

    /** Nothing else is on screen or about to be: signed in, Who's watching done with, no video, no update offer */
    private var quiet: Bool {
        inside && veraWhoClear && veraWhoSettled && !veraWho && update == nil && stremio.playback == nil
    }

    var body: some View {
        ZStack {
            // Stremio's page, working underneath (it has to be in the window to keep running)
            PageHost(webView: stremio.page.webView)
                .opacity(0.02)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
                .ignoresSafeArea()
            if inside {
                if veraWhoClear { tabs } else { LaunchCover().task { await veraWhoUnanswered() } }
            } else {
                WelcomeView()
            }
        }
        .screenBackground()
        .fullScreenCover(isPresented: $veraWho) { WhoIsWatchingView { veraWhoDone() }.environment(stremio) }
        .onChange(of: stremio.veraSignOutSeq) { _, _ in veraWhoReset() }
        .onChange(of: inside) { _, now in if !now { veraWhoReset() } }
        .onChange(of: inside ? stremio.viewers.count : 0, initial: true) { _, count in
            guard !veraWhoAsked, count > 0 else { return }
            veraWhoAsked = true
            let seq = stremio.veraSignOutSeq
            let run = veraWhoRun
            Task {
                // (REV 195: a few tries for an engine still starting; no answer at all isn't proof the viewer in use
                // may open, so the picker shows and says what's needed. mustChoose: the viewer in use is locked.)
                var who = await stremio.veraWho()
                var tries = 0
                while who == nil, tries < 3, stremio.veraSignOutSeq == seq, run == veraWhoRun {
                    tries += 1
                    try? await Task.sleep(for: .seconds(1))
                    who = await stremio.veraWho()
                }
                let wanted = who == nil || who?.bool("show") == true || who?.bool("mustChoose") == true
                if run == veraWhoRun, stremio.veraSignOutSeq == seq, stremio.account?.signedIn == true || stremio.guest {
                    veraWhoClear = !wanted
                    veraWho = wanted
                }
                if stremio.veraSignOutSeq == seq { veraWhoSettled = true }
            }
        }
        .modifier(WhatsNewSheet(quiet: quiet, news: $news))
        .onOpenURL { openLink($0) }
        .onChange(of: addonDue, initial: true) { _, address in if let address { askAddon(address) } }
        .overlay(alignment: .top) {
            if let message = stremio.message {
                Text(message)
                    .font(.subheadline.weight(.medium))
                    .multilineTextAlignment(.center)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 12)
                    .dxGlass(in: .capsule)
                    .padding(.horizontal, 24)
                    .padding(.top, 8)
                    .transition(.move(edge: .top).combined(with: .opacity))
                    .onTapGesture { stremio.message = nil }
            }
        }
        .animation(.spring(duration: 0.35), value: stremio.message)
        // A new release: offered once when the app opens or comes back (every few hours at most)
        .onChange(of: scenePhase, initial: true) { _, phase in
            guard phase == .active else { return }
            if stremio.ready { stremio.freshen() }
            Task { if let found = await Updates.check(onFailure: { stremio.page.js("window.veraLog?.add('update', 'noRelease')") }) { update = found } }
        }
        .alert("Update available", isPresented: Binding(get: { update != nil && news == nil }, set: { if !$0 { update = nil } }), presenting: update) { release in
            Button("Open the Release") { UIApplication.shared.open(release.page) }
            Button("Skip This Version") { Updates.skip(release) }
            Button("Not Now", role: .cancel) {}
        } message: { release in
            if let notes = release.notes {
                Text("\(Page.version) → \(release.version)\n\n\(WhatsNew.plainAlertText(notes))")
            } else {
                Text("\(Page.version) → \(update?.version ?? "")")
            }
        }
    }

    // MARK: - stremio:// links

    /** Who's watching may still be asked, or the player open: an addon waits for that, a title opens underneath */
    private func openLink(_ url: URL) {
        switch StremioLink.read(url) {
        case .addon(let address)?:
            stremio.pendingAddon = address
            if stremio.playback != nil { stremio.playback?.show("Vera will ask about that addon once you close the player.") }
            else if !inside { stremio.show("Sign in, and Vera will ask about that addon.") }
        case .title(let type, let id)?:
            stremio.pendingTitle = TitleRef(type: type, id: id)
            tab = .home
        case nil:
            stremio.show("Vera can't open that link.")
        }
    }

    /** The addon to ask about now: someone is watching, and nothing else is on screen or about to be */
    private var addonDue: String? {
        guard quiet, news == nil, stremio.ready, stremio.viewer != nil else { return nil }
        return stremio.pendingAddon
    }

    private func askAddon(_ address: String) {
        stremio.pendingAddon = nil
        // (as on Profile: a kids profile has no Addons)
        guard stremio.viewer?.kids == false else { return stremio.show("Addons can't be added on a kids profile.") }
        AddonPrompt.ask(address) { install in
            guard let install else { return stremio.show("Vera couldn't ask about that addon. Open its link again.") }
            guard install, stremio.viewer?.kids == false else { return }
            Task {
                stremio.show(await stremio.install(link: address) ?? "Installed")
                stremio.loadAddons()
            }
        }
    }

    // MARK: - Who's watching, at start

    private func veraWhoReset() {
        veraWhoRun += 1
        veraWhoAsked = false
        veraWhoClear = false
        veraWhoSettled = false
        veraWho = false
    }

    /** The picker closed: a viewer was opened (or it was a sign-out, which goes to the welcome screen) */
    private func veraWhoDone() {
        veraWhoRun += 1
        veraWho = false
        veraWhoClear = inside
        veraWhoSettled = true
    }

    /** Still no viewers after a while (offline, or the page can't start): the last answer stands when it was "nobody has
        to choose", so downloads play offline. Otherwise the picker, with Try Again and Sign Out */
    private func veraWhoUnanswered() async {
        try? await Task.sleep(for: .seconds(15))
        guard !Task.isCancelled, inside, !veraWhoClear, !veraWho else { return }
        if stremio.veraWasOpen {
            veraWhoClear = true
            veraWhoSettled = true
        } else {
            veraWho = true
        }
    }

    private var tabs: some View {
        TabView(selection: $tab) {
            Tab("Home", systemImage: "house.fill", value: AppTab.home) {
                Stack(opened: Binding(get: { stremio.pendingTitle }, set: { stremio.pendingTitle = $0 })) { HomeView() }
            }
            Tab("Discover", systemImage: "square.grid.2x2.fill", value: AppTab.discover) {
                Stack { DiscoverView() }
            }
            Tab("Library", systemImage: "rectangle.stack.fill", value: AppTab.library) {
                Stack { LibraryView() }
            }
            Tab(value: AppTab.search, role: .search) {
                Stack { SearchView() }
            }
        }
        .dxMinimizeTabBarOnScroll()
        .onChange(of: stremio.pendingSearch) { _, q in if q != nil { tab = .search } }
    }
}

/**
 * "Install this addon?", for a link from outside the app. Over whatever is open, the Profile sheet too: an alert of
 * RootView's own never shows while a sheet is over it
 */
@MainActor
private enum AddonPrompt {
    /** [answer]: whether to install it; nil when it couldn't be asked */
    static func ask(_ address: String, tries: Int = 0, answer: @escaping (Bool?) -> Void) {
        guard let front = PlayerHost.front(), !(front is UIAlertController) else {
            guard tries < 40 else { return answer(nil) }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.15) { ask(address, tries: tries + 1, answer: answer) }
            return
        }
        let site = URL(string: address)?.host ?? address
        let alert = UIAlertController(title: "Install this addon?", message: "It's from \(site). Only install addons you trust.", preferredStyle: .alert)
        alert.addAction(UIAlertAction(title: "Not Now", style: .cancel) { _ in answer(false) })
        alert.addAction(UIAlertAction(title: "Install", style: .default) { _ in answer(true) })
        front.present(alert, animated: true)
    }
}

/** In place of the screens while it isn't known yet who may use them */
private struct LaunchCover: View {
    var body: some View {
        VStack(spacing: 28) {
            Logo(size: 84)
            ProgressView()
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Dx.background.ignoresSafeArea())
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("Starting")
    }
}

private struct ZoomKey: EnvironmentKey {
    static let defaultValue: Namespace.ID? = nil
}

extension EnvironmentValues {
    /** The tab's namespace: titles open by growing out of the card that was tapped */
    var zoom: Namespace.ID? {
        get { self[ZoomKey.self] }
        set { self[ZoomKey.self] = newValue }
    }
}

/** A tab's navigation, with every screen it can open */
struct Stack<Content: View>: View {
    /** A title to open here, from a link: taken once it has */
    var opened: Binding<TitleRef?> = .constant(nil)
    @ViewBuilder var content: Content
    @State private var path: [Route] = []
    @Namespace private var zoom

    var body: some View {
        NavigationStack(path: $path) {
            content
                .navigationDestination(for: Route.self) { route in
                    Group {
                        switch route {
                        case .title(let ref):
                            TitleView(ref: ref)
                                .navigationTransition(.zoom(sourceID: ref.id, in: zoom))
                        case .browse(let link, let name):
                            BrowseView(link: link, name: name)
                        case .library:
                            LibraryView()
                        }
                    }
                }
        }
        .environment(\.zoom, zoom)
        .onChange(of: opened.wrappedValue, initial: true) { _, ref in
            guard let ref else { return }
            opened.wrappedValue = nil
            path.append(.title(ref))
        }
    }
}

extension View {
    /** The card a title opens from (see Stack) */
    @ViewBuilder
    func zoomSource(_ id: String) -> some View {
        modifier(ZoomSource(id: id))
    }
}

private struct ZoomSource: ViewModifier {
    var id: String
    @Environment(\.zoom) private var zoom
    func body(content: Content) -> some View {
        if let zoom { content.matchedTransitionSource(id: id, in: zoom) } else { content }
    }
}

/** The page, in the window but out of sight */
struct PageHost: UIViewRepresentable {
    let webView: WKWebView
    func makeUIView(context: Context) -> PageBox {
        let box = PageBox()
        PageBox.home = box
        box.take(webView)
        return box
    }
    func updateUIView(_ view: PageBox, context: Context) {}
}

/**
 * Where the page is. A web view out of the window stops working (iOS pauses its page), and the
 * player's full-screen cover takes the app's screens, this one included, out of the window while it
 * shows: so the page goes along with the player, under the video, and comes back when it closes.
 * Without that, watch progress and how the player closed only reached Stremio now and then.
 */
final class PageBox: UIView {
    static weak var home: PageBox?

    func take(_ webView: WKWebView) {
        webView.alpha = 1
        webView.isUserInteractionEnabled = true
        webView.frame = bounds
        webView.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        addSubview(webView)
    }

    /** Under the player's picture (kept the size it was, so the page isn't laid out again) */
    static func lend(_ webView: WKWebView, to view: UIView) {
        let size = webView.bounds.size
        webView.autoresizingMask = []
        webView.frame = CGRect(origin: .zero, size: size.width > 0 ? size : CGSize(width: 400, height: 800))
        webView.alpha = 0.02
        webView.isUserInteractionEnabled = false
        view.insertSubview(webView, at: 0)
    }

    static func bringBack(_ webView: WKWebView) {
        home?.take(webView)
    }
}
