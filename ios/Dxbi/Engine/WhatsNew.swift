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

    enum Entry: Equatable {
        case heading(String)
        case item(title: String, body: String)
        case bullet(String)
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

    /**
     * Ordering number for What's new: X.Y.Z on release builds (so a release shows its notes once),
     * or the monotonically increasing 4th-segment beta build number on Vera Beta. nil: no version.
     */
    static func order(_ version: String, includeBetaBuild: Bool = false) -> Int? {
        let rawParts = version.split(separator: ".", omittingEmptySubsequences: false)
        if includeBetaBuild, rawParts.count >= 4 {
            let buildStr = rawParts[3].prefix { $0.isASCII && $0.isNumber }
            if (1...9).contains(buildStr.count), let build = Int(buildStr) { return build }
        }
        let parts = rawParts.prefix(3).map { part in
            part.prefix { $0.isASCII && $0.isNumber }
        }
        guard parts.count == 3, parts.allSatisfy({ (1...6).contains($0.count) }),
              let major = Int(parts[0]), let minor = Int(parts[1]), let patch = Int(parts[2]) else { return nil }
        return (major * 1_000_000 + minor) * 1_000_000 + patch
    }

    /** The category headings (`#### ...`) and bullets (`- ...`) of `Updates.releaseNotes`, one entry each */
    static func lines(_ notes: String?) -> [String] {
        (notes ?? "").components(separatedBy: "\n").compactMap { raw in
            let line = raw.trimmingCharacters(in: .whitespaces)
            if line.hasPrefix("#### ") {
                let heading = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                return heading.isEmpty ? nil : "#### \(heading)"
            }
            guard line.hasPrefix("- ") else { return nil }
            let text = String(line.dropFirst(2)).trimmingCharacters(in: .whitespaces)
            return text.isEmpty ? nil : text
        }
    }

    /** Parses `lines` into structured headings, legacy titled items, and compact inline bullets */
    static func entries(_ lines: [String]) -> [Entry] {
        lines.compactMap { line in
            if line.hasPrefix("#### ") {
                let title = line.dropFirst(5).trimmingCharacters(in: .whitespaces)
                return title.isEmpty ? nil : .heading(title)
            }
            if let item = splitItem(line) {
                return .item(title: item.title, body: item.body)
            }
            return .bullet(line)
        }
    }

    /** Splits a "**Title** — Body" (or en-dash / colon) bullet into a scannable title and body */
    static func splitItem(_ line: String) -> (title: String, body: String)? {
        let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.hasPrefix("**") else { return nil }
        let afterOpen = trimmed.dropFirst(2)
        guard let closeRange = afterOpen.range(of: "**") else { return nil }
        let title = String(afterOpen[..<closeRange.lowerBound]).trimmingCharacters(in: .whitespaces)
        var rest = afterOpen[closeRange.upperBound...].drop(while: { $0 == " " || $0 == "\t" })
        if rest.hasPrefix("—") || rest.hasPrefix("–") || rest.hasPrefix(":") {
            rest = rest.dropFirst()
        } else if rest.hasPrefix("--") {
            rest = rest.dropFirst(2)
        } else {
            return nil
        }
        let body = String(rest).trimmingCharacters(in: .whitespaces)
        guard !title.isEmpty, !body.isEmpty else { return nil }
        return (title, body)
    }
}
