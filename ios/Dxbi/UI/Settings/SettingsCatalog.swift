import Foundation

// Settings structure, names, summaries, dependencies and search (matching Android's VeraSettingsCatalog.kt).
// Settings themselves come from what the page sends (stremio.settings()); this file only places known keys
// into Android's sections and order, and puts anything new into "More".

struct SettingsGroupSpec: Hashable {
    var name: String?
    var keys: [String]
}

struct SettingsSectionSpec: Identifiable, Hashable {
    var name: String
    var symbol: String
    var summary: String
    var groups: [SettingsGroupSpec]

    var id: String { name }
    var keys: [String] { groups.flatMap(\.keys) }
}

struct SettingsIndexGroup: Identifiable, Hashable {
    var title: String
    var sectionNames: [String]
    var id: String { title }
}

enum SettingsCatalog {
    static let subtitleStyleGroup = "Subtitle style"
    static let defaultAiModel = "typesafe/jev-1.14"
    static let supportUrl = "https://ko-fi.com/oldales"
    static let defaultAccentHex = "#e5a93c"

    /** Android's sections in the exact same order */
    static let sections: [SettingsSectionSpec] = [
        SettingsSectionSpec(
            name: "Look & sound",
            symbol: "paintpalette",
            summary: "Accent colour, poster titles, Lumi, app logo, sounds",
            groups: [
                SettingsGroupSpec(name: nil, keys: ["look.accent", "look.posterLabels", "look.startScreen", "go.lumiCustomise", "look.appIcon", "soundVolume"]),
            ]
        ),
        SettingsSectionSpec(
            name: "Home",
            symbol: "house",
            summary: "Rows, billboard, Because you watched",
            groups: [
                SettingsGroupSpec(name: nil, keys: ["go.customise", "airingRow", "forYou"]),
                SettingsGroupSpec(name: "Billboard", keys: ["billboard", "billboardSource", "billboardInterval"]),
            ]
        ),
        SettingsSectionSpec(
            name: "Library",
            symbol: "tag",
            summary: "Selecting titles, categories",
            groups: [
                // Populated once Lane 5 adds Library categories & multi-select (empty sections stay hidden)
                SettingsGroupSpec(name: nil, keys: ["look.librarySelect", "look.libraryAddTo", "go.libraryCategories"]),
            ]
        ),
        SettingsSectionSpec(
            name: "Streams",
            symbol: "dot.radiowaves.left.and.right",
            summary: "Just press Play, quality, filters, torrents",
            groups: [
                SettingsGroupSpec(name: "Playing", keys: ["quickPlay", "quickPlayMemory", "quickPlayFallback"]),
                SettingsGroupSpec(name: "Choosing a stream", keys: ["quickPlayQuality", "veraTargetRes", "veraMaxRate", "veraAdaptiveRate", "veraHdrScreen", "veraStreamPrefer", "veraStreamHide"]),
                SettingsGroupSpec(name: "Torrents", keys: ["go.server"]),
                SettingsGroupSpec(name: "Reset", keys: ["go.forgetFails"]),
            ]
        ),
        SettingsSectionSpec(
            name: "Player",
            symbol: "play.circle",
            summary: "Where videos play, gestures",
            groups: [
                SettingsGroupSpec(name: nil, keys: ["playIn", "playerClock"]),
                SettingsGroupSpec(name: "Gestures", keys: ["gesture.brightness", "gesture.volume", "gesture.doubleTap", "gesture.seek", "gesture.hold", "gesture.pinch", "go.gestureGuide"]),
            ]
        ),
        SettingsSectionSpec(
            name: "Episodes",
            symbol: "forward.end",
            summary: "Up next, skipping, anime filler",
            groups: [
                SettingsGroupSpec(name: "Up next", keys: ["upNext", "veraUpNextCard"]),
                SettingsGroupSpec(name: "Skipping", keys: ["skipButtons", "autoSkip", "veraSkipCredits"]),
                SettingsGroupSpec(name: "Anime", keys: ["fillerGuide"]),
            ]
        ),
        SettingsSectionSpec(
            name: "Subtitles & audio",
            symbol: "captions.bubble",
            summary: "Languages, subtitle size and colours",
            groups: [
                SettingsGroupSpec(name: "Audio", keys: ["st.audioLanguage", "st.secondaryAudioLanguage", "veraOriginalAudio"]),
                SettingsGroupSpec(name: "Subtitles", keys: ["veraSubtitlesStart", "st.subtitlesLanguage", "st.secondarySubtitlesLanguage"]),
                SettingsGroupSpec(name: subtitleStyleGroup, keys: ["st.subtitlesSize", "st.subtitlesBold", "st.subtitlesTextColor", "st.subtitlesBackgroundColor", "st.subtitlesOutlineColor"]),
            ]
        ),
        SettingsSectionSpec(
            name: "Watch party",
            symbol: "person.2.wave.2",
            summary: "Watch in sync with friends",
            groups: [
                SettingsGroupSpec(name: nil, keys: ["watchParty"]),
                SettingsGroupSpec(name: "In a party", keys: ["partyFollow", "partyActivity", "partySounds"]),
            ]
        ),
        SettingsSectionSpec(
            name: "Reviews & ratings",
            symbol: "star",
            summary: "Critics' scores",
            groups: [
                SettingsGroupSpec(name: nil, keys: ["reviews"]),
            ]
        ),
        SettingsSectionSpec(
            name: "Profile",
            symbol: "person",
            summary: "Who's watching, adult titles",
            groups: [
                SettingsGroupSpec(name: nil, keys: ["whoIsWatching", "viewer.adultContent"]),
            ]
        ),
        SettingsSectionSpec(
            name: "AI & API keys",
            symbol: "key",
            summary: "Your keys, key sync, AI picks and matching",
            groups: [
                SettingsGroupSpec(name: "Keys", keys: ["tmdbKey", "tvdbKey", "mdblistKey", "veraOpenRouterKey", "go.syncVault"]),
                SettingsGroupSpec(name: "AI", keys: ["veraAiModel", "veraAiRerank", "veraAiBillboard", "veraAiPosterCheck", "veraAiStreamCheck", "look.searchAi"]),
                SettingsGroupSpec(name: "Similar story & taste", keys: ["veraVectorMoods", "veraVectorMoreLike", "veraVectorForYou"]),
            ]
        ),
        SettingsSectionSpec(
            name: "Privacy & sync",
            symbol: "lock",
            summary: "Cloud sync, sync server, problem logs, delete my data",
            groups: [
                SettingsGroupSpec(name: nil, keys: ["profileSync", "go.syncServer", "watchStats", "veraProblemLog"]),
                SettingsGroupSpec(name: "Your data", keys: ["go.deleteData"]),
            ]
        ),
    ]

