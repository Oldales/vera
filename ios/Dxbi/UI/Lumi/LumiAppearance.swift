import Foundation

/**
 * Five original fields stay first. A look with only headwear at the default size still writes just those five.
 * Mirrors `LumiAppearance.kt` and `vera/proofs/LumiWardrobeSpec.lean`.
 */
struct LumiAppearance: Equatable, Hashable, Sendable {
    var bodyId: String = LumiCatalog.defaultBody
    var flameId: String = LumiCatalog.defaultFlame
    var eyeId: String = LumiCatalog.defaultEye
    var smileId: String = LumiCatalog.defaultSmile
    var accessoryId: String = LumiCatalog.defaultAccessory
    var sizeId: String = LumiBodySize.default.id
    var earsId: String = "none"
    var eyewearId: String = "none"

    static let `default` = LumiAppearance()

    var body: LumiBodyPreset { LumiCatalog.bodyOf(bodyId) }
    var flame: LumiFlamePreset { LumiCatalog.flameOf(flameId) }
    var eye: LumiEyePreset { LumiCatalog.eyeOf(eyeId) }
    var smile: LumiSmilePreset { LumiCatalog.smileOf(smileId) }
    var accessory: LumiAccessoryPreset { LumiCatalog.accessoryOf(accessoryId) }
    var bodySize: LumiBodySize { LumiBodySize.of(sizeId) }
    var hasGlasses: Bool { eyewearId != "none" }

    // A rising gaze otherwise pushes the rims through the band or the Sailor pin.
    var lowBrim: Bool {
        guard hasGlasses else { return false }
        switch accessoryId {
        case "beret", "nightcap", "sailor", "acorn", "matinee", "marigold": return true
        default: return false
        }
    }

    func faceOffsetY(_ dy: Float, unit: Float = 1) -> Float {
        lowBrim ? lumiClamp(5 * unit + 0.35 * dy, 3 * unit, 7 * unit) : dy
    }

    var artworkWidth: Float {
        if earsId == "airmail" || earsId == "luna" || earsId == "axolotl" { return 216 }
        if accessory.coversWick || earsId == "pip" || accessoryId == "nightcap" { return 200 }
        return 180
    }

    // The last selected piece wins. Only clear a slot if its artwork occupies the same space.
    func withHeadwear(_ id: String) -> LumiAppearance {
        var copy = self
        copy.accessoryId = id
        copy.earsId = Self.fits(head: id, sides: earsId) ? earsId : "none"
        return copy
    }

    func withEars(_ id: String) -> LumiAppearance {
        var copy = self
        copy.earsId = id
        copy.accessoryId = Self.fits(head: accessoryId, sides: id) ? accessoryId : "none"
        return copy
    }

    var isDefault: Bool { self == .default }

    func summaryLabel() -> String {
        if isDefault { return "Default" }
        var items: [String] = []
        if bodyId != LumiCatalog.defaultBody { items.append(body.label) }
        if flameId != LumiCatalog.defaultFlame { items.append(flame.label) }
        if eyeId != LumiCatalog.defaultEye { items.append(eye.label) }
        if smileId != LumiCatalog.defaultSmile { items.append(smile.label) }
        if sizeId != LumiBodySize.default.id { items.append(bodySize.label) }
        if accessoryId != "none" { items.append(accessory.label) }
        if earsId != "none" { items.append(LumiCatalog.earsOf(earsId).label) }
        if hasGlasses { items.append(LumiCatalog.eyewearOf(eyewearId).label) }
        return items.prefix(3).joined(separator: " · ")
    }

    func serialize() -> String {
        let base = "\(bodyId)|\(flameId)|\(eyeId)|\(smileId)|"
        if sizeId == LumiBodySize.default.id && earsId == "none" && !hasGlasses {
            return base + accessoryId
        }
        return "\(base)\(accessoryId)|\(sizeId)|\(earsId)|\(eyewearId)"
    }

    // Connection failures use a muted dome and dim glint, even on a saved look.
    // Elsewhere, a chosen star replaces the app accent until the Error mood takes over.
    func markBody(tint: LumiARGB, ink: LumiARGB) -> LumiBodyPreset {
        if tint != LumiARGB.ivory {
            var base = LumiCatalog.bodies[0]
            base.swatch = tint
            base.eyeInk = ink
            return base
        }
        if ink != LumiARGB.eye {
            var base = body
            base.eyeInk = ink
            return base
        }
        return body
    }

