import Foundation

/** One language of the player's Subtitles or Audio menu, with its versions, best first */
struct MenuLanguage<Track>: Identifiable {
    let key: String
    let name: String
    let versions: [MenuVersion<Track>]
    var id: String { key }
}

/** [title]: what sets it apart ("SDH", "5.1"). [detail]: the rest, such as where it's from */
struct MenuVersion<Track> {
    let of: Track
    var title: String
    let detail: String
}

/** A version of a language in the Audio menu */
enum AudioVersion: Equatable {
    /** One the player has. [borrowed]: its sound comes from another copy */
    case track(MPV.Track, borrowed: Bool)
    /** One another copy says it has */
    case elsewhere(BorrowLanguage)
}

/** Sound from another copy, on its way or not to be had */
enum VersionStatus {
    case getting, failed

    var words: String { self == .getting ? "Getting it" : "Couldn't get it" }
}

/**
 * What the Audio menu says of other copies when it has no language of theirs to show (`note` in `LanguageMenuSpec.lean`).
 * [found]: how many it shows, nil when there was no list to look in. "" says nothing.
 */
enum BorrowNote {
    static let looking = "Looking for more languages…"
    static let none = "No other languages in the other copies"
    static let missed = "Couldn't look for other languages"

    static func of(possible: Bool, looking: Bool, found: Int?) -> String {
        guard possible else { return "" }
        if looking { return Self.looking }
        guard let found else { return missed }
        return found == 0 ? none : ""
    }

    /** Whether opening the menu looks (again): copies can still have been coming in the last time */
    static func looks(looking: Bool, found: Int?) -> Bool { !looking && (found ?? 0) == 0 }
}

/**
 * Which languages (keys) have a row on the menu itself, in order, and which under More languages. [base]: those of [main] that
 * aren't under More languages too
 */
struct MenuRows: Equatable {
    var main: [String] = []
    var base: [String] = []
    var more: [String] = []
}

/**
 * The player's Subtitles and Audio menus list languages, each once: a tap plays the language's best version, a tap on the one that
 * plays opens its versions. The same rules as Android's (`VeraLanguageMenu.kt`), proved in `vera/proofs/LanguageMenuSpec.lean`.
 *
 * One of these is a menu since it opened: [wanted] are the viewer's languages as they were then, and its rows move for nothing.
 * (The rows aren't watched by SwiftUI: looking again at the same languages gives the same rows, so any redraw may do it.)
 */
final class LanguageMenu {
    let wanted: [String]
    private(set) var rows = MenuRows()

    init(wanted: [String]) { self.wanted = wanted }

    /** [keep]: the key of the language that plays, or was just picked */
    func look<T>(_ all: [MenuLanguage<T>], keep: String?) { rows = Self.look(rows, all.map(\.key), wanted: wanted, keep: keep) }
    /** As More languages opens */
    func sort<T>(_ all: [MenuLanguage<T>]) { rows = Self.sorted(rows, all.map(\.key)) }
    func main<T>(_ all: [MenuLanguage<T>]) -> [MenuLanguage<T>] { Self.of(rows.main, all) }
    func more<T>(_ all: [MenuLanguage<T>]) -> [MenuLanguage<T>] { Self.of(rows.more, all) }

    // MARK: - Rows

    /** Up to this many languages are all on the menu itself */
    static let onePage = 5
    /** With more, this many of the viewer's own are */
    static let firstRows = 3

    /** Where a version from another copy is from */
    static let elsewhere = "From another copy"

    enum Tap { case play, versions, keep, nothing }

    /** [plays]: it's the language that plays. [getting]: another one's sound is on its way. [count]: its versions */
    static func tap(plays: Bool, getting: Bool = false, count: Int) -> Tap {
        !plays ? .play : getting ? .keep : count > 1 ? .versions : .nothing
    }

    /** The version a tap plays: one that couldn't be had makes way for the next, until none is left */
    static func best<T>(_ versions: [MenuVersion<T>], failed: (T) -> Bool) -> T { (versions.first { !failed($0.of) } ?? versions[0]).of }

    /**
     * The rows for the languages there are now ([there]), from [rows] as they were. A language keeps the place it got when it was
     * first seen: what comes in late, a pick or subtitles going off move no row, they only add some at the end.
     */
    static func look(_ rows: MenuRows, _ there: [String], wanted: [String], keep: String?) -> MenuRows {
        let first = distinct(wanted.map(SubtitleStart.spoken).filter { !$0.isEmpty && there.contains($0) })
        let belong: [String]
        if rows.more.isEmpty, there.count <= onePage {
            belong = first + there
        } else if first.isEmpty, rows.base.isEmpty {
            belong = Array(there.prefix(firstRows))
        } else {
            belong = Array(first.prefix(firstRows))
        }
        let base = distinct(rows.base + belong.filter { !rows.more.contains($0) })
        return MenuRows(
            main: distinct(rows.main + base + [keep].compactMap { $0 }.filter(there.contains)),
            base: base,
            more: distinct(rows.more + there.filter { !base.contains($0) })
        )
    }

