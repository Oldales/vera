import Foundation
import Observation
import UIKit

/**
 * A new Vera for iPhone, offered once a day at most: the app looks at the GitHub releases of the
 * repository it was built from (as the Android apps do) and, when there's a newer one with a
 * Vera-iOS.ipa, offers to open its page (an IPA is installed with SideStore, AltStore or Sideloadly,
 * which can't be done from inside the app). The sheet is UI/Notices/UpdateOffer.swift.
 */
@MainActor
enum Updates {
    struct Release: Identifiable {
        var version: String
        var page: URL
        var notes: String? = nil
        /** The IPA's, in bytes; 0 when GitHub didn't say */
        var size: Int64 = 0
        var id: String { version }
    }

    /** What the screens and the look for a release know of each other */
    @MainActor
    @Observable
    final class Desk {
        /** Nothing else is on screen or about to be: a release may be offered (WhatsNewSheet keeps it) */
        @ObservationIgnored var clear = false
        /** Stuck on Who's watching because the page never started: an update may show over it */
        @ObservationIgnored var overCover = false
        /** Found because someone asked, on its way to the sheet (UpdateOffer takes it) */
        var asked: Release?
        /** A newer version there is, unless it was skipped: for Profile's line */
        fileprivate(set) var newer: String?

        fileprivate init() {
            newer = Updates.toTell(Updates.defaults.string(forKey: "update.newer"))
        }
    }
    static let desk = Desk()

    /** The version found last time, if it's still one to tell about */
    static func stillNewer(_ version: String?, current: String, skipped: String?) -> String? {
        guard let version, isNewer(version, than: current), version != skipped else { return nil }
        return version
    }

    /** For Profile's line: never a release on Vera Beta */
    private static func toTell(_ version: String?) -> String? {
        isBeta ? nil : stillNewer(version, current: Page.version, skipped: defaults.string(forKey: "update.skipped"))
    }

