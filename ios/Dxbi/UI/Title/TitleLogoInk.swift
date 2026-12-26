import CoreGraphics
import UIKit

// A dark logo made readable over a title's picture (VeraTitleInkRules.kt, VeraLogoTrim; TitleLogoSpec.lean).

/** How a title's logo is shown on its page */
enum TitleLogoLook: Equatable {
    /** The logo in its own colours */
    case asIs
    /** A plain dark logo painted white (faint shadow pixels dropped) */
    case painted
    /** A solid dark plate replaced by the title in white words */
    case written
}

/** A logo's ink measured on a small copy without clear margins */
struct TitleLogoInk: Equatable {
    var light: Float
    var strong: Float
    var outline: Float
    var inner: Float
    var lum: Float
    var apart: Bool

    /** Too dark to read over a title's art */
    var dark: Bool { lum < 0.10 }
    /** Letters drawn in a second colour (e.g. red on black): stays as-is */
    var edged: Bool { inner >= 0.15 }
    /** Has letters rather than only a solid dark plate */
    private var letters: Bool { outline >= 18 || apart }
    /** Shape alone spells the title and stays visible once painted white */
    var paints: Bool { letters && strong >= 0.3 }
    /** A white logo: nearly all near-white with letter shapes */
    var white: Bool { light >= 0.85 && letters }

    var look: TitleLogoLook {
        Self.decide(dark: dark, edged: edged, paints: paints)
    }

    static func decide(dark: Bool, edged: Bool, paints: Bool) -> TitleLogoLook {
        if !dark { return .asIs }
        if edged { return .asIs }
        return paints ? .painted : .written
    }

    static let measureWidth = 160
    private static let inkAlpha: UInt8 = 8
    private static let solidAlpha: UInt8 = 128
    private static let strongAlpha: UInt8 = 176
    private static let nearWhite: UInt8 = 190

    private static let linearTable: [Float] = (0..<256).map { c in
        let v = Float(c) / 255
        return v <= 0.04045 ? v / 12.92 : pow((v + 0.055) / 1.055, 2.4)
    }

    /** Pixel bounds `[left, top, right, bottom]` (right/bottom exclusive) where alpha > 8; nil if empty or margins < 2% */
    static func inkBounds(rgba: [UInt8], width w: Int, height h: Int) -> (left: Int, top: Int, right: Int, bottom: Int)? {
        guard w > 0, h > 0, rgba.count >= w * h * 4 else { return nil }
        var top = -1
        for y in 0..<h {
            let row = y * w * 4
            for x in 0..<w where rgba[row + x * 4 + 3] > inkAlpha {
                top = y
                break
            }
            if top >= 0 { break }
        }
        guard top >= 0 else { return nil }
        var bottom = top
        for y in stride(from: h - 1, through: top + 1, by: -1) {
            let row = y * w * 4
            var found = false
            for x in 0..<w where rgba[row + x * 4 + 3] > inkAlpha {
                bottom = y
                found = true
                break
            }
            if found { break }
        }
        var left = w
        var right = -1
        for y in top...bottom {
            let row = y * w * 4
            var x = 0
            while x < left && x < w {
                if rgba[row + x * 4 + 3] > inkAlpha {
                    left = x
                    break
                }
                x += 1
            }
            var rx = w - 1
            while rx > right && rx >= 0 {
                if rgba[row + rx * 4 + 3] > inkAlpha {
                    right = rx
                    break
                }
                rx -= 1
            }
            if left == 0 && right == w - 1 { break }
        }
        guard right >= 0 else { return nil }
        let outRight = right + 1
        let outBottom = bottom + 1
        let spare = max(left, top, w - outRight, h - outBottom)
        if spare * 50 < min(w, h) { return nil }
        return (left, top, outRight, outBottom)
    }

