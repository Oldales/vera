import CoreGraphics
import Foundation
import SwiftUI

// Core math, color and SVG path helpers shared by Lumi's vector artwork and motion physics.
// Uses explicit CGColor in sRGB for Lumi's character model-sheet paints so UI chrome stays bound to Dx.*.

func lerpF(_ a: Float, _ b: Float, _ t: Float) -> Float {
    a + (b - a) * t
}

func lumiClamp(_ value: Float, _ lo: Float, _ hi: Float) -> Float {
    min(max(value, lo), hi)
}

func smoothstep(_ t: Float) -> Float {
    let c = lumiClamp(t, 0, 1)
    return c * c * (3 - 2 * c)
}

func easeOutBack(_ t: Float) -> Float {
    let c = lumiClamp(t, 0, 1)
    let c1: Float = 1.70158
    let c3 = c1 + 1
    let m = c - 1
    return 1 + c3 * m * m * m + c1 * m * m
}

func easeOutCubic(_ t: Float) -> Float {
    let c = 1 - lumiClamp(t, 0, 1)
    return 1 - c * c * c
}

func moveToward(_ current: Float, _ target: Float, _ maxDelta: Float) -> Float {
    if current < target { return min(current + maxDelta, target) }
    if current > target { return max(current - maxDelta, target) }
    return target
}

/** Euclidean modulo matching Kotlin's `Float.mod(m)`: always in `[0, m)` for positive `m`. */
func lumiMod(_ x: Float, _ m: Float) -> Float {
    let r = x.truncatingRemainder(dividingBy: m)
    return r < 0 ? r + m : r
}

/** An sRGB ARGB colour from Lumi's model sheet, convertible to CGColor for CoreGraphics drawing. */
struct LumiARGB: Hashable, Sendable {
    let argb: UInt32

    init(_ argb: UInt32) {
        self.argb = argb
    }

    init(rgb: UInt32, alpha: UInt8 = 0xFF) {
        self.argb = (UInt32(alpha) << 24) | (rgb & 0x00FF_FFFF)
    }

    var alphaByte: UInt8 { UInt8((argb >> 24) & 0xFF) }
    var redByte: UInt8 { UInt8((argb >> 16) & 0xFF) }
    var greenByte: UInt8 { UInt8((argb >> 8) & 0xFF) }
    var blueByte: UInt8 { UInt8(argb & 0xFF) }
    var rgb: UInt32 { argb & 0x00FF_FFFF }

    var alpha: Float { Float(alphaByte) / 255 }

    func withAlpha(_ fraction: Float) -> LumiARGB {
        let a = UInt8(lumiClamp(fraction, 0, 1) * 255 + 0.5)
        return LumiARGB(rgb: rgb, alpha: a)
    }

    func scaledAlpha(_ factor: Float) -> LumiARGB {
        let a = UInt8(lumiClamp(alpha * factor, 0, 1) * 255 + 0.5)
        return LumiARGB(rgb: rgb, alpha: a)
    }

    static func lerp(_ a: LumiARGB, _ b: LumiARGB, _ t: Float) -> LumiARGB {
        let k = lumiClamp(t, 0, 1)
        func ch(_ u: UInt8, _ v: UInt8) -> UInt8 {
            UInt8(lumiClamp(Float(u) + (Float(v) - Float(u)) * k, 0, 255).rounded())
        }
        return LumiARGB(
            (UInt32(ch(a.alphaByte, b.alphaByte)) << 24)
            | (UInt32(ch(a.redByte, b.redByte)) << 16)
            | (UInt32(ch(a.greenByte, b.greenByte)) << 8)
            | UInt32(ch(a.blueByte, b.blueByte))
        )
    }

    static let sRGBSpace: CGColorSpace = CGColorSpace(name: CGColorSpace.sRGB) ?? CGColorSpaceCreateDeviceRGB()

