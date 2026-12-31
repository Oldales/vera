import Foundation
import XCTest
@testable import Dxbi

/**
 * Unit tests for the iOS First-time Setup Wizard:
 * mirrors every theorem in `vera/proofs/SetupWizardSpec.lean` and `VeraSetupRulesTest.kt`,
 * plus `SetupAddonBundle.parse`, `SetupStore` persistence/privacy/isolation, and `LaunchVisibility`.
 */
@MainActor
final class SetupWizardTests: XCTestCase {
    private func freshCtx(
        ready: Bool = true,
        signedIn: Bool = true,
        guest: Bool = false,
        mustChoose: Bool = false,
        isKids: Bool = false,
        kidsUnlocked: Bool = false,
        justEntered: Bool = true,
        pending: Bool = false,
        completed: Bool = false,
        explicitReopen: Bool = false,
        signals: SetupAccountSignals = .empty
    ) -> SetupEntryContext {
        SetupEntryContext(
            ready: ready,
            signedIn: signedIn,
            guest: guest,
            mustChoose: mustChoose,
            isKids: isKids,
            kidsUnlocked: kidsUnlocked,
            justEntered: justEntered,
            pending: pending,
            completed: completed,
            explicitReopen: explicitReopen,
            signals: signals
        )
    }

    // MARK: - SetupWizardSpec.lean & VeraSetupRulesTest.kt parity

