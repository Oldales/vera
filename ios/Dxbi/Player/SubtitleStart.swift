import Foundation

/**
 * "Subtitles when a video starts" (vera/playback/subtitle-start.js, proved in vera/proofs/SubtitleAutoSpec.lean),
 * as the page sent it with the video. With Always the page names the language and mpv picks as the file opens. Off,
 * and "Only for foreign audio", are decided here from the audio that plays. Only Foundation, so it
 * can be checked without a phone.
 */
struct SubtitleStart {

    enum Audio { case mine, foreign, unknown }

    /** One subtitle the player lists */
    struct Choice {
        var id: Int
        var lang: String
        var label: String
        var forced = false
        /** 0: in the video, 1: with this stream, 2: a subtitle addon's (may not match) */
        var source = 0
    }

    enum Step: Equatable { case leave, off, show(Int) }

    var off = false
    var foreign = false
    /** The viewer's subtitle language, and the second one for when there's nothing in the first */
    var language = ""
    var second = ""
    /** The language the title was made in ("" when unknown), for audio that doesn't say its own */
    var original = ""

    /**
     * What to do about subtitles now. [shown] is the one on, [audio] the language of the sound that plays, and
     * [waited] says the subtitle files had time to arrive (only then the second language counts)
     */
    func step(audio: String, shown: Int?, choices: [Choice], waited: Bool) -> Step {
        guard off || (foreign && !language.isEmpty) else { return .leave }
        let on = choices.first { $0.id == shown }
        if off { return shown == nil ? .leave : .off }
        let fit = on.map { rank($0, waited: true) } ?? 0
        switch Self.audio(language, audio, original) {
        case .mine: return shown == nil || fit == 1 ? .leave : .off
        case .unknown: return shown == nil || fit > 0 ? .leave : .off
        case .foreign:
            // (the first of the best: in the video, then with the stream, then an addon's)
            var best: Choice?
            for c in choices.sorted(by: { ($0.source, $0.id) < ($1.source, $1.id) }) where rank(c, waited: waited) > (best.map { rank($0, waited: waited) } ?? 0) {
                best = c
            }
            if let best, rank(best, waited: waited) > fit { return .show(best.id) }
            return shown == nil || fit > 0 ? .leave : .off
        }
    }

    /** 3: the viewer's language, 2: the second one, 1: signs only in the viewer's language, 0: neither */
    private func rank(_ c: Choice, waited: Bool) -> Int {
        if Self.speaks(c, language) { return Self.signs(c) ? 1 : 3 }
        return waited && !Self.signs(c) && Self.speaks(c, second) ? 2 : 0
    }

    /** Tagged with this language, or untagged and named so ("English", "English SDH"; files often leave their one track untagged) */
    static func speaks(_ c: Choice, _ language: String) -> Bool {
        if !c.lang.isEmpty { return same(c.lang, language) }
        let code = spoken(language)
        guard !code.isEmpty, let name = Locale(identifier: "en").localizedString(forLanguageCode: code), !name.isEmpty, name.lowercased() != code else { return false }
        return c.label.range(of: #"^\W*"# + NSRegularExpression.escapedPattern(for: name) + #"\b"#, options: [.regularExpression, .caseInsensitive]) != nil
    }

    /** A track that doesn't say its language counts as the one the title was made in, when that's known */
    static func audio(_ subtitleLanguage: String, _ track: String, _ original: String) -> Audio {
        let mine = spoken(subtitleLanguage)
        let named = spoken(track)
        let audio = named.isEmpty ? spoken(original) : named
        guard !mine.isEmpty, !audio.isEmpty else { return .unknown }
        return mine == audio ? .mine : .foreign
    }

    static func same(_ a: String, _ b: String) -> Bool {
        let code = spoken(a)
        return !code.isEmpty && code == spoken(b)
    }

    /**
     * The spoken language behind a tag, as its one three-letter code and without its region: "en-US" and "eng"
     * are both English. "" for a tag that doesn't name one (undetermined, several, none)
     */
    static func spoken(_ tag: String) -> String {
        let base = tag.trimmingCharacters(in: .whitespaces).lowercased().split(whereSeparator: { $0 == "-" || $0 == "_" }).first.map(String.init) ?? ""
        guard base.range(of: "^[a-z]{2,3}$", options: .regularExpression) != nil,
              base.range(of: "^(und|mul|mis|zxx|xx|q[a-t][a-z])$", options: .regularExpression) == nil else { return "" }
        if let known = codes[base] { return known }
        return Locale.LanguageCode(base).identifier(.alpha3) ?? base
    }

    /** Languages with two three-letter codes (Stremio's settings use the first, files often the other), and codes of their own */
    private static let codes = [
        "alb": "sqi", "arm": "hye", "baq": "eus", "bur": "mya", "chi": "zho", "cze": "ces", "dut": "nld", "fre": "fra",
        "geo": "kat", "ger": "deu", "gre": "ell", "ice": "isl", "mac": "mkd", "may": "msa", "per": "fas", "rum": "ron",
        "slo": "slk", "tib": "bod", "wel": "cym", "cmn": "zho", "arb": "ara", "scc": "srp", "scr": "hrv", "pob": "por", "pb": "por", "cn": "yue",
        "nb": "nor", "nob": "nor", "nn": "nor", "nno": "nor", "no": "nor",
    ]

    /** Signs, songs and foreign lines only, not the dialogue ("Signs & Songs", "English (Forced)") */
    static func signs(_ c: Choice) -> Bool {
        if c.forced { return true }
        func has(_ pattern: String) -> Bool { c.label.range(of: pattern, options: [.regularExpression, .caseInsensitive]) != nil }
        return has(#"\b(signs?|songs?|forced)\b|\bs\s*&\s*s\b"#) && !has(#"\b(full|dialog(ue)?s?)\b"#)
    }
}