    func markGlint(mood: LumiMood, tint: LumiARGB, glint: LumiARGB) -> LumiARGB? {
        if tint != LumiARGB.ivory || mood == .error || flameId == LumiCatalog.defaultFlame {
            return glint
        }
        return nil
    }

    // See LumiWardrobeSpec. The high ear and horn silhouettes need a free crown.
    static func fits(head: String, sides: String) -> Bool {
        switch head {
        case "none": return true
        case "seedling", "beret": return sides == "none" || sides == "airmail" || sides == "axolotl"
        case "matinee", "marigold": return sides == "none" || sides == "airmail"
        default: return sides == "none"
        }
    }

    static func parse(_ raw: String?) -> LumiAppearance {
        guard let raw, !raw.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return .default }
        let parts = raw.split(separator: "|", omittingEmptySubsequences: false).map { LumiCatalog.currentId(String($0)) }
        func part(_ i: Int) -> String? { i < parts.count ? parts[i] : nil }
        let old = part(4)
        let hat = LumiCatalog.accessoryOf(old).id
        let sides = LumiCatalog.earsOf(part(6) ?? old).id
        return LumiAppearance(
            bodyId: LumiCatalog.bodyOf(part(0)).id,
            flameId: LumiCatalog.flameOf(part(1)).id,
            eyeId: LumiCatalog.eyeOf(part(2)).id,
            smileId: LumiCatalog.smileOf(part(3)).id,
            accessoryId: hat,
            sizeId: LumiBodySize.of(part(5)).id,
            earsId: fits(head: hat, sides: sides) ? sides : "none",
            eyewearId: LumiCatalog.eyewearOf(part(7) ?? old).id
        )
    }
}

struct LumiBodyPreset: Equatable, Hashable, Sendable {
    var id: String
    var label: String
    var swatch: LumiARGB
    var shadow: LumiARGB
    var eyeInk: LumiARGB = LumiARGB.eye
    /** A thin edge that keeps a dark body readable on the dark app. */
    var rim: LumiARGB? = nil
    var glasses: LumiARGB = LumiARGB(0xFF52_3F36)
}

/** The star is always the flat `swatch`. The other tones light the stage around it. */
struct LumiFlamePreset: Equatable, Hashable, Sendable {
    var id: String
    var label: String
    var outer: LumiARGB
    var inner: LumiARGB
    var core: LumiARGB
    var rim: LumiARGB
    var pale: LumiARGB
    var soft: LumiARGB
    var deepGlow: LumiARGB
    var peachWash: LumiARGB
    var swatch: LumiARGB

    init(
        id: String, label: String,
        outer: LumiARGB, inner: LumiARGB, core: LumiARGB, rim: LumiARGB,
        pale: LumiARGB, soft: LumiARGB, deepGlow: LumiARGB, peachWash: LumiARGB, swatch: LumiARGB
    ) {
        self.id = id
        self.label = label
        self.outer = outer
        self.inner = inner
        self.core = core
        self.rim = rim
        self.pale = pale
        self.soft = soft
        self.deepGlow = deepGlow
        self.peachWash = peachWash
        self.swatch = swatch
    }

    /** A star from the character guide. Its stage light comes from the one colour. */
    init(id: String, label: String, star: LumiARGB) {
        self.id = id
        self.label = label
        self.outer = star
        self.inner = LumiARGB.lerp(star, .pureWhite, 0.4)
        self.core = LumiARGB.lerp(star, .pureWhite, 0.7)
        self.rim = star
        self.pale = LumiARGB.lerp(star, .pureWhite, 0.55)
        self.soft = LumiARGB.lerp(star, .pureWhite, 0.2)
        self.deepGlow = LumiARGB.lerp(star, .pureBlack, 0.6)
        self.peachWash = LumiARGB.lerp(star, .pureWhite, 0.5)
        self.swatch = star
    }
}

struct LumiEyePreset: Equatable, Hashable, Sendable {
    var id: String
    var label: String
}

