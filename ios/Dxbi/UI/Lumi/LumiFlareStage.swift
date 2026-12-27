import CoreGraphics
import Foundation
import SwiftUI

// Exact Swift port of `VeraLumiFlareStage.kt`: 18 fps PCHIP keyframe burst, white speed petals,
// hero blades, falling capsule, confetti, 6 wavy side rays, drifting dust, and continuous `LumiFlarePose`.

private let flareButterYellow = LumiARGB(0xFFFF_E958)
private let flareButterRim = LumiARGB(0xFFFF_CB24)
private let flareAmberOuter = LumiARGB(0xFFF5_911E)
private let flareAmberInner = LumiARGB(0xFFFF_D63B)
private let flareAmberPale = LumiARGB(0xFFFF_DF8A)
private let flareAmberSoft = LumiARGB(0xFFE5_B567)

private let flareKindSquare = 0
private let flareKindStar = 1
private let flareKindDiamond = 2

private struct FlareSwarmParticle {
    let x0: Float; let y0: Float; let x1: Float; let y1: Float
    let s: Float; let f0: Float; let f1: Float; let kind: Int; let c: LumiARGB
}

private struct FlareDebrisParticle {
    let x0: Float; let y0: Float; let x1: Float; let y1: Float
    let s: Float; let kind: Int; let c: LumiARGB
}

private struct FlareLinearBlade {
    let f0: Float; let f1: Float
    let x0: Float; let y0: Float; let x1: Float; let y1: Float
    let len: Float; let thick: Float; let sag: Float; let c: LumiARGB
}

private struct FlareKeyedBlade {
    let f0: Float; let f1: Float
    let xKeys: [Float]; let yKeys: [Float]
    let lenKeys: [Float]; let thkKeys: [Float]; let angKeys: [Float]
    let sag: Float; let c: LumiARGB
}

private struct FlareConfettiSpec {
    let f0: Float; let f1: Float
    let x0: Float; let y0: Float; let x1: Float; let y1: Float
    let s: Float; let rot0: Float; let rot1: Float; let c: LumiARGB
}

private struct FlareStarSpec {
    let x0: Float; let y0: Float; let x1: Float; let y1: Float
    let r: Float; let f0: Float; let f1: Float; let isDiamond: Bool
}

private let flareSwarm: [FlareSwarmParticle] = [
    FlareSwarmParticle(x0: -12, y0: -17, x1: -22, y1: -30, s: 11.6, f0: 33.0, f1: 99, kind: flareKindSquare, c: flareAmberOuter),
    FlareSwarmParticle(x0: 5, y0: -22, x1: 10, y1: -37, s: 6.4, f0: 33.0, f1: 99, kind: flareKindSquare, c: flareAmberInner),
    FlareSwarmParticle(x0: -22, y0: -3, x1: -37, y1: -6, s: 9.8, f0: 33.0, f1: 99, kind: flareKindSquare, c: flareAmberOuter),
    FlareSwarmParticle(x0: 18, y0: -7, x1: 33, y1: -12, s: 6.0, f0: 33.0, f1: 99, kind: flareKindSquare, c: flareAmberOuter),
    FlareSwarmParticle(x0: -5, y0: 5, x1: -8, y1: 10, s: 11.0, f0: 33.0, f1: 99, kind: flareKindSquare, c: flareAmberInner),
    FlareSwarmParticle(x0: 15, y0: 8, x1: 28, y1: 16, s: 7.8, f0: 33.0, f1: 99, kind: flareKindSquare, c: flareAmberOuter),
    FlareSwarmParticle(x0: -20, y0: -24, x1: -40, y1: -42, s: 5.6, f0: 33.0, f1: 99, kind: flareKindSquare, c: flareAmberOuter),
    FlareSwarmParticle(x0: -15, y0: 15, x1: -30, y1: 27, s: 10.6, f0: 33.2, f1: 99, kind: flareKindSquare, c: flareAmberOuter),
    FlareSwarmParticle(x0: 24, y0: -15, x1: 45, y1: -25, s: 8.4, f0: 33.4, f1: 99, kind: flareKindSquare, c: flareAmberOuter),
    FlareSwarmParticle(x0: -10, y0: -10, x1: -17, y1: -17, s: 13.8, f0: 33.0, f1: 99, kind: flareKindStar, c: .pureWhite),
    FlareSwarmParticle(x0: 12, y0: -3, x1: 22, y1: -3, s: 8.4, f0: 33.0, f1: 99, kind: flareKindStar, c: .pureWhite),
    FlareSwarmParticle(x0: -2, y0: 17, x1: -2, y1: 30, s: 14.6, f0: 33.0, f1: 99, kind: flareKindStar, c: .pureWhite),
    FlareSwarmParticle(x0: 14, y0: 14, x1: 26, y1: 24, s: 9.2, f0: 33.0, f1: 99, kind: flareKindStar, c: .pureWhite),
    FlareSwarmParticle(x0: -20, y0: 7, x1: -36, y1: 14, s: 11.4, f0: 33.0, f1: 99, kind: flareKindStar, c: .pureWhite),
    FlareSwarmParticle(x0: -65, y0: -86, x1: -78, y1: -108, s: 11.6, f0: 33.0, f1: 37.6, kind: flareKindSquare, c: flareAmberOuter),
    FlareSwarmParticle(x0: -8, y0: -52, x1: -6, y1: -90, s: 9.6, f0: 33.6, f1: 37.6, kind: flareKindSquare, c: flareAmberOuter),
    FlareSwarmParticle(x0: 92, y0: 26, x1: 162, y1: 44, s: 15.2, f0: 33.5, f1: 36.6, kind: flareKindStar, c: .pureWhite),
    FlareSwarmParticle(x0: 68, y0: 18, x1: 116, y1: 38, s: 10.8, f0: 33.6, f1: 37.4, kind: flareKindSquare, c: flareAmberOuter),
    FlareSwarmParticle(x0: -20, y0: 46, x1: -34, y1: 84, s: 13.6, f0: 34.4, f1: 36.7, kind: flareKindStar, c: .pureWhite),
    FlareSwarmParticle(x0: -52, y0: -18, x1: -88, y1: -28, s: 11.0, f0: 34.5, f1: 36.7, kind: flareKindDiamond, c: .pureWhite),
    FlareSwarmParticle(x0: -62, y0: -28, x1: -96, y1: -44, s: 15.0, f0: 34.6, f1: 36.7, kind: flareKindStar, c: .pureWhite),
]

private let flareCenterDebris: [FlareDebrisParticle] = [
    FlareDebrisParticle(x0: -8, y0: -6, x1: -16, y1: -14, s: 5.4, kind: flareKindStar, c: .pureWhite),
    FlareDebrisParticle(x0: 8, y0: -8, x1: 16, y1: -18, s: 9.0, kind: flareKindSquare, c: flareAmberOuter),
    FlareDebrisParticle(x0: -2, y0: 6, x1: -6, y1: 10, s: 8.5, kind: flareKindSquare, c: .pureWhite),
    FlareDebrisParticle(x0: 12, y0: 6, x1: 24, y1: 14, s: 5.0, kind: flareKindStar, c: .pureWhite),
    FlareDebrisParticle(x0: -14, y0: 2, x1: -26, y1: -2, s: 8.2, kind: flareKindSquare, c: flareAmberOuter),
    FlareDebrisParticle(x0: -14, y0: 18, x1: -30, y1: 36, s: 11.5, kind: flareKindSquare, c: flareAmberOuter),
    FlareDebrisParticle(x0: -28, y0: 24, x1: -56, y1: 46, s: 6.2, kind: flareKindSquare, c: flareAmberOuter),
    FlareDebrisParticle(x0: -32, y0: 46, x1: -66, y1: 84, s: 12.0, kind: flareKindSquare, c: flareAmberOuter),
    FlareDebrisParticle(x0: -52, y0: 54, x1: -98, y1: 94, s: 7.8, kind: flareKindSquare, c: flareAmberOuter),
    FlareDebrisParticle(x0: -48, y0: 76, x1: -108, y1: 136, s: 9.8, kind: flareKindSquare, c: flareAmberOuter),
    FlareDebrisParticle(x0: -70, y0: 82, x1: -138, y1: 158, s: 5.8, kind: flareKindSquare, c: flareAmberOuter),
]

private let flareF37Petals: [FlareLinearBlade] = [
    FlareLinearBlade(f0: 36.8, f1: 37.65, x0: -16, y0: 34, x1: -28, y1: 44, len: 36, thick: 11.0, sag: 2.6, c: .pureWhite),
    FlareLinearBlade(f0: 36.8, f1: 37.65, x0: 24, y0: 30, x1: 34, y1: 48, len: 38, thick: 11.0, sag: -2.6, c: .pureWhite),
]