    func testPinLockAndKidsSafetyInvariants() {
        // mustChoose never opens, even on explicit reopen or pending (`wizardNeverBypassesLock`)
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(mustChoose: true)), .none)
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(mustChoose: true, kidsUnlocked: true, explicitReopen: true)), .none)
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(mustChoose: true, pending: true)), .none)

        // Kids never auto-opens, even if unlocked earlier (`kidsNeverAutoOpensWizard`)
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(isKids: true)), .none)
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(isKids: true, kidsUnlocked: true)), .none)

        // Locked Kids profile never opens, even on explicit reopen (`lockedKidsNeverOpensWizard`)
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(isKids: true, kidsUnlocked: false, explicitReopen: true)), .none)
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(isKids: true, kidsUnlocked: true, explicitReopen: true)), .full)
    }

    /** (`kidsNotCheckedEveryStart`) */
    @MainActor
    func testAKidsProfileIsNotCheckedAtEveryStart() throws {
        let name = "vera.setup.kids.\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let store = SetupStore(defaults: defaults)
        store.setPendingStep(.profile, for: "one")
        XCTAssertTrue(store.needsInitialEvaluation(for: "one"))
        store.clearPending()
        XCTAssertFalse(store.needsInitialEvaluation(for: "one"))
        XCTAssertFalse(SetupStore(defaults: defaults).needsInitialEvaluation(for: "one"))
        // (it isn't done either: Setup guide still opens, and the next sign-in is asked)
        XCTAssertFalse(store.isCompleted("one"))
        store.noteEnteredFromSignIn()
        XCTAssertTrue(store.needsInitialEvaluation(for: "one"))
    }

    func testSignedOutAndUnreadyStayNone() {
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(ready: false)), .none)
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(signedIn: false, guest: false)), .none)
        XCTAssertNil(SetupRules.initialStep(for: .none))
    }

    func testExistingInstallIsNeverAmbushed() {
        XCTAssertEqual(
            SetupRules.decideEntry(freshCtx(justEntered: false, pending: false, explicitReopen: false)),
            .none
        )
    }

    func testCompletedAccountStaysQuietUnlessReopened() {
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(justEntered: true, completed: true)), .none)
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(completed: true, explicitReopen: true)), .full)
    }

    func testFreshAccountGetsFullWizard() {
        let mode = SetupRules.decideEntry(freshCtx())
        XCTAssertEqual(mode, .full)
        XCTAssertEqual(SetupRules.initialStep(for: mode), .addons)
    }

    func testReturningVeraAccountGetsSingleStepSummary() {
        let cases: [SetupAccountSignals] = [
            SetupAccountSignals(veraMultiViewer: true, veraParentPin: false, hasDbKey: false, hasShareLink: false),
            SetupAccountSignals(veraMultiViewer: false, veraParentPin: true, hasDbKey: false, hasShareLink: false),
            SetupAccountSignals(veraMultiViewer: false, veraParentPin: false, hasDbKey: true, hasShareLink: false),
            SetupAccountSignals(veraMultiViewer: false, veraParentPin: false, hasDbKey: false, hasShareLink: true),
        ]
        for sig in cases {
            let mode = SetupRules.decideEntry(freshCtx(signals: sig))
            XCTAssertEqual(mode, .returning, "Expected .returning for \(sig)")
            XCTAssertEqual(SetupRules.initialStep(for: mode), .returning)
        }
    }

    func testExistingStremioUserNewToVeraStillGetsFullWizard() {
        // Stremio-managed profiles, Stremio PINs, and Stremio watch history (backdrop) do NOT mark
        // the account as a returning Vera user when no Vera-specific setup exists.
        let stremioProfiles: JSON = [
            "stremio": true,
            "pinSet": false,
            "backdrop": "drawn:wide:Backdrop",
            "list": [
                ["id": "main", "name": "Alex", "stremioPin": true] as JSON,
                ["id": "other", "name": "Sam"] as JSON,
            ],
        ]
        let sig = SetupRules.buildAccountSignals(
            profiles: stremioProfiles,
            hasDbKey: false,
            hasShareLink: false
        )
        XCTAssertFalse(sig.veraMultiViewer)
        XCTAssertFalse(sig.veraParentPin)
        XCTAssertFalse(SetupRules.isReturningAccount(signedIn: true, signals: sig))
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(signals: sig)), .full)
    }

    func testVeraManagedProfilesAndParentPinMarkReturningAccount() {
        let veraProfiles: JSON = [
            "stremio": false,
            "pinSet": true,
            "list": [
                ["id": "main", "name": "Alex"] as JSON,
                ["id": "kids", "name": "Kid", "kids": 7] as JSON,
            ],
        ]
        let sig = SetupRules.buildAccountSignals(
            profiles: veraProfiles,
            hasDbKey: false,
            hasShareLink: false
        )
        XCTAssertTrue(sig.veraMultiViewer)
        XCTAssertTrue(sig.veraParentPin)
        XCTAssertTrue(SetupRules.isReturningAccount(signedIn: true, signals: sig))
        XCTAssertEqual(SetupRules.decideEntry(freshCtx(signals: sig)), .returning)
    }

    func testPendingWizardResumesFullEvenIfAccountSignalsNowLookConfigured() {
        let sig = SetupAccountSignals(veraMultiViewer: true, veraParentPin: false, hasDbKey: true, hasShareLink: false)
        let mode = SetupRules.decideEntry(freshCtx(justEntered: false, pending: true, signals: sig))
        XCTAssertEqual(mode, .full)
    }

    func testGuestModeRules() {
        let sig = SetupAccountSignals(veraMultiViewer: true, veraParentPin: false, hasDbKey: true, hasShareLink: false)
        XCTAssertFalse(SetupRules.isReturningAccount(signedIn: false, signals: sig))
        XCTAssertFalse(SetupRules.canUseShareCode(signedIn: false, isKids: false, kidsUnlocked: false))
        XCTAssertTrue(SetupRules.canUseShareCode(signedIn: true, isKids: false, kidsUnlocked: false))
        XCTAssertFalse(SetupRules.canUseShareCode(signedIn: true, isKids: true, kidsUnlocked: false))
        XCTAssertTrue(SetupRules.canUseShareCode(signedIn: true, isKids: true, kidsUnlocked: true))

        let guestSteps = SetupRules.steps(signedIn: false, canManage: true)
        XCTAssertEqual(guestSteps, [.addons, .apiKeys, .lumi])
        XCTAssertFalse(SetupRules.includesProfileStep(signedIn: false, canManage: true))
        XCTAssertFalse(SetupRules.includesProfileStep(signedIn: true, canManage: false))
        XCTAssertTrue(SetupRules.includesProfileStep(signedIn: true, canManage: true))
    }

    func testStepNavigationRoundTripsForAllCombinations() {
        for signedIn in [false, true] {
            for canManage in [false, true] {
                let steps = SetupRules.steps(signedIn: signedIn, canManage: canManage)
                XCTAssertEqual(steps.first, .addons)
                XCTAssertEqual(steps.last, .lumi)
                XCTAssertNil(SetupRules.prevStep(before: steps.first!, signedIn: signedIn, canManage: canManage))
                XCTAssertNil(SetupRules.nextStep(after: steps.last!, signedIn: signedIn, canManage: canManage))
                for idx in 0..<(steps.count - 1) {
                    let cur = steps[idx]
                    let next = steps[idx + 1]
                    XCTAssertTrue(SetupRules.isActiveFullStep(cur, signedIn: signedIn, canManage: canManage))
                    XCTAssertEqual(SetupRules.nextStep(after: cur, signedIn: signedIn, canManage: canManage), next)
                    XCTAssertEqual(SetupRules.prevStep(before: next, signedIn: signedIn, canManage: canManage), cur)
                }
            }
        }
        XCTAssertFalse(SetupRules.isActiveFullStep(.returning, signedIn: true, canManage: true))
        XCTAssertNil(SetupRules.nextStep(after: .returning, signedIn: true, canManage: true))
        XCTAssertNil(SetupRules.prevStep(before: .returning, signedIn: true, canManage: true))
    }

    func testStreamAddonDetectionExcludesCatalogLocalAndCollectionAddons() {
        let cinemeta = SetupAddonDescriptor(
            transportUrl: "https://v3-cinemeta.strem.io/manifest.json",
            addonId: "com.linvo.cinemeta",
            name: "Cinemeta",
            types: ["movie", "series"],
            idPrefixes: ["tt"],
            resources: [SetupAddonResource(name: "catalog"), SetupAddonResource(name: "meta")]
        )
        let localFiles = SetupAddonDescriptor(
            transportUrl: "http://127.0.0.1:11470/local-addon/manifest.json",
            addonId: "org.stremio.local",
            name: "Local Files",
            types: ["movie", "series"],
            idPrefixes: ["local"],
            resources: [SetupAddonResource(name: "stream", types: ["movie", "series"], idPrefixes: ["local"], full: true)]
        )
        let watchHub = SetupAddonDescriptor(
            transportUrl: "https://watchhub.strem.io/manifest.json",
            addonId: "org.stremio.watchhub",
            name: "WatchHub",
            types: ["movie", "series"],
            idPrefixes: ["tt"],
            resources: [SetupAddonResource(name: "stream", types: ["movie", "series"], idPrefixes: ["tt"], full: true)]
        )
        let tmdbCollections = SetupAddonDescriptor(
            transportUrl: "https://61ab9c85a149-tmdb-collections.baby-beamup.club/%7B%22enableCollectionFromMovie%22%3Atrue%7D/manifest.json",
            addonId: "org.stremio.tmdbcollections",
            name: "TMDB Collections",
            types: ["movie", "collections"],
            idPrefixes: ["tt", "tmdb_col"],
            resources: [SetupAddonResource(name: "stream", types: ["movie"], idPrefixes: ["tt"], full: true)]
        )
        let streamAddon = SetupAddonDescriptor(
            transportUrl: "https://example.invalid/manifest.json",
            addonId: "stream.addon",
            name: "Stream Addon",
            types: ["movie", "series"],
            idPrefixes: ["tt"],
            resources: [SetupAddonResource(name: "stream", types: ["movie", "series"], idPrefixes: ["tt"], full: true)]
        )
        let shortResourceStreamAddon = SetupAddonDescriptor(
            transportUrl: "https://short.invalid/manifest.json",
            addonId: "short.stream",
            name: "Short Stream",
            types: ["anime"],
            idPrefixes: ["kitsu:"],
            resources: [SetupAddonResource(name: "stream", types: nil, idPrefixes: nil, full: false)]
        )
        XCTAssertEqual(SetupRules.streamAddons(of: [cinemeta, localFiles, watchHub, tmdbCollections]), [])
        XCTAssertEqual(
            SetupRules.streamAddons(of: [cinemeta, localFiles, watchHub, tmdbCollections, streamAddon, shortResourceStreamAddon]),
            [streamAddon, shortResourceStreamAddon]
        )
    }

    func testAddonBundleParsesShortAndFullResources() {
        let json: JSON = [
            "viewer": "main",
            "stremioProfileId": "p1",
            "settled": true,
            "addons": [
                [
                    "transportUrl": "https://cinemeta.invalid/manifest.json",
                    "manifest": [
                        "id": "com.linvo.cinemeta",
                        "name": "Cinemeta",
                        "types": ["movie", "series"],
                        "resources": ["catalog", "meta"],
                    ] as JSON,
                ] as JSON,
                [
                    "transportUrl": "https://streams.invalid/manifest.json",
                    "manifest": [
                        "id": "example.streams",
                        "name": "Example Streams",
                        "types": ["movie", "series"],
                        "resources": [
                            ["name": "stream", "types": ["movie", "series"], "idPrefixes": ["tt"]] as JSON,
                        ],
                    ] as JSON,
                ] as JSON,
            ],
        ]
        let bundle = SetupAddonBundle.parse(json)
        XCTAssertEqual(bundle?.viewer, "main")
        XCTAssertEqual(bundle?.stremioProfileId, "p1")
        XCTAssertEqual(bundle?.settled, true)
        XCTAssertEqual(bundle?.addons.count, 2)
        XCTAssertEqual(SetupRules.streamAddons(of: bundle?.addons ?? []).map(\.addonId), ["example.streams"])
        XCTAssertNil(SetupAddonBundle.parse(nil))
        if let bundle {
            XCTAssertTrue(SetupRules.belongs(bundle, to: "main"))
            XCTAssertFalse(SetupRules.belongs(bundle, to: "two"), "another viewer's addons say nothing")
            XCTAssertFalse(SetupRules.belongs(bundle, to: nil))
            XCTAssertFalse(SetupRules.belongs(SetupAddonBundle(viewer: "", stremioProfileId: "", settled: true, addons: []), to: "main"))
        }
    }

    func testAccountStorageKeySeparatesAccountsAndGuest() {
        let a1 = Account(["signedIn": true, "user": ["email": "a@example.com"] as JSON, "veraShareAccount": "id-1"])
        let a2 = Account(["signedIn": true, "user": ["email": "b@example.com"] as JSON, "veraShareAccount": "id-2"])
        let signedOut = Account(["signedIn": false])
        XCTAssertEqual(SetupRules.accountStorageKey(account: a1, guest: false), "acc:id-1")
        XCTAssertEqual(SetupRules.accountStorageKey(account: a2, guest: false), "acc:id-2")
        XCTAssertEqual(SetupRules.accountStorageKey(account: nil, guest: true), "guest")
        XCTAssertEqual(SetupRules.accountStorageKey(account: signedOut, guest: true), "guest")
        XCTAssertNil(SetupRules.accountStorageKey(account: nil, guest: false))
        XCTAssertNil(SetupRules.accountStorageKey(account: signedOut, guest: false))
    }

    func testSetupDbKeysCoverTheThreeDatabases() {
        XCTAssertEqual(SetupRules.dbKeys.map(\.key), ["tmdbKey", "tvdbKey", "mdblistKey"])
        XCTAssertTrue(SetupRules.dbKeys.allSatisfy { $0.signupUrl.hasPrefix("https://") && !$0.summary.isEmpty })
    }

    // MARK: - SetupStore persistence, privacy, and account isolation

    func testSetupStoreHashesKeysIsolatesAccountsAndPersistsState() {
        let suiteName = "vera.setup.tests.\(UUID().uuidString)"
        guard let defaults = UserDefaults(suiteName: suiteName) else {
            return XCTFail("Couldn't create isolated UserDefaults suite")
        }
        defer { defaults.removePersistentDomain(forName: suiteName) }

        let store = SetupStore(defaults: defaults, useFixture: false)
        let emailKey = "acc:alice@example.com"
        let otherKey = "acc:bob@example.com"

        // Fresh install: not completed, no evaluation needed until sign-in
        XCTAssertFalse(store.isCompleted(emailKey))
        XCTAssertFalse(store.needsInitialEvaluation(for: emailKey))

        // Sign-in enters evaluation immediately
        store.noteEnteredFromSignIn()
        XCTAssertTrue(store.snapshot.justEntered)
        XCTAssertTrue(store.needsInitialEvaluation(for: emailKey))

        // Mid-wizard step transition atomically clears justEntered and stores pending step for this account only
        store.setPendingStep(.apiKeys, for: emailKey)
        XCTAssertFalse(store.snapshot.justEntered)
        XCTAssertEqual(store.pendingStep(for: emailKey), .apiKeys)
        XCTAssertNil(store.pendingStep(for: otherKey))
        XCTAssertTrue(store.needsInitialEvaluation(for: emailKey))
        XCTAssertFalse(store.needsInitialEvaluation(for: otherKey))

        // Raw email/account key never appears on disk
        let dump = defaults.dictionaryRepresentation().values.map { "\($0)" }.joined(separator: " ")
        XCTAssertFalse(dump.contains("alice@example.com"))
        XCTAssertEqual(SetupStore.hashKey(emailKey).count, 64)

        // Cold restart restores pending step
        let restarted = SetupStore(defaults: defaults, useFixture: false)
        XCTAssertEqual(restarted.pendingStep(for: emailKey), .apiKeys)

        // Marking alice completed isolates bob (`accountIsolation` & `markCompletedSets`)
        restarted.markCompleted(for: emailKey)
        XCTAssertTrue(restarted.isCompleted(emailKey))
        XCTAssertFalse(restarted.isCompleted(otherKey))
        XCTAssertNil(restarted.pendingStep(for: emailKey))
        XCTAssertFalse(restarted.needsInitialEvaluation(for: emailKey))

        // Sign-out transient clearing keeps completedHashes intact
        restarted.noteEnteredFromSignIn()
        restarted.clearTransient()
        XCTAssertFalse(restarted.snapshot.justEntered)
        XCTAssertTrue(restarted.isCompleted(emailKey))
    }

    // MARK: - RootView notice/update ordering while Setup Wizard is active

    func testLaunchVisibilityHoldsNoticesAndUpdatesDuringSetupWizard() {
        let duringWizard = LaunchVisibility.resolve(LaunchGateInput(
            inside: true,
            viewerGateClear: true,
            wantsWhoPicker: false,
            viewerSettled: true,
            launchActive: false,
            hasUpdateOffer: false,
            hasWhatsNew: false,
            hasPlayback: false,
            hasSetupWizard: true
        ))
        XCTAssertTrue(duringWizard.showTabs)
        XCTAssertFalse(duringWizard.isQuiet, "What's new, RefreshSheet, and stremio:// addon prompts must wait while setup runs")
        XCTAssertTrue(duringWizard.updateWaits, "Update offer must wait while setup runs")

        let afterWizard = LaunchVisibility.resolve(LaunchGateInput(
            inside: true,
            viewerGateClear: true,
            wantsWhoPicker: false,
            viewerSettled: true,
            launchActive: false,
            hasUpdateOffer: false,
            hasWhatsNew: false,
            hasPlayback: false,
            hasSetupWizard: false
        ))
        XCTAssertTrue(afterWizard.isQuiet)
        XCTAssertFalse(afterWizard.updateWaits)
    }
}