    var cgColor: CGColor {
        let components: [CGFloat] = [
            CGFloat(redByte) / 255,
            CGFloat(greenByte) / 255,
            CGFloat(blueByte) / 255,
            CGFloat(alphaByte) / 255,
        ]
        return CGColor(colorSpace: Self.sRGBSpace, components: components)!
    }

    var swiftUIColor: Color {
        Color(cgColor: cgColor)
    }

    // Model sheet & DESIGN.md Lumi tokens
    static let ground = LumiARGB(0xFF09_090B)
    static let ivory = LumiARGB(0xFFF4_F1EA)
    static let amber = LumiARGB(0xFFE5_A93C)
    static let brandAmberSoft = LumiARGB(0xFFE5_B567)
    static let brandCopper = LumiARGB(0xFFDF_863A)
    static let amberDim = amber.withAlpha(0.35)
    static let eye = LumiARGB(0xFF0E_0E12)
    static let blush = LumiARGB(0xFFE6_8A7E)
    static let beamCore = LumiARGB(0xFFFF_F4D2)
    static let errorAmber = LumiARGB(0xFFA6_8854)
    static let errorCopper = LumiARGB(0xFF6B_5233)
    static let angerCoral = LumiARGB(0xFFE0_6B5E)
    static let gloomBlue = LumiARGB(0xFF7F_A3C7)
    static let muted = LumiARGB(0xFF9E_9EA9)
    static let pureWhite = LumiARGB(0xFFFF_FFFF)
    static let pureBlack = LumiARGB(0xFF00_0000)
}

/** Exact CubicBezier(0.16, 1, 0.3, 1) curve matching `VeraMotion.out` and Android's `VeraMotion.EaseOut`. */
func lumiEaseOutCurve(_ fraction: Float) -> Float {
    let x = lumiClamp(fraction, 0, 1)
    if x <= 0 { return 0 }
    if x >= 1 { return 1 }
    // Solve B_x(u) = x for u in [0, 1] with control points (0.16, 1.0) and (0.30, 1.0)
    let x1: Double = 0.16
    let x2: Double = 0.30
    let target = Double(x)
    var lo: Double = 0
    var hi: Double = 1
    var u = target
    for _ in 0..<18 {
        let inv = 1 - u
        let bx = 3 * inv * inv * u * x1 + 3 * inv * u * u * x2 + u * u * u
        if abs(bx - target) < 1e-6 { break }
        if bx < target { lo = u } else { hi = u }
        u = 0.5 * (lo + hi)
    }
    let inv = 1 - u
    // y1 = 1.0, y2 = 1.0 => B_y(u) = 3*(1-u)^2*u + 3*(1-u)*u^2 + u^3 = 1 - (1-u)^3
    return Float(1 - inv * inv * inv)
}

/**
 * Parses SVG path data (`M/m`, `L/l`, `H/h`, `V/v`, `C/c`, `S/s`, `Q/q`, `T/t`, `A/a`, `Z/z`) into a `CGPath`,
 * matching Android's `PathParser` for all `LumiArtwork` and `LumiCostume` shapes.
 */