private let flareKeyedWhitePetals: [FlareKeyedBlade] = [
    FlareKeyedBlade(
        f0: 37.6, f1: 41.0,
        xKeys: [37.6, -58, 38.0, -55, 39.0, -34, 40.0, -8, 41.0, 4],
        yKeys: [37.6, 22, 38.0, 9, 39.0, -68, 40.0, -168, 41.0, -234],
        lenKeys: [37.6, 52, 38.0, 69, 39.0, 86, 40.0, 94, 41.0, 40],
        thkKeys: [37.6, 14, 38.0, 16, 39.0, 18, 40.0, 18, 41.0, 2],
        angKeys: [37.6, -1.65, 38.0, -1.62, 39.0, -1.48, 40.0, -1.42, 41.0, -1.40],
        sag: 4.5, c: .pureWhite
    ),
    FlareKeyedBlade(
        f0: 37.6, f1: 42.0,
        xKeys: [37.6, -38, 38.0, -52, 39.0, -102, 40.0, -164, 41.0, -184, 42.0, -228],
        yKeys: [37.6, 86, 38.0, 95, 39.0, 84, 40.0, 58, 41.0, 14, 42.0, 0],
        lenKeys: [37.6, 38, 38.0, 49, 39.0, 72, 40.0, 84, 41.0, 48, 42.0, 6],
        thkKeys: [37.6, 13, 38.0, 15, 39.0, 17, 40.0, 17, 41.0, 14, 42.0, 2],
        angKeys: [37.6, 2.74, 38.0, 2.80, 39.0, 2.98, 40.0, 2.78, 41.0, 2.48, 42.0, 2.40],
        sag: 5.0, c: .pureWhite
    ),
    FlareKeyedBlade(
        f0: 37.6, f1: 42.0,
        xKeys: [37.6, 34, 38.0, 30, 39.0, 8, 40.0, -56, 41.0, -148, 42.0, -224],
        yKeys: [37.6, 92, 38.0, 112, 39.0, 168, 40.0, 198, 41.0, 255, 42.0, 310],
        lenKeys: [37.6, 58, 38.0, 75, 39.0, 90, 40.0, 114, 41.0, 124, 42.0, 12],
        thkKeys: [37.6, 15, 38.0, 17, 39.0, 18.5, 40.0, 19.5, 41.0, 18.5, 42.0, 2],
        angKeys: [37.6, 1.62, 38.0, 1.72, 39.0, 2.02, 40.0, 2.28, 41.0, 2.52, 42.0, 2.55],
        sag: -5.5, c: .pureWhite
    ),
    FlareKeyedBlade(
        f0: 41.4, f1: 45.85,
        xKeys: [41.4, 28, 42.0, 48, 43.0, 78, 44.0, 70, 45.0, 20, 45.85, -14],
        yKeys: [41.4, 10, 42.0, 33, 43.0, 98, 44.0, 227, 45.0, 387, 45.85, 528],
        lenKeys: [41.4, 34, 42.0, 86, 43.0, 156, 44.0, 200, 45.0, 230, 45.85, 160],
        thkKeys: [41.4, 8, 42.0, 16, 43.0, 23.5, 44.0, 31.5, 45.0, 32, 45.85, 22],
        angKeys: [41.4, 1.04, 42.0, 1.17, 43.0, 1.53, 44.0, 1.81, 45.0, 1.96, 45.85, 2.00],
        sag: -4.2, c: .pureWhite
    ),
]

private let flareAuxBlades: [FlareLinearBlade] = [
    FlareLinearBlade(f0: 43.7, f1: 44.85, x0: 15, y0: 76, x1: 16, y1: 140, len: 122, thick: 26.0, sag: -7.5, c: flareAmberOuter),
    FlareLinearBlade(f0: 43.7, f1: 45.85, x0: -70, y0: 44, x1: -124, y1: 78, len: 104, thick: 24.0, sag: 7.0, c: flareAmberPale),
    FlareLinearBlade(f0: 45.4, f1: 46.75, x0: 52, y0: 24, x1: 84, y1: 26, len: 74, thick: 22.0, sag: 6.0, c: flareAmberOuter),
]

private let flareKeyedHeroBlades: [FlareKeyedBlade] = [
    FlareKeyedBlade(
        f0: 44.4, f1: 45.85,
        xKeys: [44.4, 122, 45.0, 95, 45.85, 68],
        yKeys: [44.4, 168, 45.0, 122, 45.85, 22],
        lenKeys: [44.4, 68, 45.0, 128, 45.85, 118],
        thkKeys: [44.4, 20, 45.0, 29, 45.85, 26],
        angKeys: [44.4, 1.35, 45.0, 1.38, 45.85, 1.42],
        sag: -7.0, c: flareAmberOuter
    ),
    FlareKeyedBlade(
        f0: 44.4, f1: 46.9,
        xKeys: [44.4, 196, 45.0, 172, 46.0, 38, 46.9, -76],
        yKeys: [44.4, 314, 45.0, 399, 46.0, 549, 46.9, 648],
        lenKeys: [44.4, 96, 45.0, 170, 46.0, 142, 46.9, 136],
        thkKeys: [44.4, 22, 45.0, 30, 46.0, 30, 46.9, 28],
        angKeys: [44.4, 2.04, 45.0, 2.15, 46.0, 2.38, 46.9, 2.46],
        sag: -7.5, c: flareAmberOuter
    ),
    FlareKeyedBlade(
        f0: 45.4, f1: 46.85,
        xKeys: [45.4, 184, 46.0, 167, 46.85, 140],
        yKeys: [45.4, 152, 46.0, 108, 46.85, 8],
        lenKeys: [45.4, 92, 46.0, 144, 46.85, 136],
        thkKeys: [45.4, 22, 46.0, 30, 46.85, 28],
        angKeys: [45.4, 2.06, 46.0, 2.12, 46.85, 2.18],
        sag: 7.0, c: flareAmberPale
    ),
    FlareKeyedBlade(
        f0: 46.4, f1: 47.82,
        xKeys: [46.4, 240, 47.0, 278, 47.82, 376],
        yKeys: [46.4, 122, 47.0, 61, 47.82, -32],
        lenKeys: [46.4, 96, 47.0, 138, 47.82, 132],
        thkKeys: [46.4, 22, 47.0, 29, 47.82, 28],
        angKeys: [46.4, 2.60, 47.0, 2.68, 47.82, 2.74],
        sag: -7.5, c: flareAmberPale
    ),
    FlareKeyedBlade(
        f0: 46.45, f1: 50.85,
        xKeys: [46.45, 268, 47.0, 267, 48.0, 210, 49.0, 109, 50.0, 30, 50.85, -56],
        yKeys: [46.45, 286, 47.0, 359, 48.0, 476, 49.0, 615, 50.0, 715, 50.85, 798],
        lenKeys: [46.45, 88, 47.0, 138, 48.0, 184, 49.0, 218, 50.0, 200, 50.85, 190],
        thkKeys: [46.45, 22, 47.0, 29, 48.0, 31, 49.0, 32, 50.0, 32, 50.85, 30],
        angKeys: [46.45, 1.72, 47.0, 1.85, 48.0, 2.16, 49.0, 2.28, 50.0, 2.43, 50.85, 2.48],
        sag: -8.5, c: flareAmberPale
    ),
    FlareKeyedBlade(
        f0: 46.5, f1: 49.25,
        xKeys: [46.5, 134, 47.0, 108, 48.0, 42, 49.0, -44, 49.25, -72],
        yKeys: [46.5, 224, 47.0, 224, 48.0, 196, 49.0, 128, 49.25, 108],
        lenKeys: [46.5, 82, 47.0, 114, 48.0, 136, 49.0, 128, 49.25, 120],
        thkKeys: [46.5, 26, 47.0, 31, 48.0, 34, 49.0, 30, 49.25, 26],
        angKeys: [46.5, 0.20, 47.0, 0.22, 48.0, 0.72, 49.0, 0.76, 49.25, 0.78],
        sag: -9.0, c: flareAmberOuter
    ),
    FlareKeyedBlade(
        f0: 46.5, f1: 48.18,
        xKeys: [46.5, 286, 47.0, 324, 48.0, 392, 48.18, 430],
        yKeys: [46.5, 228, 47.0, 228, 48.0, 236, 48.18, 240],
        lenKeys: [46.5, 88, 47.0, 122, 48.0, 86, 48.18, 72],
        thkKeys: [46.5, 26, 47.0, 31, 48.0, 26, 48.18, 22],
        angKeys: [46.5, 0.12, 47.0, 0.06, 48.0, -0.08, 48.18, -0.10],
        sag: 8.0, c: flareAmberOuter
    ),
]

private let flareConfetti: [FlareConfettiSpec] = [
    FlareConfettiSpec(f0: 40.6, f1: 44.3, x0: -44, y0: -32, x1: -108, y1: -88, s: 13.5, rot0: 0.4, rot1: 1.4, c: .pureWhite),
    FlareConfettiSpec(f0: 40.6, f1: 44.2, x0: -26, y0: -22, x1: -72, y1: -66, s: 10.5, rot0: 0.6, rot1: 1.6, c: flareAmberOuter),
    FlareConfettiSpec(f0: 40.6, f1: 44.4, x0: -8, y0: -24, x1: -24, y1: -72, s: 12.0, rot0: 0.2, rot1: 1.1, c: .pureWhite),
    FlareConfettiSpec(f0: 40.6, f1: 44.5, x0: 12, y0: -20, x1: 38, y1: -64, s: 14.0, rot0: 0.5, rot1: 1.4, c: flareAmberOuter),
    FlareConfettiSpec(f0: 40.6, f1: 44.1, x0: 28, y0: -12, x1: 78, y1: -36, s: 11.0, rot0: 0.7, rot1: 1.5, c: flareAmberOuter),
    FlareConfettiSpec(f0: 40.6, f1: 44.2, x0: 42, y0: -6, x1: 106, y1: -18, s: 8.5, rot0: 0.3, rot1: 1.2, c: flareAmberOuter),
    FlareConfettiSpec(f0: 40.6, f1: 44.4, x0: -16, y0: -10, x1: -46, y1: -34, s: 8.0, rot0: 0.5, rot1: 1.3, c: flareAmberInner),
    FlareConfettiSpec(f0: 40.6, f1: 44.5, x0: -48, y0: 12, x1: -116, y1: 32, s: 14.5, rot0: 0.6, rot1: 1.5, c: flareAmberOuter),
    FlareConfettiSpec(f0: 40.6, f1: 44.3, x0: -38, y0: 28, x1: -96, y1: 76, s: 12.5, rot0: 0.3, rot1: 1.2, c: .pureWhite),
    FlareConfettiSpec(f0: 40.6, f1: 44.4, x0: -56, y0: 38, x1: -132, y1: 102, s: 11.5, rot0: 0.4, rot1: 1.3, c: flareAmberOuter),
    FlareConfettiSpec(f0: 40.7, f1: 44.6, x0: -62, y0: 52, x1: -146, y1: 128, s: 8.5, rot0: 0.7, rot1: 1.5, c: flareAmberOuter),
    FlareConfettiSpec(f0: 44.6, f1: 48.2, x0: 68, y0: -24, x1: 116, y1: -32, s: 25.0, rot0: 0.6, rot1: 1.2, c: flareAmberOuter),
    FlareConfettiSpec(f0: 45.2, f1: 48.8, x0: -82, y0: 34, x1: -162, y1: 74, s: 24.5, rot0: 0.7, rot1: 1.4, c: flareAmberOuter),
    FlareConfettiSpec(f0: 46.8, f1: 50.6, x0: -26, y0: -68, x1: -38, y1: -152, s: 23.0, rot0: 0.2, rot1: 0.8, c: flareAmberOuter),
    FlareConfettiSpec(f0: 47.8, f1: 51.8, x0: -70, y0: 38, x1: -124, y1: 108, s: 23.5, rot0: 0.7, rot1: 1.3, c: flareAmberOuter),
    FlareConfettiSpec(f0: 50.0, f1: 54.4, x0: 84, y0: -34, x1: 124, y1: -56, s: 26.5, rot0: 0.5, rot1: 1.0, c: flareAmberOuter),
    FlareConfettiSpec(f0: 51.2, f1: 54.6, x0: 98, y0: 36, x1: 152, y1: 68, s: 23.0, rot0: 0.6, rot1: 1.3, c: flareAmberOuter),
]

