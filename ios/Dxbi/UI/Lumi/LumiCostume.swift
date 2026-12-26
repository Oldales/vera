import CoreGraphics
import Foundation

/**
 * Cut-paper shapes in the same 136-unit frame as `LumiArtwork`. Compiles only the selected costume.
 * The body owns the ears and crown, the moving face owns the specs. Mirrors `LumiCostume.kt`.
 */
final class LumiCostume {
    private static let starData = LumiArtwork.starPathData

    private struct Shape {
        var path: CGPath
        var fill: CGColor?
        var edge: CGColor?
        var weight: CGFloat
        var skin: Bool = false

        init(path: CGPath, fill: LumiARGB?, edge: LumiARGB?, weight: Float, skin: Bool = false) {
            self.path = path
            self.fill = fill?.cgColor
            self.edge = edge?.cgColor
            self.weight = CGFloat(weight)
            self.skin = skin
        }

        init(_ data: String, fill: LumiARGB?, edge: LumiARGB?, weight: Float, skin: Bool = false) {
            self.init(path: LumiSVGPath.parse(data), fill: fill, edge: edge, weight: weight, skin: skin)
        }
    }

    private struct Hat {
        let band: [Shape]
        let loose: [Shape]
        let detail: [Shape]

        init(band: [Shape], loose: [Shape], detail: [Shape] = []) {
            self.band = band
            self.loose = loose
            self.detail = detail
        }
    }

    private let accessory: String
    private let headwear: LumiAccessoryPreset
    private let sides: String
    private let hasGlasses: Bool
    private let lowBrim: Bool
    private let bookworm: Bool
    private let bodySize: LumiBodySize
    private let body: LumiBodyPreset

    /** The scene's light, on the ears as on the body they belong to. */
    var scene: LumiBodyLight?

    private let hat: Hat?
    private let ribbon: [Shape]
    private let specs: [Shape]
    private let bridge: [Shape]
    private let arms: [Shape]
    private let marks: [Shape]
    private var backAction: ((LumiCostume, CGContext, Float, LumiSpiralChoreo.Pose?) -> Void)?
    private var outerAction: ((LumiCostume, CGContext, Float, LumiSpiralChoreo.Pose?) -> Void)?
    private var decorationAction: ((LumiCostume, CGContext, Float, LumiSpiralChoreo.Pose?) -> Void)?

    // State for Lop's dynamic folded ear & Luna's delayed lower wing
    private let delayedPose = LumiSpiralChoreo.Pose()

