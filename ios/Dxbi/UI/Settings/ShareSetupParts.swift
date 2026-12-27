import CoreImage
import Foundation
import SwiftUI

// Pure helpers, race-free option tracker, and shared UI pieces for Share your setup (matching Android's VeraShare.kt).

/** The code "Make a code" shows, and which try made it */
struct ShareCodeOnScreen: Equatable {
    var attempt = 0
    var code: String?
}

enum ShareParts {
    /** Whether what the server said about a code may still change the screen: only while that code is on it, still waiting,
        with no Approve, Deny or Cancel on its way (that answer is the newer one) */
    static func mayApply(askedFor: ShareCodeOnScreen, now: ShareCodeOnScreen, waiting: Bool, acting: Bool) -> Bool {
        askedFor == now && now.code != nil && waiting && !acting
    }

    private static let allowedCodeChars = Set("ABCDEFGHJKLMNPQRSTUVWXYZ23456789")

    /** Person & addon deterministic colour palette (matching Android's VeraShareParts.COLOURS) */
    private static let paletteRgb: [UInt32] = [
        0x00897B, 0xF4511E, 0x7E57C2, 0x3949AB,
        0xC0CA33, 0xD81B60, 0x5E35B1, 0x039BE5,
    ]

    /** Extracts the 8-character code (no I, O, 0 or 1) from typed, pasted or QR text ("k7p4 qx9m", "vera-share:K7P4QX9M") */
    static func code(_ text: String) -> String {
        let upper = text.uppercased()
        let body: Substring
        if let range = upper.range(of: "VERA-SHARE:") {
            body = upper[range.upperBound...]
        } else {
            body = upper[...]
        }
        return String(body.filter { allowedCodeChars.contains($0) }.prefix(8))
    }

    /** Formats an 8-character code with a center space ("K7P4 QX9M") */
    static func shown(_ code: String) -> String {
        guard code.count > 4 else { return code }
        return "\(code.prefix(4)) \(code.dropFirst(4))"
    }

    /** Deterministic colour for a person or addon name (same hash formula as Java's String.hashCode for Android parity) */
    static func colourRgb(_ name: String) -> UInt32 {
        var h: Int32 = 0
        for u in name.utf16 {
            h = h &* 31 &+ Int32(u)
        }
        let idx = Int(((Int64(h) % Int64(paletteRgb.count)) + Int64(paletteRgb.count)) % Int64(paletteRgb.count))
        return paletteRgb[idx]
    }

    /** Masks an email address as "s••••@example.com" */
    static func mask(_ email: String?) -> String {
        guard let email, let at = email.lastIndex(of: "@"), at > email.startIndex else { return "" }
        return "\(email.prefix(1))••••\(email[at...])"
    }

    /** "today", "yesterday", or "18 Nov" */
    static func day(_ atMs: Double, now: Date = Date(), calendar: Calendar = .current) -> String {
        guard atMs > 0 else { return "" }
        let then = Date(timeIntervalSince1970: atMs / 1000)
        let startNow = calendar.startOfDay(for: now)
        let startThen = calendar.startOfDay(for: then)
        let days = calendar.dateComponents([.day], from: startThen, to: startNow).day ?? 0
        switch days {
        case 0: return "today"
        case 1: return "yesterday"
        default:
            let f = DateFormatter()
            f.locale = Locale(identifier: "en_US_POSIX")
            f.dateFormat = "d MMM"
            return f.string(from: then)
        }
    }

    /** "just now", "2 min ago", "3 h ago", or "18 Nov" */
    static func ago(_ atMs: Double, now: Date = Date(), calendar: Calendar = .current) -> String {
        guard atMs > 0 else { return "" }
        let minutes = Int((now.timeIntervalSince1970 * 1000 - atMs) / 60_000)
        if minutes < 1 { return "just now" }
        if minutes < 60 { return "\(minutes) min ago" }
        if minutes < 24 * 60 { return "\(minutes / 60) h ago" }
        return day(atMs, now: now, calendar: calendar)
    }

    /** What Profile's Share your setup row says (nil falls back to default copy) */
    static func note(from state: JSON) -> String? {
        let sharing = state.objects("links").map { let n = $0.string("name"); return n.isEmpty ? "someone" : n }
        let from = state.objects("from").map { let n = $0.string("name"); return n.isEmpty ? "someone" : n }
        switch sharing.count {
        case 1: return "Sharing with \(sharing[0])"
        case 2: return "Sharing with \(sharing[0]) and \(sharing[1])"
        case 3...: return "Sharing with \(sharing[0]), \(sharing[1]) and \(sharing.count - 2) more"
        default:
            return from.first.map { "You get \($0)'s setup" }
        }
    }

    /** "addons", "addons and Home", "addons, Home and settings" */
    static func what(home: Bool, settings: Bool) -> String {
        var parts = ["addons"]
        if home { parts.append("Home") }
        if settings { parts.append("settings") }
        if parts.count > 2 {
            return parts.dropLast().joined(separator: ", ") + " and " + (parts.last ?? "")
        }
        return parts.joined(separator: " and ")
    }