    /** The index's named groups, matching Android's INDEX_GROUPS */
    static let indexGroups: [SettingsIndexGroup] = [
        SettingsIndexGroup(title: "Look & Home", sectionNames: ["Look & sound", "Home", "Library"]),
        SettingsIndexGroup(title: "Watching & playback", sectionNames: ["Streams", "Player", "Episodes", "Subtitles & audio"]),
        SettingsIndexGroup(title: "Profile, keys & privacy", sectionNames: ["Profile", "AI & API keys", "Reviews & ratings", "Watch party", "Privacy & sync", "More"]),
    ]

    /** What a switch or link does in one line (its whole explanation lives behind the info button) */
    static let shortDescriptions: [String: String] = [
        "airingRow": "Upcoming episodes from your library, with countdowns",
        "whoIsWatching": "Choose who's watching when the app starts",
        "viewer.adultContent": "Adult titles in Browse, Search, Moods and For you",
        "billboard": "A large rotating banner at the top of Home",
        "veraAiBillboard": "AI picks recent releases that fit your taste",
        "veraAiPosterCheck": "AI skips posters with titles printed on them",
        "forYou": "A row picked from what you watched last",
        "veraAiRerank": "AI reranks For you, Moods and More Like This",
        "veraVectorMoods": "For your own Moods, once a profile says yes in the Mood editor",
        "veraVectorMoreLike": "Adds titles with a similar story and feel",
        "veraVectorForYou": "Sends top watched, saved, liked and dropped/disliked IDs to Vera's catalog server",
        "quickPlay": "Play starts the best stream straight away",
        "veraAiStreamCheck": "Checks uncertain stream titles in the background with OpenRouter",
        "look.searchAi": "Slower: can take 20 seconds or more",
        "veraAdaptiveRate": "Puts lighter files of the same quality first when Wi-Fi, mobile data or VPN is slower",
        "playerClock": "The time, and when the video ends",
        "skipButtons": "Skip Intro and Next Episode buttons",
        "veraSkipCredits": "Off: the credits play on, Up next still shows",
        "fillerGuide": "Marks filler in long anime and dims it",
        "veraOriginalAudio": "Anime, and Japanese or Korean titles",
        "watchParty": "Watch in sync with friends, end-to-end encrypted",
        "partyFollow": "Open whatever the host plays",
        "partyActivity": "Messages and reactions over the video",
        "partySounds": "Chimes when people join, leave or chat",
        "reviews": "Rotten Tomatoes, Metacritic and what critics said",
        "profileSync": "Keep profiles, library and non-secret settings synced across devices",
        "watchStats": "How long you watch, in Profile → Your stats",
        "veraProblemLog": "Off by default; sends diagnostics when enabled on your sync server",
        "go.customise": "Order and hide Home's rows",
        "go.syncServer": "Built-in default, custom self-hosted URL, or local-only",
        "go.deleteData": "Everything the sync server keeps for your account",
        "go.syncVault": "Off: each device keeps its own keys",
        "go.forgetFails": "Play again the kinds of stream this phone couldn't decode",
    ]

