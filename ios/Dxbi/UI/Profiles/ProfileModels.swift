import CoreTransferable
import ImageIO
import SwiftUI
import UIKit
import UniformTypeIdentifiers

// Shared profile models, pure Android-parity rules (VeraProfileRules.kt / VeraProfileAvatars.kt / ProfileScreen.kt),
// base64-capable avatar rendering, and reusable PIN entry sheets.

/** Pure profile management & sign-in policies (matching Android's VeraProfileRules.kt and ProfileScreen.kt) */
enum ProfilePolicy {
    static let stremioResetPasswordPrefix = "https://www.strem.io/reset-password/"
    static let resetNeedsEmail = "Type your email above first, then tap Forgot password? again."
    static let maxPhotoDataLength = 70_000
    static let targetPhotoBytes = 48_000
    static let photoPixels: CGFloat = 320

    static let fallbackColours = [
        "#e5a93c", "#4b8fe6", "#32b874", "#df863a", "#9277f2", "#e36c94",
        "#d63d32", "#14b8a6", "#0ea5e9", "#84cc16", "#e5b567", "#64748b",
    ]
    static let fallbackPictures = [
        "🦊", "🐼", "🐯", "🦁", "🐸", "🐵", "🐶", "🐱",
        "🐻", "🐨", "🐰", "🐧", "🐙", "🦄", "🦉", "🐢",
        "👽", "🤖", "👻", "🎃", "🚀", "⚽", "🎮", "🎸",
        "🍕", "🌵", "🌙", "⭐", "🔥", "💎", "👑", "🎧",
    ]

    /** Editing profiles (and entering Edit mode) is disallowed while the active profile is locked (`mustChoose`) */
    static func canEditProfiles(mustChoose: Bool) -> Bool { !mustChoose }

    /** Add profile is hidden while locked (`mustChoose`) or on a kids profile unless PIN-verified */
    static func canShowAddProfile(
        mustChoose: Bool,
        isKids: Bool,
        canAdd: Bool,
        canManage: Bool,
        pinVerified: Bool
    ) -> Bool {
        !mustChoose && canAdd && canManage && (!isKids || pinVerified)
    }

    /** Stremio PIN edits/removals are disallowed when non-managing (`limited`) or while locked (`mustChoose`) */
    static func canEditStremioPin(limited: Bool, mustChoose: Bool) -> Bool {
        !limited && !mustChoose
    }

    /**
     * Only an explicitly `instantHomeSafe` snapshot (single unlocked non-kids viewer with no parental/Stremio PIN)
     * may authorize the offline `x.openViewer` cache marker; a PIN-unlocked run must never authorize cold offline open.
     */
    static func mayMarkOfflineOpen(profiles: JSON) -> Bool {
        !profiles.bool("show") && !profiles.bool("mustChoose") && profiles.bool("instantHomeSafe")
    }

    /** `phone.veraWho` has no `instantHomeSafe`: it can only say that the phone may not open by itself any more */
    static func endsOfflineOpen(who: JSON, viewers: Int) -> Bool {
        who.bool("show") || who.bool("mustChoose") || who.bool("pinSet") || viewers > 1
    }

    /** Formats a clear lockout wait message when a PIN response reports lockout (`locked: true`) */
    static func pinLockoutMessage(from response: JSON?) -> String? {
        guard response?.bool("locked") == true else { return nil }
        return PinWait.text(response?.double("retryAfterMs") ?? 0)
    }

    static let pinNoAnswer = "Vera didn't answer. Try again in a moment."
    static let pinWrong = "That isn't the parental PIN."

    /** What to say about a PIN that opened nothing. Only the page can call it wrong: no answer isn't that, and neither is
        one for a viewer or PIN that changed while it was checked */
    static func pinProblem(from response: JSON?) -> String {
        guard let response else { return pinNoAnswer }
        if let wait = pinLockoutMessage(from: response) { return wait }
        if response.bool("changed") || response.bool("needPin") { return "Something changed while it was checked. Type the PIN again." }
        return response.text("error") ?? pinWrong
    }

    /** The parental PIN is 4 to 8 digits: a shorter one isn't sent, it would only count as a wrong try */
    static func canSubmitPin(_ pin: String) -> Bool { (4...8).contains(pin.count) }

    static func sanitizedName(_ raw: String) -> String {
        String(raw.trimmingCharacters(in: .whitespacesAndNewlines).prefix(20))
    }