    /** Measure RGBA8888 straight-alpha (or unpremultiplied) pixels `[r,g,b,a,...]` of size `w x h` */
    static func measure(rgba: [UInt8], width w: Int, height h: Int) -> TitleLogoInk? {
        guard w > 0, h > 0, rgba.count >= w * h * 4 else { return nil }
        var lum = [Float](repeating: -1, count: w * h)
        var solid = 0
        var light = 0
        var strong = 0
        var sum: Float = 0
        for i in 0..<(w * h) {
            let base = i * 4
            let a = rgba[base + 3]
            guard a >= solidAlpha else { continue }
            let r = rgba[base]
            let g = rgba[base + 1]
            let b = rgba[base + 2]
            let l = 0.2126 * linearTable[Int(r)] + 0.7152 * linearTable[Int(g)] + 0.0722 * linearTable[Int(b)]
            lum[i] = l
            sum += l
            solid += 1
            if a >= strongAlpha { strong += 1 }
            if min(r, min(g, b)) >= nearWhite { light += 1 }
        }
        guard solid > 0 else { return nil }
        var inner = 0
        var outer = 0
        @inline(__always) func at(_ x: Int, _ y: Int) -> Float {
            (x >= 0 && x < w && y >= 0 && y < h) ? lum[y * w + x] : -1
        }
        @inline(__always) func edge(_ a: Float, _ b: Float) {
            if a < 0 && b < 0 { return }
            if a < 0 || b < 0 { outer += 1 }
            else if (max(a, b) + 0.05) / (min(a, b) + 0.05) >= 3 { inner += 1 }
        }
        for y in -2..<h {
            for x in -2..<w {
                let a = at(x, y)
                edge(a, at(x + 2, y))
                edge(a, at(x, y + 2))
            }
        }
        let n = Float(solid)
        return TitleLogoInk(
            light: Float(light) / n,
            strong: Float(strong) / n,
            outline: Float(outer) / sqrt(n),
            inner: outer > 0 ? Float(inner) / Float(outer) : 0,
            lum: sum / n,
            apart: hasTwoShapes(lum: lum, width: w, height: h, solid: solid)
        )
    }

    private static func hasTwoShapes(lum: [Float], width w: Int, height h: Int, solid: Int) -> Bool {
        var seen = [Bool](repeating: false, count: w * h)
        var stack = [Int]()
        stack.reserveCapacity(min(w * h, 1024))
        var shapes = 0
        for start in 0..<(w * h) {
            if seen[start] || lum[start] < 0 { continue }
            stack.removeAll(keepingCapacity: true)
            seen[start] = true
            stack.append(start)
            var size = 0
            while let i = stack.popLast() {
                size += 1
                let x = i % w
                if x > 0, !seen[i - 1], lum[i - 1] >= 0 { seen[i - 1] = true; stack.append(i - 1) }
                if x < w - 1, !seen[i + 1], lum[i + 1] >= 0 { seen[i + 1] = true; stack.append(i + 1) }
                if i >= w, !seen[i - w], lum[i - w] >= 0 { seen[i - w] = true; stack.append(i - w) }
                if i < w * (h - 1), !seen[i + w], lum[i + w] >= 0 { seen[i + w] = true; stack.append(i + w) }
            }
            if size * 10 >= solid {
                shapes += 1
                if shapes == 2 { return true }
            }
        }
        return false
    }

    /**
     * Paints straight-alpha RGBA pixels white while stripping soft dark shadow pixels (alpha <= 3/8 dropped,
     * matching Android's `veraPaintWhite` colour matrix: `a' = clamp(1.6 * a - 0.6 * 255, 0, 255)`).
     */
    static func paintWhite(rgba: inout [UInt8]) {
        let count = rgba.count / 4
        for i in 0..<count {
            let base = i * 4
            let a = Float(rgba[base + 3])
            let newA = max(0, min(255, Int((1.6 * a - 0.6 * 255).rounded())))
            rgba[base] = newA > 0 ? 255 : 0
            rgba[base + 1] = newA > 0 ? 255 : 0
            rgba[base + 2] = newA > 0 ? 255 : 0
            rgba[base + 3] = UInt8(newA)
        }
    }

