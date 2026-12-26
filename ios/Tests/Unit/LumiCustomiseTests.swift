import SwiftUI
import UIKit
import XCTest
@testable import Dxbi

/** Ports `VeraAppIconTest.kt` and verifies `LumiCustomiseSlot` rules + visual snapshots of Customise Lumi & App Icon. */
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

    // MARK: - Visual verification sheets (Customise Lumi & App Icon)

    func testCustomiseAndAppIconVisualSheets() throws {
        try render("lumi-sheet-customise", width: 393, content: customiseSheet)
        try render("lumi-sheet-app-icons", width: 393, content: appIconsSheet)
    }

    private func render<V: View>(_ name: String, width: CGFloat, content: V) throws {
        let wrapped = content
            .frame(width: width)
            .font(VeraType.body.font)
            .foregroundStyle(Dx.text)
            .background(Dx.ground)
            .environment(\.colorScheme, .dark)
        let renderer = ImageRenderer(content: wrapped)
        renderer.scale = 2
        let png = try XCTUnwrap(renderer.uiImage?.pngData())
        XCTAssertGreaterThan(png.count, 4000, "\(name) rendered empty")
        guard let folder = ProcessInfo.processInfo.environment["VERA_SHOTS"] else { return }
        try png.write(to: URL(fileURLWithPath: folder).appendingPathComponent("\(name).png"))
    }

    private var customiseSheet: some View {
        let custom = LumiAppearance(
            bodyId: "sky", flameId: "coral", eyeId: "cozy", smileId: "cat",
            accessoryId: "beret", earsId: "airmail", eyewearId: "bookworm"
        )
        return VStack(spacing: 18) {
            CustomiseLumiContent(
                appearance: .default,
                startScreenStyle: "cinema",
                activeTab: .constant(.body),
                stillOverride: false,
                coversScreen: false,
                scrollable: false,
                onAppearanceChange: { _ in },
                onUseFlare: {}
            )

            CustomiseLumiContent(
                appearance: custom,
                startScreenStyle: "lumi_flare",
                activeTab: .constant(.headwear),
                stillOverride: true,
                coversScreen: false,
                scrollable: false,
                onAppearanceChange: { _ in },
                onUseFlare: {}
            )

            CustomiseLumiContent(
                appearance: .default,
                startScreenStyle: "cinema",
                activeTab: .constant(.body),
                stillOverride: false,
                coversScreen: false,
                scrollable: false,
                onAppearanceChange: { _ in },
                onUseFlare: {}
            )
            .environment(\.dynamicTypeSize, .accessibility5)
        }
        .padding(.vertical, 12)
    }

    private var appIconsSheet: some View {
        VStack(alignment: .leading, spacing: VeraSpace.md) {
            Text("App icon").veraFont(.header).foregroundStyle(Dx.ivory)
            Text("Change Vera's Home Screen icon on this device.")
                .veraFont(.meta)
                .foregroundStyle(Dx.muted)
            VStack(spacing: 0) {
                ForEach(Array(VeraAppIcon.options.enumerated()), id: \.element.id) { index, option in
                    AppIconOptionRow(option: option, selected: option.id == "lumi")
                        .padding(.horizontal, VeraSpace.md)
                    if index + 1 < VeraAppIcon.options.count {
                        Divider().overlay(Dx.hairline)
                    }
                }
            }
            .background(Dx.surface, in: .rect(cornerRadius: VeraRadius.sheet))
        }
        .padding(VeraSpace.gutter)
    }
}
