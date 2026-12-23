import Foundation

/**
 * A stremio:// link from another app or a web page: an addon's install link (stremio://its.site/…/manifest.json), or a
 * title (stremio:///detail/movie/tt0111161, with a video's id after it or not). Anyone can write one, so anything else
 * is nothing. Only Foundation, so it can be tested off a phone.
 */
enum StremioLink: Equatable {
    /** The manifest's address, always https */
    case addon(String)
    case title(type: String, id: String)

    static func read(_ url: URL) -> StremioLink? {
        guard url.scheme?.lowercased() == "stremio", var parts = URLComponents(url: url, resolvingAgainstBaseURL: false) else { return nil }
        let host = (parts.host ?? "").lowercased()
        // (some sites leave out the third slash, and "detail" lands where the site's name goes)
        let path = (host == "detail" ? [host] : []) + url.pathComponents.filter { $0 != "/" }
        if host.isEmpty || host == "detail" {
            guard path.count == 3 || path.count == 4, path[0] == "detail", isWord(path[1]), isWord(path[2]) else { return nil }
            return .title(type: path[1], id: path[2])
        }
        // (a name before the site's would read as another site's: stremio://known.site@other.site/manifest.json)
        guard parts.user == nil, parts.password == nil, parts.path.hasSuffix("/manifest.json") else { return nil }
        parts.scheme = "https"
        parts.fragment = nil
        return NetGuard.webURL(parts.string).map { .addon($0.absoluteString) }
    }

    /** A type or an id as Stremio's addons write them: tt0111161, kitsu:1376, a channel's id */
    private static func isWord(_ text: String) -> Bool {
        (1...200).contains(text.utf8.count) && text.unicodeScalars.allSatisfy {
            CharacterSet.alphanumerics.contains($0) || "-_.:~|@+=,".unicodeScalars.contains($0)
        }
    }
}