    /** Phone wording where the computer's doesn't fit */
    static let longDescriptions: [String: String] = [
        "veraAiStreamCheck": "With an OpenRouter key, checks unconfirmed stream titles in the background without slowing Play. Leaves untitled streams and titles with the name, year and SxxEyy alone.",
        "veraAdaptiveRate": "Learns how fast each network (Wi-Fi, mobile data, VPN) streams on this phone. Among streams of the same resolution, the files it carries come first; it never trades 4K for 1080p (Biggest stream to pick and Maximum quality do that).",
        "veraTargetRes": "The resolution Best match and Just press Play look for first on this phone, then the closest above it, then below it. A preference, not a limit: the stream you picked last time for a title, your Prefer rules, Maximum quality, Biggest stream to pick and your languages come first. Best available picks the highest.",
        "veraHdrScreen": "No puts normal-colour (SDR) versions ahead of HDR ones of the same quality, since HDR has to be converted for a screen without it. Auto asks this phone whether its screen shows HDR.",
        "veraAiBillboard": "With OpenRouter and TMDB keys, AI curates the Home billboard for your taste and leans toward standout recent stream-ready releases (skipped for kids profiles; Top rated stays on acclaimed classics).",
        "veraAiPosterCheck": "With an OpenRouter key, AI looks at the billboard's textless posters from TMDB and skips ones that still have a title or logo printed on them.",
        "veraOriginalAudio": "Anime, and films and shows from Japan or South Korea, play in Japanese or Korean when the file has it, then in your audio language.",
    ]

    /** Settings that require another toggle to be on */
    static let dependencies: [String: (other: String, why: String)] = [
        "billboardSource": ("billboard", "Turn on Billboard on Home to choose"),
        "billboardInterval": ("billboard", "Turn on Billboard on Home to choose"),
        "veraAiBillboard": ("billboard", "Turn on Billboard on Home to choose"),
        "veraAiPosterCheck": ("billboard", "Turn on Billboard on Home to choose"),
        "autoSkip": ("skipButtons", "Turn on Skip intro, recap & credits to choose"),
        "veraSkipCredits": ("skipButtons", "Turn on Skip intro, recap & credits to choose"),
        "partyFollow": ("watchParty", "Turn on Watch party first"),
        "partyActivity": ("watchParty", "Turn on Watch party first"),
        "partySounds": ("watchParty", "Turn on Watch party first"),
    ]

    /** AI switches that require an OpenRouter key */
    static let needsOpenRouter: Set<String> = ["veraAiRerank", "veraAiBillboard", "veraAiPosterCheck", "veraAiStreamCheck"]

