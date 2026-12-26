import CoreImage
import ImageIO
import SwiftUI
import UIKit

/** Request smaller bytes for grid posters when the source has a standard TMDB or Metahub size variant. */
func veraGridPoster(_ url: URL?) -> URL? {
    guard let url, url.scheme?.lowercased() == "https", let host = url.host?.lowercased() else { return url }
    let s = url.absoluteString
    if host == "image.tmdb.org", s.hasPrefix("https://image.tmdb.org/t/p/") {
        let rest = s.dropFirst("https://image.tmdb.org/t/p/".count)
        if let slash = rest.firstIndex(of: "/") {
            let size = rest[..<slash]
            if size == "original" || size == "w500" || size == "w780" || size == "w1280" {
                let tail = rest[rest.index(after: slash)...]
                let validTail = !tail.isEmpty && tail.utf8.allSatisfy { b in
                    (b >= 48 && b <= 57) || (b >= 65 && b <= 90) || (b >= 97 && b <= 122) || b == 95 || b == 46 || b == 45
                }
                if validTail {
                    return URL(string: "https://image.tmdb.org/t/p/w342/\(tail)") ?? url
                }
            }
        }
    } else if host == "images.metahub.space", s.hasPrefix("https://images.metahub.space/poster/") {
        let rest = s.dropFirst("https://images.metahub.space/poster/".count)
        if let slash = rest.firstIndex(of: "/") {
            let size = rest[..<slash]
            if size == "large" || size == "original" {
                let tail = rest[rest.index(after: slash)...]
                if !tail.isEmpty {
                    return URL(string: "https://images.metahub.space/poster/medium/\(tail)") ?? url
                }
            }
        }
    }
    return url
}

/**
 * Decoded, downsampled image cache in memory backed by a dedicated 150 MB disk URLCache.
 * Downsampling via ImageIO keeps decoded poster bitmaps ~20-30x smaller in RAM and faster to decode
 * than full-resolution UIImage(data:), while fixed pixel buckets let cards and BlurFade share entries.
 */
@MainActor
final class VeraImageCache {
    static let shared = VeraImageCache()

    nonisolated static let session: URLSession = {
        let cfg = URLSessionConfiguration.default
        let cacheDir = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first?
            .appendingPathComponent("VeraImageCache", isDirectory: true)
        cfg.urlCache = URLCache(memoryCapacity: 32 << 20, diskCapacity: 150 << 20, directory: cacheDir)
        cfg.httpMaximumConnectionsPerHost = 10
        cfg.requestCachePolicy = .useProtocolCachePolicy
        return URLSession(configuration: cfg)
    }()

    private let cache: NSCache<NSString, UIImage> = {
        let c = NSCache<NSString, UIImage>()
        c.countLimit = 220
        c.totalCostLimit = 64 << 20
        return c
    }()
    private var inFlight: [String: Task<UIImage?, Never>] = [:]
    /** Goes up at every clear: a picture asked for before one isn't kept after it */
    private var cleared = 0

    /** Forgets every picture, in memory and on disk (another viewer or account) */
    func clear() {
        cleared += 1
        inFlight.values.forEach { $0.cancel() }
        inFlight = [:]
        cache.removeAllObjects()
        Self.session.configuration.urlCache?.removeAllCachedResponses()
    }

    private static func bucket(_ maxPixelSize: Int) -> Int {
        if maxPixelSize <= 0 { return 0 }
        if maxPixelSize <= 384 { return 384 }
        if maxPixelSize <= 640 { return 640 }
        if maxPixelSize <= 1024 { return 1024 }
        return 0
    }

    private static func key(_ url: URL, bucket: Int) -> String {
        bucket > 0 ? "\(url.absoluteString)#\(bucket)" : url.absoluteString
    }

