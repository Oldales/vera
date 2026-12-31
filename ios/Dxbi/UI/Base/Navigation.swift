import SwiftUI

/** The tabs along the bottom: Apple's own bar */
enum AppTab: Hashable { case home, search, library, profile }

/**
 * Where a tab's stack can go. Every screen has its case here from the start, also those a lane still has to build: their
 * files say ComingScreen, and nothing in the app opens one until its lane has filled it in (ios-base.test.mjs checks). So
 * a lane never has to change this file.
 */
enum Route: Hashable {
    // Lane 1, Home
    case customiseHome
    // Lane 2, Title page
    case title(TitleRef)
    case person(PersonRef)
    case studio(StudioRef)
    // Lane 3, Search
    /** Every catalog the addons have, by type and genre */
    case discover
    /** A row's See All: a Discover link and the row's name */
    case browse(link: String, name: String)
    case moods
    case mood(id: String)
    case genres
    // Lane 4, Profiles and settings
    case settings
    case settingsPage(String)
    case apiKeys
    case editProfile(id: String)
    case shareSetup
    case addons
    case playback
    case syncServer
    case syncVault
    case deleteData
    case setupWizard
    // Lane 5, Library and downloads
    case library
    case downloads
    // Lane 7, Lumi
    case customiseLumi
    case appIcon
    // Lane 8, Small screens
    case report
    // After the lanes
    case stats

    @MainActor @ViewBuilder
    var screen: some View {
        switch self {
        case .customiseHome: CustomiseHomeView()
        case .title(let ref): TitleView(ref: ref)
        case .person(let ref): PersonView(ref: ref)
        case .studio(let ref): StudioView(ref: ref)
        case .discover: DiscoverView()
        case .browse(let link, let name): BrowseView(link: link, name: name)
        case .library: LibraryView()
        case .downloads: DownloadsView()
        case .report: ReportView()
        case .stats: StatsView()
        case .moods, .mood, .genres: searchScreen
        case .settings, .settingsPage, .apiKeys, .editProfile, .shareSetup, .addons, .playback, .syncServer, .syncVault, .deleteData, .setupWizard: settingsScreen
        case .customiseLumi: CustomiseLumiView()
        case .appIcon: AppIconView()
        }
    }

    @MainActor @ViewBuilder
    private var searchScreen: some View {
        switch self {
        case .mood(let id): MoodView(id: id)
        case .genres: GenresView()
        default: MoodsView()
        }
    }

    @MainActor @ViewBuilder
    private var settingsScreen: some View {
        switch self {
        case .settingsPage(let page): SettingsPageView(page: page)
        case .apiKeys: ApiKeysView()
        case .editProfile(let id): EditProfileView(id: id)
        case .shareSetup: ShareSetupView()
        case .addons: AddonsView()
        case .playback: PlaybackSettingsView()
        case .syncServer: VeraSyncServerView()
        case .syncVault: VeraSyncVaultView()
        case .deleteData: VeraDeleteDataView()
        case .setupWizard: SetupWizardView(initialStep: .addons, explicitReopen: true)
        default: DxbiSettingsView()
        }
    }
}

/** Someone in a title: the name, and TMDB's id when the cast came from there */
struct PersonRef: Hashable {
    var name: String
    var id: Int?
}

/** A production company or a network */
struct StudioRef: Hashable {
    var name: String
    var id: Int
    var network = false
}

/** Stands in a screen's file until its lane builds it. Never opened from the app */
struct ComingScreen: View {
    var name: String
    var body: some View {
        EmptyState(symbol: "hammer", title: name, text: "This screen isn't built yet.").screenBackground()
    }
}

extension EnvironmentValues {
    /** The tab's namespace: titles open by growing out of the card that was tapped */
    @Entry var zoom: Namespace.ID?
    /** How wide the stack is: how many posters fit across (VeraSize) */
    @Entry var veraWidth: CGFloat = 393
    /** On a sheet's surface rather than the ground */
    @Entry var inSheet = false
    /** Reports a sheet's content height so VeraSheet fits it on iPad */
    @Entry var veraSheetMeasure: ((CGFloat) -> Void)?
    /** Push a route onto this tab's stack (e.g. a mood just made, so deeper links stay on `path`) */
    @Entry var pushRoute: ((Route) -> Void)?
}

/** A tab's navigation, with every screen it can open */
struct Stack<Content: View>: View {
    /** A title to open here, from a link: taken once it has */
    var opened: Binding<TitleRef?> = .constant(nil)
    /** How many times something was asked of the first screen from further in (a search): back to it each time */
    var asked = 0
    @ViewBuilder var content: Content
    @Environment(Stremio.self) private var stremio
    @State private var path: [Route] = []
    @State private var width: CGFloat = 393
    @Namespace private var zoom

    var body: some View {
        NavigationStack(path: $path) {
            content
                .lumiPage(host: "stack", page: "root")
                .navigationDestination(for: Route.self) { route in
                    if case .title(let ref) = route {
                        route.screen
                            .lumiPage(host: "stack", page: "route-\(route.hashValue)")
                            .navigationTransition(.zoom(sourceID: ref.id, in: zoom))
                    } else {
                        route.screen
                            .lumiPage(host: "stack", page: "route-\(route.hashValue)")
                    }
                }
        }
        .environment(\.zoom, zoom)
        .environment(\.veraWidth, width)
        .environment(\.pushRoute) { path.append($0) }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { width = $0 }
        .toasts()
        // (its pages are the viewer's: another one, or theirs made a kids profile, starts at the top)
        .onChange(of: stremio.veraCacheViewer) { old, new in if old != nil && old != new { path = [] } }
        .onChange(of: asked) { path = [] }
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