    static func sanitizedPin(_ raw: String, maxDigits: Int) -> String {
        String(raw.filter { $0.isASCII && $0.isNumber }.prefix(maxDigits))
    }

    static func canSubmitNewPin(_ pin: String, again: String, stremio: Bool) -> Bool {
        let validLength = stremio ? pin.count == 4 : (4...8).contains(pin.count)
        return validLength && pin == again && pin.allSatisfy { $0.isASCII && $0.isNumber }
    }

    /**
     * Stremio's password reset URL for [email], or nil when no valid email is typed.
     * Matches Android's `veraPasswordResetUrl` byte-for-byte: ASCII letters, digits, and `@._+-` stay unencoded;
     * every other UTF-8 byte is percent-encoded so the address stays one path segment.
     */
    static func passwordResetURLString(email: String) -> String? {
        let e = email.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let at = e.firstIndex(of: "@"),
              at > e.startIndex,
              at == e.lastIndex(of: "@"),
              e.index(after: at) < e.endIndex,
              !e.contains(where: { $0.isWhitespace }) else {
            return nil
        }
        let hex = Array("0123456789ABCDEF")
        var out = stremioResetPasswordPrefix
        for byte in e.utf8 {
            let unencoded = byte < 0x80 && (
                (byte >= 0x30 && byte <= 0x39) || // 0-9
                (byte >= 0x41 && byte <= 0x5A) || // A-Z
                (byte >= 0x61 && byte <= 0x7A) || // a-z
                byte == 0x40 || byte == 0x2E || byte == 0x5F || byte == 0x2B || byte == 0x2D // @ . _ + -
            )
            if unencoded {
                out.append(Character(UnicodeScalar(byte)))
            } else {
                out.append("%")
                out.append(hex[Int(byte >> 4)])
                out.append(hex[Int(byte & 0x0F)])
            }
        }
        return out
    }

    static func passwordResetURL(email: String) -> URL? {
        passwordResetURLString(email: email).flatMap(URL.init(string:))
    }

    /** Top-weighted square crop (for faces), matching Android's `VeraAvatarChooser.photoData` */
    static func photoCropRect(width: CGFloat, height: CGFloat) -> CGRect? {
        guard width > 0, height > 0 else { return nil }
        let side = min(width, height)
        let x = (width - side) / 2
        let y = (height - side) * 0.25
        return CGRect(x: x, y: y, width: side, height: side)
    }

    /** The long side to read a photo at. It's cut to a square of its short side and drawn at photoPixels, so twice that is
        plenty; a very long panorama stops at 8192 */
    static func readPixels(width: Double, height: Double) -> Int {
        guard width > 0, height > 0 else { return 0 }
        let short = min(width, height)
        let long = max(width, height)
        return Int(min(long * min(1, Double(photoPixels) * 2 / short), 8192).rounded(.up))
    }

    /** A photo's file, read small and the right way up. The whole picture is never in memory: 48 MP would take 200 MB */
    static func readPhoto(_ file: URL) -> UIImage? {
        let uncached = [kCGImageSourceShouldCache: false] as CFDictionary
        guard let source = CGImageSourceCreateWithURL(file as CFURL, uncached) else { return nil }
        let index = CGImageSourceGetPrimaryImageIndex(source)
        guard let about = CGImageSourceCopyPropertiesAtIndex(source, index, uncached) as? [CFString: Any],
              let width = (about[kCGImagePropertyPixelWidth] as? NSNumber)?.doubleValue,
              let height = (about[kCGImagePropertyPixelHeight] as? NSNumber)?.doubleValue else { return nil }
        let pixels = readPixels(width: width, height: height)
        guard pixels > 0 else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, index, options as CFDictionary).map { UIImage(cgImage: $0) }
    }

    /** Encodes a user photo as a 320 px top-weighted square JPEG data URL kept under ~48 KB (`veraPhotoOk`) */
    static func encodeProfilePhoto(_ image: UIImage) -> String? {
        guard let crop = photoCropRect(width: image.size.width, height: image.size.height), crop.width > 0 else {
            return nil
        }
        let target = CGSize(width: photoPixels, height: photoPixels)
        let scale = photoPixels / crop.width
        let drawRect = CGRect(
            x: -crop.origin.x * scale,
            y: -crop.origin.y * scale,
            width: image.size.width * scale,
            height: image.size.height * scale
        )
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = true
        let square = UIGraphicsImageRenderer(size: target, format: format).image { context in
            context.cgContext.setFillColor(gray: 1, alpha: 1)
            context.cgContext.fill(CGRect(origin: .zero, size: target))
            image.draw(in: drawRect)
        }
        var jpeg: Data?
        for quality in stride(from: 86, through: 30, by: -8) {
            if let data = square.jpegData(compressionQuality: CGFloat(quality) / 100) {
                jpeg = data
                if data.count <= targetPhotoBytes { break }
            }
        }
        guard let bytes = jpeg, !bytes.isEmpty else { return nil }
        let encoded = "data:image/jpeg;base64," + bytes.base64EncodedString()
        guard encoded.count <= maxPhotoDataLength else { return nil }
        return encoded
    }
}