    nonisolated static func decode(_ data: Data, maxPixelSize: Int) -> UIImage? {
        if maxPixelSize > 0,
           let src = CGImageSourceCreateWithData(data as CFData, [kCGImageSourceShouldCache: false] as CFDictionary) {
            let props = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]
            let w = props?[kCGImagePropertyPixelWidth] as? Int ?? 0
            let h = props?[kCGImagePropertyPixelHeight] as? Int ?? 0
            if w > maxPixelSize || h > maxPixelSize || (w == 0 && h == 0) {
                let opts: [CFString: Any] = [
                    kCGImageSourceCreateThumbnailFromImageAlways: true,
                    kCGImageSourceCreateThumbnailWithTransform: true,
                    kCGImageSourceShouldCacheImmediately: true,
                    kCGImageSourceThumbnailMaxPixelSize: maxPixelSize,
                ]
                if let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) {
                    return UIImage(cgImage: cg)
                }
            }
        }
        return UIImage(data: data)?.preparingForDisplay()
    }

    func cached(_ url: URL?, maxPixelSize: Int = 0) -> UIImage? {
        guard let url else { return nil }
        let k = Self.key(url, bucket: Self.bucket(maxPixelSize))
        return cache.object(forKey: k as NSString)
    }

    func load(_ url: URL, maxPixelSize: Int = 0) async -> UIImage? {
        let cap = Self.bucket(maxPixelSize)
        let k = Self.key(url, bucket: cap)
        if let hit = cache.object(forKey: k as NSString) { return hit }
        if let running = inFlight[k] { return await running.value }
        let turn = cleared
        let task = Task<UIImage?, Never> { @MainActor [weak self] in
            let loaded: UIImage? = await Task.detached(priority: .utility) {
                guard let (data, _) = try? await VeraImageCache.session.data(from: url) else { return nil }
                return VeraImageCache.decode(data, maxPixelSize: cap)
            }.value
            guard let self, self.cleared == turn else { return loaded }
            self.inFlight[k] = nil
            if let loaded {
                let cost = loaded.cgImage.map { $0.bytesPerRow * $0.height }
                    ?? Int(loaded.size.width * loaded.size.height * loaded.scale * loaded.scale * 4)
                self.cache.setObject(loaded, forKey: k as NSString, cost: max(cost, 1))
            }
            return loaded
        }
        inFlight[k] = task
        return await task.value
    }
}

private struct ArtLoadKey: Equatable {
    let url: URL?
    let maxPixelSize: Int
}

/**
 * How a title fits on a poster without a picture: shrunk until its longest word fits on one line, down to a readable
 * minimum, and only then cut with "…".
 */
struct ArtTitleFit: Equatable {
    let text: String
    let size: CGFloat
    let cut: Bool
}

private struct ArtTitlePart {
    let text: String
    let word: Bool
}

private func isCjkBreakable(_ ch: Character) -> Bool {
    !ch.unicodeScalars.isEmpty && ch.unicodeScalars.allSatisfy { s in
        switch s.value {
        case 0x3040...0x30FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF, 0x20000...0x2FA1F: true
        default: false
        }
    }
}

private func veraPosterTitleParts(_ name: String) -> [ArtTitlePart] {
    var parts: [ArtTitlePart] = []
    var current = ""
    var currentIsWord = false

    func flush() {
        guard !current.isEmpty else { return }
        parts.append(ArtTitlePart(text: current, word: currentIsWord))
        current = ""
    }

    for ch in name {
        // Non-breaking space stays inside the word, matching CoreText's line breaker
        if ch.isWhitespace && ch != "\u{00A0}" {
            if currentIsWord { flush() }
            currentIsWord = false
            current.append(ch)
        } else if isCjkBreakable(ch) {
            flush()
            parts.append(ArtTitlePart(text: String(ch), word: true))
            currentIsWord = false
        } else {
            if !currentIsWord { flush() }
            currentIsWord = true
            current.append(ch)
            // CoreText breaks cleanly after hyphens and slashes; keep a leading one attached to its word
            if (ch == "-" || ch == "/" || ch == "–" || ch == "—"), current.count > 1 {
                flush()
            }
        }
    }
    flush()
    return parts
}

private func veraTruncateWord(
    _ word: String,
    maxWidth: CGFloat,
    size: CGFloat,
    measure: (String, CGFloat) -> CGFloat
) -> String {
    let ellipsis = "…"
    let chars = Array(word)
    var lo = 0
    var hi = max(chars.count - 1, 0)
    while lo < hi {
        let mid = (lo + hi + 1) / 2
        if measure(String(chars[..<mid]) + ellipsis, size) <= maxWidth {
            lo = mid
        } else {
            hi = mid - 1
        }
    }
    return String(chars[..<lo]) + ellipsis
}

/**
 * Fits [name] into [maxWidth]: shrinks from [preferred] until its longest word fits on one line, down to [minimum], and
 * only then cuts any word that still doesn't fit with "…".
 */