    init(look: LumiAppearance, body: LumiBodyPreset? = nil) {
        let resolvedBody = body ?? look.body
        self.body = resolvedBody
        self.accessory = look.accessoryId
        self.headwear = look.accessory
        self.sides = look.earsId
        self.hasGlasses = look.hasGlasses
        self.lowBrim = look.lowBrim
        self.bookworm = look.eyewearId == "bookworm"
        self.bodySize = look.bodySize

        func piece(_ data: String, _ fill: UInt32, _ edge: LumiARGB? = nil, _ width: Float = 0) -> Shape {
            Shape(data, fill: LumiARGB(fill), edge: edge, weight: width)
        }
        func paper(_ data: String, _ fill: UInt32) -> Shape {
            Shape(data, fill: LumiARGB(fill), edge: nil, weight: 0)
        }
        func skinPath(_ path: CGPath) -> Shape {
            Shape(path: path, fill: resolvedBody.swatch, edge: resolvedBody.rim, weight: lumiRimWidth, skin: true)
        }
        func skin(_ data: String) -> Shape {
            Shape(data, fill: resolvedBody.swatch, edge: resolvedBody.rim, weight: lumiRimWidth, skin: true)
        }
        func line(_ data: String, _ color: LumiARGB, _ width: Float) -> Shape {
            Shape(data, fill: nil, edge: color, weight: width)
        }
        func lineHex(_ data: String, _ color: UInt32, _ width: Float) -> Shape {
            Shape(data, fill: nil, edge: LumiARGB(color), weight: width)
        }
        func dot(_ x: CGFloat, _ y: CGFloat, _ r: CGFloat, _ color: UInt32) -> Shape {
            let p = CGPath(ellipseIn: CGRect(x: x - r, y: y - r, width: 2 * r, height: 2 * r), transform: nil)
            return Shape(path: p, fill: LumiARGB(color), edge: nil, weight: 0)
        }
        func transformed(_ data: String, _ fill: UInt32, _ transform: CGAffineTransform) -> Shape {
            var t = transform
            let raw = LumiSVGPath.parse(data)
            let p = raw.copy(using: &t) ?? raw
            return Shape(path: p, fill: LumiARGB(fill), edge: nil, weight: 0)
        }

        // Hats (Sheet 10)
        switch look.accessoryId {
        case "beret":
            self.hat = Hat(
                band: [
                    piece("M-55 -38 C-44 -49 -23 -59 -5 -60 C-23 -57 -41 -48 -55 -36Z", 0x2077_3922),
                    piece("M-59 -47 C-48 -61 -23 -69 -7 -67 Q-3 -60 -7 -60 C-23 -59 -44 -49 -54 -39 Q-59 -36 -59 -47Z", 0xFFA4_3C2E),
                ],
                loose: [
                    piece("M-57 -44 C-67 -38 -76 -45 -71 -57 C-64 -73 -44 -84 -28 -83 C-15 -83 -6 -77 -4 -70 Q-3 -66 -8 -65 C-29 -64 -43 -55 -57 -44Z", 0xFFE4_634C),
                    piece("M-71 -56 C-71 -46 -64 -45 -55 -50 Q-49 -53 -42 -55 Q-51 -48 -58 -43.5 C-68 -39 -74 -46 -71 -56Z", 0xFFC8_4B39),
                    lineHex("M-41 -81 Q-50 -73 -49 -64", 0xFFC4_4836, 1.65),
                    lineHex("M-41 -81 Q-45 -85 -44 -89", 0xFFB2_4634, 4.3),
                ],
                detail: [paper(Self.starData, 0xFFFF_D884)]
            )
        case "nightcap":
            self.hat = Hat(
                band: [
                    piece("M-64 -50 C-51 -65 -28 -74 -10 -73 C-3 -73 -2 -63 -9 -62 C-28 -60 -44 -53 -56 -41 C-62 -36 -69 -43 -64 -50Z", 0xFFAA_C8E5),
                    piece("M-61 -40 C-48 -52 -29 -60 -9 -62 C-28 -59 -44 -52 -55 -40 Q-58 -38 -61 -40Z", 0xFF86_A9CC),
                    lineHex("M-59 -49 l2.6 3 M-53 -54.6 l2.4 3.1 M-46 -59 l2 3.4 M-38 -63 l1.5 3.5 M-29 -66 l1 3.6 M-20 -67.5 l.6 3.6 M-12 -68 l.2 3.5", 0xFF73_94B5, 1.5),
                ],
                loose: [
                    piece("M-9 -64 C-19 -85 -42 -96 -60 -86 C-76 -78 -80 -60 -77 -44 Q-76 -41 -73 -44 Q-69 -61 -55 -58 L-48 -53 Q-27 -65 -9 -64Z", 0xFF50_5F8E),
                    piece("M-76 -44 C-75 -62 -63 -73 -45 -74 Q-52 -69 -50 -60 Q-68 -64 -73 -44Z", 0xFF36_4671),
                    piece("M-41 -85 A6.6 6.6 0 1 0 -31 -78 Q-41 -77 -41 -85Z", 0xFFFF_E4A2),
                ],
                detail: [
                    lineHex("M-75 -47 L-74 -39", 0xFF35_446C, 4),
                    dot(-74, -37, 9, 0xFFF1_B960),
                    piece("M-82.6 -35 Q-75 -30 -65 -38 Q-65 -30 -73 -28 Q-81 -28 -82.6 -35Z", 0xFFD6_9946),
                ]
            )
        case "sailor":
            self.hat = Hat(
                band: [
                    piece("M-59 -51 C-37 -67 15 -70 51 -58 Q53 -53 51 -45 C15 -57 -29 -57 -56 -38 Q-59 -43 -59 -51Z", 0xFF33_4B70),
                    lineHex("M-55 -49 C-31 -63 14 -66 47 -55", 0xFFAC_C7D8, 1.45),
                ],
                loose: [
                    piece("M-53 -46 C-72 -49 -73 -66 -56 -76 C-38 -86 -24 -82 -9 -79 C10 -74 30 -79 47 -68 C58 -61 55 -55 47 -50 Q9 -69 -53 -46Z", 0xFFFB_F2D9),
                    lineHex("M-36 -81 Q-46 -73 -44 -58 M28 -74 Q39 -69 38 -57", 0xFFD7_CBAE, 1.7),
                ],
                detail: [
                    dot(0, 0, 7.8, 0xFF33_4B70),
                    lineHex("M0 -3 V5 M-4 1 Q0 8 4 1 M-2.5 -1 H2.5", 0xFFF9_CC75, 1.8),
                    dot(0, -4.4, 1.7, 0xFFF9_CC75),
                ]
            )
        case "acorn":
            self.hat = Hat(
                band: [
                    lineHex("M-21 -79 Q-28 -86 -25 -92", 0xFF80_523A, 5),
                    piece("M-53 -46 C-54 -85 -7 -101 32 -73 Q42 -64 45 -52 Q1 -65 -53 -46Z", 0xFFAB_6942),
                    piece("M-46 -62 Q-38 -59 -35 -69 Q-28 -65 -23 -75 Q-18 -71 -13 -78 Q-14 -68 -22 -70 Q-29 -61 -34 -64 Q-41 -54 -46 -62Z", 0xFFD1_935C),
                    piece("M-58 -48 C-37 -66 9 -71 43 -59 Q51 -57 48 -47 C18 -59 -30 -57 -54 -39 Q-61 -37 -58 -48Z", 0xFF81_4C35),
                ],
                loose: [
                    piece("M-24 -81 C-32 -75 -41 -75 -43 -82 Q-54 -79 -58 -87 Q-69 -87 -72 -99 Q-61 -103 -53 -99 Q-49 -106 -42 -96 Q-33 -99 -24 -81Z", 0xFF93_B164),
                    lineHex("M-25 -81 Q-47 -88 -60 -96", 0xFF64_7F48, 1.9),
                ]
            )
        default:
            self.hat = nil
        }

        self.ribbon = look.accessoryId == "sailor" ? [
            piece("M-49 -51 Q-67 -27 -81 -25 L-74 -21 L-75 -15 Q-56 -20 -44 -43Z", 0xFFA3_3432),
            piece("M-48 -54 Q-69 -36 -87 -37 L-80 -31 L-83 -25 Q-62 -25 -48 -42Z", 0xFFD2_5141),
        ] : []

        self.specs = self.bookworm ? [
            line("M-41 -35 C-41 -44 -36 -49 -26.5 -49 C-17 -49 -12 -44.5 -12 -35 C-12 -25 -18 -19 -26.5 -19 C-35 -19 -41 -25 -41 -35Z", resolvedBody.glasses, 2.8),
            lineHex("M-40.7 -36.8 l-2.5 .1", 0xFFAD_713B, 4.2),
            lineHex("M-35 -46.8 Q-32 -48.5 -28.6 -48.8", 0xFFD0_9351, 1.5),
        ] : []

        self.bridge = self.bookworm ? [
            lineHex("M-12 -35 Q0 -42 12 -35", 0xFFAD_713B, 2.65),
        ] : []

        self.arms = self.bookworm ? [
            line("M-51 -36 Q-47 -37 -41 -36", resolvedBody.glasses, 2.3),
        ] : []

        // Cheek motifs (crown takes precedence over ears)
        let motif: String
        switch look.accessoryId {
        case "acorn", "seedling", "marigold": motif = look.accessoryId
        default: motif = look.earsId
        }
        switch motif {
        case "acorn":
            self.marks = [dot(37, -17, 1.6, 0xFFBC_8052), dot(43, -20, 1.45, 0xFFBC_8052)]
        case "seedling":
            self.marks = [
                dot(37, -20, 1.95, 0xFFB4_7E59),
                dot(44, -23, 1.7, 0xFFB4_7E59),
                dot(43, -16, 1.45, 0xFFB4_7E59),
            ]
        case "marigold":
            self.marks = [dot(38, -18, 1.7, 0xFFB6_9060), dot(44, -21, 1.3, 0xFFB6_9060)]
        case "catnap":
            self.marks = [lineHex("M37 -21 l5 -2 M40 -16 l5 -1.5", 0xFFCF_8673, 1.7)]
        case "lop":
            self.marks = [lineHex("M37 -19 l4 -1 M43 -18 l2 -.4", 0xFFD9_9785, 1.7)]
        case "axolotl":
            self.marks = [
                dot(39, -21, 1.8, 0xFFD8_8080),
                dot(45, -18, 1.25, 0xFFD8_8080),
                dot(39, -15, 1.2, 0xFFD8_8080),
            ]
        case "pip":
            self.marks = [paper("M36 -21 q4 4 8 0 q-4 8 -8 0M42 -25 q3 3 6 0 q-3 7 -6 0", 0xFF68_AD99)]
        case "biscuit":
            self.marks = [paper("M36 -20 Q42 -24 47 -20 Q43 -16 36 -20Z", 0xFFDE_9D70)]
        default:
            self.marks = []
        }

        // Pre-build closures using captured local references (avoid capturing self before init ends)
        var backBuilder: ((LumiCostume, CGContext, Float, LumiSpiralChoreo.Pose?) -> Void)?
        switch look.earsId {
        case "catnap":
            let ear = [
                skin("M-48 -10 C-62 -17 -63 -58 -57 -74 Q-51 -81 -30 -61 L-14 -53Z"),
                paper("M-57 -43 Q-58 -62 -53 -68 Q-51 -71 -36 -57 L-35 -47Z", 0xFFE9_A18A),
                paper("M-53 -65 Q-47 -60 -46 -54 L-54 -49Z", 0xFFDF_917C),
            ]
            backBuilder = { me, cg, motion, _ in
                me.mirrored(cg) { c, right in
                    me.drawRotated(c, ear, angle: motion * (right ? 6.5 : 5), px: -46, py: -45)
                }
            }
        case "hifi":
            let band = [
                lineHex("M-67 -27 C-66 -58 -36 -69 0 -68", 0xFF47_5467, 7),
                lineHex("M-63 -46 Q-55 -60 -40 -63", 0xFF92_A4B1, 2.1),
            ]
            backBuilder = { me, cg, _, _ in
                me.mirrored(cg) { c, _ in me.drawShapes(c, band) }
            }
        case "lop":
            let tall = [
                skin("M24 -48 C26 -71 28 -102 40 -106 C56 -111 57 -76 47 -43Z"),
                paper("M32 -61 C34 -74 34 -96 42 -97 C49 -97 48 -76 42 -55Z", 0xFFE9_AF9C),
            ]
            let earBase = [
                skin("M-55 -34 C-51 -49 -62 -69 -54 -76 C-46 -85 -33 -73 -24 -49Z"),
                paper("M-51 -45 C-52 -55 -49 -66 -44 -67 Q-39 -66 -36 -55 L-38 -48Z", 0xFFE9_AF9C),
            ]
            let contactColor = LumiARGB(0x4DAC_6A48)
            backBuilder = { me, cg, motion, _ in
                me.drawRotated(cg, tall, angle: -motion * 5, px: 35, py: -51)
                me.drawShapes(cg, earBase)
                let angle = motion * 5.1 * (Float.pi / 180)
                func pt(_ x: Float, _ y: Float, _ k: Float = 1) -> CGPoint {
                    let a = k * angle
                    let dx = x + 47
                    let dy = y + 69
                    return CGPoint(
                        x: CGFloat(-47 + min(0, motion) * 1.38 * k + dx * cosf(a) - dy * sinf(a)),
                        y: CGFloat(-69 + dx * sinf(a) + dy * cosf(a))
                    )
                }
                let p0 = pt(-65, -75, 0.4), p1 = pt(-75, -61, 0.88), p2 = pt(-76, -52)
                let p3 = pt(-78, -38), p4 = pt(-63, -39), p5 = pt(-58, -51, 0.72)
                let p6 = pt(-54, -59, 0.5), p7 = pt(-49, -64, 0.24)
                let fold = CGMutablePath()
                fold.move(to: CGPoint(x: -55, y: -79))
                fold.addCurve(to: p2, control1: p0, control2: p1)
                fold.addCurve(to: p5, control1: p3, control2: p4)
                fold.addCurve(to: CGPoint(x: -43, y: -63), control1: p6, control2: p7)
                fold.addQuadCurve(to: CGPoint(x: -35, y: -57), control: CGPoint(x: -38, y: -62))
                let contact = fold.mutableCopy() ?? CGMutablePath()
                contact.addCurve(to: CGPoint(x: -57, y: -47), control1: CGPoint(x: -45, y: -64), control2: CGPoint(x: -49, y: -54))
                contact.addLine(to: CGPoint(x: -66, y: -46))
                contact.closeSubpath()
                fold.addQuadCurve(to: CGPoint(x: -31, y: -55), control: CGPoint(x: -32, y: -53))
                fold.addCurve(to: CGPoint(x: -55, y: -79), control1: CGPoint(x: -36, y: -74), control2: CGPoint(x: -46, y: -82))
                fold.closeSubpath()

                cg.saveGState()
                cg.addPath(earBase[0].path)
                cg.clip()
                me.drawShapes(cg, [Shape(path: contact, fill: contactColor, edge: nil, weight: 0)])
                cg.restoreGState()
                me.drawShapes(cg, [skinPath(fold)])
            }
        case "axolotl":
            let innerGill: UInt32 = resolvedBody.swatch == .ivory ? 0xFFF8_C4B6 : 0xFFF6_B4B8
            let gill = [
                paper("M-50 -39 C-59 -41 -60 -53 -63 -61 C-64 -65 -69 -65 -70 -60 Q-73 -51 -67 -43 Q-78 -45 -83 -51 C-88 -55 -91 -50 -88 -44 Q-84 -35 -72 -33 Q-78 -28 -84 -28 C-90 -28 -89 -22 -82 -20 Q-71 -16 -53 -25Z", 0xFFED_9194),
                paper("M-53 -41 Q-63 -41 -67 -54 Q-68 -44 -62 -38 Q-77 -42 -81 -45 Q-78 -38 -66 -34 Q-71 -26 -79 -24 Q-70 -22 -58 -28Z", innerGill),
            ]
            backBuilder = { me, cg, motion, _ in
                me.mirrored(cg) { c, _ in me.drawRotated(c, gill, angle: motion * 4.6, px: -55, py: -33) }
            }
        case "pip":
            let horn = [
                paper("M-20 -48 C-40 -48 -51 -67 -47 -82 Q-46 -87 -43 -82 C-37 -70 -25 -66 -20 -61 Q-16 -56 -20 -48Z", 0xFFE9_B869),
                paper("M-45 -68 Q-42 -73 -36 -73 L-33 -70 Q-40 -71 -44 -65Z", 0xFFCE_934E),
            ]
            let fin = [
                paper("M-52 -39 Q-68 -52 -81 -51 Q-85 -51 -83 -47 Q-78 -43 -77 -35 Q-78 -32 -80 -29 Q-80 -25 -76 -25 Q-70 -25 -69 -17 Q-61 -17 -51 -27Z", 0xFF54_9888),
                paper("M-58 -34 L-76 -45 Q-72 -36 -73 -31 L-61 -26Z", 0xFF84_C7AA),
                lineHex("M-74 -32 L-62 -31", 0xFF54_9888, 1.75),
            ]
            backBuilder = { me, cg, motion, _ in
                me.mirrored(cg) { c, _ in
                    me.drawRotated(c, horn, angle: motion * 1.3, px: -34, py: -54)
                    me.drawRotated(c, fin, angle: motion * 5, px: -58, py: -33)
                }
            }
        case "airmail":
            let feathers = [
                paper("M-2 4 C-14 8 -27 4 -23 -3 C-32 -4 -36 -11 -31 -15 C-39 -20 -41 -33 -35 -31 C-24 -24 -5 -30 2 -11Z", 0xFFFA_F0D9),
                paper("M-31 -15 Q-27 -12 -13 -11 Q-23 -8 -31 -15 M-23 -3 Q-16 -3 -10 -5 Q-16 0 -23 -3Z", 0xFFC6_B08D),
                paper("M-1 -14 Q-9 -19 -20 -18 Q-18 -13 -14 -12 Q-18 -10 -13 -8 L-4 -5Z", 0xFFEC_D5AF),
            ]
            backBuilder = { me, cg, motion, _ in
                me.mirrored(cg) { c, _ in
                    c.saveGState()
                    c.translateBy(x: -57, y: -26)
                    c.rotate(by: CGFloat(motion * 7) * .pi / 180)
                    me.drawShapes(c, feathers)
                    c.restoreGState()
                }
            }
        case "biscuit":
            let ear = [
                skinPath(CGPath(ellipseIn: CGRect(x: -45 - 18.7, y: -57 - 18.7, width: 37.4, height: 37.4), transform: nil)),
                dot(-45, -57, 11.8, 0xFFCA_8B5A),
                paper("M-55 -58 Q-49 -68 -39 -63 Q-47 -71 -54 -63Z", 0xFFAC_6D48),
            ]
            backBuilder = { me, cg, motion, _ in
                me.mirrored(cg) { c, right in
                    me.drawRotated(c, ear, angle: motion * (right ? 4.6 : 4), px: -38, py: -45)
                }
            }
        case "luna":
            let starT = CGAffineTransform(scaleX: 0.18, y: 0.18)
                .concatenating(CGAffineTransform(rotationAngle: -7 * .pi / 180))
                .concatenating(CGAffineTransform(translationX: -79, y: -48))
            let upper = [
                paper("M-53 -23 Q-97 -29 -95 -65 C-95 -79 -69 -62 -57 -48 Q-49 -39 -53 -23Z", 0xFF4E_9589),
                paper("M-57 -30 Q-84 -31 -91 -58 Q-94 -69 -77 -58 Q-62 -49 -57 -30Z", 0xFF94_C8A9),
                transformed(Self.starData, 0xFFFF_EDAE, starT),
            ]
            let lower = [
                paper("M-56 -30 C-78 -43 -91 -33 -82 -19 Q-78 -14 -80 -9 Q-62 -8 -56 -30Z", 0xFF65_A99C),
                paper("M-61 -29 Q-78 -30 -77 -17 Q-69 -14 -61 -29Z", 0xFFB7_D3A0),
            ]
            let feeler = [
                lineHex("M-20 -57 Q-23 -77 -36 -82", 0xFF74_9E85, 3.2),
                dot(-36, -82, 3.2, 0xFFEC_C768),
            ]
            backBuilder = { me, cg, motion, hop in
                let hopMs = hop?.hopMs ?? -1
                let trailing: Float
                if let hop, hopMs >= 0 && hopMs < 1250 {
                    sampleSpiralHop(hopMs - 30, out: me.delayedPose, bodySize: me.bodySize)
                    trailing = me.delayedPose.hatMotion * hop.hopStrength * (1 - smoothstep((hopMs - 1090) / 160))
                } else {
                    trailing = motion * 0.7
                }
                me.mirrored(cg) { c, _ in
                    me.drawRotated(c, lower, angle: trailing * 7, px: -58, py: -28)
                    me.drawRotated(c, upper, angle: motion * 4, px: -58, py: -32)
                    me.drawRotated(c, feeler, angle: motion * 6, px: -21, py: -58)
                }
            }
        default:
            backBuilder = nil
        }

        var outerBuilder: ((LumiCostume, CGContext, Float, LumiSpiralChoreo.Pose?) -> Void)?
        switch look.earsId {
        case "hifi":
            let pad = [
                paper("M-57 -45 C-63 -48 -69 -44 -72 -34 L-73 -14 Q-71 -5 -58 -6 C-51 -6 -52 -43 -57 -45Z", 0xFF36_4253),
                paper("M-64 -42 Q-76 -43 -78 -29 L-78 -21 Q-77 -10 -68 -10 L-62 -10 Q-65 -25 -60 -40Z", 0xFF63_778C),
                lineHex("M-63 -41 Q-68 -26 -65 -10", 0xFFE9_AF55, 2.4),
                lineHex("M-72 -30 L-72 -22 M-69 -33 L-69 -20", 0xFFA8_BECD, 1.45),
            ]
            outerBuilder = { me, cg, motion, _ in
                me.mirrored(cg) { c, _ in me.drawRotated(c, pad, angle: motion * 2.2, px: -62, py: -34) }
            }
        case "airmail":
            let starT = CGAffineTransform(scaleX: 0.096, y: 0.096)
                .concatenating(CGAffineTransform(translationX: -61, y: -27))
            let clasp = [
                paper("M-65 -33 Q-55 -35 -55 -27 Q-56 -19 -67 -21 Q-67 -27 -65 -33Z", 0xFF86_AFC2),
                dot(-61, -27, 4.95, 0xFFDF_9E4C),
                transformed(Self.starData, 0xFFFF_F4CE, starT),
            ]
            outerBuilder = { me, cg, _, _ in
                me.mirrored(cg) { c, _ in me.drawShapes(c, clasp) }
            }
        default:
            outerBuilder = nil
        }

        var decoBuilder: ((LumiCostume, CGContext, Float, LumiSpiralChoreo.Pose?) -> Void)?
        switch look.accessoryId {
        case "seedling":
            let tall = [
                paper("M-35 -68 C-43 -81 -30 -95 -16 -98 C-11 -82 -20 -70 -35 -68Z", 0xFFB4_CD78),
                lineHex("M-34 -70 Q-31 -79 -24 -87", 0xFF78_984B, 1.55),
            ]
            let near = [
                paper("M-30 -69 C-44 -65 -56 -72 -62 -87 C-43 -91 -30 -82 -30 -69Z", 0xFF86_AB63),
                lineHex("M-48 -81 Q-39 -78 -33 -71", 0xFF63_8144, 1.55),
                paper("M-31 -60 Q-32 -69 -38 -75 Q-34 -75 -32 -72 Q-31 -76 -28 -78 Q-31 -71 -28 -61 Q-29 -59 -31 -60Z", 0xFF60_8247),
            ]
            let root = [Shape("M-36 -60 Q-30 -64 -23 -63 Q-27 -59 -35 -57Z", fill: resolvedBody.swatch, edge: nil, weight: 0)]
            decoBuilder = { me, cg, motion, hop in
                let hopMs = hop?.hopMs ?? -1
                let dt = max(hopMs - 720, 0)
                let wave = (hop?.hopStrength ?? 0) * sinf(dt / 52) * expf(-dt / 143) * (1 - smoothstep((hopMs - 1040) / 200))
                cg.saveGState()
                cg.translateBy(x: -30, y: -61)
                cg.rotate(by: CGFloat(-motion * 9) * .pi / 180)
                cg.translateBy(x: 30, y: 61)
                me.drawRotated(cg, tall, angle: motion * 2 + wave * 2, px: -33, py: -70)
                me.drawShapes(cg, near)
                cg.restoreGState()
                me.drawShapes(cg, root)
            }
        case "matinee":
            let loop = [
                paper("M-1 -3 C-6 -10 -15 -17 -20 -15 C-25 -13 -25 5 -21 10 Q-18 14 -10 10 L-1 4Z", 0xFFCA_4950),
                paper("M-21 9 Q-18 3 -4 1 Q-15 0 -19 3 Q-22 6 -21 9Z", 0xFF99_303F),
                paper("M-20 -14 Q-15 -17 -7 -8 Q-13 -11 -20 -10Z", 0xFFE9_6764),
                lineHex("M-10 -4 L-4 -1", 0xFFA7_3542, 1.55),
            ]
            let tail = [paper("M-5 0 Q-9 6 -14 15 L-7 14 L-4 17 L2 3Z", 0xFFA7_3446)]
            let brooch = [
                paper("M-5 -5 Q0 -7 5 -5 Q7 1 4 6 Q0 8 -5 5 Q-7 0 -5 -5Z", 0xFFE8_6261),
                transformed(Self.starData, 0xFFFF_E09A, CGAffineTransform(scaleX: 0.112, y: 0.112)),
            ]
            decoBuilder = { me, cg, motion, _ in
                cg.saveGState()
                cg.translateBy(x: -43, y: -59)
                cg.rotate(by: -25 * .pi / 180)
                cg.saveGState()
                cg.rotate(by: CGFloat(motion * 3) * .pi / 180)
                me.drawShapes(cg, tail)
                cg.scaleBy(x: -0.85, y: 0.85)
                me.drawShapes(cg, tail)
                cg.restoreGState()
                me.drawRotated(cg, loop, angle: motion * 3.2, px: 0, py: 0)
                cg.saveGState()
                cg.rotate(by: CGFloat(-motion * 4) * .pi / 180)
                cg.scaleBy(x: -1, y: 0.96)
                me.drawShapes(cg, loop)
                cg.restoreGState()
                me.drawShapes(cg, brooch)
                cg.restoreGState()
            }
        case "marigold":
            let leaf = [
                paper("M-46 -58 Q-39 -75 -13 -78 Q-16 -59 -40 -57Z", 0xFF7E_A76C),
                lineHex("M-46 -58 Q-33 -67 -22 -72", 0xFF54_7E51, 1.8),
            ]
            var flower: [Shape] = []
            for i in 0..<6 {
                let fill: UInt32 = i % 2 == 0 ? 0xFFF5_AF43 : 0xFFFF_CB60
                let rot = CGAffineTransform(rotationAngle: CGFloat(i * 60 + 12) * .pi / 180)
                flower.append(transformed("M0 -2 C-8 -6 -9 -16 -3 -19 C3 -22 8 -16 6 -10 Q5 -5 0 -2Z", fill, rot))
            }
            flower.append(dot(0, 0, 7.6, 0xFFC4_7D33))
            flower.append(dot(0, -1, 6.6, 0xFFFF_EBAC))
            decoBuilder = { me, cg, motion, _ in
                me.drawRotated(cg, leaf, angle: -motion * 5.5, px: -39, py: -57)
                cg.saveGState()
                cg.translateBy(x: -48, y: -59)
                cg.rotate(by: CGFloat(motion * 4) * .pi / 180)
                cg.scaleBy(x: 0.9, y: 0.9)
                me.drawShapes(cg, flower)
                cg.restoreGState()
            }
        default:
            decoBuilder = nil
        }

        self.backAction = backBuilder
        self.outerAction = outerBuilder
        self.decorationAction = decoBuilder
    }