enum LumiSVGPath {
    static func parse(_ data: String) -> CGPath {
        let path = CGMutablePath()
        let bytes = Array(data.utf8)
        let count = bytes.count
        var i = 0

        func skipSep() {
            while i < count {
                let c = bytes[i]
                if c == 0x20 || c == 0x09 || c == 0x0A || c == 0x0D || c == 0x2C { i += 1 } else { break }
            }
        }

        func isCommand(_ c: UInt8) -> Bool {
            (c >= 0x41 && c <= 0x5A) || (c >= 0x61 && c <= 0x7A)
        }

        func nextNumber() -> CGFloat? {
            skipSep()
            guard i < count else { return nil }
            let start = i
            if bytes[i] == 0x2B || bytes[i] == 0x2D { i += 1 }
            var sawDigit = false
            while i < count && bytes[i] >= 0x30 && bytes[i] <= 0x39 { sawDigit = true; i += 1 }
            if i < count && bytes[i] == 0x2E {
                i += 1
                while i < count && bytes[i] >= 0x30 && bytes[i] <= 0x39 { sawDigit = true; i += 1 }
            }
            guard sawDigit else { i = start; return nil }
            if i < count && (bytes[i] == 0x65 || bytes[i] == 0x45) {
                let expStart = i
                i += 1
                if i < count && (bytes[i] == 0x2B || bytes[i] == 0x2D) { i += 1 }
                var expDigits = false
                while i < count && bytes[i] >= 0x30 && bytes[i] <= 0x39 { expDigits = true; i += 1 }
                if !expDigits { i = expStart }
            }
            guard let text = String(bytes: bytes[start..<i], encoding: .utf8), let val = Double(text) else {
                i = start
                return nil
            }
            return CGFloat(val)
        }

        func nextFlag() -> Bool? {
            skipSep()
            guard i < count else { return nil }
            if bytes[i] == 0x30 { i += 1; return false }
            if bytes[i] == 0x31 { i += 1; return true }
            return nil
        }

        var cmd: UInt8 = 0
        var cx: CGFloat = 0
        var cy: CGFloat = 0
        var sx: CGFloat = 0
        var sy: CGFloat = 0
        var lastCtrlX: CGFloat = 0
        var lastCtrlY: CGFloat = 0
        var lastCmd: UInt8 = 0

        while true {
            skipSep()
            if i >= count { break }
            if isCommand(bytes[i]) {
                cmd = bytes[i]
                i += 1
            } else if cmd == 0 {
                break
            }

            switch cmd {
            case 0x4D, 0x6D: // M, m
                guard let x = nextNumber(), let y = nextNumber() else { cmd = 0; continue }
                let rel = cmd == 0x6D
                cx = rel ? cx + x : x
                cy = rel ? cy + y : y
                sx = cx; sy = cy
                path.move(to: CGPoint(x: cx, y: cy))
                lastCtrlX = cx; lastCtrlY = cy; lastCmd = cmd
                // Subsequent pairs after M/m are implicit L/l
                cmd = rel ? 0x6C : 0x4C

            case 0x4C, 0x6C: // L, l
                guard let x = nextNumber(), let y = nextNumber() else { cmd = 0; continue }
                let rel = cmd == 0x6C
                cx = rel ? cx + x : x
                cy = rel ? cy + y : y
                path.addLine(to: CGPoint(x: cx, y: cy))
                lastCtrlX = cx; lastCtrlY = cy; lastCmd = cmd

            case 0x48, 0x68: // H, h
                guard let x = nextNumber() else { cmd = 0; continue }
                cx = (cmd == 0x68) ? cx + x : x
                path.addLine(to: CGPoint(x: cx, y: cy))
                lastCtrlX = cx; lastCtrlY = cy; lastCmd = cmd

            case 0x56, 0x76: // V, v
                guard let y = nextNumber() else { cmd = 0; continue }
                cy = (cmd == 0x76) ? cy + y : y
                path.addLine(to: CGPoint(x: cx, y: cy))
                lastCtrlX = cx; lastCtrlY = cy; lastCmd = cmd

            case 0x43, 0x63: // C, c
                guard let x1 = nextNumber(), let y1 = nextNumber(),
                      let x2 = nextNumber(), let y2 = nextNumber(),
                      let x = nextNumber(), let y = nextNumber() else { cmd = 0; continue }
                let rel = cmd == 0x63
                let c1x = rel ? cx + x1 : x1, c1y = rel ? cy + y1 : y1
                let c2x = rel ? cx + x2 : x2, c2y = rel ? cy + y2 : y2
                let ex = rel ? cx + x : x, ey = rel ? cy + y : y
                path.addCurve(to: CGPoint(x: ex, y: ey), control1: CGPoint(x: c1x, y: c1y), control2: CGPoint(x: c2x, y: c2y))
                lastCtrlX = c2x; lastCtrlY = c2y; cx = ex; cy = ey; lastCmd = cmd

            case 0x53, 0x73: // S, s
                guard let x2 = nextNumber(), let y2 = nextNumber(),
                      let x = nextNumber(), let y = nextNumber() else { cmd = 0; continue }
                let rel = cmd == 0x73
                let reflect = lastCmd == 0x43 || lastCmd == 0x63 || lastCmd == 0x53 || lastCmd == 0x73
                let c1x = reflect ? 2 * cx - lastCtrlX : cx
                let c1y = reflect ? 2 * cy - lastCtrlY : cy
                let c2x = rel ? cx + x2 : x2, c2y = rel ? cy + y2 : y2
                let ex = rel ? cx + x : x, ey = rel ? cy + y : y
                path.addCurve(to: CGPoint(x: ex, y: ey), control1: CGPoint(x: c1x, y: c1y), control2: CGPoint(x: c2x, y: c2y))
                lastCtrlX = c2x; lastCtrlY = c2y; cx = ex; cy = ey; lastCmd = cmd

            case 0x51, 0x71: // Q, q
                guard let x1 = nextNumber(), let y1 = nextNumber(),
                      let x = nextNumber(), let y = nextNumber() else { cmd = 0; continue }
                let rel = cmd == 0x71
                let c1x = rel ? cx + x1 : x1, c1y = rel ? cy + y1 : y1
                let ex = rel ? cx + x : x, ey = rel ? cy + y : y
                path.addQuadCurve(to: CGPoint(x: ex, y: ey), control: CGPoint(x: c1x, y: c1y))
                lastCtrlX = c1x; lastCtrlY = c1y; cx = ex; cy = ey; lastCmd = cmd

            case 0x54, 0x74: // T, t
                guard let x = nextNumber(), let y = nextNumber() else { cmd = 0; continue }
                let rel = cmd == 0x74
                let reflect = lastCmd == 0x51 || lastCmd == 0x71 || lastCmd == 0x54 || lastCmd == 0x74
                let c1x = reflect ? 2 * cx - lastCtrlX : cx
                let c1y = reflect ? 2 * cy - lastCtrlY : cy
                let ex = rel ? cx + x : x, ey = rel ? cy + y : y
                path.addQuadCurve(to: CGPoint(x: ex, y: ey), control: CGPoint(x: c1x, y: c1y))
                lastCtrlX = c1x; lastCtrlY = c1y; cx = ex; cy = ey; lastCmd = cmd

            case 0x41, 0x61: // A, a (SVG elliptical arc, W3C F.6.5/F.6.6)
                guard let rxIn = nextNumber(), let ryIn = nextNumber(),
                      let rotDeg = nextNumber(),
                      let largeArc = nextFlag(), let sweep = nextFlag(),
                      let x = nextNumber(), let y = nextNumber() else { cmd = 0; continue }
                let rel = cmd == 0x61
                let ex = rel ? cx + x : x, ey = rel ? cy + y : y
                addSvgArc(to: path, from: CGPoint(x: cx, y: cy), to: CGPoint(x: ex, y: ey),
                          rx: abs(rxIn), ry: abs(ryIn), xAxisRotationDeg: rotDeg, largeArc: largeArc, sweep: sweep)
                lastCtrlX = ex; lastCtrlY = ey; cx = ex; cy = ey; lastCmd = cmd

            case 0x5A, 0x7A: // Z, z
                path.closeSubpath()
                cx = sx; cy = sy; lastCtrlX = sx; lastCtrlY = sy; lastCmd = cmd
                cmd = 0

            default:
                cmd = 0
            }
        }
        return path
    }

