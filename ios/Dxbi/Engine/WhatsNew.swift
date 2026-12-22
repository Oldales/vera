import Foundation

/**
 * "What's new", once on the first open after an update (rule: vera/proofs/WhatsNewSpec.lean, the same as on
 * Android, TV and Windows). The notes ship inside the app (whats-new.md), so they show offline too.
 */
enum WhatsNew {
    struct News: Identifiable, Equatable {
        var version: String
        var lines: [String]
        var id: String { version }
    }

    struct Step: Equatable {
        var shows: Bool
        /** What to save: at once when nothing shows, else when the sheet is on screen */
        var newest: Int
    }

    static func step(seen: Int?, current: Int, wasHere: Bool, hasNotes: Bool) -> Step {
        let updated = seen.map { $0 < current } ?? wasHere
        return Step(shows: hasNotes && updated, newest: max(seen ?? current, current))
    }

    /** X.Y.Z as one number, without a beta's build number, so a version's notes show once; nil: no version */
    static func order(_ version: String) -> Int? {
        let parts = version.split(separator: ".", omittingEmptySubsequences: false).prefix(3).map { part in
            part.prefix { $0.isASCII && $0.isNumber }
        }
        guard parts.count == 3, parts.allSatisfy({ (1...6).contains($0.count) }),
              let major = Int(parts[0]), let minor = Int(parts[1]), let patch = Int(parts[2]) else { return nil }
        return (major * 1_000_000 + minor) * 1_000_000 + patch
    }

    /** The bullets of `Updates.releaseNotes`, one line each */
    static func lines(_ notes: String?) -> [String] {
        (notes ?? "").components(separatedBy: "\n").compactMap { line in
            guard line.hasPrefix("- ") else { return nil }
            return String(line.dropFirst(2))
        }
    }
}
