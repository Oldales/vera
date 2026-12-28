import SwiftUI
import UIKit
import UserNotifications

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
        VeraAppearance.apply()
        let stremio = Stremio()
        #if DEBUG && targetEnvironment(simulator)
        stremio.pendingTitle = VeraFixture.title
        #endif
        VeraLaunchIntro.shared.claimIfNeeded(skip: stremio.pendingTitle != nil || stremio.pendingAddon != nil)
        _stremio = State(initialValue: stremio)
    }

    var body: some Scene {
        WindowGroup {
            first
                .environment(stremio)
                .preferredColorScheme(.dark)
                .tint(Dx.ivory)
                .font(VeraType.body.font)
                .foregroundStyle(Dx.text)
        }
    }

    @ViewBuilder
    private var first: some View {
        #if DEBUG && targetEnvironment(simulator)
        // (every shared part on one page, for its pictures: UI/Base/Gallery.swift)
        Group { if let page = Gallery.page { Gallery(page: page) } else { RootView() } }
            .transaction { if VeraFixture.still { $0.animation = nil; $0.disablesAnimations = true } }
        #else
        RootView()
        #endif
    }
}

final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    /** Upright, apart from the player, which turns the phone sideways */
    static var orientations: UIInterfaceOrientationMask = .portrait

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        if launchOptions?[.remoteNotification] != nil {
            MainActor.assumeIsolated { VeraLaunchIntro.shared.markOpenedFromNotification() }
        } else if launchOptions?[.url] != nil || launchOptions?[.userActivityDictionary] != nil {
            MainActor.assumeIsolated { VeraLaunchIntro.shared.skip() }
        }
        return true
    }

    func application(
        _ application: UIApplication,
        configurationForConnecting connectingSceneSession: UISceneSession,
        options: UIScene.ConnectionOptions
    ) -> UISceneConfiguration {
        if options.notificationResponse != nil {
            MainActor.assumeIsolated { VeraLaunchIntro.shared.markOpenedFromNotification() }
        } else if !options.urlContexts.isEmpty || !options.userActivities.isEmpty {
            MainActor.assumeIsolated { VeraLaunchIntro.shared.skip() }
        }
        return UISceneConfiguration(name: nil, sessionRole: connectingSceneSession.role)
    }

    @MainActor
    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        VeraLaunchIntro.shared.markOpenedFromNotification()
        // ("Refresh Vera": its sheet says how, UI/Notices/RefreshView.swift)
        if RefreshReminder.isOurs(response.notification.request.identifier) { RefreshReminder.shared.asked = true }
    }

    func application(_ application: UIApplication, supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        Self.orientations
    }

    /** Downloads finished while the app was away: iOS wakes it to hear about them */
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        MainActor.assumeIsolated { Downloads.shared.backgroundDone = completionHandler }
    }
}

struct RootView: View {
    @Environment(Stremio.self) private var stremio
    @State private var tab = AppTab.home
    /** Profile's icon: the viewer's own face, on the accent colour when they have none of their own */
    @State private var face: UIImage?
    private struct FaceKey: Equatable {
        var viewer: Viewer?
        var accent: UInt32
    }
    @State private var update: Updates.Release?
    @Environment(\.scenePhase) private var scenePhase
    // Vera: "Who's watching?" once at start when there's more than one viewer (UI/Profiles/WhoIsWatchingView.swift)
    @State private var veraWho = false
    /** Who's watching opened because the page never answered: an update may show over it */
    @State private var veraWhoStuck = false
    @State private var veraWhoAsked = false
    /** The screens may show: nobody has to choose, or someone has. Until then a cover stands in for them, so the Home kept
        from last time (maybe a viewer's behind a PIN) never shows first */
    @State private var veraWhoClear = false
    /** Which asking an answer belongs to: one from before a sign-out, or after someone chose, is dropped */
    @State private var veraWhoRun = 0
    @State private var veraWhoSettled = false
    @State private var veraWhoTask: Task<Void, Never>?
    // Vera: "What's new", once on the first open after an update (UI/Notices/WhatsNewView.swift)
    @State private var news: WhatsNew.News?
    @State private var launch = VeraLaunchIntro.shared
    // Vera: First-time Setup Wizard gate (UI/Setup/SetupWizardView.swift)
    @State private var setupStore = SetupStore.shared
    @State private var setupActive = false
    @State private var setupDismissedKey: String?

    /** Past the welcome screen: signed in, or browsing without an account */
    private var inside: Bool { stremio.account?.signedIn == true || stremio.guest }

