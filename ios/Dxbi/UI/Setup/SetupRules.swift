import Foundation

/**
 * Pure first-time Setup Wizard state machine and rules, proved in `vera/proofs/SetupWizardSpec.lean`
 * and matching Android's `VeraSetupRules.kt`.
 */
enum SetupWizardStep: String, CaseIterable, Equatable, Hashable, Sendable {
    case returning = "RETURNING"
    case addons = "ADDONS"
    case profile = "PROFILE"
    case apiKeys = "API_KEYS"
    case lumi = "LUMI"
}

enum SetupEntryMode: String, Equatable, Hashable, Sendable {
    case none
    case returning
    case full
}

/**
 * Vera-specific signals indicating this account already has an existing Vera setup on another device.
 * Purely Stremio-side state (Stremio addons, Stremio watch history, Stremio Premium profiles/PINs)
 * is intentionally excluded so existing Stremio users trying Vera for the first time still get the
 * full Vera setup wizard.
 */
struct SetupAccountSignals: Equatable, Hashable, Sendable {
    var veraMultiViewer: Bool
    var veraParentPin: Bool
    var hasDbKey: Bool
    var hasShareLink: Bool

    static let empty = SetupAccountSignals(
        veraMultiViewer: false,
        veraParentPin: false,
        hasDbKey: false,
        hasShareLink: false
    )
}

struct SetupEntryContext: Equatable, Hashable, Sendable {
    var ready: Bool
    var signedIn: Bool
    var guest: Bool
    var mustChoose: Bool
    var isKids: Bool
    var kidsUnlocked: Bool = false
    var justEntered: Bool
    var pending: Bool
    var completed: Bool
    var explicitReopen: Bool
    var signals: SetupAccountSignals
}

struct SetupDbKeyInfo: Identifiable, Equatable, Hashable, Sendable {
    var key: String
    var name: String
    var summary: String
    var signupUrl: String
    var signupLabel: String

    var id: String { key }
}

/** One resource declared by an addon manifest (short string or full resource object). */
struct SetupAddonResource: Equatable, Hashable, Sendable {
    var name: String
    var types: [String]?
    var idPrefixes: [String]?
    var full: Bool = false
}

/** Addon descriptor parsed from the page's `type: "addons"` side-channel snapshot. */
struct SetupAddonDescriptor: Identifiable, Equatable, Hashable, Sendable {
    var transportUrl: String
    var addonId: String
    var name: String
    var types: [String]
    var idPrefixes: [String]?
    var resources: [SetupAddonResource]

    var id: String { transportUrl.isEmpty ? addonId : transportUrl }
}

/** Settled addon snapshot pushed by `dxbi-engine.js` (`projectAddonsSnapshot`). */
struct SetupAddonBundle: Equatable, Sendable {
    /** Whose addons they are (Stremio.kt goes by it too) */
    var viewer: String
    var stremioProfileId: String
    var settled: Bool
    var addons: [SetupAddonDescriptor]

    static func parse(_ o: JSON?) -> SetupAddonBundle? {
        guard let o else { return nil }
        return SetupAddonBundle(
            viewer: o.string("viewer"),
            stremioProfileId: o.string("stremioProfileId"),
            settled: o.bool("settled"),
            addons: parseAddons(o["addons"] as? [Any])
        )
    }

    static func parseAddons(_ raw: [Any]?) -> [SetupAddonDescriptor] {
        guard let raw else { return [] }
        return raw.compactMap { item -> SetupAddonDescriptor? in
            guard let obj = item as? JSON else { return nil }
            let manifest = obj.object("manifest") ?? obj
            let addonId = manifest.string("id")
            let transportUrl = obj.text("transportUrl") ?? manifest.string("transportUrl")
            let name = manifest.text("name") ?? addonId
            let types = nullableStringList(manifest["types"]) ?? []
            let idPrefixes = nullableStringList(manifest["idPrefixes"])
            let resources = parseResources(manifest["resources"] as? [Any])
            return SetupAddonDescriptor(
                transportUrl: transportUrl,
                addonId: addonId,
                name: name,
                types: types,
                idPrefixes: idPrefixes,
                resources: resources
            )
        }
    }