    /** What each API key is for: on its row and in its clear confirmation */
    static let keyUses: [String: String] = [
        "tmdbKey": "recommendations, Browse, cast pages and reviews",
        "tvdbKey": "artwork, cast photos and episode names",
        "mdblistKey": "Letterboxd, Trakt and audience scores",
        "veraOpenRouterKey": "AI picks, reranking and stream checks",
    ]

    /** Shorter names where the plugin's label wouldn't fit on one line */
    static let phoneNames: [String: String] = [
        "profileSync": "Cloud sync",
        "veraOriginalAudio": "Original Japanese & Korean audio",
        "veraVectorMoods": "Moods by description",
    ]

    /** Viewer accent swatches matching DESIGN.md §3 */
    static let accentChoices: [(key: String, label: String)] = [
        ("", "Use theme accent"),
        ("amber", "Cinema Amber"),
        ("red", "Warm Vermilion"),
        ("blue", "Cobalt"),
        ("purple", "Iris"),
        ("green", "Sage Emerald"),
        ("pink", "Dusty Rose"),
        ("copper", "Projector Copper"),
        ("white", "Silver Bone"),
    ]

    static let accentHex: [String: String] = [
        "amber": "#e5a93c",
        "red": "#d63d32",
        "blue": "#4b8fe6",
        "purple": "#9277f2",
        "green": "#32b874",
        "pink": "#e36c94",
        "copper": "#df863a",
        "white": "#f4f1ea",
    ]

    static let accentRgb: [String: UInt32] = [
        "amber": 0xE5A93C,
        "red": 0xD63D32,
        "blue": 0x4B8FE6,
        "purple": 0x9277F2,
        "green": 0x32B874,
        "pink": 0xE36C94,
        "copper": 0xDF863A,
        "white": 0xF4F1EA,
    ]

    static func accentPreviewRgb(_ key: String?) -> UInt32 {
        guard let key, !key.isEmpty, let rgb = accentRgb[key] else { return 0xE5A93C }
        return rgb
    }

    /** Subtitle colours in Stremio's RGBA hex format */
    static let subtitleColours: [(hex: String, label: String)] = [
        ("#FFFFFFFF", "White"),
        ("#FFFF00FF", "Yellow"),
        ("#000000FF", "Black"),
        ("#808080FF", "Grey"),
        ("#00000000", "None"),
    ]

    static let commonLanguageCodes: [String] = [
        "eng", "spa", "fre", "fra", "ger", "deu", "ita", "por", "jpn", "kor",
        "zho", "chi", "ara", "hin", "rus", "pol", "tur", "nld", "dut", "swe",
    ]

    /** ISO 639-2 bibliographic codes Stremio uses mapped to ISO 639-2/T codes */
    private static let bibliographicAliases: [String: String] = [
        "fre": "fra", "ger": "deu", "chi": "zho", "dut": "nld", "per": "fas",
        "cze": "ces", "gre": "ell", "rum": "ron", "slo": "slk", "ice": "isl",
        "alb": "sqi", "arm": "hye", "baq": "eus", "bur": "mya", "geo": "kat",
        "mac": "mkd", "mao": "mri", "may": "msa", "tib": "bod", "wel": "cym",
    ]

    /** All 3-letter ISO languages sorted alphabetically by English display name */
    static let languages: [(code: String, label: String)] = {
        let english = Locale(identifier: "en")
        var seen: [String: String] = [:]
        for code in Locale.LanguageCode.isoLanguageCodes {
            guard let alpha3 = code.identifier(.alpha3), alpha3.count == 3 else { continue }
            guard let name = english.localizedString(forLanguageCode: alpha3), !name.isEmpty, name.lowercased() != alpha3.lowercased() else { continue }
            if seen[alpha3] == nil { seen[alpha3] = name }
        }
        return seen.map { (code: $0.key, label: $0.value) }.sorted { $0.label.localizedCaseInsensitiveCompare($1.label) == .orderedAscending }
    }()