func veraPosterTitleFit(
    _ name: String,
    maxWidth: CGFloat,
    preferred: CGFloat,
    minimum: CGFloat = VeraType.micro.size,
    measure: (String, CGFloat) -> CGFloat
) -> ArtTitleFit {
    guard maxWidth > 0, preferred > 0, minimum > 0 else {
        return ArtTitleFit(text: name, size: preferred, cut: false)
    }
    let parts = veraPosterTitleParts(name)
    let words = parts.filter(\.word)
    guard !words.isEmpty else {
        return ArtTitleFit(text: name, size: preferred, cut: false)
    }

    let floor = min(minimum, preferred)

    func fits(at size: CGFloat) -> Bool {
        words.allSatisfy { measure($0.text, size) <= maxWidth }
    }

    if fits(at: preferred) {
        return ArtTitleFit(text: name, size: preferred, cut: false)
    }

    if !fits(at: floor) {
        var out = ""
        for (i, part) in parts.enumerated() {
            if part.word, measure(part.text, floor) > maxWidth {
                out += veraTruncateWord(part.text, maxWidth: maxWidth, size: floor, measure: measure)
                // If a hyphenated or mixed chunk lost its break character when cut, keep the next word from gluing onto it
                if i + 1 < parts.count, parts[i + 1].word {
                    out += " "
                }
            } else {
                out += part.text
            }
        }
        return ArtTitleFit(text: out, size: floor, cut: true)
    }

    var lo = floor
    var hi = preferred
    while hi - lo > 0.25 {
        let mid = (lo + hi) / 2
        if fits(at: mid) {
            lo = mid
        } else {
            hi = mid
        }
    }
    return ArtTitleFit(text: name, size: lo, cut: false)
}

func veraPosterTitleFit(
    _ name: String,
    maxWidth: CGFloat,
    preferred: CGFloat = VeraType.card.size,
    minimum: CGFloat = VeraType.micro.size,
    type: VeraType = .card
) -> ArtTitleFit {
    veraPosterTitleFit(name, maxWidth: maxWidth, preferred: preferred, minimum: minimum) { word, size in
        let attrs: [NSAttributedString.Key: Any] = [
            .font: type.uiFont(size),
            .tracking: NSNumber(value: Double(type.tracking(at: size))),
        ]
        return ceil(NSAttributedString(string: word, attributes: attrs).size().width)
    }
}

private struct ArtTitle: View {
    var name: String
    @ScaledMetric(relativeTo: .headline) private var preferred = VeraType.card.size

    var body: some View {
        GeometryReader { geo in
            // 1 pt of safety margin on each side so CoreText's line breaker never disagrees on a tight word
            let innerWidth = max(geo.size.width - VeraSpace.sm * 2 - 2, 0)
            let fit = veraPosterTitleFit(
                name,
                maxWidth: innerWidth,
                preferred: min(preferred, VeraType.editorial.size)
            )
            Text(fit.text)
                .font(.custom(VeraType.card.name, fixedSize: fit.size))
                .tracking(VeraType.card.tracking(at: fit.size))
                .lineSpacing(VeraType.card.lineSpacing(at: fit.size))
                .foregroundStyle(Dx.muted)
                .multilineTextAlignment(.center)
                .lineLimit(4)
                .truncationMode(.tail)
                .padding(VeraSpace.sm)
                .frame(width: geo.size.width, height: geo.size.height)
        }
    }
}

/** A picture from the web, kept in decoded memory cache and URLCache on disk so rows scroll without reloading */
struct Art: View {
    var url: URL?
    var contentMode: ContentMode = .fill
    var maxPixelSize: Int = 0
    /** Written on the card while there's no picture (and for good when there is none) */
    var name: String?
    var waiting = Dx.placeholder
    @State private var loaded: UIImage?
    @State private var loadedKey: ArtLoadKey?

    private var currentKey: ArtLoadKey { ArtLoadKey(url: url, maxPixelSize: maxPixelSize) }

    private var shown: UIImage? {
        if loadedKey == currentKey, let loaded { return loaded }
        return VeraImageCache.shared.cached(url, maxPixelSize: maxPixelSize)
    }