    /** More languages as it opens: by name again, also those that came in late */
    static func sorted(_ rows: MenuRows, _ there: [String]) -> MenuRows {
        var out = rows
        out.more = stable(rows.more) { there.firstIndex(of: $0) ?? there.count }
        return out
    }

    static func of<T>(_ keys: [String], _ all: [MenuLanguage<T>]) -> [MenuLanguage<T>] {
        keys.compactMap { key in all.first { $0.key == key } }
    }

    // MARK: - Subtitles

    /** A whole one before signs only; when [dubLanguage] matches the row's language, explicit dub/CC/SDH tracks come ahead of regular ones (`LanguageMenuSpec.lean`) */
    static func subtitles(_ all: [PlayerControlsModel.RankedSubtitle], wanted: [String], dubLanguage: String? = nil) -> [MenuLanguage<PlayerControlsModel.RankedSubtitle>] {
        let dubKey = SubtitleStart.spoken(dubLanguage ?? "")
        return languages(all, wanted: wanted, lang: \.lang, label: \.title) { key, c in
            let signs = PlayerControlsModel.isSigns(c)
            let title = extra(key, c.lang, c.title) ?? (signs ? "Signs only" : (c.caption ? "SDH" : region(c.lang)))
            let from = c.source.displayName
            let dub = !dubKey.isEmpty && key == dubKey
            return Sorted(
                version: MenuVersion(of: c, title: title ?? from, detail: title == nil ? "" : from),
                kind: signs ? 1 : 0,
                far: PlayerControlsModel.subtitleFar(c, dub: dub)
            )
        }
    }

    // MARK: - Audio

    /**
     * The video's own sound and what other copies have: the dialogue before a track that talks about the picture or the film,
     * then the video's own before another copy's. [borrowed]: whether the player's track is another copy's. [others]: the
     * languages only other copies have
     */
    static func audio(
        _ own: [MPV.Track], borrowed: (MPV.Track) -> Bool = { _ in false }, others: [BorrowLanguage] = [], wanted: [String]
    ) -> [MenuLanguage<AudioVersion>] {
        var all: [AudioVersion] = own.map { AudioVersion.track($0, borrowed: borrowed($0)) }
        all += others.map { AudioVersion.elsewhere($0) }
        return languages(all, wanted: wanted, lang: spokenIn, label: called) { key, a in
            let tag = spokenIn(a)
            let label = called(a)
            var facts: [String] = []
            var commentary = false
            var another = true
            if case let .track(track, borrowed) = a {
                facts = PlayerControlsModel.audioDetail(channels: track.channels, codec: track.codec).components(separatedBy: " · ")
                commentary = track.commentary
                another = borrowed
            }
            let title = extra(key, tag, label) ?? (commentary ? "Commentary" : region(tag))
            var line: [String] = [title].compactMap { $0 }
            line += facts.filter { !$0.isEmpty && $0.caseInsensitiveCompare(title ?? "") != .orderedSame }
            if another { line.append(Self.elsewhere) }
            return Sorted(
                version: MenuVersion(of: a, title: line.first ?? "In the file", detail: line.dropFirst().joined(separator: " · ")),
                kind: commentary || described(label) ? 1 : 0, far: another ? 1 : 0
            )
        }
    }

    private static func spokenIn(_ version: AudioVersion) -> String {
        switch version {
        case let .track(track, _): track.lang
        case let .elsewhere(language): BorrowedAudio.mpvLangTag(for: language)
        }
    }

    /** (another copy's has no name of its own: what it was given is only its language) */
    private static func called(_ version: AudioVersion) -> String {
        if case let .track(track, borrowed) = version, !borrowed { track.title } else { "" }
    }