    static func languageDisplayName(for code: String) -> String {
        let normalized = bibliographicAliases[code.lowercased()] ?? code.lowercased()
        if let found = languages.first(where: { $0.code == normalized }) { return found.label }
        return Locale(identifier: "en").localizedString(forLanguageCode: normalized) ?? code
    }

    /** Strips a redundant section prefix ("Watch party: sounds" -> "Sounds") */
    static func shortLabel(_ label: String) -> String {
        var out = label
        if out.hasPrefix("Watch party: ") { out = String(out.dropFirst("Watch party: ".count)) }
        if out.hasPrefix("Reviews: ") { out = String(out.dropFirst("Reviews: ".count)) }
        guard let first = out.first else { return out }
        return first.uppercased() + out.dropFirst()
    }

    static func name(of s: Setting) -> String {
        phoneNames[s.key] ?? shortLabel(s.label)
    }

    static func longText(of s: Setting) -> String {
        longDescriptions[s.key] ?? s.description
    }

    /** The label of the chosen option, or a readable fallback */
    static func chosenLabel(of s: Setting) -> String {
        if let match = s.options.first(where: { $0.value == s.value }) { return match.label }
        let raw = s.textValue
        if raw.isEmpty { return "" }
        if s.key.hasPrefix("st."), s.key.hasSuffix("Language") { return languageDisplayName(for: raw) }
        return raw
    }

    /** One-line summary under a setting's name. Never returns an API key's raw value. */
    static func summary(of s: Setting) -> String {
        let typed = s.textValue.trimmingCharacters(in: .whitespacesAndNewlines)
        if DxbiSettingsView.secret.contains(s.key) {
            let state: String
            if !typed.isEmpty { state = "Added" }
            else if !s.sharedBy.isEmpty { state = "Shared by \(s.sharedBy)" }
            else { state = "Not added" }
            if let use = keyUses[s.key] { return "\(state) · \(use)" }
            return state
        }
        if s.type == "select" { return chosenLabel(of: s) }
        if s.key == "go.syncVault" && s.isOn { return "On: the same API keys on all your devices" }
        if s.key == "veraAiModel" { return typed.isEmpty ? "Default" : typed }
        if s.key == "veraStreamHide" || s.key == "veraStreamPrefer" { return typed.isEmpty ? "None" : typed }
        if s.type == "input" { return typed.isEmpty ? "Not set" : typed }
        return shortDescriptions[s.key] ?? s.description
    }

    static func clearWarning(of s: Setting) -> String {
        if DxbiSettingsView.secret.contains(s.key), let use = keyUses[s.key] {
            return "Vera stops using it for \(use). There's no undo: you'd have to paste the key again."
        }
        if s.key == "veraAiModel" { return "Vera goes back to the default model." }
        return "This removes every word you typed here."
    }