    private func drawShapes(_ cg: CGContext, _ shapes: [Shape]) {
        for shape in shapes {
            if let fill = shape.fill {
                cg.setFillColor(fill)
                cg.addPath(shape.path)
                cg.fillPath()
                if shape.skin { scene?.draw(cg, skin: shape.path) }
            }
            if let edge = shape.edge {
                cg.setStrokeColor(edge)
                cg.setLineCap(.round)
                cg.setLineJoin(.round)
                cg.setLineWidth(shape.weight)
                cg.addPath(shape.path)
                cg.strokePath()
            }
        }
    }

    private func drawRotated(_ cg: CGContext, _ shapes: [Shape], angle: Float, px: CGFloat, py: CGFloat) {
        cg.saveGState()
        cg.translateBy(x: px, y: py)
        cg.rotate(by: CGFloat(angle) * .pi / 180)
        cg.translateBy(x: -px, y: -py)
        drawShapes(cg, shapes)
        cg.restoreGState()
    }

    private func mirrored(_ cg: CGContext, _ drawSide: (CGContext, Bool) -> Void) {
        cg.saveGState()
        drawSide(cg, false)
        cg.scaleBy(x: -1, y: 1)
        drawSide(cg, true)
        cg.restoreGState()
    }

    func behind(_ cg: CGContext, motion: Float, hop: LumiSpiralChoreo.Pose? = nil) {
        backAction?(self, cg, motion, hop)
        if !ribbon.isEmpty {
            drawRotated(cg, ribbon, angle: motion * 7, px: -51, py: -48)
        }
    }

