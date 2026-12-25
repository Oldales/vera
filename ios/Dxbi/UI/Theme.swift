import CoreImage
import ImageIO
import Observation
import SwiftUI
import UIKit

/** Vera: the viewer's accent colour (their own, or Settings'), from the plugin's phone.viewers */
@Observable final class VeraAccent {
    static let shared = VeraAccent()
    var colour = Color(red: 0.898, green: 0.035, blue: 0.078)

    func set(_ hex: String?) {
        guard let hex, hex.hasPrefix("#"), hex.count == 7, let n = UInt32(hex.dropFirst(), radix: 16) else { return }
        let next = Color(red: Double((n >> 16) & 0xFF) / 255, green: Double((n >> 8) & 0xFF) / 255, blue: Double(n & 0xFF) / 255)
        if next != colour { colour = next }
    }
}

enum Dx {
    /** dx.bi's red: progress, what's chosen */
    static var accent: Color { VeraAccent.shared.colour }
    static let background = Color.black
    static let raised = Color(white: 0.12)
    static let muted = Color.white.opacity(0.62)
    static let faint = Color.white.opacity(0.4)
    static let gutter: CGFloat = 20
}

/** VERA wordmark in Anton, matching Android */
struct Logo: View {
    var size: CGFloat = 30
    var body: some View {
        Text("VERA")
            .font(.custom("Anton-Regular", size: size))
            .foregroundStyle(Dx.accent)
            .shadow(color: Dx.accent.opacity(0.55), radius: size / 5)
            .accessibilityLabel("Vera")
    }
}

// MARK: - Pictures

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

/** A picture from the web, kept in decoded memory cache and URLCache on disk so rows scroll without reloading */
struct Art: View {
    var url: URL?
    var contentMode: ContentMode = .fill
    var maxPixelSize: Int = 0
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
                Rectangle().fill(Dx.raised)
            }
        }
        .animation(.easeOut(duration: 0.25), value: shown != nil)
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
    var textSize: CGFloat = 34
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
                    .shadow(color: .black.opacity(0.5), radius: 12)
            } else if let url = title.logoURL, settledUrl != url {
                Color.clear.frame(height: maxHeight * 0.6)
            } else {
                Text(title.name)
                    .font(.system(size: textSize, weight: .heavy))
                    .multilineTextAlignment(alignment == .leading ? .leading : .center)
                    .lineLimit(3)
                    .minimumScaleFactor(0.6)
                    .shadow(color: .black.opacity(0.5), radius: 10)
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

// MARK: - Buttons

/** The white Play pill */
struct PrimaryPill: View {
    var label: String
    var icon: String = "play.fill"
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            Label(label, systemImage: icon)
                .font(.headline)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .frame(maxWidth: .infinity, minHeight: 50)
        }
        .dxGlassProminentButton()
        .tint(.white)
        .foregroundStyle(.black)
        .buttonBorderShape(.capsule)
    }
}

/** A round glass button (+, ✓, ⋯) */
struct GlassCircle: View {
    var icon: String
    var label: String
    var size: CGFloat = 50
    var action: () -> Void
    var body: some View {
        Button(action: action) {
            Image(systemName: icon)
                .font(.system(size: size * 0.4, weight: .semibold))
                .frame(width: size - 14, height: size - 14)
                .contentTransition(.symbolEffect(.replace))
        }
        .dxGlassButton()
        .buttonBorderShape(.circle)
        .accessibilityLabel(label)
    }
}

/** "Continue Watching ›": a row's title, which opens all of it */
struct SectionHeader: View {
    var title: String
    var action: (() -> Void)?
    var body: some View {
        Button {
            action?()
        } label: {
            HStack(spacing: 4) {
                Text(title).font(.title2.bold()).lineLimit(1)
                if action != nil { Image(systemName: "chevron.right").font(.title3.weight(.bold)).foregroundStyle(Dx.muted) }
            }
            .foregroundStyle(.white)
        }
        .buttonStyle(.plain)
        .disabled(action == nil)
        .padding(.horizontal, Dx.gutter)
    }
}

/** A small outlined tag (New, 4K, HDR…) */
struct Badge: View {
    var text: String
    var filled = false
    var colour: Color = .white
    var body: some View {
        Text(text)
            .font(.caption.weight(.bold))
            .padding(.horizontal, 7)
            .padding(.vertical, 2.5)
            .foregroundStyle(filled ? .black : colour)
            .background(filled ? AnyShapeStyle(colour) : AnyShapeStyle(.clear), in: .rect(cornerRadius: 5))
            .overlay(RoundedRectangle(cornerRadius: 5).strokeBorder(filled ? .clear : colour.opacity(0.7), lineWidth: 1.2))
    }
}

/** A thin progress line */
struct ProgressLine: View {
    var value: Double
    var colour: Color = .white
    var body: some View {
        GeometryReader { g in
            Capsule().fill(.white.opacity(0.3))
                .overlay(alignment: .leading) { Capsule().fill(colour).frame(width: g.size.width * min(max(value, 0), 1)) }
        }
        .frame(height: 4)
    }
}

extension View {
    /** The page's black, edge to edge */
    func screenBackground() -> some View { background(Dx.background.ignoresSafeArea()) }
}

/** "S1, E3" from Stremio's video id (tt0000:1:3) */
func episodeLabel(_ videoId: String?) -> String? {
    guard let parts = videoId?.split(separator: ":"), parts.count >= 3, let s = Int(parts[parts.count - 2]), let e = Int(parts[parts.count - 1]) else { return nil }
    return "S\(s), E\(e)"
}

func typeName(_ type: String) -> String {
    switch type {
    case "movie": "Movie"
    case "series": "TV Show"
    case "anime": "Anime"
    case "channel": "Channel"
    case "tv": "Live TV"
    default: type.capitalized
    }
}

// A mistake on purpose: the iPhone check has to turn red
let onPurpose: Int = "not a number"