struct LumiSmilePreset: Equatable, Hashable, Sendable {
    var id: String
    var label: String
}

struct LumiAccessoryPreset: Equatable, Hashable, Sendable {
    var id: String
    var label: String
    /** Sheet 10. A fitted crown covers the wick and raises the star by this many artwork units. */
    var fittedCrownLift: Float = 0
    var crownStiffness: Float = 0
    var crownPivot: Float = 0
    var crownHeight: Float = 0

    var coversWick: Bool { fittedCrownLift > 0 }
    var wickInFront: Bool { id == "beret" || id == "nightcap" }

    // Sheet 10 keeps the band on the head while the crown resists compression.
    func counterScale(_ scale: Float) -> Float {
        powf(scale, -crownStiffness)
    }

    func liftAt(_ sy: Float) -> Float {
        coversWick ? fittedCrownLift + crownHeight * (counterScale(sy) - 1) : 0
    }
}

enum LumiCatalog {
    static let defaultBody = "porcelain"
    static let defaultFlame = "amber"
    static let defaultEye = "dots"
    static let defaultSmile = "simple"
    static let defaultAccessory = "none"

    static let bodies: [LumiBodyPreset] = [
        LumiBodyPreset(id: defaultBody, label: "Porcelain", swatch: .ivory, shadow: LumiARGB(0xFF7B_654F)),
        LumiBodyPreset(id: "pink", label: "Pink", swatch: LumiARGB(0xFFF8_CDD0), shadow: LumiARGB(0xFFB4_5065)),
        LumiBodyPreset(id: "peach", label: "Peach", swatch: LumiARGB(0xFFF6_D6C5), shadow: LumiARGB(0xFF98_5139)),
        LumiBodyPreset(id: "honey", label: "Honey", swatch: LumiARGB(0xFFF5_D7AE), shadow: LumiARGB(0xFF83_5031)),
        LumiBodyPreset(id: "sage", label: "Sage", swatch: LumiARGB(0xFFD4_E3C6), shadow: LumiARGB(0xFF52_6840)),
        LumiBodyPreset(id: "mint", label: "Mint", swatch: LumiARGB(0xFFBC_E0CE), shadow: LumiARGB(0xFF4D_927C)),
        LumiBodyPreset(id: "sky", label: "Sky", swatch: LumiARGB(0xFFC4_E0EE), shadow: LumiARGB(0xFF43_7698)),
        LumiBodyPreset(id: "periwinkle", label: "Periwinkle", swatch: LumiARGB(0xFFD3_DBF1), shadow: LumiARGB(0xFF51_6283)),
        // Vera's own dark body, not in the guide.
        LumiBodyPreset(
            id: "charcoal", label: "Charcoal", swatch: LumiARGB(0xFF44_4258), shadow: LumiARGB(0xFF10_0E23),
            eyeInk: LumiARGB(0xFFF5_F1E8), rim: LumiARGB(0xD88E_8EA4), glasses: LumiARGB(0xFFFF_CF73)
        ),
    ]

    static let flames: [LumiFlamePreset] = [
        LumiFlamePreset(
            id: defaultFlame,
            label: "Tungsten",
            outer: LumiARGB(0xFFF5_911E),
            inner: LumiARGB(0xFFFF_D63B),
            core: LumiARGB(0xFFFF_E958),
            rim: LumiARGB(0xFFFF_CB24),
            pale: LumiARGB(0xFFFF_DF8A),
            soft: LumiARGB(0xFFE5_B567),
            deepGlow: LumiARGB(0xFF8A_3D1F),
            peachWash: LumiARGB(0xFFFE_C486),
            swatch: .amber
        ),
        LumiFlamePreset(id: "coral", label: "Coral", star: LumiARGB(0xFFE9_9476)),
        LumiFlamePreset(id: "rose", label: "Rose", star: LumiARGB(0xFFEB_8786)),
        LumiFlamePreset(id: "tangerine", label: "Tangerine", star: LumiARGB(0xFFE9_9B53)),
        LumiFlamePreset(id: "lemon", label: "Lemon", star: LumiARGB(0xFFEC_C867)),
        LumiFlamePreset(id: "blue", label: "Blue", star: LumiARGB(0xFF83_C3DC)),
    ]