private let flareOuterStars: [FlareStarSpec] = [
    FlareStarSpec(x0: -82, y0: -122, x1: -148, y1: -168, r: 11.2, f0: 37.6, f1: 40.8, isDiamond: false),
    FlareStarSpec(x0: -148, y0: -29, x1: -168, y1: -67, r: 11.5, f0: 37.6, f1: 39.6, isDiamond: true),
    FlareStarSpec(x0: 58, y0: -126, x1: 188, y1: -196, r: 11.5, f0: 37.6, f1: 41.6, isDiamond: false),
    FlareStarSpec(x0: -86, y0: 112, x1: -122, y1: 132, r: 9.0, f0: 37.6, f1: 39.8, isDiamond: false),
    FlareStarSpec(x0: -28, y0: 182, x1: -88, y1: 302, r: 12.6, f0: 39.2, f1: 42.6, isDiamond: false),
    FlareStarSpec(x0: 24, y0: -72, x1: 132, y1: -168, r: 13.2, f0: 39.2, f1: 42.6, isDiamond: false),
    FlareStarSpec(x0: 92, y0: -8, x1: 172, y1: 48, r: 10.6, f0: 39.2, f1: 42.2, isDiamond: false),
    FlareStarSpec(x0: -145, y0: -65, x1: -172, y1: -74, r: 8.8, f0: 37.6, f1: 39.4, isDiamond: false),
]

private let keysConfettiY: [Float] = [40.6, 240, 42.0, 224, 44.0, 204, 45.0, 196, 49.5, 200, 50.0, 204, 51.0, 222, 52.0, 250]
private let keysFlareR: [Float] = [37.55, 440, 38.0, 540, 39.5, 720, 41.0, 960, 43.0, 960, 44.0, 680, 45.0, 420, 46.0, 210, 46.8, 0]
private let keysFlareAlpha: [Float] = [37.55, 0.96, 38.2, 1.00, 43.2, 0.98, 44.2, 0.84, 45.2, 0.56, 46.1, 0.24, 46.8, 0.00]
private let keysBleach: [Float] = [40.4, 0.0, 41.0, 0.48, 42.0, 0.88, 43.2, 0.92, 44.2, 0.35, 44.8, 0.0]
private let keysCornerA: [Float] = [37.6, 0.34, 38.2, 0.38, 39.5, 0.24, 40.6, 0.0]
private let keysBurstR: [Float] = [32.8, 162, 34.0, 178, 35.0, 190, 36.0, 206, 36.8, 214]
private let keysBurstA: [Float] = [33.0, 0.72, 34.0, 0.78, 35.0, 0.84, 36.0, 0.89, 36.8, 0.92]
private let keysStickX0: [Float] = [48.55, 246, 49.0, 258, 50.0, 296, 51.0, 282, 52.0, 234, 52.45, 206]
private let keysStickY0: [Float] = [48.55, 226, 49.0, 240, 50.0, 352, 51.0, 514, 52.0, 706, 52.45, 792]
private let keysStickX1: [Float] = [48.55, 292, 49.0, 302, 50.0, 274, 51.0, 208, 52.0, 156, 52.45, 130]
private let keysStickY1: [Float] = [48.55, 348, 49.0, 386, 50.0, 538, 51.0, 728, 52.0, 932, 52.45, 1020]
private let keysStickThk: [Float] = [48.55, 24.0, 49.0, 26.0, 50.0, 29.0, 51.0, 30.0, 52.0, 29.0, 52.45, 26.0]
private let keysStickSag: [Float] = [48.55, -14, 49.0, -15, 50.0, -12, 51.0, -10, 52.0, -8]
private let keysStickDotX: [Float] = [48.55, 304, 49.0, 312, 50.0, 316, 50.6, 320]
private let keysStickDotY: [Float] = [48.55, 360, 49.0, 394, 50.0, 494, 50.6, 540]

/** Monotone Fritsch–Carlson cubic Hermite (PCHIP) keyframe sampler matching `VeraLumiFlareStage.kt`. */
private func sampleKeys(_ value: Float, _ keys: [Float], smooth: Bool = false) -> Float {
    if value <= keys[0] { return keys[1] }
    let lastIdx = keys.count - 2
    var i = 0
    while i < lastIdx {
        let x0 = keys[i]
        let x1 = keys[i + 2]
        if value <= x1 {
            let h = max(x1 - x0, 1e-5)
            let y0 = keys[i + 1]
            let y1 = keys[i + 3]
            let p = lumiClamp((value - x0) / h, 0, 1)
            if smooth && keys.count <= 4 {
                return lerpF(y0, y1, smoothstep(p))
            }
            let d1 = (y1 - y0) / h
            let m0: Float
            if i == 0 {
                m0 = smooth ? 0 : d1
            } else {
                let hPrev = max(x0 - keys[i - 2], 1e-5)
                let d0 = (y0 - keys[i - 1]) / hPrev
                m0 = d0 * d1 <= 0 ? 0 : (2 * d0 * d1) / (d0 + d1)
            }
            let m1: Float
            if i + 2 >= lastIdx {
                m1 = smooth ? 0 : d1
            } else {
                let hNext = max(keys[i + 4] - x1, 1e-5)
                let d2 = (keys[i + 5] - y1) / hNext
                m1 = d1 * d2 <= 0 ? 0 : (2 * d1 * d2) / (d1 + d2)
            }
            let p2 = p * p
            let p3 = p2 * p
            return (2 * p3 - 3 * p2 + 1) * y0
                + (p3 - 2 * p2 + p) * h * m0
                + (-2 * p3 + 3 * p2) * y1
                + (p3 - p2) * h * m1
        }
        i += 2
    }
    return keys[lastIdx + 1]
}

private func mapFlameColor(_ flame: LumiFlamePreset, _ c: LumiARGB) -> LumiARGB {
    if c == flareAmberOuter { return flame.outer }
    if c == flareAmberInner { return flame.inner }
    if c == flareButterYellow { return flame.core }
    if c == flareButterRim { return flame.rim }
    if c == flareAmberPale { return flame.pale }
    if c == flareAmberSoft { return flame.soft }
    return c
}

/**
 * "Lumi flare" loading screen: star burst with 18 fps PCHIP keyframe petals/blades/confetti
 * and continuous 120Hz `LumiFlarePose` landing + live touch reactions.
 */
