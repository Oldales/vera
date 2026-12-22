import Foundation

/**
 * Subtitle files from the web, fetched by the app instead of mpv: mpv sends the stream's own headers (an addon's
 * proxyHeaders: cookies, tokens) with everything it opens, other addons' subtitles included. These requests carry none
 * of them, never leave https for http or reach the phone's own network (an addon could make the phone knock on a router
 * or a server at home), and a file over 5 MB is dropped. The player (Playback.swift) and Downloads both use it.
 */
enum SubtitleFetch {
    static let limit = 5 * 1024 * 1024

    /** (what NetGuard stops has its own words) */
    enum Failure: LocalizedError {
        case status(Int), cantWrite
        var errorDescription: String? {
            switch self {
            case .status(let code): "the server answered \(code)"
            case .cantWrite: "the file couldn't be saved"
            }
        }
    }

    /** The ending to save it with, "srt" when the address has none that makes sense */
    static func ending(_ url: URL) -> String {
        let e = url.pathExtension.lowercased()
        return (1...4).contains(e.count) && e.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber) } ? e : "srt"
    }

    /** Saves [url] as [file]. Private/LAN addresses are allowed only when directly on [sameOriginAs] (with redirects
     * disabled so a LAN subtitle can't bounce to another private host). Public same-origin subtitles keep 5 redirects. */
    static func save(_ url: URL, to file: URL, sameOriginAs stream: URL? = nil) async throws {
        let samePrivateOrigin = if let stream, NetGuard.isSameOrigin(stream, url) {
            await NetGuard.looksPrivate(url)
        } else {
            false
        }
        let answer = try await NetLoad.run(
            URLRequest(url: url),
            .init(redirects: samePrivateOrigin ? nil : 5, limit: limit, blockPrivate: !samePrivateOrigin, seconds: 60)
        )
        guard (200..<300).contains(answer.status) else { throw Failure.status(answer.status) }
        try Task.checkCancellation()
        do { try SavedDownload.write(answer.data, to: file) } catch { throw Failure.cantWrite }
    }

    // MARK: - The player's own

    /** Where the player keeps them while it's open. (Emptied once per run: a crash leaves the last video's behind.) */
    private static let root: URL = {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("player-subtitles", isDirectory: true)
        try? FileManager.default.removeItem(at: folder)
        return folder
    }()

    /** A folder for one video's subtitles, deleted when the player closes */
    static func newFolder() -> URL {
        let folder = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            print("[dx.bi] no folder for subtitles: \(error.localizedDescription)")
        }
        return folder
    }
}