    /** Synchronous hold while the first-time Setup Wizard is evaluating or open so notices/updates wait their turn. */
    private var setupHolding: Bool {
        guard inside, veraWhoClear else { return false }
        if setupActive { return true }
        guard let key = SetupRules.accountStorageKey(account: stremio.account, guest: stremio.guest),
              key != setupDismissedKey else { return false }
        return setupStore.needsInitialEvaluation(for: key)
    }

    private var launchGate: LaunchGateDecision {
        LaunchVisibility.resolve(LaunchGateInput(
            inside: inside,
            viewerGateClear: veraWhoClear,
            wantsWhoPicker: veraWho,
            viewerSettled: veraWhoSettled,
            launchActive: launch.active,
            hasUpdateOffer: update != nil,
            hasWhatsNew: news != nil,
            hasPlayback: stremio.playback != nil,
            hasSetupWizard: setupHolding,
            openedFromLink: stremio.pendingTitle != nil || stremio.pendingAddon != nil,
            openedFromNotification: launch.openedFromNotification,
            inPictureInPicture: launch.inPictureInPicture || stremio.playback?.pip.active == true
        ))
    }

    /** Nothing else is on screen or about to be: signed in, Who's watching done with, no video, no update offer */
    private var quiet: Bool { launchGate.isQuiet }

    var body: some View {
        ZStack {
            // Stremio's page, working underneath (it has to be in the window to keep running)
            PageHost(webView: stremio.page.webView)
                .opacity(0.02)
                .allowsHitTesting(false)
                .accessibilityHidden(true)
                .ignoresSafeArea()
            Group {
                if inside {
                    if launchGate.showTabs {
                        SetupGateView(active: $setupActive, dismissedKey: $setupDismissedKey) {
                            tabs
                        }
                    } else {
                        LaunchCover(covered: launchGate.presentWhoPicker)
                            .toasts()
                            .task { await veraWhoUnanswered() }
                    }
                } else {
                    WelcomeView().toasts()
                }
            }
            .allowsHitTesting(!launch.active)
            .accessibilityHidden(launch.active)
            VeraLaunchIntroOverlay()
        }
        .screenBackground()
        .onChange(of: launchGate.skipLaunch, initial: true) { _, skip in if skip { launch.skip() } }
        .fullScreenCover(isPresented: Binding(get: { launchGate.presentWhoPicker }, set: { if !$0 { veraWho = false } })) {
            WhoIsWatchingView(stuckAtStart: veraWhoStuck) { veraWhoDone() }
                .environment(stremio)
                .updateOffer($update, waits: news != nil || !veraWhoStuck)
        }
        .onChange(of: veraWho && veraWhoStuck && !stremio.ready && news == nil, initial: true) { _, stuck in Updates.desk.overCover = stuck }
        .onChange(of: stremio.ready) { _, ready in if ready, update == nil { veraWhoStuck = false } }
        .onChange(of: stremio.veraSignOutSeq) { _, _ in veraWhoReset() }
        .onChange(of: inside) { _, now in if !now { veraWhoReset() } }
        .onChange(of: inside ? stremio.viewers.count : 0, initial: true) { _, count in
            if count > 0, update == nil { veraWhoStuck = false }
            guard !veraWhoAsked, count > 0 else { return }
            veraWhoAsked = true
            let seq = stremio.veraSignOutSeq
            let run = veraWhoRun
            veraWhoTask?.cancel()
            veraWhoTask = Task {
                // (REV 195: a few tries for an engine still starting; no answer at all isn't proof the viewer in use
                // may open, so the picker shows and says what's needed. mustChoose: the viewer in use is locked. It's
                // veraProfiles, as on Android: only that one says whether the next start may open offline.)
                var asked = stremio.veraTag(stremio.viewer)
                var who = await stremio.veraProfiles()
                var tries = 0
                while who == nil, tries < 3, !Task.isCancelled, stremio.veraSignOutSeq == seq, run == veraWhoRun {
                    tries += 1
                    try? await Task.sleep(for: .seconds(1))
                    guard !Task.isCancelled, stremio.veraSignOutSeq == seq, run == veraWhoRun else { break }
                    asked = stremio.veraTag(stremio.viewer)
                    who = await stremio.veraProfiles()
                }
                guard !Task.isCancelled else { return }
                if run == veraWhoRun, stremio.veraSignOutSeq == seq, stremio.account?.signedIn == true || stremio.guest {
                    if who != nil, update == nil { veraWhoStuck = false }
                    let closes = StartupWhoGate.closes(
                        answered: who != nil,
                        show: who?.bool("show") == true,
                        mustChoose: who?.bool("mustChoose") == true,
                        alreadyOpen: veraWhoClear,
                        sameViewer: asked == nil || asked == stremio.veraTag(stremio.viewer)
                    )
                    if let closes {
                        veraWhoClear = !closes
                        veraWho = closes
                    }
                }
                if run == veraWhoRun, stremio.veraSignOutSeq == seq { veraWhoSettled = true }
            }
        }
        .modifier(WhatsNewSheet(quiet: quiet, news: $news))
        .modifier(RefreshSheet(clear: quiet && news == nil))
        .onOpenURL { openLink($0) }
        .onContinueUserActivity(NSUserActivityTypeBrowsingWeb) { _ in launch.skip() }
        .onChange(of: addonDue, initial: true) { _, address in if let address { askAddon(address) } }
        // A new release: offered once when the app opens or comes back (every few hours at most)
        .onChange(of: scenePhase, initial: true) { _, phase in
            // (iOS may end the app from here on: what plays keeps its place)
            if phase == .background { stremio.playback?.flushProgress() }
            guard phase == .active else { return }
            if stremio.ready { stremio.freshen() }
            Task { if let found = await Updates.check(onFailure: { stremio.page.js("window.veraLog?.add('update', 'noRelease')") }) { update = found } }
        }
        .updateOffer($update, waits: launchGate.updateWaits)
    }

