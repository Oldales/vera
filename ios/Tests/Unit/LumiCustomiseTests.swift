import SwiftUI
import UIKit
import XCTest
@testable import Dxbi

/** Ports `VeraAppIconTest.kt` and verifies `LumiCustomiseSlot` rules. Their screens are in ScreenTests+Lumi.swift. */
@MainActor
final class LumiCustomiseTests: XCTestCase {
    func testAppIconOptionsAreUniqueAndContainDefault() {
        let ids = VeraAppIcon.options.map(\.id)
        let altNames = VeraAppIcon.options.compactMap(\.alternateIconName)
        let previews = VeraAppIcon.options.map(\.previewAssetName)
        XCTAssertEqual(ids.count, 13)
        XCTAssertEqual(ids.count, Set(ids).count)
        XCTAssertEqual(altNames.count, 12)
        XCTAssertEqual(altNames.count, Set(altNames).count)
        XCTAssertEqual(previews.count, Set(previews).count)
        XCTAssertTrue(ids.contains(VeraAppIcon.defaultId))
        XCTAssertNil(VeraAppIcon.option(for: VeraAppIcon.defaultId).alternateIconName)
        let lumIdx = ids.firstIndex(of: "luminous_lumi") ?? 99
        let lumiIdx = ids.firstIndex(of: "lumi") ?? 0
        XCTAssertLessThan(lumIdx, lumiIdx)
    }

    func testResolveIdAndAlternateIconNameRoundTrip() {
        XCTAssertEqual(VeraAppIcon.resolveId(nil), "default")
        XCTAssertEqual(VeraAppIcon.resolveId(""), "default")
        XCTAssertEqual(VeraAppIcon.resolveId("unknown"), "default")
        XCTAssertEqual(VeraAppIcon.id(forAlternateIconName: nil), "default")
        XCTAssertEqual(VeraAppIcon.id(forAlternateIconName: "UnknownIcon"), "default")

        for opt in VeraAppIcon.options {
            XCTAssertEqual(VeraAppIcon.resolveId(opt.id), opt.id)
            XCTAssertEqual(VeraAppIcon.id(forAlternateIconName: opt.alternateIconName), opt.id)
        }
    }

    func testAppIconApplyHandlesSuccessFailureAndUnsupportedDevice() async {
        var applied: [String?] = []
        let ok = await VeraAppIcon.apply(id: "roll_red_cream", supportsAlternateIcons: true) { name in
            applied.append(name)
        }
        XCTAssertTrue(ok)
        XCTAssertEqual(applied, ["AppIconRollRedCream"])

        let defaultOk = await VeraAppIcon.apply(id: "bogus", supportsAlternateIcons: true) { name in
            applied.append(name)
        }
        XCTAssertTrue(defaultOk)
        XCTAssertEqual(applied.last ?? "non-nil", nil)

        struct SimulatedError: Error {}
        let failed = await VeraAppIcon.apply(id: "lumi", supportsAlternateIcons: true) { _ in
            throw SimulatedError()
        }
        XCTAssertFalse(failed)

        let unsupportedAlt = await VeraAppIcon.apply(id: "lumi", supportsAlternateIcons: false) { _ in
            XCTFail("must not invoke setIcon when alternate icons are unsupported")
        }
        XCTAssertFalse(unsupportedAlt)

        let unsupportedDefault = await VeraAppIcon.apply(id: "default", supportsAlternateIcons: false) { _ in
            XCTFail("must not invoke setIcon for default when unsupported")
        }
        XCTAssertTrue(unsupportedDefault)
    }

    func testAllThirteenIconPreviewAssetsLoadFromAppBundle() {
        for opt in VeraAppIcon.options {
            let image = UIImage(named: opt.previewAssetName, in: Bundle.main, compatibleWith: nil)
            XCTAssertNotNil(image, "Missing asset catalog image \(opt.previewAssetName)")
        }
    }