    /** Extracts AI model diagnostics ("Last run: …" / "Poster check paused…") when present */
    static func aiStatusLine(of s: Setting) -> String? {
        guard s.key == "veraAiModel" else { return nil }
        let d = s.description
        let indices = ["Last run:", "Poster check paused"].compactMap { d.range(of: $0)?.lowerBound }
        guard let first = indices.min() else { return nil }
        let trimmed = d[first...].trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    /** Toggle has an info button when its full explanation adds more than its one-line summary */
    static func hasMoreInfo(_ s: Setting) -> Bool {
        let long = longText(of: s).trimmingCharacters(in: .whitespacesAndNewlines)
        return s.type == "toggle" && !long.isEmpty && long != summary(of: s)
    }

    static func hasKey(_ key: String, in byKey: [String: Setting]) -> Bool {
        guard let s = byKey[key] else { return false }
        return !s.textValue.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !s.sharedBy.isEmpty
    }

    /** Why a setting can't be changed yet (dependency is off, or required API key is missing) */
    static func whyBlocked(_ key: String, in byKey: [String: Setting]) -> String? {
        if let dep = dependencies[key], let other = byKey[dep.other], other.value == "false" {
            return dep.why
        }
        if needsOpenRouter.contains(key) {
            let ownKey = byKey["veraOpenRouterKey"]?.textValue.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            if ownKey.isEmpty { return "Needs an OpenRouter key" }
        }
        if key == "veraAiBillboard" && !hasKey("tmdbKey", in: byKey) {
            return "Needs a TMDB key"
        }
        return nil
    }

    /** Sections in Android's order, plus a dynamic "More" section for any new key sent by the page */
    static func sections(with pluginSettings: [Setting]) -> [SettingsSectionSpec] {
        let placed = Set(sections.flatMap(\.keys))
        let unplaced = pluginSettings.filter { !placed.contains($0.key) }.map(\.key)
        guard !unplaced.isEmpty else { return sections }
        return sections + [
            SettingsSectionSpec(
                name: "More",
                symbol: "slider.horizontal.3",
                summary: "Everything else",
                groups: [SettingsGroupSpec(name: nil, keys: unplaced)]
            ),
        ]
    }

    /** Multi-word case-insensitive search across all visible settings; never searches raw API key values */
    static func search(
        query: String,
        sections: [SettingsSectionSpec],
        resolve: (String) -> Setting?
    ) -> [(section: SettingsSectionSpec, hits: [Setting])] {
        let words = query.trimmingCharacters(in: .whitespacesAndNewlines)
            .lowercased()
            .split(whereSeparator: \.isWhitespace)
            .map(String.init)
        guard !words.isEmpty else { return [] }
        return sections.compactMap { section in
            let hits: [Setting] = section.groups.flatMap { group in
                group.keys.compactMap { key -> Setting? in
                    guard let s = resolve(key) else { return nil }
                    let optionLabels = s.options.map(\.label).joined(separator: " ")
                    let haystack = [
                        s.label,
                        name(of: s),
                        summary(of: s),
                        longText(of: s),
                        section.name,
                        group.name ?? "",
                        optionLabels,
                    ].joined(separator: " ").lowercased()
                    return words.allSatisfy { haystack.contains($0) } ? s : nil
                }
            }
            return hits.isEmpty ? nil : (section, hits)
        }
    }

    /** Routes that open their own screen directly from a settings link row */
    static func route(for key: String) -> Route? {
        switch key {
        case "go.customise": .customiseHome
        case "go.lumiCustomise": .customiseLumi
        case "look.appIcon": .appIcon
        case "go.syncServer": .syncServer
        case "go.syncVault": .syncVault
        case "go.deleteData": .deleteData
        default: nil
        }
    }

    /** Builds a Stremio core setting ("st.<key>") for Subtitles & audio */
    static func stremioSetting(_ key: String, value: (String) -> Any?) -> Setting? {
        func make(type: String, label: String, description: String = "", options: [(Any, String)] = [], val: Any) -> Setting {
            Setting([
                "key": key,
                "type": type,
                "label": label,
                "description": description,
                "group": "",
                "sharedBy": "",
                "options": options.map { ["value": $0.0, "label": $0.1] as JSON },
                "value": val,
            ])
        }

        func colourSetting(label: String, options: [(hex: String, label: String)], now: String?, outline: Bool = false) -> Setting {
            let clear = now != nil && now!.count == 9 && now!.hasSuffix("00")
            let match = options.first { opt in
                if outline && clear { return opt.label == "None" }
                if outline { return opt.label != "None" && opt.hex.prefix(7).caseInsensitiveCompare(String((now ?? "").prefix(7))) == .orderedSame }
                return opt.hex.caseInsensitiveCompare(now ?? "") == .orderedSame
            }
            var all: [(Any, String)] = options.map { ($0.hex, $0.label) }
            if match == nil, let now, !now.isEmpty { all.append((now, "Custom")) }
            return make(type: "select", label: label, options: all, val: match?.hex ?? now ?? NSNull())
        }

        let langOptions: [(Any, String)] = languages.map { ($0.code, $0.label) }
        let optionalLangOptions: [(Any, String)] = [(NSNull(), "None")] + langOptions

        switch key {
        case "st.audioLanguage":
            return make(type: "select", label: "Audio language", description: "Played first when a video has several.", options: langOptions, val: value("audioLanguage") ?? NSNull())
        case "st.subtitlesLanguage":
            return make(type: "select", label: "Subtitle language", description: "The language subtitles start in.", options: optionalLangOptions, val: value("subtitlesLanguage") ?? NSNull())
        case "st.secondaryAudioLanguage":
            return make(type: "select", label: "Second audio language", description: "Played when a video doesn't have the first.", options: optionalLangOptions, val: value("secondaryAudioLanguage") ?? NSNull())
        case "st.secondarySubtitlesLanguage":
            return make(type: "select", label: "Second subtitle language", description: "Subtitles start in this one when there are none in the first.", options: optionalLangOptions, val: value("secondarySubtitlesLanguage") ?? NSNull())
        case "st.subtitlesSize":
            let sizes: [(Any, String)] = [75, 100, 125, 150, 175, 200, 250].map { ($0, "\($0)%") }
            let current = (value("subtitlesSize") as? NSNumber)?.intValue ?? 100
            return make(type: "select", label: "Size", description: "How big subtitles are.", options: sizes, val: current)
        case "st.subtitlesBold":
            let bold = (value("subtitlesBold") as? NSNumber)?.boolValue == true
            return make(type: "toggle", label: "Bold", val: bold)
        case "st.subtitlesTextColor":
            return colourSetting(label: "Text colour", options: Array(subtitleColours.dropLast()), now: value("subtitlesTextColor") as? String)
        case "st.subtitlesBackgroundColor":
            return colourSetting(label: "Background", options: subtitleColours, now: value("subtitlesBackgroundColor") as? String)
        case "st.subtitlesOutlineColor":
            return colourSetting(label: "Outline", options: subtitleColours, now: value("subtitlesOutlineColor") as? String, outline: true)
        default:
            return nil
        }
    }

    /** Resolves an iOS-native or synthetic setting (look.*, playIn, viewer.*, go.*, st.*) */
    @MainActor
    static func nativeSetting(_ key: String, stremio: Stremio) -> Setting? {
        func make(type: String, label: String, description: String = "", options: [(Any, String)] = [], val: Any = NSNull()) -> Setting {
            Setting([
                "key": key,
                "type": type,
                "label": label,
                "description": description,
                "group": "",
                "sharedBy": "",
                "options": options.map { ["value": $0.0, "label": $0.1] as JSON },
                "value": val,
            ])
        }

        switch key {
        case "look.accent":
            return make(
                type: "select",
                label: "Accent colour",
                description: "Used for switches, progress bars and highlights.",
                options: accentChoices.map { ($0.key, $0.label) },
                val: stremio.profilesLane.accentKey
            )
        case "look.posterLabels":
            return make(
                type: "toggle",
                label: "Poster titles & years",
                description: "Show the title and release year under posters across Home, Search, Library, and More Like This.",
                val: VeraPosterLabels.shared.show
            )
        case "look.startScreen":
            return make(
                type: "select",
                label: "Video loading screen",
                description: "What shows while a stream starts: blurred title backdrop and tungsten beam (Cinema backdrop), classic animated Lumi (Lumi), a star landing above Lumi (Lumi flare), or Lumi hopping and sending her star round a loop and back (Lumi spiral).",
                options: VeraLumiLook.startScreenStyles.map { ($0.id, $0.label) },
                val: VeraLumiLook.shared.startScreenStyle
            )
        case "go.lumiCustomise":
            return make(type: "link", label: "Customise Lumi", description: "Choose Lumi's size, colours, face and accessories for launch, Little Lumi and the Lumi loading screens.")
        case "look.appIcon":
            return make(
                type: "select",
                label: "App logo",
                description: "Change Vera's Home Screen icon on this device.",
                options: VeraAppIcon.options.map { ($0.id, $0.label) },
                val: VeraAppIcon.resolveId(VeraLumiLook.shared.appIcon)
            )
        case "look.searchAi":
            return make(
                type: "toggle",
                label: "Addons' AI lists in Search",
                description: "Also ask AI search lists your addons have (such as AIOMetadata's AI Search). They can take 20 seconds or more.",
                val: SearchAiLists.shared.on
            )
        case "playIn":
            let apps: [(Any, String)] = [(NSNull(), "Vera's player")] + OtherApp.all.map { ($0.id, $0.name + ($0.installed ? "" : " (not installed)")) }
            return make(
                type: "select",
                label: "Play videos in",
                description: "Vera's player plays almost anything. Another app keeps no watch progress in Stremio.",
                options: apps,
                val: stremio.otherApp ?? NSNull()
            )
        case "go.customise":
            return make(type: "link", label: "Customise Home", description: "Order and hide Home's rows.")
        case "go.forgetFails":
            return make(type: "link", label: "Forget failed stream kinds", description: "Play again the kinds of stream this phone couldn't decode")
        case "go.syncServer":
            return make(type: "link", label: "Sync server", description: "Use the built-in default, enter your own https:// self-hosted sync server, or turn Cloud sync off for local-only use.")
        case "go.deleteData":
            return make(type: "link", label: "Delete my data", description: "Deletes everything the sync server keeps for your Stremio account.")
        case "go.syncVault":
            return make(type: "link", label: "Encrypted API-key sync", description: "Use the same recovery key on each device. Keep a safe copy; Cloudflare never receives it.", val: stremio.profilesLane.vaultConfigured)
        case "go.server":
            let url = (stremio.stremioSettingValue("streamingServerUrl") as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let state = stremio.streamingServer?.string("state")
            let note: String
            if url.isEmpty {
                note = "Not set"
            } else {
                let status = state == "Ready" ? "connected" : state == "Loading" ? "checking…" : "not answering"
                note = "\(url) · \(status)"
            }
            return make(type: "link", label: "Streaming server", description: note)
        case "viewer.adultContent":
            guard stremio.viewer?.kids == false, let adultOn = stremio.profilesLane.adultOn else { return nil }
            return make(
                type: "toggle",
                label: "Include adult (18+)",
                description: "Show adult titles in Browse, Search, Moods and recommendations for this viewer on this phone. Other titles still filter streams marked as adult.",
                val: adultOn
            )
        default:
            if key.hasPrefix("st.") {
                return stremioSetting(key) { stremio.stremioSettingValue($0) }
            }
            return GestureSettings.shared.setting(key)
        }
    }

    /** Builds active keys summary line for the Settings index ("TMDB · TVDB · MDBList") */
    @MainActor
    static func sectionChips(for sectionName: String, byKey: [String: Setting], stremio: Stremio) -> [String] {
        switch sectionName {
        case "Streams":
            return stremio.streamingServer?.string("state") == "Ready" ? ["Server"] : []
        case "AI & API keys":
            var items: [String] = []
            if hasKey("tmdbKey", in: byKey) { items.append("TMDB") }
            if hasKey("tvdbKey", in: byKey) { items.append("TVDB") }
            if hasKey("mdblistKey", in: byKey) { items.append("MDBList") }
            if hasKey("veraOpenRouterKey", in: byKey) { items.append("OpenRouter") }
            if stremio.profilesLane.vaultConfigured { items.append("Key sync") }
            return items
        default:
            return []
        }
    }

    /** Status pill for server / sync server rows */
    @MainActor
    static func statusChip(for key: String, byKey: [String: Setting], stremio: Stremio) -> (label: String, ok: Bool)? {
        switch key {
        case "go.lumiCustomise":
            let look = VeraLumiLook.shared.appearance
            return (look.summaryLabel(), !look.isDefault)
        case "go.server":
            let url = (stremio.stremioSettingValue("streamingServerUrl") as? String)?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            guard !url.isEmpty else { return nil }
            let state = stremio.streamingServer?.string("state")
            if state == "Ready" { return ("Connected", true) }
            if state == "Loading" { return ("Checking…", false) }
            return ("Offline", false)
        case "go.syncServer":
            let lane = stremio.profilesLane
            if lane.syncServerStored.caseInsensitiveCompare("off") == .orderedSame || byKey["profileSync"]?.value == "false" {
                return ("Off", false)
            }
            if !lane.syncServerFull.isEmpty { return ("Full", false) }
            if !lane.syncServerStored.isEmpty { return ("Custom", true) }
            if !lane.syncServerActive.isEmpty { return ("Default", true) }
            return ("Local only", false)
        default:
            return nil
        }
    }
}
