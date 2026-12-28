import Foundation

/**
 * What a download keeps on the phone about itself (its item.json, Downloads.swift): what the list and the player show, and
 * what the kids and 18+ checks need. The stream's address and headers (debrid links, cookies, tokens) are only for
 * downloading it, so they never reach the disk.
 */
enum SavedDownload {

    private static let keys: Set<String> = [
        "title", "subtitle", "background", "poster", "accent", "metaType", "veraTitle", "videoId", "veraAdult", "autoSkip",
        "upNext", "subtitleStyle", "audioLanguage", "subtitleLanguage", "filename", "subtitles",
        "season", "number", "quality", "provider", "size", "veraAdultTitle", "veraAdultAllowed",
    ]
    private static let subtitleKeys: Set<String> = ["file", "label", "lang", "source", "start"]
    private static let mediaEndings: Set<String> = ["mkv", "mp4", "m4v", "avi", "mov", "webm", "ts", "m2ts", "mpg", "mpeg", "wmv", "flv", "ogv", "3gp"]

    /** [payload] without its address, headers and links. Doing it again changes nothing */
    static func kept(_ payload: JSON) -> JSON {
        var out = payload.filter { keys.contains($0.key) }
        // Normalize phone.download fields ("type" / "metaId") to the player handoff's ("metaType" / "veraTitle")
        if out.text("metaType") == nil, let type = payload.text("type") { out["metaType"] = type }
        if out.text("veraTitle") == nil, let metaId = payload.text("metaId") { out["veraTitle"] = metaId }
        out["subtitles"] = payload.objects("subtitles").filter { $0.text("file") != nil }.map { $0.filter { subtitleKeys.contains($0.key) } }
        out["filename"] = payload.text("filename").flatMap(mediaName) ?? fileName(of: payload.string("url"))
        return out
    }

    /** Whether [payload] still has something [kept] would take out */
    static func needsScrub(_ payload: JSON) -> Bool {
        payload.keys.contains { !keys.contains($0) } || payload.objects("subtitles").contains { s in s.keys.contains { !subtitleKeys.contains($0) } }
    }

    /** The video's name in its address, for the 18+ check; nil when the last part isn't one (it can be a token) */
    static func fileName(of address: String) -> String? {
        let path = address.prefix { $0 != "?" && $0 != "#" }
        guard let last = path.split(separator: "/").last else { return nil }
        return mediaName(String(last).removingPercentEncoding ?? String(last))
    }

    /** [name] when it's a video file's, without any folders in front */
    static func mediaName(_ name: String) -> String? {
        guard let last = name.split(separator: "/").last.map(String.init), let dot = last.lastIndex(of: "."), dot != last.startIndex,
              mediaEndings.contains(last[last.index(after: dot)...].lowercased()) else { return nil }
        return last
    }

    /** An address for the page's checks (phone.veraSavedLink), which read the video's name from it. It leads nowhere */
    static func standIn(_ payload: JSON) -> String {
        let name = payload.text("filename") ?? "video"
        return "https://saved.invalid/" + (name.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: ".-_"))) ?? "video")
    }

    /** The ending to save a video with: the first of [names] that has a sensible one */
    static func ending(_ names: [String?]) -> String {
        for name in names.compactMap({ $0 }) {
            let e = (name as NSString).pathExtension.lowercased()
            if (1...4).contains(e.count), e.utf8.allSatisfy({ (48...57).contains($0) || (97...122).contains($0) }) { return e }
        }
        return "mkv"
    }

    /** Whole or not at all, and unreadable until the phone has been unlocked once since it started */
    static func write(_ data: Data, to file: URL) throws {
        #if os(iOS)
        try data.write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
        #else
        try data.write(to: file, options: .atomic)
        #endif
    }
}