    func testCustomiseSlotsApplyAndReportWardrobeReplacements() {
        var look = LumiAppearance.default
        for slot in LumiCustomiseSlot.allCases {
            let samples = slot.samples(for: look)
            XCTAssertFalse(samples.isEmpty, "\(slot) has no options")
            let ids = samples.map(\.id)
            XCTAssertEqual(ids.count, Set(ids).count, "\(slot) has duplicate ids")
        }

        // Director + Airmail coexist cleanly -> no replacement caption.
        look = look.withHeadwear("beret").withEars("airmail")
        let directorSample = LumiCustomiseSlot.headwear.samples(for: look).first { $0.id == "beret" }!.appearance
        XCTAssertNil(LumiCustomiseSlot.headwear.replacedPiece(applying: directorSample, to: look))

        // Sailor conflicts with Airmail -> reports "Airmail" and clears earsId.
        let sailorSample = LumiCustomiseSlot.headwear.samples(for: look).first { $0.id == "sailor" }!.appearance
        XCTAssertEqual(LumiCustomiseSlot.headwear.replacedPiece(applying: sailorSample, to: look), "Airmail")
        let withSailor = LumiCustomiseSlot.headwear.apply(sailorSample, to: look)
        XCTAssertEqual(withSailor.accessoryId, "sailor")
        XCTAssertEqual(withSailor.earsId, "none")

        // Catnap conflicts with Director -> reports "Director" and clears accessoryId.
        let catnapSample = LumiCustomiseSlot.sides.samples(for: look).first { $0.id == "catnap" }!.appearance
        XCTAssertEqual(LumiCustomiseSlot.sides.replacedPiece(applying: catnapSample, to: look), "Director")
        let withCatnap = LumiCustomiseSlot.sides.apply(catnapSample, to: look)
        XCTAssertEqual(withCatnap.earsId, "catnap")
        XCTAssertEqual(withCatnap.accessoryId, "none")

        // Bookworm eyewear stays independent of headwear and ears.
        let specsSample = LumiCustomiseSlot.eyewear.samples(for: look).first { $0.id == "bookworm" }!.appearance
        XCTAssertNil(LumiCustomiseSlot.eyewear.replacedPiece(applying: specsSample, to: look))
        let withSpecs = LumiCustomiseSlot.eyewear.apply(specsSample, to: look)
        XCTAssertTrue(withSpecs.hasGlasses)
        XCTAssertEqual(withSpecs.accessoryId, "beret")
        XCTAssertEqual(withSpecs.earsId, "airmail")

        // Preview physics initializes settled with naps disabled across all three stage styles.
        for (setting, expected) in [("cinema", "lumi_flare"), ("lumi", "lumi"), ("lumi_flare", "lumi_flare"), ("lumi_spiral", "lumi_spiral")] {
            let resolved = CustomiseLumiContent.resolvedPreviewStyle(for: setting)
            XCTAssertEqual(resolved, expected)
            let physics = CustomiseLumiContent.makePreviewPhysics(style: resolved)
            XCTAssertTrue(physics.matchesStyle(expected))
            XCTAssertFalse(physics.naps)
            XCTAssertEqual(physics.reaction, .awe)
        }
    }

    /** Settings has a row for each, that opens its screen; a loading screen the player doesn't show has none */
    func testSettingsHasARowForEach() {
        let keys = SettingsCatalog.sections.first { $0.name == "Look & sound" }?.keys ?? []
        XCTAssertEqual(keys.filter { $0 == "go.lumiCustomise" || $0 == "look.appIcon" }, ["go.lumiCustomise", "look.appIcon"])
        XCTAssertEqual(SettingsCatalog.route(for: "go.lumiCustomise"), .customiseLumi)
        XCTAssertEqual(SettingsCatalog.route(for: "look.appIcon"), .appIcon)
        XCTAssertEqual(SettingsCatalog.sections.flatMap(\.keys).contains("look.startScreen"), VeraLumiLook.stagesInPlayer)
    }

    func testVeraLumiLookReadsLiveSystemAppIconOnInit() {
        let suite = "VeraLumiLookIconTest.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }
        defaults.set("alt1", forKey: VeraLumiLook.appIconKey)
        let look = VeraLumiLook(defaults: defaults, systemAppIcon: { "luminous_lumi" })
        XCTAssertEqual(look.appIcon, "luminous_lumi")
    }
}