    static func described(_ label: String) -> Bool {
        label.range(of: #"comment|coment|kommentar|descri|\bAD\b"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    // MARK: - Names

    private struct Sorted<T> {
        let version: MenuVersion<T>
        let kind: Int
        let far: Int
    }

    /** By name; those that don't say their language last */
    private static func languages<T>(
        _ all: [T], wanted: [String], lang: @escaping (T) -> String, label: @escaping (T) -> String, version: (String, T) -> Sorted<T>
    ) -> [MenuLanguage<T>] {
        // (files often leave a track untagged and name it "English": it goes with those of the language it names)
        var known: [String] = []
        for tag in wanted + all.map(lang) where !SubtitleStart.spoken(tag).isEmpty && !known.contains(where: { SubtitleStart.same($0, tag) }) { known.append(tag) }
        func key(_ track: T) -> String {
            let own = SubtitleStart.spoken(lang(track))
            guard own.isEmpty else { return own }
            let named = SubtitleStart.Choice(id: 0, lang: "", label: label(track))
            return known.first { SubtitleStart.speaks(named, $0) }.map(SubtitleStart.spoken) ?? ""
        }
        let rows = Dictionary(grouping: all, by: key).map { key, its -> MenuLanguage<T> in
            var seen: [String: Int] = [:]
            let versions = stable(stable(its.map { version(key, $0) }, by: \.far), by: \.kind).map { sorted -> MenuVersion<T> in
                // (the same name from the same place again: numbered, so they can be told apart)
                var v = sorted.version
                let n = (seen["\(v.title)|\(v.detail)"] ?? 0) + 1
                seen["\(v.title)|\(v.detail)"] = n
                if n > 1 { v.title += " \(n)" }
                return v
            }
            let shown: String
            if key.isEmpty {
                let own = label(its[0]).trimmingCharacters(in: .whitespacesAndNewlines)
                shown = its.count == 1 && !own.isEmpty ? own : "Other"
            } else {
                shown = name(key) ?? its.compactMap { name(lang($0)) }.first ?? key
            }
            return MenuLanguage(key: key, name: shown, versions: versions)
        }
        return rows.sorted { a, b in
            if a.key.isEmpty != b.key.isEmpty { return b.key.isEmpty }
            let order = a.name.localizedCaseInsensitiveCompare(b.name)
            return order == .orderedSame ? a.key < b.key : order == .orderedAscending
        }
    }

    /** A language's name in the phone's language, or in [locale]'s; nil when it doesn't know the tag */
    private static func name(_ tag: String, in locale: Locale = .current) -> String? {
        let code = SubtitleStart.spoken(tag)
        guard !code.isEmpty, let name = locale.localizedString(forLanguageCode: code), !name.isEmpty, name.lowercased() != code else { return nil }
        return name.prefix(1).uppercased() + name.dropFirst()
    }

    /** What a track's own name says besides its language, whichever language it says that in; nil when nothing */
    private static func extra(_ key: String, _ tag: String, _ label: String) -> String? {
        let said = label.trimmingCharacters(in: .whitespacesAndNewlines)
        let code = SubtitleStart.spoken(tag).isEmpty ? key : SubtitleStart.spoken(tag)
        let names = [name(code), name(code, in: Locale(identifier: "en")), name(code, in: Locale(identifier: code))].compactMap { $0 }
        let named = names.compactMap { said.range(of: $0, options: [.caseInsensitive, .anchored])?.upperBound }
            .filter { $0 == said.endIndex || !said[$0].isLetter }.max()
        let rest = said[(named ?? said.startIndex)...].trimmingCharacters(in: CharacterSet(charactersIn: " ·-,:/"))
        let wrapped = rest.range(of: #"^[(\[][^()\[\]]*[)\]]$"#, options: .regularExpression) != nil
        let bare = wrapped ? rest.dropFirst().dropLast().trimmingCharacters(in: .whitespaces) : rest
        // (a bare number, as addons count their files, or a language's code says nothing)
        guard !bare.isEmpty, !bare.allSatisfy(\.isNumber), key.isEmpty || SubtitleStart.spoken(bare) != key else { return nil }
        return bare.prefix(1).uppercased() + bare.dropFirst()
    }

    /** "Brazil" of "pt-BR", "Traditional Han" of "zh-Hant"; nil for a tag that has only a language */
    private static func region(_ tag: String) -> String? {
        if ["pob", "pb"].contains(tag.lowercased()) { return Locale.current.localizedString(forRegionCode: "BR") } // (what subtitle addons call Brazilian Portuguese)
        let parts = Locale.Language.Components(identifier: tag.replacingOccurrences(of: "_", with: "-"))
        let said = [
            parts.script.flatMap { Locale.current.localizedString(forScriptCode: $0.identifier) },
            parts.region.flatMap { Locale.current.localizedString(forRegionCode: $0.identifier) },
        ].compactMap { $0 }
        return said.isEmpty ? nil : said.joined(separator: " · ")
    }

    // MARK: - Lists

    private static func distinct(_ list: [String]) -> [String] {
        var seen: Set<String> = []
        return list.filter { seen.insert($0).inserted }
    }

    /** Sorted by [value], those with the same one in the order they had */
    private static func stable<T>(_ list: [T], by value: (T) -> Int) -> [T] {
        list.enumerated().sorted { a, b in (value(a.element), a.offset) < (value(b.element), b.offset) }.map(\.element)
    }
}