struct VeraLumiFlareStage: View {
    var physics: LumiStagePhysics
    var apertureIntensity: Float = 1
    var appearance: LumiAppearance? = nil
    var consumeDrag: Bool = false
    var coversScreen: Bool = true
    var stillOverride: Bool? = nil
    /** Off for a drawing of the stage: ImageRenderer can't draw the layer that takes the touches */
    var touch: Bool = true
    var hitBox: LumiHit? = nil
    var driverBox: LumiStageDriver? = nil
    var exit: () -> Float = { 0 }

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.scenePhase) private var scenePhase
    @State private var ownedDriver = LumiStageDriver()
    @State private var ownedHit = LumiHit()
    @State private var cache = LumiFlareCache()

    private var activeDriver: LumiStageDriver { driverBox ?? ownedDriver }
    private var activeHit: LumiHit { hitBox ?? ownedHit }
    private var calm: Bool { stillOverride ?? reduceMotion }
    private var look: LumiAppearance { appearance ?? VeraLumiLook.shared.appearance }

    var body: some View {
        let currentLook = look
        let isCalm = calm
        let driver = activeDriver
        let hit = activeHit
        ZStack {
            LumiFlareBeams(
                driver: driver,
                physics: physics,
                flame: currentLook.flame,
                apertureIntensity: apertureIntensity,
                calm: isCalm,
                exit: exit
            )
            LumiFlareCanvas(
                driver: driver,
                physics: physics,
                hit: hit,
                cache: cache,
                look: currentLook,
                apertureIntensity: apertureIntensity,
                calm: isCalm,
                exit: exit
            )
            if touch && !isCalm {
                LumiStageTouchOverlay(
                    physics: physics,
                    hit: hit,
                    consumeDrag: consumeDrag,
                    onResumeFromFreeze: { driver.wakeIfNeeded() }
                )
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background { if coversScreen { LumiCoversScreen() } }
        .accessibilityHidden(true)
        .onAppear {
            activeDriver.setInBackground(scenePhase == .background)
            activeDriver.bind(physics: physics, calm: isCalm)
        }
        .onDisappear { activeDriver.stop() }
        .onChange(of: scenePhase, initial: true) { _, phase in activeDriver.setInBackground(phase == .background) }
        .onChange(of: ObjectIdentifier(physics)) { _, _ in activeDriver.bind(physics: physics, calm: isCalm) }
        .onChange(of: isCalm) { _, next in activeDriver.bind(physics: physics, calm: next) }
    }
}

private struct LumiFlareBeams: View {
    var driver: LumiStageDriver
    var physics: LumiStagePhysics
    var flame: LumiFlamePreset
    var apertureIntensity: Float
    var calm: Bool
    var exit: () -> Float

    var body: some View {
        let _ = driver.frameTick
        let base = Double(LumiFlarePose.beam * computeStageBeamAlpha(physics: physics, apertureIntensity: apertureIntensity, calm: calm) * lumiCurtainFade(exit()))
        ZStack {
            LumiStageBeamLayer(variant: .awe, flame: flame, alpha: base * Double(calm ? 1 : physics.normalBeamW))
            LumiStageBeamLayer(variant: .irritated, flame: flame, alpha: calm ? 0 : base * Double(physics.irritatedBeamW))
            LumiStageBeamLayer(variant: .sad, flame: flame, alpha: calm ? 0 : base * Double(physics.sadBeamW))
        }
    }
}

private final class LumiFlareCache {
    struct Key: Equatable {
        var width: Int
        var height: Int
        var look: LumiAppearance
    }

    var key: Key?
    var art: LumiStageArt?
    var pose: LumiFlarePose?
    var bodyLight: LumiBodyLight?
    var domeW: Float = 0
    var domeH: Float = 0
    var baseY: Float = 0
    var crownY: Float = 0
    var u: Float = 1
    var s: Float = 1
    var apexY: Float = 0
    var unitR: Float = 200
    var cornerRadius: Float = 260
    var bandTopY: Float = 0
    var rays: [Float] = []

    var f37Glow: CGGradient?
    var floodWarm: CGGradient?
    var floodBleach: CGGradient?
    var floodRecede: CGGradient?
    var cornerGrad: CGGradient?
    var bottomBandDark: CGGradient?
    var bottomBandPeach: CGGradient?
    var emberGlow: CGGradient?
    var revealGlow: CGGradient?
    var burstCoreOlive: CGGradient?

    var bufLX = [Float](repeating: 0, count: 48)
    var bufLY = [Float](repeating: 0, count: 48)
    var bufRX = [Float](repeating: 0, count: 48)
    var bufRY = [Float](repeating: 0, count: 48)

    func ensure(width: Float, height: Float, look: LumiAppearance) {
        let nextKey = Key(width: Int((width * 2).rounded()), height: Int((height * 2).rounded()), look: look)
        if key == nextKey, art != nil { return }
        key = nextKey

        let cx = width * 0.5
        let isLandscape = width > height
        let rawDomeW = max(min(width * 0.74, height * (isLandscape ? 0.42 : 0.44), 348), 148)
        let dw = min(rawDomeW, width * 130 / look.artworkWidth)
        let stageArt = LumiStageArt(appearance: look, width: dw, cx: cx, height: height, closeUp: true)
        self.art = stageArt
        self.pose = LumiFlarePose(bodySize: look.bodySize)
        self.bodyLight = LumiBodyLight(flame: look.flame)
        self.domeW = dw
        self.domeH = stageArt.bodyHeight
        self.baseY = stageArt.baseY
        self.crownY = stageArt.crownY
        self.u = dw / 320
        let sc = min(width / 390, height / 768)
        self.s = sc
        self.apexY = height * (267.55 / 768)
        self.unitR = 200 * sc
        self.cornerRadius = 260 * sc
        self.bandTopY = max(self.apexY + (320 - 267.55) * sc, height * 0.35)

        let rTop = 118 * u
        let rMid = 72 * u
        let rBot = 26 * u
        self.rays = [
            cx - dw * 0.43, crownY - rTop, cx - dw * 0.60, crownY - rTop - 16 * u,
            cx - dw * 0.46, crownY - rMid, cx - dw * 0.65, crownY - rMid - 6 * u,
            cx - dw * 0.45, crownY - rBot, cx - dw * 0.62, crownY - rBot + 6 * u,
            cx + dw * 0.43, crownY - rTop, cx + dw * 0.60, crownY - rTop - 16 * u,
            cx + dw * 0.46, crownY - rMid, cx + dw * 0.65, crownY - rMid - 6 * u,
            cx + dw * 0.45, crownY - rBot, cx + dw * 0.62, crownY - rBot + 6 * u,
        ]

        let flame = look.flame
        let isDefault = flame.id == LumiCatalog.defaultFlame
        let clear = LumiARGB(0x0000_0000)

        self.f37Glow = isDefault ? lumiRadialGradient([
            (0.00, LumiARGB(0xFFCF_9C0D)), (0.09, LumiARGB(0xFFCB_980E)), (0.22, LumiARGB(0xFFB2_7616)),
            (0.31, LumiARGB(0xFF98_531B)), (0.40, LumiARGB(0xFF7B_3C24)), (0.62, LumiARGB(0xDB52_281A)),
            (0.84, LumiARGB(0x7026_1410)), (1.00, clear),
        ]) : lumiRadialGradient([
            (0.00, flame.inner.withAlpha(0.90)), (0.22, flame.outer.withAlpha(0.78)),
            (0.44, flame.deepGlow.withAlpha(0.72)), (0.72, flame.deepGlow.withAlpha(0.36)), (1.00, clear),
        ])

        self.floodWarm = isDefault ? lumiRadialGradient([
            (0.00, LumiARGB(0xFFFE_BF18)), (0.32, LumiARGB(0xFFF9_B008)),
            (0.66, LumiARGB(0xE6E0_6C10)), (0.90, LumiARGB(0x6B80_2A0E)), (1.00, clear),
        ]) : lumiRadialGradient([
            (0.00, flame.inner), (0.32, flame.outer),
            (0.66, flame.deepGlow.withAlpha(0.90)), (0.90, flame.deepGlow.withAlpha(0.42)), (1.00, clear),
        ])

        self.floodBleach = isDefault ? lumiRadialGradient([
            (0.00, LumiARGB(0xFFFF_F0B8)), (0.32, LumiARGB(0xFAFF_E28C)),
            (0.66, LumiARGB(0xE6FA_C65C)), (0.90, LumiARGB(0x6B80_2A0E)), (1.00, clear),
        ]) : lumiRadialGradient([
            (0.00, flame.core), (0.32, flame.pale.withAlpha(0.96)),
            (0.66, flame.inner.withAlpha(0.88)), (0.90, flame.deepGlow.withAlpha(0.42)), (1.00, clear),
        ])

        self.floodRecede = isDefault ? lumiRadialGradient([
            (0.00, LumiARGB(0xFFFF_B62C)), (0.32, LumiARGB(0xFAF0_8216)),
            (0.66, LumiARGB(0xE6B2_4610)), (0.90, LumiARGB(0x6B80_2A0E)), (1.00, clear),
        ]) : lumiRadialGradient([
            (0.00, flame.inner), (0.32, flame.outer.withAlpha(0.96)),
            (0.66, flame.deepGlow.withAlpha(0.88)), (0.90, flame.deepGlow.withAlpha(0.42)), (1.00, clear),
        ])

        let cornerColor = isDefault ? LumiARGB(0xFFC4_4C0E) : flame.deepGlow
        let cornerMid = isDefault ? LumiARGB(0x61D2_5810) : flame.deepGlow.withAlpha(0.38)
        self.cornerGrad = lumiRadialGradient([(0.00, cornerColor), (0.55, cornerMid), (1.00, clear)])

        self.bottomBandDark = lumiLinearGradient([
            (0.00, clear), (0.24, flame.deepGlow.withAlpha(0.24)), (0.49, flame.deepGlow.withAlpha(0.84)),
            (0.83, LumiARGB(0xF526_1A1C)), (1.00, LumiARGB(0xF51B_1214)),
        ])
        self.bottomBandPeach = isDefault ? lumiLinearGradient([
            (0.00, clear), (0.24, LumiARGB(0x2EFE_C486)), (0.49, LumiARGB(0x8FFE_C486)),
            (0.83, LumiARGB(0xE0FD_B077)), (1.00, LumiARGB(0xE0B6_7852)),
        ]) : lumiLinearGradient([
            (0.00, clear), (0.24, flame.peachWash.withAlpha(0.18)), (0.49, flame.peachWash.withAlpha(0.56)),
            (0.83, flame.peachWash.withAlpha(0.86)), (1.00, flame.deepGlow.withAlpha(0.86)),
        ])

        let ember = isDefault ? LumiARGB(0xFFF5_BD4A) : flame.outer
        let starEnd = isDefault ? LumiARGB.amber : flame.outer
        self.emberGlow = lumiRadialGradient([
            (0, isDefault ? LumiARGB(0x66F9_BC45) : ember.withAlpha(0.40)),
            (1, starEnd.withAlpha(0)),
        ])
        self.revealGlow = lumiRadialGradient([
            (0, isDefault ? LumiARGB(0xFFF5_B233) : ember),
            (1, starEnd.withAlpha(0)),
        ])
        self.burstCoreOlive = isDefault ? lumiRadialGradient([
            (0.00, LumiARGB(0xD1AE_8F20)), (0.36, LumiARGB(0x8CB0_641A)),
            (0.68, LumiARGB(0x577C_3416)), (1.00, clear),
        ]) : lumiRadialGradient([
            (0.00, flame.inner.withAlpha(0.78)), (0.36, flame.outer.withAlpha(0.55)),
            (0.68, flame.deepGlow.withAlpha(0.34)), (1.00, clear),
        ])
    }
}

private struct LumiFlareCanvas: View {
    var driver: LumiStageDriver
    var physics: LumiStagePhysics
    var hit: LumiHit
    var cache: LumiFlareCache
    var look: LumiAppearance
    var apertureIntensity: Float
    var calm: Bool
    var exit: () -> Float

    private static let dustBaseX: [Float] = [-0.26, 0.24, -0.10, 0.14, -0.20, 0.28]
    private static let dustPhase: [Float] = [0.08, 0.42, 0.74, 0.19, 0.56, 0.89]

    var body: some View {
        let tick = driver.frameTick
        Canvas(opaque: false, rendersAsynchronously: false) { context, size in
            let liveTick = driver.frameTick
            driver.noteCanvasDraw(tick: tick &+ liveTick)
            let w = Float(size.width)
            let h = Float(size.height)
            guard w > 1, h > 1 else { return }
            let cx = w * 0.5
            let isLandscape = w > h

            cache.ensure(width: w, height: h, look: look)
            guard let art = cache.art, let pose = cache.pose, let bodyLight = cache.bodyLight else { return }
            let domeW = cache.domeW
            let domeH = cache.domeH
            let baseY = cache.baseY
            let crownY = cache.crownY
            let u = cache.u
            let s = cache.s
            let apexY = cache.apexY
            let unitR = cache.unitR
            let flame = look.flame
            let isDefault = flame.id == LumiCatalog.defaultFlame
            let headwear = look.accessory

            func mapX(_ dx: Float) -> Float { cx + (dx - 195) * s }
            func mapY(_ dy: Float) -> Float { apexY + (dy - 267.55) * s }

            hit.unit = art.unit
            hit.replayTop = h * (isLandscape ? 0.34 : 0.25)
            hit.replayReach = w * 0.36

            let t = calm ? LumiStagePhysics.flareIntroDurationS + 1 : physics.introElapsed
            let f = 25 + (t - LumiStagePhysics.flareTF25) * LumiStagePhysics.flareFps
            let dipProgress: Float = (!calm && physics.replayDipRemaining > 0)
                ? smoothstep(1 - physics.replayDipRemaining / LumiStagePhysics.replayDipS)
                : 0
            let replayKeep = 1 - dipProgress
            let beamAlpha = LumiFlarePose.beam * computeStageBeamAlpha(physics: physics, apertureIntensity: apertureIntensity, calm: calm)
            pose.sample(t, fitted: headwear.coversWick, dip: dipProgress, calm: calm)
            if !calm {
                let deep = physics.depth * lerpF(0.55, 1, smoothstep((t - 3.4) / 1.2))
                pose.breathe(empty: physics.empty() * deep, ofFace: physics.airOfFace * deep)
            }
            let exitNow = exit()
            let fade = lumiCurtainFade(exitNow)
            let leaving = exitNow * Float(LumiGoodbye.ms)
            let pop = LumiGoodbye.pop(leaving)
            let seat: Float = t >= LumiFlarePose.land ? 1 : 0
            let introOffsetY = (pose.dy + LumiGoodbye.duck(leaving) * 160) * art.unit
            let totalSX = lumiClamp(pose.sx * physics.playSX * (1 - 0.040 * pop), 0.80, 1.24)
            let totalSY = lumiClamp(pose.sy * physics.playSY * (1 + 0.075 * pop), 0.74, 1.26)
            let liveCrownTopY = baseY + introOffsetY - domeH * totalSY

            let ember = isDefault ? LumiARGB(0xFFF5_BD4A) : flame.outer
            let charged = isDefault ? LumiARGB(0xFFFF_F1AD) : flame.core
            let starStart = isDefault ? LumiARGB(0xFFFF_E682) : flame.pale
            let starEnd = isDefault ? LumiARGB.amber : flame.outer

            context.withCGContext { cg in
                func drawScaledRadial(_ grad: CGGradient?, x: Float, y: Float, scale: Float, alpha: Float) {
                    guard let grad, alpha > 0.005 else { return }
                    let sc = max(scale, 0.05)
                    cg.saveGState()
                    cg.setAlpha(CGFloat(lumiClamp(alpha, 0, 1)))
                    cg.translateBy(x: CGFloat(x), y: CGFloat(y))
                    cg.scaleBy(x: CGFloat(sc), y: CGFloat(sc))
                    cg.drawRadialGradient(grad, startCenter: .zero, startRadius: 0, endCenter: .zero, endRadius: CGFloat(unitR), options: [])
                    cg.restoreGState()
                }

                // Stage effects fade together while the curtain leaves.
                if exitNow > 0 {
                    cg.saveGState()
                    cg.setAlpha(CGFloat(fade))
                    cg.beginTransparencyLayer(auxiliaryInfo: nil)
                }

                let confettiCenterY = mapY(sampleKeys(f, keysConfettiY, smooth: true))

                // LAYER 2A: f37 glow -> tungsten flood -> bleach -> darkroom recede + center debris
                if !calm && replayKeep > 0.01 && f >= 36.2 && f < 46.8 {
                    if f < 37.55 {
                        let p37 = smoothstep(lumiClamp((f - 36.2) / 0.72, 0, 1))
                        let r37 = lerpF(340, 460, p37) * s
                        drawScaledRadial(cache.f37Glow, x: cx, y: apexY, scale: r37 / unitR, alpha: p37 * replayKeep)
                    } else {
                        let flareR = sampleKeys(f, keysFlareR, smooth: true) * s
                        let flareAlpha = sampleKeys(f, keysFlareAlpha, smooth: true) * replayKeep
                        let bleach = sampleKeys(f, keysBleach, smooth: true)
                        let warmRecede = smoothstep(lumiClamp((f - 43.4) / 1.4, 0, 1))
                        if flareR > 8 && flareAlpha > 0.01 {
                            let fy = f < 41.5 ? apexY + 12 * s : confettiCenterY
                            let sc = flareR / unitR
                            let wWarm = (1 - bleach) * (1 - warmRecede)
                            let wBleach = bleach * (1 - warmRecede)
                            drawScaledRadial(cache.floodWarm, x: cx, y: fy + 8 * s, scale: sc, alpha: flareAlpha * wWarm)
                            drawScaledRadial(cache.floodBleach, x: cx, y: fy + 8 * s, scale: sc, alpha: flareAlpha * wBleach)
                            drawScaledRadial(cache.floodRecede, x: cx, y: fy + 8 * s, scale: sc, alpha: flareAlpha * warmRecede)

                            if f >= 37.6 && f < 40.6, let cornerGrad = cache.cornerGrad {
                                let cornerA = sampleKeys(f, keysCornerA, smooth: true) * replayKeep
                                if cornerA > 0.01 {
                                    cg.saveGState()
                                    cg.setAlpha(CGFloat(lumiClamp(cornerA, 0, 1)))
                                    let cr = CGFloat(cache.cornerRadius)
                                    cg.drawRadialGradient(cornerGrad, startCenter: .zero, startRadius: 0, endCenter: .zero, endRadius: cr, options: [])
                                    let tr = CGPoint(x: CGFloat(w), y: 0)
                                    cg.drawRadialGradient(cornerGrad, startCenter: tr, startRadius: 0, endCenter: tr, endRadius: cr, options: [])
                                    cg.restoreGState()
                                }
                            }

                            if f >= 37.55 && f < 43.8 {
                                let darkW = smoothstep(lumiClamp((40.6 - f) / 2.2, 0, 1)) * smoothstep(lumiClamp((f - 37.55) / 0.45, 0, 1))
                                let peachW = smoothstep(lumiClamp((f - 39.2) / 1.6, 0, 1)) * smoothstep(lumiClamp((43.8 - f) / 1.2, 0, 1))
                                let bandRect = CGRect(x: 0, y: CGFloat(cache.bandTopY), width: CGFloat(w), height: CGFloat(h - cache.bandTopY))
                                let bandStart = CGPoint(x: 0, y: CGFloat(cache.bandTopY))
                                let bandEnd = CGPoint(x: 0, y: CGFloat(h))
                                if darkW > 0.01, let g = cache.bottomBandDark {
                                    cg.saveGState()
                                    cg.setAlpha(CGFloat(lumiClamp(darkW * replayKeep, 0, 1)))
                                    cg.clip(to: bandRect)
                                    cg.drawLinearGradient(g, start: bandStart, end: bandEnd, options: [])
                                    cg.restoreGState()
                                }
                                if peachW > 0.01, let g = cache.bottomBandPeach {
                                    cg.saveGState()
                                    cg.setAlpha(CGFloat(lumiClamp(peachW * replayKeep, 0, 1)))
                                    cg.clip(to: bandRect)
                                    cg.drawLinearGradient(g, start: bandStart, end: bandEnd, options: [])
                                    cg.restoreGState()
                                }
                            }
                        }
                    }

                    if f >= 37.5 && f < 40.8 {
                        let dp = lumiClamp((f - 37.5) / 3.3, 0, 1)
                        let dsc: Float = dp < 0.76 ? 1 : lerpF(1, 0, (dp - 0.76) / 0.24)
                        let edp = easeOutCubic(dp)
                        for d in flareCenterDebris {
                            let dx = cx + lerpF(d.x0, d.x1, edp) * s
                            let dy = apexY + lerpF(d.y0, d.y1, edp) * s
                            let col = mapFlameColor(flame, d.c)
                            if d.kind == flareKindStar {
                                drawFlareStar(cg, cx: dx, cy: dy, r: d.s * dsc * s, color: col, rotDeg: 0, fatness: 0.30)
                            } else {
                                drawFlareRoundedSquare(cg, cx: dx, cy: dy, size: d.s * dsc * s, color: col, rotDeg: (0.35 + dp * 0.85) * 180 / .pi)
                            }
                        }
                    }
                }

                // Ember + burst core + swarm + glints + petals + blades + falling stick + confetti
                if !calm && replayKeep > 0.01 {
                    if pose.emberAlpha > 0 {
                        let y = lerpF(-19 * s, apexY, pose.approach)
                        let alpha = pose.emberAlpha * replayKeep
                        drawScaledRadial(cache.emberGlow, x: cx, y: y, scale: (38 + 14 * pose.charge) * s / unitR, alpha: alpha)
                        let fill = (pose.charge > 0.6 ? charged : ember).withAlpha(alpha)
                        let r = CGFloat(pose.emberRadius * s)
                        cg.setFillColor(fill.cgColor)
                        cg.fillEllipse(in: CGRect(x: CGFloat(cx) - r, y: CGFloat(y) - r, width: r * 2, height: r * 2))
                    }

                    if f >= 32.8 && f < 37.8 {
                        let shrink: Float = f < 36.6 ? 1 : lumiClamp(1 - (f - 36.6) / 1.2, 0, 1)
                        let glowR = sampleKeys(f, keysBurstR) * s
                        let burstFade = smoothstep((f - 32.8) / 2) * replayKeep
                        let coreA = sampleKeys(f, keysBurstA) * shrink * burstFade
                        drawScaledRadial(cache.burstCoreOlive, x: cx, y: apexY, scale: glowR / unitR, alpha: coreA)
                        for spItem in flareSwarm {
                            if f < spItem.f0 || f > spItem.f1 { continue }
                            let sp = easeOutCubic(lumiClamp((f - spItem.f0) / 3.8, 0, 1))
                            let sx = cx + lerpF(spItem.x0, spItem.x1, sp) * s
                            let sy = apexY + lerpF(spItem.y0, spItem.y1, sp) * s
                            let locShrink = spItem.f1 < 90 ? min(shrink, lumiClamp((spItem.f1 - f) / 0.5, 0, 1)) : shrink
                            let sz = spItem.s * locShrink * s
                            let scColor = mapFlameColor(flame, spItem.c).withAlpha(burstFade)
                            switch spItem.kind {
                            case flareKindStar:
                                drawFlareStar(cg, cx: sx, cy: sy, r: sz, color: scColor, rotDeg: 0, fatness: 0.28)
                            case flareKindDiamond:
                                drawFlareRoundedSquare(cg, cx: sx, cy: sy, size: sz, color: scColor, rotDeg: 45)
                            default:
                                drawFlareRoundedSquare(cg, cx: sx, cy: sy, size: sz, color: scColor, rotDeg: (sp * 1.4 + spItem.x0 * 0.1) * 180 / .pi)
                            }
                        }
                    }

                    if f >= 36.6 && f < 37.65 {
                        let g37 = smoothstep(lumiClamp((f - 36.6) / 0.40, 0, 1))
                        drawFlareStar(cg, cx: mapX(78), cy: mapY(185), r: 9.8 * g37 * s, color: .pureWhite, rotDeg: 0, fatness: 0.28)
                        drawFlareStar(cg, cx: mapX(146), cy: mapY(155), r: 8.2 * g37 * s, color: .pureWhite, rotDeg: 0, fatness: 0.28)
                        drawFlareStar(cg, cx: mapX(208), cy: mapY(176), r: 6.2 * g37 * s, color: .pureWhite, rotDeg: 0, fatness: 0.28)
                        drawFlareStar(cg, cx: mapX(133), cy: mapY(343), r: 8.8 * g37 * s, color: .pureWhite, rotDeg: 0, fatness: 0.28)
                        drawFlareRoundedSquare(cg, cx: mapX(73), cy: mapY(210), size: 9.8 * g37 * s, color: .pureWhite, rotDeg: 45)
                        drawFlareRoundedSquare(cg, cx: mapX(131), cy: mapY(270), size: 11.0 * g37 * s, color: flame.outer, rotDeg: 23)
                        drawFlareRoundedSquare(cg, cx: mapX(259), cy: mapY(296), size: 9.5 * g37 * s, color: flame.outer, rotDeg: 40)
                    }

                    if f >= 37.55 && f < 42.6 {
                        for st in flareOuterStars {
                            if f < st.f0 || f > st.f1 { continue }
                            let sp = lumiClamp((f - st.f0) / (st.f1 - st.f0), 0, 1)
                            let env: Float = sp < 0.14 ? lerpF(0.70, 1, sp / 0.14) : (sp < 0.78 ? 1 : lerpF(1, 0, (sp - 0.78) / 0.22))
                            let sx = cx + lerpF(st.x0, st.x1, sp) * s
                            let sy = apexY + lerpF(st.y0, st.y1, sp) * s
                            if st.isDiamond {
                                drawFlareRoundedSquare(cg, cx: sx, cy: sy, size: st.r * env * s, color: .pureWhite, rotDeg: 45)
                            } else {
                                drawFlareStar(cg, cx: sx, cy: sy, r: st.r * env * s, color: .pureWhite, rotDeg: 0, fatness: 0.34)
                            }
                        }
                    }

                    for wp in flareF37Petals {
                        if f < wp.f0 || f > wp.f1 { continue }
                        let p = lumiClamp((f - wp.f0) / (wp.f1 - wp.f0), 0, 1)
                        let ep = easeOutCubic(p)
                        let px = cx + lerpF(wp.x0, wp.x1, ep) * s
                        let py = apexY + lerpF(wp.y0, wp.y1, ep) * s
                        let ang = atan2f(wp.y1 - wp.y0, wp.x1 - wp.x0)
                        let sc: Float = p < 0.14 ? lerpF(0.65, 1, p / 0.14) : (p < 0.78 ? 1 : lerpF(1, 0, (p - 0.78) / 0.22))
                        drawWhitePetalPath(
                            cg, lx: &cache.bufLX, ly: &cache.bufLY, rx: &cache.bufRX, ry: &cache.bufRY,
                            cx: px, cy: py, angleRad: ang,
                            len: wp.len * (0.55 + 0.45 * sc) * s, thick: wp.thick * sc * s, sag: wp.sag * sc * s, color: wp.c
                        )
                    }

                    for kp in flareKeyedWhitePetals {
                        if f < kp.f0 || f > kp.f1 { continue }
                        let px = cx + sampleKeys(f, kp.xKeys) * s
                        let py = apexY + sampleKeys(f, kp.yKeys) * s
                        let len = sampleKeys(f, kp.lenKeys) * s
                        let thk = sampleKeys(f, kp.thkKeys) * s
                        let ang = sampleKeys(f, kp.angKeys)
                        drawWhitePetalPath(
                            cg, lx: &cache.bufLX, ly: &cache.bufLY, rx: &cache.bufRX, ry: &cache.bufRY,
                            cx: px, cy: py, angleRad: ang, len: len, thick: thk, sag: kp.sag * s, color: kp.c
                        )
                    }

                    for bl in flareAuxBlades {
                        if f < bl.f0 || f > bl.f1 { continue }
                        let p = lumiClamp((f - bl.f0) / (bl.f1 - bl.f0), 0, 1)
                        let ep = easeOutCubic(p)
                        let px = cx + lerpF(bl.x0, bl.x1, ep) * s
                        let py = confettiCenterY + lerpF(bl.y0, bl.y1, ep) * s
                        let ang = atan2f(bl.y1 - bl.y0, bl.x1 - bl.x0)
                        let sc: Float = p < 0.14 ? lerpF(0.76, 1, p / 0.14) : (p < 0.70 ? 1 : lerpF(1, 0, (p - 0.70) / 0.30))
                        drawTaperedBladePath(
                            cg, lx: &cache.bufLX, ly: &cache.bufLY, rx: &cache.bufRX, ry: &cache.bufRY,
                            cx: px, cy: py, angleRad: ang,
                            len: bl.len * (0.50 + 0.50 * sc) * s, thick: bl.thick * sc * s, sag: bl.sag * sc * s,
                            color: mapFlameColor(flame, bl.c)
                        )
                    }

                    for kb in flareKeyedHeroBlades {
                        if f < kb.f0 || f > kb.f1 { continue }
                        let px = mapX(sampleKeys(f, kb.xKeys))
                        let py = mapY(sampleKeys(f, kb.yKeys))
                        let len = sampleKeys(f, kb.lenKeys) * s
                        let thk = sampleKeys(f, kb.thkKeys) * s
                        let ang = sampleKeys(f, kb.angKeys)
                        let hl = len * 0.5
                        let ca = cosf(ang)
                        let sa = sinf(ang)
                        drawSmoothCapsulePath(
                            cg, lx: &cache.bufLX, ly: &cache.bufLY, rx: &cache.bufRX, ry: &cache.bufRY,
                            x0: px - ca * hl, y0: py - sa * hl, x1: px + ca * hl, y1: py + sa * hl,
                            sag: kb.sag * s, maxThick: thk, color: mapFlameColor(flame, kb.c)
                        )
                    }

                    if f >= 48.55 && f < 52.45 {
                        let x0 = mapX(sampleKeys(f, keysStickX0))
                        let y0 = mapY(sampleKeys(f, keysStickY0))
                        let x1 = mapX(sampleKeys(f, keysStickX1))
                        let y1 = mapY(sampleKeys(f, keysStickY1))
                        let thk = sampleKeys(f, keysStickThk) * s
                        let sag = sampleKeys(f, keysStickSag) * s
                        drawSmoothCapsulePath(
                            cg, lx: &cache.bufLX, ly: &cache.bufLY, rx: &cache.bufRX, ry: &cache.bufRY,
                            x0: x0, y0: y0, x1: x1, y1: y1, sag: sag, maxThick: thk, color: flame.outer
                        )
                        if f < 50.6 {
                            let sqSc: Float = f < 50.0 ? 1 : lerpF(1, 0, (f - 50.0) / 0.6)
                            let dotX = mapX(sampleKeys(f, keysStickDotX))
                            let dotY = mapY(sampleKeys(f, keysStickDotY))
                            drawFlareRoundedSquare(cg, cx: dotX, cy: dotY, size: 14.0 * sqSc * s, color: flame.outer, rotDeg: 0.45 * 180 / .pi)
                        }
                    }

                    for sq in flareConfetti {
                        if f < sq.f0 || f > sq.f1 { continue }
                        let p = lumiClamp((f - sq.f0) / (sq.f1 - sq.f0), 0, 1)
                        let ep = easeOutCubic(p)
                        let sx = cx + lerpF(sq.x0, sq.x1, ep) * s
                        let sy = confettiCenterY + lerpF(sq.y0, sq.y1, ep) * s
                        let sc: Float = p < 0.12 ? lerpF(0.70, 1, p / 0.12) : (p < 0.74 ? 1 : lerpF(1, 0, (p - 0.74) / 0.26))
                        drawFlareRoundedSquare(cg, cx: sx, cy: sy, size: sq.s * sc * s, color: mapFlameColor(flame, sq.c), rotDeg: lerpF(sq.rot0, sq.rot1, p) * 180 / .pi)
                    }
                }

                // 6 wavy side rays
                let rayTrim: Float = calm ? 0 : easeOutCubic(lumiClamp((f - 60.5) / 8.5, 0, 1)) * replayKeep
                let rayDissipate: Float = calm ? 1 : smoothstep(lumiClamp((f - 100.0) / 9.0, 0, 1))
                let rayFade = 0.72 * (1 - rayDissipate)
                if rayTrim > 0.01 && rayFade > 0.01 {
                    let rayBase = LumiARGB.lerp(
                        LumiARGB.lerp(flame.soft, .angerCoral, calm ? 0 : physics.irritatedBeamW),
                        .gloomBlue,
                        calm ? 0 : physics.sadBeamW
                    )
                    let rayTone = rayBase.withAlpha((0.62 - 0.30 * (calm ? 0 : physics.sadBeamW)) * beamAlpha * rayFade)
                    let waveTime: Float = calm ? 0 : physics.clock
                    let rays = cache.rays
                    cg.saveGState()
                    cg.setStrokeColor(rayTone.cgColor)
                    cg.setLineWidth(CGFloat(max(1.7 * s, 1.3)))
                    cg.setLineCap(.round)
                    cg.setLineJoin(.round)
                    var ri = 0
                    var rIdx = 0
                    while ri < rays.count {
                        let x0 = rays[ri]; let y0 = rays[ri + 1]
                        let dx = rays[ri + 2] - x0; let dy = rays[ri + 3] - y0
                        let len = max(hypotf(dx, dy), 1)
                        let ux = dx / len; let uy = dy / len
                        let nx = -uy; let ny = ux
                        let drift = rayDissipate * 10 * u
                        let path = CGMutablePath()
                        let steps = 18
                        for k in 0...steps {
                            let frac = Float(k) / Float(steps)
                            let along = frac * rayTrim
                            let env = 0.28 + 0.72 * smoothstep(lumiClamp(frac / 0.35, 0, 1))
                            let wave = sinf(along * 2.15 * .pi - waveTime * 4.4 + Float(rIdx) * 1.15) * 4.2 * u * env
                            let px = x0 + dx * along + ux * drift + nx * wave
                            let py = y0 + dy * along + uy * drift + ny * wave
                            let pt = CGPoint(x: CGFloat(px), y: CGFloat(py))
                            if k == 0 { path.move(to: pt) } else { path.addLine(to: pt) }
                        }
                        cg.addPath(path)
                        cg.strokePath()
                        ri += 4
                        rIdx += 1
                    }
                    cg.restoreGState()
                }

                // 6 drifting dust motes
                if !calm && f > 61.0 && replayKeep > 0.01 {
                    let dustFade = smoothstep(lumiClamp((f - 61.0) / 13.0, 0, 1)) * replayKeep
                    let sadMute = 1 - 0.60 * physics.sadBeamW
                    let topY = h * (isLandscape ? 0.28 : 0.24)
                    let spanY = max(crownY - 18 * u - topY, 40 * u)
                    let baseMote = isDefault ? LumiARGB.beamCore : flame.core
                    let moteTint = LumiARGB.lerp(
                        LumiARGB.lerp(baseMote, .brandAmberSoft, physics.irritatedBeamW * 0.55),
                        .gloomBlue,
                        physics.sadBeamW * 0.65
                    )
                    for e in 0..<6 {
                        let speed = 0.09 + Float(e % 3) * 0.03
                        let yNorm = lumiMod(physics.emberDriftPhase * speed + Self.dustPhase[e], 1)
                        let sway = sinf(physics.clock * (0.95 + Float(e % 3) * 0.30) + Float(e) * 1.9) * domeW * 0.06
                        let mx = cx + Self.dustBaseX[e] * domeW + sway
                        let my = topY + yNorm * spanY
                        let edgeFade = smoothstep(lumiClamp(yNorm / 0.18, 0, 1)) * smoothstep(lumiClamp((1 - yNorm) / 0.22, 0, 1))
                        let ea = edgeFade * dustFade * beamAlpha * sadMute * 0.48
                        if ea > 0.01 {
                            let r = CGFloat((1.5 + Float(e % 3) * 0.55) * u)
                            cg.setFillColor(moteTint.withAlpha(ea).cgColor)
                            cg.fillEllipse(in: CGRect(x: CGFloat(mx) - r, y: CGFloat(my) - r, width: r * 2, height: r * 2))
                        }
                    }
                }

                if exitNow > 0 {
                    cg.endTransparencyLayer()
                    cg.restoreGState()
                }

                // LAYER 4: Lumi character rig
                let shakePx: Float = (!calm && physics.shakeTimer > 0)
                    ? sinf(physics.clock * 58) * (6.5 * u) * lumiClamp(physics.shakeTimer / 0.42, 0, 1)
                    : 0
                let leanXPx: Float = calm ? 0 : (physics.leanX * 12 * u) + shakePx + physics.playX * art.unit
                let rotDeg: Float = calm ? 0 : lumiClamp(
                    lumiClamp(physics.leanRot * 2.8 + pose.tilt + physics.moodTiltDeg, -8, 8) + physics.playLean,
                    -14, 14
                )

                hit.x = cx + leanXPx
                hit.top = liveCrownTopY
                hit.rx = domeW * 0.5 * totalSX
                hit.ry = domeH * totalSY

                if !headwear.coversWick {
                    pose.wickDy += physics.playWick
                    if !calm {
                        let turn = rotDeg * .pi / 180
                        physics.tuft.follow(
                            now: physics.clock,
                            cx: leanXPx / art.unit + 81 * totalSY * sinf(turn),
                            cy: introOffsetY / art.unit - 81 * totalSY * cosf(turn),
                            loose: 1
                        )
                        pose.trail(physics.tuft)
                    }
                }
                pose.puff += 0.29 * physics.petting.stroke
                let starShown = t > LumiFlarePose.reveal && replayKeep > 0
                if starShown {
                    pose.placeStar(
                        t, cx: cx, apex: apexY, scale: s, unit: art.unit, lift: headwear.liftAt(totalSY),
                        bodyX: cx + leanXPx, bodyY: baseY + introOffsetY, bodySX: totalSX, bodySY: totalSY, rotation: rotDeg,
                        play: physics.star
                    )
                }
                hit.starX = pose.starX
                hit.starY = pose.starY
                hit.starR = (!calm && physics.starThere) ? physics.star.reach * art.unit : 0
                bodyLight.top = pose.litTop
                bodyLight.all = pose.litAll
                bodyLight.near = pose.litNear
                if pose.litNear > 0 {
                    bodyLight.place(x: (pose.starX - cx - leanXPx) / art.unit, y: (pose.starY - baseY - introOffsetY) / art.unit)
                }

                cg.saveGState()
                cg.translateBy(x: CGFloat(leanXPx), y: CGFloat(introOffsetY))
                cg.translateBy(x: CGFloat(cx), y: CGFloat(baseY))
                cg.rotate(by: CGFloat(rotDeg) * .pi / 180)
                cg.scaleBy(x: CGFloat(totalSX), y: CGFloat(totalSY))
                cg.translateBy(x: CGFloat(-cx), y: CGFloat(-baseY))

                let live: Float = calm ? 0 : physics.live(smoothstep((t - 3.84) / 0.89))
                let faceDx = (physics.faceX * 14 * u + physics.playFaceX * art.unit) * live
                let faceDy = lerpF(
                    5 * LumiFlarePose.gaze(t) * art.unit,
                    (physics.faceY * 12.5 * (1 - physics.mood.sad.lift) - 3.5 * physics.mood.height) * u + physics.mood.drop * art.unit,
                    live
                ) + (pose.faceY + physics.playFaceY) * art.unit

                art.drawFlareBody(cg, pose: pose, calm: calm, faceOffset: faceDy / art.unit, sx: totalSX, sy: totalSY, scene: bodyLight)
                cg.saveGState()
                cg.translateBy(x: CGFloat(faceDx), y: CGFloat(look.faceOffsetY(faceDy, unit: art.unit)))
                art.drawStageFace(
                    cg,
                    physics: calm ? nil : physics,
                    cheeks: pose.cheeks,
                    lids: pose.lids,
                    joy: pose.joy,
                    wonder: pose.wonder,
                    blink: physics.blinkClose,
                    startled: pose.startled,
                    bye: LumiGoodbye.joy(leaving),
                    eyeDx: calm ? 0 : physics.eyeDx(live: live),
                    eyeDy: calm ? 0 : physics.eyeDy(live: live, lead: LumiFlarePose.lead(t))
                )
                if look.hasGlasses { art.drawGlasses(cg) }
                cg.restoreGState()
                cg.restoreGState()

                // Landing star
                if starShown {
                    if leaving <= 0 { physics.starStays = seat }
                    let starAlpha = replayKeep * lerpF(fade, 1, physics.starStays)
                    let fall = LumiGoodbye.duck(leaving) * physics.star.lift * art.unit
                    cg.saveGState()
                    cg.translateBy(x: CGFloat(pose.starX), y: CGFloat(pose.starY + fall))
                    if pose.flash > 0, let revealGrad = cache.revealGlow {
                        cg.saveGState()
                        cg.setAlpha(CGFloat(lumiClamp(0.34 * pose.flash * starAlpha, 0, 1)))
                        cg.drawRadialGradient(
                            revealGrad,
                            startCenter: .zero,
                            startRadius: 0,
                            endCenter: .zero,
                            endRadius: CGFloat(106 * s),
                            options: []
                        )
                        cg.restoreGState()
                    }
                    cg.rotate(by: CGFloat(pose.angle) * .pi / 180)
                    cg.scaleBy(x: CGFloat(pose.radius / pose.stretch), y: CGFloat(pose.radius * pose.stretch))
                    let tint = LumiARGB.lerp(starStart, starEnd, pose.warmth)
                    art.drawStarShape(cg, color: tint, alpha: starAlpha)
                    cg.restoreGState()
                }
            }
        }
    }
}

// MARK: - CoreGraphics Flare Primitives

private func drawFlareStar(_ cg: CGContext, cx: Float, cy: Float, r: Float, color: LumiARGB, rotDeg: Float, fatness: Float) {
    guard r > 0.5 else { return }
    let inner = r * fatness
    let path = CGMutablePath()
    for i in 0..<8 {
        let a = Float(i) * .pi / 4
        let rad = (i % 2 == 0) ? r : inner
        let pt = CGPoint(x: CGFloat(cx + cosf(a) * rad), y: CGFloat(cy + sinf(a) * rad))
        if i == 0 { path.move(to: pt) } else { path.addLine(to: pt) }
    }
    path.closeSubpath()
    cg.saveGState()
    if rotDeg != 0 {
        cg.translateBy(x: CGFloat(cx), y: CGFloat(cy))
        cg.rotate(by: CGFloat(rotDeg) * .pi / 180)
        cg.translateBy(x: CGFloat(-cx), y: CGFloat(-cy))
    }
    cg.setFillColor(color.cgColor)
    cg.addPath(path)
    cg.fillPath()
    cg.restoreGState()
}

private func drawFlareRoundedSquare(_ cg: CGContext, cx: Float, cy: Float, size: Float, color: LumiARGB, rotDeg: Float) {
    guard size > 1.0 else { return }
    let half = CGFloat(size * 0.5)
    let radius = CGFloat(size * 0.18)
    let rect = CGRect(x: -half, y: -half, width: CGFloat(size), height: CGFloat(size))
    cg.saveGState()
    cg.translateBy(x: CGFloat(cx), y: CGFloat(cy))
    cg.rotate(by: CGFloat(rotDeg) * .pi / 180)
    cg.setFillColor(color.cgColor)
    cg.addPath(CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil))
    cg.fillPath()
    cg.restoreGState()
}