    var body: some View {
        ZStack {
            if let img = shown {
                Image(uiImage: img).resizable().aspectRatio(contentMode: contentMode)
            } else {
                Rectangle().fill(waiting)
                    .overlay {
                        if let name, !name.isEmpty {
                            ArtTitle(name: name)
                        }
                    }
            }
        }
        .animation(VeraMotion.out(VeraMotion.ui), value: shown != nil)
        .task(id: currentKey) {
            let key = currentKey
            guard let url = key.url else {
                loaded = nil
                loadedKey = nil
                return
            }
            if let hit = VeraImageCache.shared.cached(url, maxPixelSize: key.maxPixelSize) {
                loaded = hit
                loadedKey = key
                return
            }
            let img = await VeraImageCache.shared.load(url, maxPixelSize: key.maxPixelSize)
            if !Task.isCancelled {
                loaded = img
                loadedKey = key
            }
        }
    }
}

/** A title's logo (its name drawn as on the poster), or its name in large type when it has none */
struct TitleLogo: View {
    var title: Title
    var maxHeight: CGFloat = 100
    /** The name's, when it's words */
    var type = VeraType.hero
    var alignment: Alignment = .center
    @State private var loaded: UIImage?
    @State private var settledUrl: URL?

    private var shown: UIImage? {
        guard let url = title.logoURL else { return nil }
        if settledUrl == url { return loaded }
        return VeraImageCache.shared.cached(url, maxPixelSize: 1024)
    }

    var body: some View {
        Group {
            if let image = shown {
                Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: maxHeight, alignment: alignment)
                    .accessibilityLabel(title.name)
            } else if let url = title.logoURL, settledUrl != url {
                Color.clear.frame(height: maxHeight * 0.6)
            } else {
                Text(title.name)
                    .veraFont(type)
                    .foregroundStyle(Dx.ivory)
                    .multilineTextAlignment(alignment == .leading ? .leading : .center)
                    .lineLimit(3)
                    .minimumScaleFactor(0.6)
            }
        }
        .task(id: title.logoURL) {
            guard let url = title.logoURL else {
                loaded = nil
                settledUrl = nil
                return
            }
            if let hit = VeraImageCache.shared.cached(url, maxPixelSize: 1024) {
                loaded = hit
                settledUrl = url
                return
            }
            let img = await VeraImageCache.shared.load(url, maxPixelSize: 1024)
            if !Task.isCancelled {
                loaded = img
                settledUrl = url
            }
        }
    }
}

/** The main colour of a picture, darkened to sit behind white text (a title's page takes its art's colour) */
@MainActor
enum ArtColour {
    private static var known: [URL: Color] = [:]
    private static var inFlight: [URL: Task<Color?, Never>] = [:]
    private nonisolated static let ciContext = CIContext(options: [.workingColorSpace: NSNull()])

    static func of(_ url: URL?) async -> Color? {
        guard let url else { return nil }
        if let c = known[url] { return c }
        if let running = inFlight[url] { return await running.value }
        let task = Task<Color?, Never> { @MainActor in
            let colour: Color? = await Task.detached(priority: .utility) {
                guard let (data, _) = try? await VeraImageCache.session.data(from: url) else { return nil }
                // Downsample to 64 px before averaging (100x fewer pixels than a 4K backdrop)
                let image: CIImage?
                if let thumb = VeraImageCache.decode(data, maxPixelSize: 64)?.cgImage {
                    image = CIImage(cgImage: thumb)
                } else {
                    image = CIImage(data: data)
                }
                guard let image,
                      let filter = CIFilter(name: "CIAreaAverage", parameters: [kCIInputImageKey: image, kCIInputExtentKey: CIVector(cgRect: image.extent)]),
                      let output = filter.outputImage else { return nil }
                var pixel = [UInt8](repeating: 0, count: 4)
                ciContext.render(output, toBitmap: &pixel, rowBytes: 4, bounds: CGRect(x: 0, y: 0, width: 1, height: 1), format: .RGBA8, colorSpace: nil)
                var h: CGFloat = 0, s: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
                UIColor(red: CGFloat(pixel[0]) / 255, green: CGFloat(pixel[1]) / 255, blue: CGFloat(pixel[2]) / 255, alpha: 1).getHue(&h, saturation: &s, brightness: &b, alpha: &a)
                // dark enough for white text, a little colour kept
                return Color(hue: h, saturation: min(s, 0.55), brightness: min(max(b * 0.62, 0.16), 0.42))
            }.value
            inFlight[url] = nil
            if let colour { known[url] = colour }
            return colour
        }
        inFlight[url] = task
        return await task.value
    }
}