    /** The repository it was built from (the Info.plist's, set by the build) */
    static let repo: String = {
        let raw = (Bundle.main.object(forInfoDictionaryKey: "DxbiUpdateRepo") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return (raw?.isEmpty == false) ? raw! : "Oldales/vera"
    }()
    private static let asset = "Vera-iOS.ipa"
    /** Vera Beta: SideStore or AltStore offers its updates (ios/source.mjs), and a release isn't one of them */
    static let isBeta = Bundle.main.object(forInfoDictionaryKey: "VeraBeta") as? String == "YES"
    // Vera: releases are in a private repository, read with a read-only token the app carries
    // (vera-update-token in the app, added when the release is made). It looks at most once a day.
    private static let token: String? = Bundle.main.url(forResource: "vera-update-token", withExtension: nil)
        .flatMap { try? String(contentsOf: $0, encoding: .utf8) }?.trimmingCharacters(in: .whitespacesAndNewlines)
    private static func veraDue() -> Bool {
        let last = defaults.double(forKey: "vera.lastCheck")
        let age = Date().timeIntervalSince1970 - last
        return last == 0 || age < 0 || age >= 24 * 60 * 60
    }
    private static let recheck: TimeInterval = 6 * 60 * 60
    private static var lastCheck: Date = .distantPast
    private static let defaults = UserDefaults.standard

    /** A newer release to offer, once nothing else is on screen; or nil (none, offline, or skipped) */
    static func check(onFailure: @MainActor () -> Void) async -> Release? {
        #if DEBUG && targetEnvironment(simulator)
        if let fixture = VeraFixture.current, !fixture.has("dx", method: "vera.release") { return nil }
        #endif
        guard !isBeta, Date().timeIntervalSince(lastCheck) > recheck, veraDue(), !repo.isEmpty, repo.contains("/") else { return nil }
        lastCheck = Date()
        guard let found = await look() else { onFailure(); return nil }
        let wanted = remember(found) && defaults.string(forKey: "update.skipped") != found.version
        // (the day's look counts once it's offered: an app closed before that looks again)
        if wanted { await untilClear() }
        defaults.set(Date().timeIntervalSince1970, forKey: "vera.lastCheck")
        return wanted ? found : nil
    }

    /**
     * Check for updates, pressed by someone: a newer release opens its sheet, one they skipped too. What else there is to
     * say goes to [say], in Android's words
     */
    static func ask(_ say: @MainActor (String) -> Void) async {
        guard !isBeta else { return say("Vera Beta gets its updates in SideStore or AltStore.") }
        guard !asking else { return }
        asking = true
        defer { asking = false }
        say("Looking for an update…")
        guard let found = await look() else { return say("Couldn't check for updates right now. Try again in a moment.") }
        lastCheck = Date()
        defaults.set(Date().timeIntervalSince1970, forKey: "vera.lastCheck")
        if remember(found) { desk.asked = found } else { say("You have the latest: Vera \(Page.version)") }
    }
    private static var asking = false

    /** Whether [found] is newer than this Vera; kept for Profile's line */
    private static func remember(_ found: Release) -> Bool {
        let newer = isNewer(found.version, than: Page.version)
        defaults.set(newer ? found.version : nil, forKey: "update.newer")
        desk.newer = toTell(found.version)
        return newer
    }

    /** Not over Who's watching, What's new, a video or an open sheet: it waits for the app's own screens
        (unless stuck on Who's watching because the page never started, where the update may be what fixes it) */
    private static func untilClear() async {
        while !((desk.clear && bare) || (desk.overCover && coverBare)) { try? await Task.sleep(for: .seconds(0.5)) }
    }

    /** The app's own screens are in front, with nothing over them, coming or going: a sheet asked for now does open */
    static var bare: Bool { PlayerHost.front().map { $0.presentingViewController == nil } ?? false }

    /** Who's watching's cover is in front, with no alert or sheet over it yet */
    static var coverBare: Bool {
        guard let top = PlayerHost.front() else { return false }
        return top.presentingViewController != nil && top.presentingViewController?.presentingViewController == nil && !(top is UIAlertController)
    }

    static func skip(_ release: Release) {
        defaults.set(release.version, forKey: "update.skipped")
        desk.newer = nil
    }

    private static func look() async -> Release? {
        #if DEBUG && targetEnvironment(simulator)
        if VeraFixture.current != nil { return await madeUp() }
        #endif
        var found = await fromApi()
        if found == nil { found = await fromPage() }
        return found
    }

    #if DEBUG && targetEnvironment(simulator)
    /** A test's made-up release (ios/Tests/Fixtures/update.json), as GitHub would tell of it */
    private static func madeUp() async -> Release? {
        guard var o = (try? await VeraFixture.current?.call("dx", ["method": "vera.release"])) as? JSON else { return nil }
        o["html_url"] = "https://github.com/\(repo)/releases/tag/\(o.string("tag_name"))"
        return release(from: o)
    }
    #endif

    /** GitHub's API: the latest release, if it has the IPA (fully uploaded) */
    private static func fromApi() async -> Release? {
        guard let url = URL(string: "https://api.github.com/repos/\(repo)/releases/latest") else { return nil }
        var request = URLRequest(url: url)
        request.setValue("dxbi-ios", forHTTPHeaderField: "User-Agent")
        let authToken = (token?.isEmpty == false) ? token : nil
        if let authToken { request.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization") }
        // (NetLoad: a redirect to another site doesn't get the token)
        guard var answer = try? await NetLoad.run(request, .init(redirects: 5, limit: 2 << 20, seconds: 30)) else { return nil }
        var status = answer.status
        if authToken != nil, status == 401 || status == 403 {
            var publicRequest = URLRequest(url: url)
            publicRequest.setValue("dxbi-ios", forHTTPHeaderField: "User-Agent")
            guard let retry = try? await NetLoad.run(publicRequest, .init(redirects: 5, limit: 2 << 20, seconds: 30)) else { return nil }
            answer = retry
            status = answer.status
        }
        guard status == 200, let o = (try? JSONSerialization.jsonObject(with: answer.data)) as? JSON else { return nil }
        return release(from: o)
    }

    /** A release as GitHub's API tells of it; nil without the IPA, or while that is still being uploaded */
    static func release(from o: JSON) -> Release? {
        guard let file = o.objects("assets").first(where: { $0.string("name") == asset && ($0.text("state") ?? "uploaded") == "uploaded" }),
              let page = releasePage(o.string("html_url")) else { return nil }
        return Release(
            version: o.string("tag_name").replacingOccurrences(of: "v", with: ""),
            page: page,
            notes: releaseNotes(from: o.text("body")),
            size: Int64(file.double("size"))
        )
    }

    /** "45.8 MB", as Android writes it; "" when it isn't known */
    static func sizeText(_ bytes: Int64) -> String {
        guard bytes > 0 else { return "" }
        let kb = Double(bytes) / 1024
        return kb < 1024 ? String(format: "%.0f KB", kb) : String(format: "%.1f MB", kb / 1024)
    }

    /** A release's page, opened in the browser: only GitHub's own, over https */
    static func releasePage(_ link: String) -> URL? {
        guard let page = URL(string: link), page.scheme?.lowercased() == "https", page.host?.lowercased() == "github.com",
              page.port == nil || page.port == 443, page.user == nil else { return nil }
        return page
    }

    /** Pulls only "All devices" and "iPhone and iPad" notes from `## What's new`, merging optional New/Improved/Fixed categories (ReleaseNotesSpec.lean) */
    static func releaseNotes(from body: String?) -> String? {
        guard let body, !body.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        enum Section { case all, ios, other }
        enum Category { case general, new, improved, fixed }
        struct Buckets {
            var general: [String] = []
            var new: [String] = []
            var improved: [String] = []
            var fixed: [String] = []

            mutating func append(_ text: String, to cat: Category) {
                switch cat {
                case .general: general.append(text)
                case .new: new.append(text)
                case .improved: improved.append(text)
                case .fixed: fixed.append(text)
                }
            }

            mutating func appendContinuation(_ text: String, to cat: Category) {
                switch cat {
                case .general where !general.isEmpty: general[general.count - 1] += " \(text)"
                case .new where !new.isEmpty: new[new.count - 1] += " \(text)"
                case .improved where !improved.isEmpty: improved[improved.count - 1] += " \(text)"
                case .fixed where !fixed.isEmpty: fixed[fixed.count - 1] += " \(text)"
                default: break
                }
            }
        }

        var allBuckets = Buckets()
        var iosBuckets = Buckets()
        var inWhatsNew = false
        var current: Section?
        var currentCategory: Category?
        var inBullet = false

        let normalized = body.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        for rawLine in normalized.components(separatedBy: "\n") {
            let trimmed = rawLine.trimmingCharacters(in: .whitespaces)

            if !inWhatsNew {
                if let heading = headingText(trimmed, hashes: 2), isWhatsNewHeading(heading) {
                    inWhatsNew = true
                }
                continue
            }

            if headingText(trimmed, hashes: 1) != nil || headingText(trimmed, hashes: 2) != nil {
                break
            }

            if let sub = headingText(trimmed, hashes: 3) {
                switch sub.lowercased() {
                case "all devices": current = .all
                case "iphone and ipad": current = .ios
                default: current = .other
                }
                currentCategory = (current == .all || current == .ios) ? .general : nil
                inBullet = false
                continue
            }

            if let cat = headingText(trimmed, hashes: 4) {
                if current == .all || current == .ios {
                    switch cat.lowercased() {
                    case "new": currentCategory = .new
                    case "improved": currentCategory = .improved
                    case "fixed": currentCategory = .fixed
                    default: currentCategory = nil
                    }
                } else {
                    currentCategory = nil
                }
                inBullet = false
                continue
            }

            if trimmed.hasPrefix("#"),
               let afterHashes = trimmed.drop(while: { $0 == "#" }).first,
               afterHashes == " " || afterHashes == "\t" {
                currentCategory = nil
                inBullet = false
                continue
            }

            if trimmed.isEmpty {
                inBullet = false
                continue
            }

            guard let activeSection = current, activeSection == .all || activeSection == .ios,
                  let activeCategory = currentCategory else { continue }

            if let bullet = bulletText(trimmed) {
                if activeSection == .all {
                    allBuckets.append("- \(bullet)", to: activeCategory)
                } else {
                    iosBuckets.append("- \(bullet)", to: activeCategory)
                }
                inBullet = true
            } else if inBullet {
                if activeSection == .all {
                    allBuckets.appendContinuation(trimmed, to: activeCategory)
                } else {
                    iosBuckets.appendContinuation(trimmed, to: activeCategory)
                }
            }
        }

        let general = allBuckets.general + iosBuckets.general
        let groups: [(String, [String])] = [
            ("New", allBuckets.new + iosBuckets.new),
            ("Improved", allBuckets.improved + iosBuckets.improved),
            ("Fixed", allBuckets.fixed + iosBuckets.fixed),
        ].filter { !$0.1.isEmpty }

        if general.isEmpty && groups.isEmpty { return nil }
        if groups.isEmpty { return general.joined(separator: "\n") }

        var blocks: [String] = []
        if !general.isEmpty { blocks.append(general.joined(separator: "\n")) }
        for (name, items) in groups {
            blocks.append("#### \(name)\n\(items.joined(separator: "\n"))")
        }
        return blocks.joined(separator: "\n\n")
    }

    private static func headingText(_ trimmed: String, hashes: Int) -> String? {
        let prefix = String(repeating: "#", count: hashes)
        guard trimmed.hasPrefix(prefix) else { return nil }
        let rest = trimmed.dropFirst(hashes)
        guard let first = rest.first, first == " " || first == "\t" else { return nil }
        let text = rest.trimmingCharacters(in: .whitespaces)
        return text.isEmpty ? nil : text
    }

    private static func isWhatsNewHeading(_ heading: String) -> Bool {
        let words = heading
            .replacingOccurrences(of: "\u{2019}", with: "'")
            .lowercased()
            .split(whereSeparator: { $0 == " " || $0 == "\t" })
            .map(String.init)
        return words == ["what's", "new"]
    }

    private static func bulletText(_ trimmed: String) -> String? {
        guard trimmed.hasPrefix("-") || trimmed.hasPrefix("*") else { return nil }
        let rest = trimmed.dropFirst()
        guard let first = rest.first, first == " " || first == "\t" else { return nil }
        let text = rest.trimmingCharacters(in: .whitespaces)
        return text.isEmpty ? nil : text
    }

    /** GitHub's API allows few checks per connection; the releases page redirects to the latest tag without a limit */
    private static func fromPage() async -> Release? {
        guard let latest = URL(string: "https://github.com/\(repo)/releases/latest") else { return nil }
        var head = URLRequest(url: latest)
        head.httpMethod = "HEAD"
        guard let (_, response) = try? await URLSession.shared.data(for: head),
              (response as? HTTPURLResponse)?.statusCode == 200,
              let page = response.url,
              page.scheme == "https", page.host == "github.com",
              page.path.hasPrefix("/\(repo)/releases/tag/"),
              let tag = page.pathComponents.last, tag.hasPrefix("v"),
              let file = URL(string: "https://github.com/\(repo)/releases/download/\(tag)/\(asset)") else { return nil }
        var probe = URLRequest(url: file)
        probe.httpMethod = "HEAD"
        guard let (_, fileResponse) = try? await URLSession.shared.data(for: probe), (fileResponse as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return Release(version: String(tag.dropFirst()), page: page, size: max(fileResponse.expectedContentLength, 0))
    }

    static func isNewer(_ candidate: String, than current: String) -> Bool {
        let a = candidate.split(separator: ".").map { Int($0) ?? 0 }
        let b = current.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(a.count, b.count) {
            let x = i < a.count ? a[i] : 0, y = i < b.count ? b[i] : 0
            if x != y { return x > y }
        }
        return false
    }
}