/** A photo from the library, as the page keeps it. It comes as a file, so it can be read small */
struct PickedPhoto: Transferable {
    var data: String

    static var transferRepresentation: some TransferRepresentation {
        FileRepresentation(importedContentType: .image) { received in
            guard let photo = ProfilePolicy.readPhoto(received.file), let data = ProfilePolicy.encodeProfilePhoto(photo) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            return PickedPhoto(data: data)
        }
    }
}

/** One age rating choice sent by `phone.veraProfiles` */
struct ProfileAgeOption: Identifiable, Hashable {
    var age: Int
    var label: String
    var id: Int { age }
}

/**
 * One Avatar Chooser tile's picture load state machine (matches Android's `VeraAvatarRetry.kt`):
 * waits with exponential backoff (1s, 2s, 4s, 8s) on paced slots (`AvatarTilePacer`) up to `maxAuto` times
 * before showing a tap-to-retry mark, so DiceBear HTTP 429 bursts recover automatically.
 */
enum AvatarTilePhase: Equatable {
    case loading
    case shown
    case waiting
    case failed
}

struct AvatarTileState: Equatable {
    var phase: AvatarTilePhase = .loading
    var failures: Int = 0
    var attempt: Int = 0
}

enum AvatarTileRetry {
    static let maxAuto = 4
    private static let firstBackoffMs: Int64 = 1_000
    private static let maxBackoffMs: Int64 = 8_000

    static func backoffMs(failures: Int) -> Int64 {
        guard failures > 0 else { return 0 }
        let shift = min(failures - 1, 10)
        return min(firstBackoffMs << shift, maxBackoffMs)
    }

    static func loaded(_ s: AvatarTileState) -> AvatarTileState {
        AvatarTileState(phase: .shown, failures: 0, attempt: s.attempt)
    }

    static func failed(_ s: AvatarTileState) -> AvatarTileState {
        guard s.phase == .loading else { return s }
        let n = s.failures + 1
        return AvatarTileState(phase: n <= maxAuto ? .waiting : .failed, failures: n, attempt: s.attempt)
    }

    static func retryDue(_ s: AvatarTileState) -> AvatarTileState {
        guard s.phase == .waiting else { return s }
        return AvatarTileState(phase: .loading, failures: s.failures, attempt: s.attempt + 1)
    }

    static func tapped(_ s: AvatarTileState) -> AvatarTileState {
        guard s.phase == .failed else { return s }
        return AvatarTileState(phase: .loading, failures: 0, attempt: s.attempt + 1)
    }

    static func tapPicks(_ s: AvatarTileState) -> Bool {
        s.phase != .failed
    }
}

/** Spaces retried avatar loads at least `spacingMs` apart across every tile (125 ms = 8/s, under DiceBear's 10/s limit) */
final class AvatarTilePacer: @unchecked Sendable {
    static let shared = AvatarTilePacer()

    private let lock = NSLock()
    private let spacingMs: Int64
    private var last: Int64?

    init(spacingMs: Int64 = 125) {
        self.spacingMs = spacingMs
    }

    func reserve(nowMs: Int64, earliestMs: Int64) -> Int64 {
        lock.lock()
        defer { lock.unlock() }
        let afterLast = last.map { $0 + spacingMs } ?? Int64.min
        let at = max(nowMs, max(earliestMs, afterLast))
        last = at
        return at
    }
}

/** One profile from `phone.veraProfiles` (matching Android's `Profile`) */
struct ProfileItem: Identifiable, Hashable {
    var id: String
    var name: String
    var colour: String?
    var icon: String?
    var image: String?
    var kids: Int
    var pinToOpen: Bool
    var autoplay: Bool
    var admin: Bool
    var stremioPin: Bool
    var manageAddons: Bool