    /** Human-readable addon resource types ("Films, series") */
    static func addonKinds(_ types: [String]) -> String {
        var seen: Set<String> = []
        var out: [String] = []
        for t in types {
            let label: String? = switch t {
            case "movie": "Films"
            case "series": "series"
            case "anime": "anime"
            case "tv": "TV"
            case "channel": "channels"
            default: nil
            }
            if let label, seen.insert(label).inserted { out.append(label) }
        }
        guard !out.isEmpty else { return "Streams and more" }
        let joined = out.joined(separator: ", ")
        guard let first = joined.first else { return "Streams and more" }
        return first.uppercased() + joined.dropFirst()
    }

    /** Non-retryable Share v2 failure reasons (matches Android's VeraShareSettingUp) */
    private static let terminalReasons: Set<String> = [
        "changed", "accountChanged", "signedOut", "ended", "used", "denied",
    ]

    static func canRetry(reason: String) -> Bool {
        !terminalReasons.contains(reason)
    }

    private static let qrContext = CIContext()

    /** Generates a crisp scannable QR code CGImage for a share payload ("vera-share:K7P4QX9M") */
    static func qrImage(for payload: String) -> CGImage? {
        guard let data = payload.data(using: .utf8),
              let filter = CIFilter(name: "CIQRCodeGenerator") else { return nil }
        filter.setValue(data, forKey: "inputMessage")
        filter.setValue("M", forKey: "inputCorrectionLevel")
        guard let output = filter.outputImage else { return nil }
        let scaled = output.transformed(by: CGAffineTransform(scaleX: 10, y: 10))
        return qrContext.createCGImage(scaled, from: scaled.extent)
    }
}

/** Tracks in-flight Share option toggles so overlapping failures always roll back to the last confirmed value */
@MainActor
final class ShareOptionTries {
    private var last = 0
    private var latest: [String: Int] = [:]
    private var confirmed: [String: Bool] = [:]

    func begin(_ key: String, shown: Bool) -> Int {
        if confirmed[key] == nil { confirmed[key] = shown }
        last += 1
        latest[key] = last
        return last
    }

    /** Returns the final switch state once no newer toggle for [key] is in flight, or nil while a newer one is pending */
    func end(_ key: String, id: Int, saved: Bool?) -> Bool? {
        if let saved { confirmed[key] = saved }
        guard latest[key] == id else { return nil }
        return confirmed.removeValue(forKey: key)
    }

    func reset() {
        last += 1
        latest = [:]
        confirmed = [:]
    }
}

// MARK: - Shared Share UI rows

struct ShareSwitchRow: View {
    var title: String
    var note: String
    var isOn: Bool
    var enabled = true
    var onChange: ((Bool) -> Void)?

    private var interactive: Bool { enabled && onChange != nil }

    var body: some View {
        HStack(spacing: VeraSpace.lg) {
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text(title)
                    .veraFont(.control)
                    .foregroundStyle(Dx.text)
                    .opacity(enabled ? 1 : 0.45)
                Text(note)
                    .veraFont(.small)
                    .foregroundStyle(Dx.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .contentShape(.rect)
            .onTapGesture {
                guard interactive else { return }
                VeraHaptics.tick()
                onChange?(!isOn)
            }
            .accessibilityHidden(true)

            Toggle(
                title,
                isOn: Binding(get: { isOn }, set: { next in
                    guard interactive else { return }
                    VeraHaptics.tick()
                    onChange?(next)
                })
            )
            .labelsHidden()
            .tint(Dx.accent)
            .disabled(!interactive)
            .accessibilityLabel("\(title). \(note)")
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.vertical, VeraSpace.md)
        .frame(minHeight: 58)
    }
}

struct SharePersonRow: View {
    var name: String
    var note: String
    var onTap: (() -> Void)?

    var body: some View {
        Group {
            if let onTap {
                Button {
                    VeraHaptics.tick()
                    onTap()
                } label: {
                    rowContent(chevron: true)
                }
                .buttonStyle(VeraPressStyle(scale: 0.982))
            } else {
                rowContent(chevron: false)
            }
        }
    }

    private func rowContent(chevron: Bool) -> some View {
        HStack(spacing: VeraSpace.lg) {
            ViewerFace(viewer: Viewer(id: "", name: name, rgb: ShareParts.colourRgb(name)), size: 40)
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text(name)
                    .veraFont(.control)
                    .foregroundStyle(Dx.text)
                if !note.isEmpty {
                    Text(note)
                        .veraFont(.small)
                        .foregroundStyle(Dx.muted)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if chevron {
                Image(systemName: "chevron.right")
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Dx.quiet)
                    .accessibilityHidden(true)
            }
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.vertical, VeraSpace.md)
        .frame(minHeight: 56)
        .contentShape(.rect)
        .accessibilityElement(children: .combine)
    }
}

struct ShareInfoNote: View {
    var text: String
    var symbol: String? = "info.circle"