    private func drawHat(_ cg: CGContext, _ hat: Hat, motion: Float, sx: Float, sy: Float) {
        cg.saveGState()
        switch accessory {
        case "beret":
            drawShapes(cg, hat.band)
            drawRotated(cg, hat.loose, angle: motion * 2.2, px: -22, py: -67)
            cg.translateBy(x: -29, y: -64)
            cg.rotate(by: -19 * .pi / 180)
            cg.scaleBy(x: 0.153, y: 0.153)
            drawShapes(cg, hat.detail)
        case "nightcap":
            cg.saveGState()
            cg.translateBy(x: -27, y: -68)
            cg.rotate(by: CGFloat(motion * 2.3) * .pi / 180)
            cg.translateBy(x: 27, y: 68)
            drawShapes(cg, hat.loose)
            cg.translateBy(x: -75, y: -46)
            cg.rotate(by: CGFloat(motion * 13) * .pi / 180)
            cg.translateBy(x: 75, y: 46)
            drawShapes(cg, hat.detail)
            cg.restoreGState()
            drawShapes(cg, hat.band)
        case "sailor", "acorn":
            cg.saveGState()
            let pivotY = CGFloat(headwear.crownPivot)
            cg.translateBy(x: 0, y: pivotY)
            cg.scaleBy(x: CGFloat(headwear.counterScale(sx)), y: CGFloat(headwear.counterScale(sy)))
            cg.translateBy(x: 0, y: -pivotY)
            if accessory == "sailor" {
                drawRotated(cg, hat.loose, angle: motion * 0.7, px: -12, py: -65)
            } else {
                drawRotated(cg, hat.loose, angle: motion * 6, px: -24, py: -81)
                drawShapes(cg, hat.band)
            }
            cg.restoreGState()
            if accessory == "sailor" {
                drawShapes(cg, hat.band)
                cg.translateBy(x: -33, y: -54)
                cg.rotate(by: -7 * .pi / 180)
                drawShapes(cg, hat.detail)
            }
        default:
            break
        }
        cg.restoreGState()
    }