    init(
        id: String,
        name: String,
        colour: String? = nil,
        icon: String? = nil,
        image: String? = nil,
        kids: Int = 0,
        pinToOpen: Bool = false,
        autoplay: Bool = true,
        admin: Bool = false,
        stremioPin: Bool = false,
        manageAddons: Bool = true
    ) {
        self.id = id
        self.name = name
        self.colour = colour
        self.icon = icon
        self.image = image
        self.kids = kids
        self.pinToOpen = pinToOpen
        self.autoplay = autoplay
        self.admin = admin
        self.stremioPin = stremioPin
        self.manageAddons = manageAddons
    }

    init(_ o: JSON) {
        id = o.string("id")
        name = o.string("name")
        colour = o.text("colour")
        icon = o.text("icon")
        image = o.text("image")
        if let n = o["kids"] as? NSNumber {
            // `phone.veraProfiles` sends an integer age (0, 7, 12, ...); `phone.viewers` sends a Bool
            if CFGetTypeID(n) == CFBooleanGetTypeID() {
                kids = n.boolValue ? 1 : 0
            } else {
                kids = max(0, n.intValue)
            }
        } else {
            kids = 0
        }
        pinToOpen = o.bool("pinToOpen")
        autoplay = o["autoplay"] == nil ? true : o.bool("autoplay")
        admin = o.bool("admin")
        stremioPin = o.bool("stremioPin")
        manageAddons = o["manageAddons"] == nil ? true : o.bool("manageAddons")
    }

    var isKids: Bool { kids > 0 }
    var kidsBadgeText: String { kids > 1 ? "KIDS \(kids)" : "KIDS" }
}

/** Full profile management payload from `phone.veraProfiles` (matching Android's `Profiles`) */
struct ProfilesData: Equatable {
    var current: String
    var backdrop: String
    var pinSet: Bool
    var canAdd: Bool
    var editNeedsPin: Bool
    var mustChoose: Bool
    var stremio: Bool
    var canManage: Bool
    var avatars: [String]
    var colours: [String]
    var pictures: [String]
    var ages: [ProfileAgeOption]
    var list: [ProfileItem]
    /** True when backed by `phone.veraProfiles`; false when synthesized from fallback `phone.viewers` + `phone.veraWho` */
    var full: Bool

    init(_ o: JSON) {
        current = o.string("current")
        backdrop = o.string("backdrop")
        pinSet = o.bool("pinSet")
        canAdd = o["canAdd"] == nil ? true : o.bool("canAdd")
        editNeedsPin = o.bool("editNeedsPin")
        mustChoose = o.bool("mustChoose")
        stremio = o.bool("stremio")
        canManage = o["canManage"] == nil ? true : o.bool("canManage")
        avatars = o.strings("avatars")
        colours = o.strings("colours")
        pictures = o.strings("pictures")
        ages = o.objects("ages").compactMap { item in
            let age = item.int("age")
            let label = item.string("label")
            guard age > 0, !label.isEmpty else { return nil }
            return ProfileAgeOption(age: age, label: label)
        }
        list = o.objects("list").map(ProfileItem.init)
        full = true
    }

    /** Fallback for older fixtures that only supply `phone.viewers` and `phone.veraWho` */
    static func fromFallback(viewers: JSON, who: JSON) -> ProfilesData {
        var o: JSON = [
            "current": viewers.string("current"),
            "pinSet": who.bool("pinSet"),
            "canAdd": who.bool("canAdd"),
            "mustChoose": who.bool("mustChoose"),
            "canManage": !who.bool("mustChoose"),
            "list": viewers["list"] ?? [Any](),
        ]
        if let backdrop = who.text("backdrop") { o["backdrop"] = backdrop }
        var data = ProfilesData(o)
        data.full = false
        return data
    }

    var currentProfile: ProfileItem? {
        list.first { $0.id == current }
    }
}

/** A picture picked in `PictureChooserView` (matching Android's `Pick`) */
enum ProfilePick: Equatable {
    case image(String)
    case photo(String)
    case tile(colour: String, icon: String?)
}

/** In-memory decoded cache for `data:image/...` profile photos so scrolling tiles stay instant */
@MainActor
private enum ProfilePhotoCache {
    private static let cache: NSCache<NSString, UIImage> = {
        let c = NSCache<NSString, UIImage>()
        c.countLimit = 24
        return c
    }()