private func drawWhitePetalPath(
    _ cg: CGContext, lx: inout [Float], ly: inout [Float], rx: inout [Float], ry: inout [Float],
    cx: Float, cy: Float, angleRad: Float, len: Float, thick: Float, sag: Float, color: LumiARGB
) {
    guard len > 4, thick > 1.5 else { return }
    let hl = len * 0.5
    let steps = 16
    for i in 0...steps {
        let u = Float(i) / Float(steps)
        let x = lerpF(-hl, hl, u)
        let y = 4 * u * (1 - u) * sag
        let dx = len
        let dy = 4 * (1 - 2 * u) * sag
        let inv = 1 / max(hypotf(dx, dy), 0.001)
        let nx = -dy * inv
        let ny = dx * inv
        let hw = thick * 0.5 * powf(max(sinf(u * .pi), 0), 0.68)
        lx[i] = x + nx * hw; ly[i] = y + ny * hw
        rx[i] = x - nx * hw; ry[i] = y - ny * hw
    }
    let path = CGMutablePath()
    path.move(to: CGPoint(x: CGFloat(lx[0]), y: CGFloat(ly[0])))
    for i in 1...steps { path.addLine(to: CGPoint(x: CGFloat(lx[i]), y: CGFloat(ly[i]))) }
    for i in stride(from: steps, through: 0, by: -1) { path.addLine(to: CGPoint(x: CGFloat(rx[i]), y: CGFloat(ry[i]))) }
    path.closeSubpath()
    cg.saveGState()
    cg.translateBy(x: CGFloat(cx), y: CGFloat(cy))
    cg.rotate(by: CGFloat(angleRad))
    cg.setFillColor(color.cgColor)
    cg.addPath(path)
    cg.fillPath()
    cg.restoreGState()
}