    static let eyes: [LumiEyePreset] = [
        LumiEyePreset(id: defaultEye, label: "Dots"),
        LumiEyePreset(id: "cozy", label: "Cozy"),
        LumiEyePreset(id: "smug", label: "Smug"),
    ]

    static let smiles: [LumiSmilePreset] = [
        LumiSmilePreset(id: defaultSmile, label: "Simple"),
        LumiSmilePreset(id: "cat", label: "Cat :3"),
        LumiSmilePreset(id: "bean", label: "Soft bean"),
        LumiSmilePreset(id: "tiny", label: "Tiny"),
    ]

    static let accessories: [LumiAccessoryPreset] = [
        LumiAccessoryPreset(id: "none", label: "None"),
        LumiAccessoryPreset(id: "beret", label: "Director"), // Preserve the original saved beret ID.
        LumiAccessoryPreset(id: "nightcap", label: "Nightcap"),
        LumiAccessoryPreset(
            id: "sailor", label: "Sailor", fittedCrownLift: 4,
            crownStiffness: 0.6, crownPivot: -58, crownHeight: 18
        ),
        LumiAccessoryPreset(
            id: "acorn", label: "Acorn", fittedCrownLift: 9,
            crownStiffness: 0.81, crownPivot: -62, crownHeight: 22
        ),
        LumiAccessoryPreset(id: "seedling", label: "Seedling"),
        LumiAccessoryPreset(id: "matinee", label: "Matinée"),
        LumiAccessoryPreset(id: "marigold", label: "Marigold"),
    ]

    static let ears: [LumiAccessoryPreset] = [
        LumiAccessoryPreset(id: "none", label: "None"),
        LumiAccessoryPreset(id: "catnap", label: "Catnap"),
        LumiAccessoryPreset(id: "lop", label: "Lop"),
        LumiAccessoryPreset(id: "biscuit", label: "Biscuit"),
        LumiAccessoryPreset(id: "pip", label: "Pip"),
        LumiAccessoryPreset(id: "hifi", label: "Hi-fi"),
        LumiAccessoryPreset(id: "axolotl", label: "Axolotl"),
        LumiAccessoryPreset(id: "airmail", label: "Airmail"),
        LumiAccessoryPreset(id: "luna", label: "Luna"),
    ]

    static let eyewear: [LumiAccessoryPreset] = [
        LumiAccessoryPreset(id: "none", label: "None"),
        LumiAccessoryPreset(id: "bookworm", label: "Bookworm"),
    ]

    /**
     * Saved looks may still name an option that has been retired. Each opens as the nearest one in the same slot
     * (`LumiWardrobeSpec.lean`). Halo has no successor and falls back to none.
     */
    static func currentId(_ id: String) -> String {
        switch id {
        case "sprout": return "seedling"
        case "bow": return "matinee"
        case "cat_ears": return "catnap"
        case "glasses": return "bookworm"
        case "blossom": return "pink"
        case "matcha": return "sage"
        case "cloud": return "sky"
        case "taro": return "periwinkle"
        case "sakura": return "rose"
        case "glacier": return "blue"
        case "aurora", "amethyst": return defaultFlame
        case "starry", "button", "sparkle": return defaultEye
        case "adventure": return defaultSmile
        default: return id
        }
    }

    static func bodyOf(_ id: String?) -> LumiBodyPreset { bodies.first { $0.id == id } ?? bodies[0] }
    static func flameOf(_ id: String?) -> LumiFlamePreset { flames.first { $0.id == id } ?? flames[0] }
    static func eyeOf(_ id: String?) -> LumiEyePreset { eyes.first { $0.id == id } ?? eyes[0] }
    static func smileOf(_ id: String?) -> LumiSmilePreset { smiles.first { $0.id == id } ?? smiles[0] }
    static func earsOf(_ id: String?) -> LumiAccessoryPreset { ears.first { $0.id == id } ?? ears[0] }
    static func eyewearOf(_ id: String?) -> LumiAccessoryPreset { eyewear.first { $0.id == id } ?? eyewear[0] }
    static func accessoryOf(_ id: String?) -> LumiAccessoryPreset { accessories.first { $0.id == id } ?? accessories[0] }
}