    private static func parseResources(_ raw: [Any]?) -> [SetupAddonResource] {
        guard let raw else { return [] }
        return raw.compactMap { item -> SetupAddonResource? in
            if let name = item as? String {
                return name.isEmpty ? nil : SetupAddonResource(name: name, types: nil, idPrefixes: nil, full: false)
            }
            if let obj = item as? JSON {
                let name = obj.string("name")
                guard !name.isEmpty else { return nil }
                return SetupAddonResource(
                    name: name,
                    types: nullableStringList(obj["types"]),
                    idPrefixes: nullableStringList(obj["idPrefixes"]),
                    full: true
                )
            }
            return nil
        }
    }

    private static func nullableStringList(_ value: Any?) -> [String]? {
        guard let array = value as? [Any] else { return nil }
        return array.compactMap { elem -> String? in
            guard let s = elem as? String, !s.isEmpty else { return nil }
            return s
        }
    }
}

enum SetupRules {
    /** How long "Checking your setup" waits for a page that isn't there: offline, Vera opens as it always does */
    static let pageWait: Duration = .seconds(5)

    /** Whose answers these are: a change of it asks again */
    @MainActor
    static func viewerSession(_ stremio: Stremio) -> String {
        "\(stremio.profilesLane.generation):\(stremio.veraTag(stremio.viewer) ?? ""):\(stremio.veraSignOutSeq)"
    }

    /** An addon list is only of use to the viewer it was made for, as on Android */
    static func belongs(_ bundle: SetupAddonBundle, to viewerId: String?) -> Bool {
        !bundle.viewer.isEmpty && bundle.viewer == viewerId
    }

    /** The three optional media-database API keys highlighted in first-time setup. */
    static let dbKeys: [SetupDbKeyInfo] = [
        SetupDbKeyInfo(
            key: "tmdbKey",
            name: "TMDB",
            summary: "Recommendations, Browse, cast pages and reviews",
            signupUrl: "https://www.themoviedb.org/settings/api",
            signupLabel: "Get a free TMDB key"
        ),
        SetupDbKeyInfo(
            key: "tvdbKey",
            name: "TVDB",
            summary: "Artwork, cast photos and episode names",
            signupUrl: "https://www.thetvdb.com/api-information",
            signupLabel: "Get a free TVDB key"
        ),
        SetupDbKeyInfo(
            key: "mdblistKey",
            name: "MDBList",
            summary: "Letterboxd, Trakt and audience scores",
            signupUrl: "https://mdblist.com/preferences/",
            signupLabel: "Get a free MDBList key"
        ),
    ]

    static let dbKeySet: Set<String> = Set(dbKeys.map(\.key))

    private static let nonStreamAddonIds: Set<String> = [
        "org.stremio.local",
        "org.stremio.watchhub",
        "com.stremio.watchhub",
        "org.stremio.youtube",
        "com.linvo.cinemeta",
        "org.stremio.opensubtitlesv3",
        "org.stremio.tmdbcollections",
        "tmdb-collections",
    ]

    private static let nonStreamHostFragments: [String] = [
        "://watchhub.strem.io/",
        "tmdb-collections.baby-beamup.club/",
    ]

    private static let playableStreamTypes: Set<String> = ["movie", "series", "anime"]

    /** Mirrors `SetupWizard.isReturningAccount` in `vera/proofs/SetupWizardSpec.lean`. */
    static func isReturningAccount(signedIn: Bool, signals: SetupAccountSignals) -> Bool {
        signedIn && (signals.veraMultiViewer || signals.veraParentPin || signals.hasDbKey || signals.hasShareLink)
    }

    /** Mirrors `SetupWizard.decideEntry` in `vera/proofs/SetupWizardSpec.lean`. */
    static func decideEntry(_ c: SetupEntryContext) -> SetupEntryMode {
        if !c.ready { return .none }
        if !c.signedIn && !c.guest { return .none }
        if c.mustChoose { return .none }
        if c.explicitReopen {
            return (c.isKids && !c.kidsUnlocked) ? .none : .full
        }
        if c.isKids { return .none }
        if c.completed { return .none }
        if !c.justEntered && !c.pending { return .none }
        if c.pending { return .full }
        if isReturningAccount(signedIn: c.signedIn, signals: c.signals) { return .returning }
        return .full
    }

    /** Mirrors `SetupWizard.initialStep`. */
    static func initialStep(for mode: SetupEntryMode) -> SetupWizardStep? {
        switch mode {
        case .none: return nil
        case .returning: return .returning
        case .full: return .addons
        }
    }

    /** Mirrors `SetupWizard.canUseShareCode`. */
    static func canUseShareCode(signedIn: Bool, isKids: Bool, kidsUnlocked: Bool = false) -> Bool {
        signedIn && (!isKids || kidsUnlocked)
    }