private func drawTaperedBladePath(
    _ cg: CGContext, lx: inout [Float], ly: inout [Float], rx: inout [Float], ry: inout [Float],
    cx: Float, cy: Float, angleRad: Float, len: Float, thick: Float, sag: Float, color: LumiARGB
) {
    guard len > 4, thick > 1.8 else { return }
    let hl = len * 0.5
    let steps = 16
    for i in 0...steps {
        let u = Float(i) / Float(steps)
        let x = lerpF(-hl, hl, u)
        let y = 4 * u * (1 - u) * sag
        let dx = len
        let dy = 4 * (1 - 2 * u) * sag
        let inv = 1 / max(hypotf(dx, dy), 0.001)
        let nx = -dy * inv
        let ny = dx * inv
        let prof: Float
        if u < 0.72 {
            prof = powf(u / 0.72, 0.64)
        } else {
            let capU = (u - 0.72) / 0.28
            prof = sqrtf(max(1 - capU * capU, 0))
        }
        let hw = thick * 0.5 * prof
        lx[i] = x + nx * hw; ly[i] = y + ny * hw
        rx[i] = x - nx * hw; ry[i] = y - ny * hw
    }
    let path = CGMutablePath()
    path.move(to: CGPoint(x: CGFloat(lx[0]), y: CGFloat(ly[0])))
    for i in 1...steps { path.addLine(to: CGPoint(x: CGFloat(lx[i]), y: CGFloat(ly[i]))) }
    for i in stride(from: steps, through: 0, by: -1) { path.addLine(to: CGPoint(x: CGFloat(rx[i]), y: CGFloat(ry[i]))) }
    path.closeSubpath()
    cg.saveGState()
    cg.translateBy(x: CGFloat(cx), y: CGFloat(cy))
    cg.rotate(by: CGFloat(angleRad))
    cg.setFillColor(color.cgColor)
    cg.addPath(path)
    cg.fillPath()
    cg.restoreGState()
}

