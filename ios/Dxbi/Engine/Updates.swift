import Foundation
import UIKit

/**
 * A new dx.bi for iPhone release, offered once: the app looks at the GitHub releases of the
 * repository it was built from (as the Android apps do) and, when there's a newer one with a
 * dxbi.ipa, offers to open its page (an IPA is installed with SideStore, AltStore or Sideloadly,
 * which can't be done from inside the app).
 */
@MainActor
enum Updates {
    struct Release: Identifiable {
        var version: String
        var page: URL
        var id: String { version }
    }

    /** The repository it was built from (the Info.plist's, set by the build) */
    static let repo: String = {
        let raw = (Bundle.main.object(forInfoDictionaryKey: "DxbiUpdateRepo") as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return (raw?.isEmpty == false) ? raw! : "Oldales/vera"
    }()
    private static let asset = "Vera-iOS.ipa"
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

    /** A newer release to offer, or nil (none, offline, or skipped) */
    static func check(onFailure: @MainActor () -> Void) async -> Release? {
        guard Date().timeIntervalSince(lastCheck) > recheck, veraDue(), !repo.isEmpty, repo.contains("/") else { return nil }
        lastCheck = Date()
        var found = await fromApi()
        if found == nil { found = await fromPage() }
        guard let found else { onFailure(); return nil }
        defaults.set(Date().timeIntervalSince1970, forKey: "vera.lastCheck")
        guard isNewer(found.version, than: Page.version), defaults.string(forKey: "update.skipped") != found.version else { return nil }
        return found
    }

    static func skip(_ release: Release) { defaults.set(release.version, forKey: "update.skipped") }

    /** GitHub's API: the latest release, if it has the IPA (fully uploaded) */
    private static func fromApi() async -> Release? {
        guard let url = URL(string: "https://api.github.com/repos/\(repo)/releases/latest") else { return nil }
        var request = URLRequest(url: url)
        request.setValue("dxbi-ios", forHTTPHeaderField: "User-Agent")
        let authToken = (token?.isEmpty == false) ? token : nil
        if let authToken { request.setValue("Bearer \(authToken)", forHTTPHeaderField: "Authorization") }
        guard var (data, response) = try? await URLSession.shared.data(for: request) else { return nil }
        var status = (response as? HTTPURLResponse)?.statusCode ?? 0
        if authToken != nil, status == 401 || status == 403 {
            var publicRequest = URLRequest(url: url)
            publicRequest.setValue("dxbi-ios", forHTTPHeaderField: "User-Agent")
            guard let retry = try? await URLSession.shared.data(for: publicRequest) else { return nil }
            (data, response) = retry
            status = (response as? HTTPURLResponse)?.statusCode ?? 0
        }
        guard status == 200,
              let o = (try? JSONSerialization.jsonObject(with: data)) as? JSON,
              o.objects("assets").contains(where: { $0.string("name") == asset && ($0.text("state") ?? "uploaded") == "uploaded" }),
              let page = URL(string: o.string("html_url")), page.scheme == "https" else { return nil }
        return Release(version: o.string("tag_name").replacingOccurrences(of: "v", with: ""), page: page)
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
        return Release(version: String(tag.dropFirst()), page: page)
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