    var body: some View {
        HStack(alignment: .top, spacing: VeraSpace.sm) {
            if let symbol {
                Image(systemName: symbol)
                    .font(.system(size: 15, weight: .regular))
                    .foregroundStyle(Dx.muted)
                    .padding(.top, VeraSpace.hair)
                    .accessibilityHidden(true)
            }
            Text(text)
                .veraFont(.small)
                .foregroundStyle(Dx.muted)
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.top, VeraSpace.sm)
    }
}

struct ShareAddonRow: View {
    var addon: JSON
    var faint = false

    private var name: String {
        let n = addon.string("name")
        return n.isEmpty ? addon.string("id") : n
    }

    private var subtitle: String {
        let host = addon.string("host")
        let types = (addon["types"] as? [Any])?.compactMap { $0 as? String } ?? []
        let kinds = ShareParts.addonKinds(types)
        return host.isEmpty ? kinds : "\(host) · \(kinds)"
    }

    var body: some View {
        HStack(spacing: VeraSpace.lg) {
            ViewerFace(viewer: Viewer(id: "", name: name, rgb: ShareParts.colourRgb(name)), size: 40)
                .clipShape(RoundedRectangle(cornerRadius: VeraRadius.poster))
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text(name)
                    .veraFont(.control)
                    .foregroundStyle(Dx.text)
                Text(subtitle)
                    .veraFont(.small)
                    .foregroundStyle(faint ? Dx.quiet : Dx.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.vertical, VeraSpace.sm)
        .accessibilityElement(children: .combine)
    }
}

struct ShareAlsoRow: View {
    var symbol: String
    var title: String
    var note: String

    var body: some View {
        HStack(spacing: VeraSpace.lg) {
            Image(systemName: symbol)
                .font(.system(size: 18, weight: .medium))
                .foregroundStyle(Dx.text)
                .frame(width: 40, height: 40)
                .background(Dx.raised, in: RoundedRectangle(cornerRadius: VeraRadius.poster))
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: VeraSpace.hair) {
                Text(title)
                    .veraFont(.control)
                    .foregroundStyle(Dx.text)
                Text(note)
                    .veraFont(.small)
                    .foregroundStyle(Dx.muted)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(.horizontal, VeraSpace.gutter)
        .padding(.vertical, VeraSpace.sm)
        .accessibilityElement(children: .combine)
    }
}

struct ShareCheckRow: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var label: String
    var done: Bool

    var body: some View {
        HStack(spacing: VeraSpace.md) {
            ZStack {
                Circle()
                    .fill(done ? Dx.ivory : .clear)
                    .overlay(Circle().strokeBorder(done ? Dx.ivory : Dx.borderStrong, lineWidth: 1.5))
                if done {
                    Image(systemName: "checkmark")
                        .font(.system(size: 11, weight: .bold))
                        .foregroundStyle(Dx.ink)
                }
            }
            .frame(width: 22, height: 22)
            Text(label)
                .veraFont(.label)
                .foregroundStyle(done ? Dx.text : Dx.muted)
        }
        .animation(VeraMotion.calm(reduceMotion, VeraMotion.standard(VeraMotion.ui)), value: done)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label), \(done ? "done" : "waiting")")
    }
}

/** Progress ring during Share your setup approval and copying; respects Reduce Motion */
struct ShareSettingUpRing: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    var finished: Bool
    var failed: Bool

    var body: some View {
        ZStack {
            if failed {
                Circle()
                    .fill(Dx.surface)
                    .overlay(Circle().strokeBorder(Dx.danger.opacity(0.45), lineWidth: 2))
                Image(systemName: "exclamationmark.triangle")
                    .font(.system(size: 32, weight: .medium))
                    .foregroundStyle(Dx.danger)
            } else if finished {
                Circle()
                    .stroke(Dx.ivory, lineWidth: 4)
                Image(systemName: "checkmark")
                    .font(.system(size: 34, weight: .bold))
                    .foregroundStyle(Dx.ivory)
            } else if reduceMotion {
                Circle()
                    .stroke(Dx.fillStrong, lineWidth: 4)
                ProgressView()
                    .tint(Dx.ivory)
            } else {
                TimelineView(.animation) { timeline in
                    let turn = timeline.date.timeIntervalSinceReferenceDate.truncatingRemainder(dividingBy: 1.0)
                    ZStack {
                        Circle()
                            .stroke(Dx.fillStrong, lineWidth: 4)
                        Circle()
                            .trim(from: 0, to: 0.25)
                            .stroke(Dx.ivory, style: StrokeStyle(lineWidth: 4, lineCap: .round))
                            .rotationEffect(.degrees(turn * 360 - 90))
                    }
                }
            }
        }
        .frame(width: 88, height: 88)
        .accessibilityHidden(true)
    }
}