private func drawSmoothCapsulePath(
    _ cg: CGContext, lx: inout [Float], ly: inout [Float], rx: inout [Float], ry: inout [Float],
    x0: Float, y0: Float, x1: Float, y1: Float, sag: Float, maxThick: Float, color: LumiARGB
) {
    let dx = x1 - x0
    let dy = y1 - y0
    let len = hypotf(dx, dy)
    guard len >= 8, maxThick >= 2 else { return }
    let px = -dy / len
    let py = dx / len
    let rStart = min(maxThick * 0.25, len * 0.16)
    let rEnd = min(maxThick * 0.50, len * 0.28)
    let u0 = rStart / len
    let u1 = 1 - rEnd / len
    let steps = 32
    let capSteps = 12

    for i in 0...steps {
        let t = Float(i) / Float(steps)
        let u = lerpF(u0, u1, t)
        let bx = lerpF(x0, x1, u) + px * (4 * u * (1 - u) * sag)
        let by = lerpF(y0, y1, u) + py * (4 * u * (1 - u) * sag)
        let tx = dx + px * (4 * (1 - 2 * u) * sag)
        let ty = dy + py * (4 * (1 - 2 * u) * sag)
        let inv = 1 / max(hypotf(tx, ty), 0.001)
        let nx = -ty * inv
        let ny = tx * inv
        let hw = lerpF(rStart, rEnd, powf(t, 0.72))
        lx[i] = bx + nx * hw; ly[i] = by + ny * hw
        rx[i] = bx - nx * hw; ry[i] = by - ny * hw
    }

    let path = CGMutablePath()
    path.move(to: CGPoint(x: CGFloat(lx[0]), y: CGFloat(ly[0])))
    for i in 1...steps { path.addLine(to: CGPoint(x: CGFloat(lx[i]), y: CGFloat(ly[i]))) }

    // Semicircular arc at leading end (u = u1)
    do {
        let bx = lerpF(x0, x1, u1) + px * (4 * u1 * (1 - u1) * sag)
        let by = lerpF(y0, y1, u1) + py * (4 * u1 * (1 - u1) * sag)
        let tx0 = dx + px * (4 * (1 - 2 * u1) * sag)
        let ty0 = dy + py * (4 * (1 - 2 * u1) * sag)
        let inv = 1 / max(hypotf(tx0, ty0), 0.001)
        let tx = tx0 * inv; let ty = ty0 * inv; let nx = -ty; let ny = tx
        for i in 1..<capSteps {
            let th = (Float(i) / Float(capSteps)) * .pi
            let cn = cosf(th); let ct = sinf(th)
            path.addLine(to: CGPoint(x: CGFloat(bx + (nx * cn + tx * ct) * rEnd), y: CGFloat(by + (ny * cn + ty * ct) * rEnd)))
        }
    }

    for i in stride(from: steps, through: 0, by: -1) { path.addLine(to: CGPoint(x: CGFloat(rx[i]), y: CGFloat(ry[i]))) }

    // Semicircular arc at trailing end (u = u0)
    do {
        let bx = lerpF(x0, x1, u0) + px * (4 * u0 * (1 - u0) * sag)
        let by = lerpF(y0, y1, u0) + py * (4 * u0 * (1 - u0) * sag)
        let tx0 = dx + px * (4 * (1 - 2 * u0) * sag)
        let ty0 = dy + py * (4 * (1 - 2 * u0) * sag)
        let inv = 1 / max(hypotf(tx0, ty0), 0.001)
        let tx = tx0 * inv; let ty = ty0 * inv; let nx = -ty; let ny = tx
        for i in 1..<capSteps {
            let th = (Float(i) / Float(capSteps)) * .pi
            let cn = -cosf(th); let ct = -sinf(th)
            path.addLine(to: CGPoint(x: CGFloat(bx + (nx * cn + tx * ct) * rStart), y: CGFloat(by + (ny * cn + ty * ct) * rStart)))
        }
    }

    path.closeSubpath()
    cg.setFillColor(color.cgColor)
    cg.addPath(path)
    cg.fillPath()
}