    func front(
        _ cg: CGContext, motion: Float, sx: Float, sy: Float, markOffset: Float = 0,
        hop: LumiSpiralChoreo.Pose? = nil
    ) {
        if !marks.isEmpty {
            cg.saveGState()
            cg.translateBy(x: 0, y: CGFloat(markOffset))
            mirrored(cg) { c, _ in
                c.saveGState()
                if outerAction != nil || hasGlasses {
                    if outerAction != nil {
                        c.translateBy(x: hasGlasses ? 48 : 44, y: -15)
                        c.scaleBy(x: 0.56, y: 0.64)
                    } else {
                        c.translateBy(x: 51, y: -19)
                        c.scaleBy(x: 0.66, y: 0.8)
                    }
                    c.translateBy(x: -41, y: 21)
                }
                drawShapes(c, marks)
                c.restoreGState()
            }
            cg.restoreGState()
        }
        outerAction?(self, cg, motion, hop)
        decorationAction?(self, cg, motion, hop)
        if let hat { drawHat(cg, hat, motion: motion, sx: sx, sy: sy) }
    }

    func glasses(_ cg: CGContext) {
        cg.saveGState()
        if lowBrim {
            cg.translateBy(x: 0, y: -33)
            cg.scaleBy(x: 1, y: 0.79)
            cg.translateBy(x: 0, y: 33)
        }
        drawShapes(cg, bridge)
        mirrored(cg) { c, _ in
            drawShapes(c, arms)
            drawShapes(c, specs)
        }
        cg.restoreGState()
    }
}