    /** Mirrors `SetupWizard.includesProfileStep`. */
    static func includesProfileStep(signedIn: Bool, canManage: Bool) -> Bool {
        signedIn && canManage
    }

    /** Ordered list of active full-wizard steps for the given session. */
    static func steps(signedIn: Bool, canManage: Bool) -> [SetupWizardStep] {
        var result: [SetupWizardStep] = [.addons]
        if includesProfileStep(signedIn: signedIn, canManage: canManage) {
            result.append(.profile)
        }
        result.append(.apiKeys)
        result.append(.lumi)
        return result
    }

    /** Mirrors `SetupWizard.isActiveFullStep`. */
    static func isActiveFullStep(_ step: SetupWizardStep, signedIn: Bool, canManage: Bool) -> Bool {
        switch step {
        case .returning: return false
        case .addons: return true
        case .profile: return includesProfileStep(signedIn: signedIn, canManage: canManage)
        case .apiKeys: return true
        case .lumi: return true
        }
    }

    /** Mirrors `SetupWizard.nextStep`. */
    static func nextStep(after step: SetupWizardStep, signedIn: Bool, canManage: Bool) -> SetupWizardStep? {
        switch step {
        case .returning: return nil
        case .addons: return includesProfileStep(signedIn: signedIn, canManage: canManage) ? .profile : .apiKeys
        case .profile: return .apiKeys
        case .apiKeys: return .lumi
        case .lumi: return nil
        }
    }

    /** Mirrors `SetupWizard.prevStep`. */
    static func prevStep(before step: SetupWizardStep, signedIn: Bool, canManage: Bool) -> SetupWizardStep? {
        switch step {
        case .returning: return nil
        case .addons: return nil
        case .profile: return .addons
        case .apiKeys: return includesProfileStep(signedIn: signedIn, canManage: canManage) ? .profile : .addons
        case .lumi: return .apiKeys
        }
    }

    /** Stable per-account identity string (`"acc:<key>"` or `"guest"`), or nil when signed out. Hash before storing on disk. */
    static func accountStorageKey(account: Account?, guest: Bool) -> String? {
        if let account, account.signedIn, !account.accountKey.isEmpty {
            return "acc:\(account.accountKey)"
        }
        if guest { return "guest" }
        return nil
    }

    /**
     * True when `addon` declares a playable `stream` resource for films, series or anime —
     * excluding Stremio's built-in local-file, rent-redirect (WatchHub) and collection-link addons
     * (such as TMDB Collections) so first-time users are not falsely told they already have stream sources.
     */
    static func isStreamAddon(_ addon: SetupAddonDescriptor) -> Bool {
        let id = addon.addonId.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if nonStreamAddonIds.contains(id) || id.contains("tmdb-collections") || id.contains("tmdbcollections") {
            return false
        }
        let url = addon.transportUrl.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if url.hasPrefix("http://127.0.0.1") || url.hasPrefix("http://localhost") || url.hasPrefix("http://[::1]") {
            return false
        }
        if nonStreamHostFragments.contains(where: { url.contains($0) }) {
            return false
        }
        return addon.resources.contains { r in
            guard r.name.caseInsensitiveCompare("stream") == .orderedSame else { return false }
            let types = r.types ?? addon.types
            return types.isEmpty || types.contains { playableStreamTypes.contains($0.lowercased()) }
        }
    }

    /** Installed addons that provide playable streams. */
    static func streamAddons(of addons: [SetupAddonDescriptor]) -> [SetupAddonDescriptor] {
        addons.filter(isStreamAddon)
    }

    /**
     * Builds Vera-only `SetupAccountSignals` from startup profiles, DB key state, and Share state.
     * Stremio-side profiles (`profiles.stremio == true`) and Stremio profile PINs do not count as an
     * existing Vera setup.
     */
    static func buildAccountSignals(
        profiles: JSON?,
        hasDbKey: Bool,
        hasShareLink: Bool
    ) -> SetupAccountSignals {
        let stremioManaged = profiles?.bool("stremio") == true
        let viewerCount = profiles?.objects("list").count ?? 0
        let veraParentPin = profiles?.bool("pinSet") == true
        return SetupAccountSignals(
            veraMultiViewer: !stremioManaged && viewerCount > 1,
            veraParentPin: veraParentPin,
            hasDbKey: hasDbKey,
            hasShareLink: hasShareLink
        )
    }
}
