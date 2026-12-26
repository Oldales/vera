import Foundation
import UIKit

/**
 * Vera's 13 Home Screen icon options, matching Android's `VeraAppIcon.kt` in id, label, and order.
 * Uses iOS alternate app icons (`UIApplication.shared.setAlternateIconName`) backed by the
 * `.appiconset` bundles in `Assets.xcassets`.
 */
enum VeraAppIcon {
    struct Option: Identifiable, Equatable, Hashable, Sendable {
        let id: String
        let label: String
        /** Asset catalog `.appiconset` name passed to `setAlternateIconName` (`nil` for the primary `AppIcon`). */
        let alternateIconName: String?
        /** Preview `.imageset` name in `Assets.xcassets` (`192x192` @3x). */
        let previewAssetName: String
    }

    static let defaultId = "default"

    static let options: [Option] = [
        Option(id: defaultId, label: "Default (Ticket · Amber / Charcoal)", alternateIconName: nil, previewAssetName: "AppIconPreview_default"),
        Option(id: "luminous_lumi", label: "Luminous Lumi", alternateIconName: "AppIconLuminousLumi", previewAssetName: "AppIconPreview_luminous_lumi"),
        Option(id: "lumi", label: "Lumi", alternateIconName: "AppIconLumi", previewAssetName: "AppIconPreview_lumi"),
        Option(id: "alt1", label: "Ticket · Red / Charcoal", alternateIconName: "AppIconTicketRedCharcoal", previewAssetName: "AppIconPreview_alt1"),
        Option(id: "ticket_red_cream", label: "Ticket · Red / Cream", alternateIconName: "AppIconTicketRedCream", previewAssetName: "AppIconPreview_ticket_red_cream"),
        Option(id: "ticket_amber_navy", label: "Ticket · Amber / Navy", alternateIconName: "AppIconTicketAmberNavy", previewAssetName: "AppIconPreview_ticket_amber_navy"),
        Option(id: "ticket_mint_pine", label: "Ticket · Mint / Pine", alternateIconName: "AppIconTicketMintPine", previewAssetName: "AppIconPreview_ticket_mint_pine"),
        Option(id: "ticket_pink_plum", label: "Ticket · Pink / Plum", alternateIconName: "AppIconTicketPinkPlum", previewAssetName: "AppIconPreview_ticket_pink_plum"),
        Option(id: "alt2", label: "Roll · Red / Charcoal", alternateIconName: "AppIconRollRedCharcoal", previewAssetName: "AppIconPreview_alt2"),
        Option(id: "roll_red_cream", label: "Roll · Red / Cream", alternateIconName: "AppIconRollRedCream", previewAssetName: "AppIconPreview_roll_red_cream"),
        Option(id: "roll_amber_navy", label: "Roll · Amber / Navy", alternateIconName: "AppIconRollAmberNavy", previewAssetName: "AppIconPreview_roll_amber_navy"),
        Option(id: "roll_mint_pine", label: "Roll · Mint / Pine", alternateIconName: "AppIconRollMintPine", previewAssetName: "AppIconPreview_roll_mint_pine"),
        Option(id: "roll_pink_plum", label: "Roll · Pink / Plum", alternateIconName: "AppIconRollPinkPlum", previewAssetName: "AppIconPreview_roll_pink_plum"),
    ]

    /** Resolves an unknown or nil id to `defaultId`. */
    static func resolveId(_ raw: String?) -> String {
        guard let raw, let found = options.first(where: { $0.id == raw }) else { return defaultId }
        return found.id
    }

    /** Maps `UIApplication.shared.alternateIconName` back to a Vera option id. */
    static func id(forAlternateIconName name: String?) -> String {
        guard let name else { return defaultId }
        return options.first(where: { $0.alternateIconName == name })?.id ?? defaultId
    }

    static func option(for id: String?) -> Option {
        let resolved = resolveId(id)
        return options.first(where: { $0.id == resolved }) ?? options[0]
    }

    /** Pure, testable switcher plan used by `choose(_:)` and unit tests. */
    @MainActor
    static func apply(
        id: String,
        supportsAlternateIcons: Bool,
        setIcon: @MainActor (String?) async throws -> Void
    ) async -> Bool {
        let target = option(for: id)
        guard supportsAlternateIcons else { return target.id == defaultId }
        do {
            try await setIcon(target.alternateIconName)
            return true
        } catch {
            return false
        }
    }

    @MainActor
    static func currentSystemId() -> String {
        id(forAlternateIconName: UIApplication.shared.alternateIconName)
    }

    /** Switches the Home Screen icon and updates `VeraLumiLook.shared.appIcon` on success. */
    @MainActor
    @discardableResult
    static func choose(_ id: String) async -> Bool {
        let resolved = resolveId(id)
        let ok = await apply(
            id: resolved,
            supportsAlternateIcons: UIApplication.shared.supportsAlternateIcons,
            setIcon: { name in
                try await UIApplication.shared.setAlternateIconName(name)
            }
        )
        if ok {
            VeraLumiLook.shared.appIcon = resolved
        }
        return ok
    }
}