    static func image(for dataURL: String) -> UIImage? {
        if let hit = cache.object(forKey: dataURL as NSString) { return hit }
        guard dataURL.hasPrefix("data:image/"),
              let comma = dataURL.firstIndex(of: ",") else { return nil }
        let payload = String(dataURL[dataURL.index(after: comma)...])
        guard let bytes = Data(base64Encoded: payload, options: .ignoreUnknownCharacters),
              let decoded = UIImage(data: bytes) else { return nil }
        cache.setObject(decoded, forKey: dataURL as NSString)
        return decoded
    }
}

/**
 * Profile avatar view supporting colour + initial/emoji, remote/file URLs (via Base's `ViewerFace`),
 * and local `data:image/jpeg;base64,...` photos without custom colour tokens outside `UI/Base`.
 */
struct ProfileAvatarView: View {
    var name: String
    var colour: String?
    var icon: String?
    var image: String?
    var size: CGFloat
    var radius: CGFloat?

    private var cornerRadius: CGFloat { radius ?? (size / 5) }

    var body: some View {
        let isDataPhoto = image?.hasPrefix("data:image/") == true
        let remoteURL: URL? = isDataPhoto ? nil : image.flatMap(URL.init(string:))
        let baseViewer = Viewer(
            id: "",
            name: name,
            rgb: veraHex(colour),
            icon: isDataPhoto || remoteURL != nil ? nil : icon,
            picture: remoteURL
        )
        ViewerFace(viewer: baseViewer, size: size, radius: cornerRadius)
            .overlay {
                if isDataPhoto, let image, let photo = ProfilePhotoCache.image(for: image) {
                    Image(uiImage: photo)
                        .resizable()
                        .scaledToFill()
                        .frame(width: size, height: size, alignment: .top)
                        .clipShape(.rect(cornerRadius: cornerRadius))
                }
            }
            .accessibilityHidden(true)
    }
}

/** Reusable modal sheet for creating a new Stremio PIN (4 digits) or parental PIN (4-8 digits) */
struct NewPinSheet: View {
    @Environment(\.dismiss) private var dismiss
    var stremio: Bool
    var onSave: (String) -> Void

    @State private var pin = ""
    @State private var again = ""

    private var maxDigits: Int { stremio ? 4 : 8 }
    private var canSubmit: Bool { ProfilePolicy.canSubmitNewPin(pin, again: again, stremio: stremio) }
    private var mismatch: Bool { !again.isEmpty && pin != again }

    var body: some View {
        VeraSheet(title: stremio ? "Set a PIN" : "Set a parental PIN", detents: [.medium], done: false) {
            ScrollView {
                VStack(alignment: .leading, spacing: VeraSpace.lg) {
                    Text(
                        stremio
                            ? "4 digits, asked before opening this profile, in Stremio's apps too."
                            : "4 to 8 digits. Vera syncs it as a hash to your other devices."
                    )
                    .veraFont(.small)
                    .foregroundStyle(Dx.muted)

                    VStack(spacing: VeraSpace.md) {
                        SecureField("PIN", text: Binding(
                            get: { pin },
                            set: { pin = ProfilePolicy.sanitizedPin($0, maxDigits: maxDigits) }
                        ))
                        .keyboardType(.numberPad)
                        .veraField()
                        .accessibilityLabel("PIN")

                        SecureField("Again", text: Binding(
                            get: { again },
                            set: { again = ProfilePolicy.sanitizedPin($0, maxDigits: maxDigits) }
                        ))
                        .keyboardType(.numberPad)
                        .veraField()
                        .accessibilityLabel("Type PIN again")
                    }

                    if mismatch {
                        Text("Those PINs don't match.")
                            .veraFont(.small)
                            .foregroundStyle(Dx.danger)
                    }

                    HStack(spacing: VeraSpace.md) {
                        VeraButton(label: "Cancel", wide: true) {
                            pin = ""
                            again = ""
                            dismiss()
                        }
                        VeraButton(label: "Set", kind: .primary, wide: true) {
                            let typed = pin
                            pin = ""
                            again = ""
                            dismiss()
                            onSave(typed)
                        }
                        .disabled(!canSubmit)
                    }
                }
                .padding(VeraSpace.gutter)
            }
            .tellsSheetHeight()
            .onDisappear {
                pin = ""
                again = ""
            }
        }
    }
}