    /** W3C SVG 1.1 F.6.5 / F.6.6 endpoint-to-center arc conversion using cubic segments (<= 90 deg each). */
    private static func addSvgArc(
        to path: CGMutablePath, from p0: CGPoint, to p1: CGPoint,
        rx rxIn: CGFloat, ry ryIn: CGFloat, xAxisRotationDeg: CGFloat, largeArc: Bool, sweep: Bool
    ) {
        if p0 == p1 { return }
        if rxIn == 0 || ryIn == 0 {
            path.addLine(to: p1)
            return
        }
        let phi = xAxisRotationDeg * .pi / 180
        let cosPhi = cos(phi)
        let sinPhi = sin(phi)

        let dx2 = (p0.x - p1.x) * 0.5
        let dy2 = (p0.y - p1.y) * 0.5
        let x1p = cosPhi * dx2 + sinPhi * dy2
        let y1p = -sinPhi * dx2 + cosPhi * dy2

        var rx = rxIn
        var ry = ryIn
        let rxSq = rx * rx
        let rySq = ry * ry
        let x1pSq = x1p * x1p
        let y1pSq = y1p * y1p

        let lambda = x1pSq / rxSq + y1pSq / rySq
        if lambda > 1 {
            let scale = sqrt(lambda)
            rx *= scale
            ry *= scale
        }

        let rx2 = rx * rx
        let ry2 = ry * ry
        let num = max(0, rx2 * ry2 - rx2 * y1pSq - ry2 * x1pSq)
        let den = rx2 * y1pSq + ry2 * x1pSq
        let coef = (largeArc == sweep ? -1.0 : 1.0) * sqrt(den > 0 ? num / den : 0)
        let cxp = coef * (rx * y1p / ry)
        let cyp = coef * -(ry * x1p / rx)

        let cx = cosPhi * cxp - sinPhi * cyp + (p0.x + p1.x) * 0.5
        let cy = sinPhi * cxp + cosPhi * cyp + (p0.y + p1.y) * 0.5

        func vecAngle(_ ux: CGFloat, _ uy: CGFloat, _ vx: CGFloat, _ vy: CGFloat) -> CGFloat {
            let dot = ux * vx + uy * vy
            let len = sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy))
            let ratio = len > 0 ? min(max(dot / len, -1), 1) : 1
            let sign: CGFloat = (ux * vy - uy * vx) < 0 ? -1 : 1
            return sign * acos(ratio)
        }

        let ux = (x1p - cxp) / rx
        let uy = (y1p - cyp) / ry
        let vx = (-x1p - cxp) / rx
        let vy = (-y1p - cyp) / ry
        let theta1 = vecAngle(1, 0, ux, uy)
        var dTheta = vecAngle(ux, uy, vx, vy)
        if !sweep && dTheta > 0 { dTheta -= 2 * .pi }
        else if sweep && dTheta < 0 { dTheta += 2 * .pi }

        let segments = max(1, Int(ceil(abs(dTheta) / (.pi * 0.5))))
        let delta = dTheta / CGFloat(segments)
        let alpha = sin(delta) * (sqrt(4 + 3 * pow(tan(delta * 0.5), 2)) - 1) / 3

        var t = theta1
        for _ in 0..<segments {
            let tNext = t + delta
            let cosT = cos(t), sinT = sin(t)
            let cosN = cos(tNext), sinN = sin(tNext)

            let e1x = cosT - alpha * sinT
            let e1y = sinT + alpha * cosT
            let e2x = cosN + alpha * sinN
            let e2y = sinN - alpha * cosN

            func map(_ ex: CGFloat, _ ey: CGFloat) -> CGPoint {
                CGPoint(
                    x: cx + cosPhi * rx * ex - sinPhi * ry * ey,
                    y: cy + sinPhi * rx * ex + cosPhi * ry * ey
                )
            }
            path.addCurve(to: map(cosN, sinN), control1: map(e1x, e1y), control2: map(e2x, e2y))
            t = tNext
        }
    }
}