    // MARK: - stremio:// links

    /** Who's watching may still be asked, or the player open: an addon waits for that, a title opens underneath */
    private func openLink(_ url: URL) {
        launch.skip()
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
        veraWhoTask?.cancel()
        veraWhoTask = nil
        tab = .home
        veraWhoAsked = false
        veraWhoClear = false
        veraWhoSettled = false
        veraWhoStuck = false
        veraWho = false
        setupActive = false
        setupDismissedKey = nil
    }

    /** The picker closed: a viewer was opened (or it was a sign-out, which goes to the welcome screen) */
    private func veraWhoDone() {
        veraWhoRun += 1
        veraWhoTask?.cancel()
        veraWhoTask = nil
        veraWho = false
        veraWhoStuck = false
        veraWhoClear = inside
        veraWhoSettled = true
    }

    /** Still no viewers after a while (offline, or the page can't start): the last answer stands when it was "nobody has
        to choose", so downloads play offline. Otherwise the picker, with Try Again and Sign Out */
    private func veraWhoUnanswered() async {
        try? await Task.sleep(for: .seconds(15))
        guard !Task.isCancelled, inside, !veraWhoClear, !veraWho else { return }
        // (the asking goes on: a late answer still closes a picker nobody needs. `StartupWhoGate.closes` says what it may do)
        if stremio.veraWasOpen {
            veraWhoClear = true
            veraWhoSettled = true
        } else {
            veraWhoStuck = !stremio.ready && stremio.viewers.isEmpty
            veraWho = true
        }
    }

    private var tabs: some View {
        TabView(selection: $tab) {
            Tab("Home", systemImage: "house.fill", value: AppTab.home) {
                Stack(opened: Binding(get: { stremio.pendingTitle }, set: { stremio.pendingTitle = $0 })) {
                    // (its own screen says so too: the line below only reaches what UIKit draws around it)
                    HomeView().accessibilityHidden(launch.active)
                }
                    .lumiPage(host: "tab", page: "home")
                    .background { TabsSilenced(on: launch.active) }
            }
            Tab("Search", systemImage: "magnifyingglass", value: AppTab.search) {
                Stack(asked: stremio.searchLane.asked) { SearchView() }
                    .lumiPage(host: "tab", page: "search")
            }
            Tab("Library", systemImage: "rectangle.stack.fill", value: AppTab.library) {
                Stack { LibraryView() }
                    .lumiPage(host: "tab", page: "library")
            }
            Tab(value: AppTab.profile) {
                Stack { ProfileView() }
                    .lumiPage(host: "tab", page: "profile")
            } label: {
                Label { Text("Profile") } icon: { face.map(Image.init(uiImage:)) ?? Image(systemName: "person.crop.circle.fill") }
            }
        }
        .task(id: FaceKey(viewer: stremio.viewer, accent: VeraAccent.shared.rgb)) {
            face = stremio.viewer?.tabIcon()
            guard let viewer = stremio.viewer, let url = viewer.picture, let photo = await VeraImageCache.shared.load(url, maxPixelSize: 384), !Task.isCancelled else { return }
            face = viewer.tabIcon(photo)
        }
        .dxMinimizeTabBarOnScroll()
        .onChange(of: stremio.searchLane.asked) { tab = .search }
    }
}

/**
 * "Install this addon?", for a link from outside the app. Over whatever is open, a sheet too: an alert of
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
