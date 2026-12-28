import CryptoKit
import Foundation
import Observation

/** Immutable view of the Setup Wizard's local persistence state. */
struct SetupStoreSnapshot: Equatable, Sendable {
    var completedHashes: Set<String> = []
    var justEntered: Bool = false
    var pendingAccountHash: String? = nil
    var pendingStep: SetupWizardStep? = nil

    func isCompleted(_ storageKey: String) -> Bool {
        !storageKey.isEmpty && completedHashes.contains(SetupStore.hashKey(storageKey))
    }

    func pendingStep(for storageKey: String) -> SetupWizardStep? {
        guard !storageKey.isEmpty, pendingAccountHash == SetupStore.hashKey(storageKey) else { return nil }
        return pendingStep
    }
}

/**
 * Local per-account persistence for the first-time Setup Wizard on iOS / iPadOS (mirrors `VeraSetupStore.kt`).
 *
 * Privacy: account keys (which may fall back to an email address) are hashed with SHA-256 before
 * being written to `UserDefaults` so no raw emails or account IDs remain on disk after sign-out.
 * API keys are never stored here; they go through `Stremio.saveSettingChecked` into the Keychain.
 *
 * Concurrency: `@MainActor` + single `@Observable` snapshot updated atomically with `UserDefaults`,
 * so transitioning from `justEntered` to `pendingStep` never produces a torn frame where both look empty.
 */
@MainActor
@Observable
final class SetupStore {
    static let shared = SetupStore(defaults: .standard, useFixture: true)

    private static let keyCompleted = "vera.setup.completedHashes"
    private static let keyJustEntered = "vera.setup.justEntered"
    private static let keyPendingAccount = "vera.setup.pendingAccountHash"
    private static let keyPendingStep = "vera.setup.pendingStep"

    @ObservationIgnored private let defaults: UserDefaults
    private(set) var snapshot: SetupStoreSnapshot

    init(defaults: UserDefaults = .standard, useFixture: Bool = false) {
        self.defaults = defaults
        let completed = Set(defaults.stringArray(forKey: Self.keyCompleted) ?? [])
        var justEntered = defaults.bool(forKey: Self.keyJustEntered)
        let pendingHash = defaults.string(forKey: Self.keyPendingAccount)
        let pendingStep = defaults.string(forKey: Self.keyPendingStep).flatMap(SetupWizardStep.init(rawValue:))
        #if DEBUG && targetEnvironment(simulator)
        if useFixture, (VeraFixture.current?.answer("dx", ["method": "vera.setupJustEntered"]) as? Bool) == true {
            justEntered = true
        }
        #endif
        self.snapshot = SetupStoreSnapshot(
            completedHashes: completed,
            justEntered: justEntered,
            pendingAccountHash: pendingHash,
            pendingStep: pendingStep
        )
    }

    /** Matches Android's `VeraSetupStore.hashKey` (`SHA-256("vera-setup-v1|" + storageKey)` lowercase hex). */
    nonisolated static func hashKey(_ storageKey: String) -> String {
        let digest = SHA256.hash(data: Data(("vera-setup-v1|" + storageKey).utf8))
        return digest.map { String(format: "%02x", $0) }.joined()
    }

    /** True on the first frame when `SetupGateView` must evaluate before showing tabs or notices. */
    func needsInitialEvaluation(for storageKey: String) -> Bool {
        guard !storageKey.isEmpty, !snapshot.isCompleted(storageKey) else { return false }
        return snapshot.justEntered || snapshot.pendingStep(for: storageKey) != nil
    }

    func isCompleted(_ storageKey: String) -> Bool {
        snapshot.isCompleted(storageKey)
    }

    func pendingStep(for storageKey: String) -> SetupWizardStep? {
        snapshot.pendingStep(for: storageKey)
    }

    func markCompleted(for storageKey: String) {
        guard !storageKey.isEmpty else { return }
        let hashed = Self.hashKey(storageKey)
        var next = snapshot.completedHashes
        next.insert(hashed)
        snapshot = SetupStoreSnapshot(
            completedHashes: next,
            justEntered: false,
            pendingAccountHash: nil,
            pendingStep: nil
        )
        defaults.set(Array(next).sorted(), forKey: Self.keyCompleted)
        defaults.set(false, forKey: Self.keyJustEntered)
        defaults.removeObject(forKey: Self.keyPendingAccount)
        defaults.removeObject(forKey: Self.keyPendingStep)
    }

    /** Called immediately before sign-in or Continue Without an Account starts (cleared if the attempt fails). */
    func noteEnteredFromSignIn() {
        snapshot.justEntered = true
        defaults.set(true, forKey: Self.keyJustEntered)
    }

    func clearJustEntered() {
        snapshot.justEntered = false
        defaults.set(false, forKey: Self.keyJustEntered)
    }

    func setPendingStep(_ step: SetupWizardStep, for storageKey: String) {
        guard !storageKey.isEmpty else { return }
        let hashed = Self.hashKey(storageKey)
        snapshot = SetupStoreSnapshot(
            completedHashes: snapshot.completedHashes,
            justEntered: false,
            pendingAccountHash: hashed,
            pendingStep: step
        )
        defaults.set(false, forKey: Self.keyJustEntered)
        defaults.set(hashed, forKey: Self.keyPendingAccount)
        defaults.set(step.rawValue, forKey: Self.keyPendingStep)
    }

    func clearPending() {
        snapshot = SetupStoreSnapshot(
            completedHashes: snapshot.completedHashes,
            justEntered: false,
            pendingAccountHash: nil,
            pendingStep: nil
        )
        defaults.set(false, forKey: Self.keyJustEntered)
        defaults.removeObject(forKey: Self.keyPendingAccount)
        defaults.removeObject(forKey: Self.keyPendingStep)
    }

    /** Clears transient sign-in/in-progress markers on sign-out while preserving per-account completion hashes. */
    func clearTransient() {
        clearPending()
    }
}