    /** Processes a downloaded logo UIImage off the main thread: trims margins, decides look, paints white if needed */
    nonisolated static func process(_ image: UIImage) -> (look: TitleLogoLook, image: UIImage?) {
        guard let cg = image.cgImage, cg.width > 0, cg.height > 0 else { return (.asIs, image) }
        guard let fullRgba = extractRGBA(cg, width: cg.width, height: cg.height) else { return (.asIs, image) }
        let croppedCg: CGImage
        if let box = inkBounds(rgba: fullRgba, width: cg.width, height: cg.height),
           let sub = cg.cropping(to: CGRect(x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top)) {
            croppedCg = sub
        } else {
            croppedCg = cg
        }
        let mW = min(croppedCg.width, measureWidth)
        let mH = max(1, croppedCg.height * mW / max(1, croppedCg.width))
        guard let smallRgba = extractRGBA(croppedCg, width: mW, height: mH),
              let ink = measure(rgba: smallRgba, width: mW, height: mH) else {
            return (.asIs, UIImage(cgImage: croppedCg, scale: image.scale, orientation: .up))
        }
        switch ink.look {
        case .asIs:
            return (.asIs, UIImage(cgImage: croppedCg, scale: image.scale, orientation: .up))
        case .written:
            return (.written, nil)
        case .painted:
            guard var paintedRgba = extractRGBA(croppedCg, width: croppedCg.width, height: croppedCg.height) else {
                return (.painted, UIImage(cgImage: croppedCg, scale: image.scale, orientation: .up))
            }
            paintWhite(rgba: &paintedRgba)
            if let out = makeCGImage(rgba: paintedRgba, width: croppedCg.width, height: croppedCg.height) {
                return (.painted, UIImage(cgImage: out, scale: image.scale, orientation: .up))
            }
            return (.painted, UIImage(cgImage: croppedCg, scale: image.scale, orientation: .up))
        }
    }

    private nonisolated static func extractRGBA(_ cg: CGImage, width w: Int, height h: Int) -> [UInt8]? {
        var bytes = [UInt8](repeating: 0, count: w * h * 4)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        // PremultipliedLast is supported by CGContext; we unpremultiply right after for accurate luminance/alpha math
        let info = CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue
        let ok = bytes.withUnsafeMutableBytes { ptr -> Bool in
            guard let base = ptr.baseAddress,
                  let ctx = CGContext(data: base, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: colorSpace, bitmapInfo: info) else {
                return false
            }
            ctx.clear(CGRect(x: 0, y: 0, width: w, height: h))
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: w, height: h))
            return true
        }
        guard ok else { return nil }
        for i in 0..<(w * h) {
            let base = i * 4
            let a = Int(bytes[base + 3])
            if a > 0 && a < 255 {
                bytes[base] = UInt8(min(255, Int(bytes[base]) * 255 / a))
                bytes[base + 1] = UInt8(min(255, Int(bytes[base + 1]) * 255 / a))
                bytes[base + 2] = UInt8(min(255, Int(bytes[base + 2]) * 255 / a))
            }
        }
        return bytes
    }

    private nonisolated static func makeCGImage(rgba: [UInt8], width w: Int, height h: Int) -> CGImage? {
        var premul = rgba
        for i in 0..<(w * h) {
            let base = i * 4
            let a = Int(premul[base + 3])
            if a < 255 {
                premul[base] = UInt8(Int(premul[base]) * a / 255)
                premul[base + 1] = UInt8(Int(premul[base + 1]) * a / 255)
                premul[base + 2] = UInt8(Int(premul[base + 2]) * a / 255)
            }
        }
        let data = Data(premul)
        guard let provider = CGDataProvider(data: data as CFData) else { return nil }
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        let info = CGBitmapInfo(rawValue: CGImageAlphaInfo.premultipliedLast.rawValue | CGBitmapInfo.byteOrder32Big.rawValue)
        return CGImage(
            width: w, height: h, bitsPerComponent: 8, bitsPerPixel: 32, bytesPerRow: w * 4,
            space: colorSpace, bitmapInfo: info, provider: provider, decode: nil, shouldInterpolate: true, intent: .defaultIntent
        )
    }
}
