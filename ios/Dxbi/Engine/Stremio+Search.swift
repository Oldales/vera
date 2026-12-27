import Foundation
import Network
import Observation
import SwiftUI

// MARK: - Search Home colours & vector artwork (kept in Engine so UI/Search stays free of raw colour constructors)

extension Color {
    /** 0xAARRGGBB colour from `VeraShared` moods, spotlights, brands, and grid headings */
    init(veraArgb argb: UInt32) {
        let a = Double((argb >> 24) & 0xFF) / 255
        let r = Double((argb >> 16) & 0xFF) / 255
        let g = Double((argb >> 8) & 0xFF) / 255
        let b = Double(argb & 0xFF) / 255
        self.init(.sRGB, red: r, green: g, blue: b, opacity: a)
    }
}

/** Mood palette swatches matching Android's `MOOD_PALETTE_ARGB` (`SearchDiscoveryCatalog.kt`) */
struct SearchMoodSwatch: Identifiable, Hashable {
    var key: String
    var name: String
    var argb: UInt32
    var id: String { key }
    var color: Color { Color(veraArgb: argb) }

    static let all: [SearchMoodSwatch] = [
        SearchMoodSwatch(key: "teal", name: "Teal", argb: 0xFF9AD5CA),
        SearchMoodSwatch(key: "amber", name: "Amber", argb: 0xFFE7BF67),
        SearchMoodSwatch(key: "sky", name: "Sky", argb: 0xFF8BC4DC),
        SearchMoodSwatch(key: "coral", name: "Coral", argb: 0xFFEFA080),
        SearchMoodSwatch(key: "rose", name: "Rose", argb: 0xFFE2A5BF),
        SearchMoodSwatch(key: "sage", name: "Sage", argb: 0xFFC6D28D),
        SearchMoodSwatch(key: "lavender", name: "Lavender", argb: 0xFFBBB6CF),
        SearchMoodSwatch(key: "indigo", name: "Indigo", argb: 0xFF9EB3EF),
    ]
}

extension SearchMood {
    var tint: Color { Color(veraArgb: light != 0 ? light : 0xFF9AD5CA) }
    var backdrop: Color { Color(veraArgb: ground != 0 ? ground : 0xFF192D2B) }
    var displayLine: String { custom ? "Your mood · \(line)" : (line.isEmpty ? SearchMoodCatalog.defaultMoodLine(for: name) : line) }
    var defaultType: String {
        if !supportsSeries { return "movie" }
        if !supportsMovies { return "series" }
        let t = grid.type
        return (t == "movie" || t == "series") ? t : "all"
    }
}

extension SearchSpotlight {
    var darkTint: Color { Color(veraArgb: dark != 0 ? dark : 0xFF0B2A2A) }
    var tint: Color { Color(veraArgb: light != 0 ? light : 0xFFBFE6DC) }
}

extension SearchBrand {
    var backdrop: Color { Color(veraArgb: ground != 0 ? ground : 0xFF192D2B) }
    var tint: Color { Color(veraArgb: light != 0 ? light : 0xFF9AD5CA) }
}

/**
 * W3C SVG path `d` parser for Vera's 24 × 24 Mood & Genre icons (`SearchIcon` / `SearchIconArtwork.kt`).
 * Supports M/m, L/l, H/h, V/v, C/c, S/s, Q/q, T/t, A/a (elliptical arcs), and Z/z.
 */
enum SearchSvgPath {
    static func parse(_ d: String) -> Path {
        var path = Path()
        let chars = Array(d.unicodeScalars)
        var i = 0
        let n = chars.count

        func skipSep() {
            while i < n {
                let v = chars[i].value
                if v == 0x20 || v == 0x09 || v == 0x0A || v == 0x0D || v == 0x2C { i += 1 } else { break }
            }
        }

        func isCommand(_ s: UnicodeScalar) -> Bool {
            let v = s.value
            return (v >= 65 && v <= 90) || (v >= 97 && v <= 122)
        }

        func readNumber() -> Double? {
            skipSep()
            guard i < n else { return nil }
            let start = i
            if chars[i] == "+" || chars[i] == "-" { i += 1 }
            var hasDigits = false
            while i < n, chars[i].value >= 48 && chars[i].value <= 57 { i += 1; hasDigits = true }
            if i < n, chars[i] == "." {
                i += 1
                while i < n, chars[i].value >= 48 && chars[i].value <= 57 { i += 1; hasDigits = true }
            }
            guard hasDigits else { i = start; return nil }
            if i < n, chars[i] == "e" || chars[i] == "E" {
                let expStart = i
                i += 1
                if i < n, chars[i] == "+" || chars[i] == "-" { i += 1 }
                var expDigits = false
                while i < n, chars[i].value >= 48 && chars[i].value <= 57 { i += 1; expDigits = true }
                if !expDigits { i = expStart }
            }
            let str = String(String.UnicodeScalarView(chars[start..<i]))
            return Double(str)
        }

        func readFlag() -> Bool? {
            skipSep()
            guard i < n else { return nil }
            if chars[i] == "0" { i += 1; return false }
            if chars[i] == "1" { i += 1; return true }
            return nil
        }

        var cmd: Character = " "
        var cx = 0.0, cy = 0.0
        var sx = 0.0, sy = 0.0
        var lastCtrlX = 0.0, lastCtrlY = 0.0
        var lastCmd: Character = " "

        while i < n {
            skipSep()
            guard i < n else { break }
            if isCommand(chars[i]) {
                cmd = Character(chars[i])
                i += 1
            } else if cmd == " " {
                break
            }

            switch cmd {
            case "M", "m":
                guard let x = readNumber(), let y = readNumber() else { i = n; break }
                if cmd == "m" { cx += x; cy += y } else { cx = x; cy = y }
                sx = cx; sy = cy
                path.move(to: CGPoint(x: cx, y: cy))
                lastCmd = cmd
                cmd = (cmd == "m") ? "l" : "L"

            case "L", "l":
                guard let x = readNumber(), let y = readNumber() else { i = n; break }
                if cmd == "l" { cx += x; cy += y } else { cx = x; cy = y }
                path.addLine(to: CGPoint(x: cx, y: cy))
                lastCmd = cmd

            case "H", "h":
                guard let x = readNumber() else { i = n; break }
                cx = (cmd == "h") ? (cx + x) : x
                path.addLine(to: CGPoint(x: cx, y: cy))
                lastCmd = cmd

            case "V", "v":
                guard let y = readNumber() else { i = n; break }
                cy = (cmd == "v") ? (cy + y) : y
                path.addLine(to: CGPoint(x: cx, y: cy))
                lastCmd = cmd

            case "C", "c":
                guard let x1 = readNumber(), let y1 = readNumber(),
                      let x2 = readNumber(), let y2 = readNumber(),
                      let x = readNumber(), let y = readNumber() else { i = n; break }
                let rel = (cmd == "c")
                let c1x = rel ? cx + x1 : x1, c1y = rel ? cy + y1 : y1
                let c2x = rel ? cx + x2 : x2, c2y = rel ? cy + y2 : y2
                let ex = rel ? cx + x : x, ey = rel ? cy + y : y
                path.addCurve(to: CGPoint(x: ex, y: ey), control1: CGPoint(x: c1x, y: c1y), control2: CGPoint(x: c2x, y: c2y))
                lastCtrlX = c2x; lastCtrlY = c2y
                cx = ex; cy = ey
                lastCmd = cmd

            case "S", "s":
                guard let x2 = readNumber(), let y2 = readNumber(),
                      let x = readNumber(), let y = readNumber() else { i = n; break }
                let rel = (cmd == "s")
                let smooth: Bool = "CcSs".contains(lastCmd)
                let c1x: Double = smooth ? 2 * cx - lastCtrlX : cx
                let c1y: Double = smooth ? 2 * cy - lastCtrlY : cy
                let c2x = rel ? cx + x2 : x2, c2y = rel ? cy + y2 : y2
                let ex = rel ? cx + x : x, ey = rel ? cy + y : y
                path.addCurve(to: CGPoint(x: ex, y: ey), control1: CGPoint(x: c1x, y: c1y), control2: CGPoint(x: c2x, y: c2y))
                lastCtrlX = c2x; lastCtrlY = c2y
                cx = ex; cy = ey
                lastCmd = cmd

            case "Q", "q":
                guard let x1 = readNumber(), let y1 = readNumber(),
                      let x = readNumber(), let y = readNumber() else { i = n; break }
                let rel = (cmd == "q")
                let c1x = rel ? cx + x1 : x1, c1y = rel ? cy + y1 : y1
                let ex = rel ? cx + x : x, ey = rel ? cy + y : y
                path.addQuadCurve(to: CGPoint(x: ex, y: ey), control: CGPoint(x: c1x, y: c1y))
                lastCtrlX = c1x; lastCtrlY = c1y
                cx = ex; cy = ey
                lastCmd = cmd

            case "T", "t":
                guard let x = readNumber(), let y = readNumber() else { i = n; break }
                let rel = (cmd == "t")
                let smooth: Bool = "QqTt".contains(lastCmd)
                let c1x: Double = smooth ? 2 * cx - lastCtrlX : cx
                let c1y: Double = smooth ? 2 * cy - lastCtrlY : cy
                let ex = rel ? cx + x : x, ey = rel ? cy + y : y
                path.addQuadCurve(to: CGPoint(x: ex, y: ey), control: CGPoint(x: c1x, y: c1y))
                lastCtrlX = c1x; lastCtrlY = c1y
                cx = ex; cy = ey
                lastCmd = cmd

            case "A", "a":
                guard let rxIn = readNumber(), let ryIn = readNumber(),
                      let rotDeg = readNumber(),
                      let largeArc = readFlag(), let sweep = readFlag(),
                      let x = readNumber(), let y = readNumber() else { i = n; break }
                let rel = (cmd == "a")
                let ex = rel ? cx + x : x, ey = rel ? cy + y : y
                addSvgArc(to: &path, fromX: cx, fromY: cy, toX: ex, toY: ey, rx: rxIn, ry: ryIn, angleDeg: rotDeg, largeArc: largeArc, sweep: sweep)
                cx = ex; cy = ey
                lastCmd = cmd

            case "Z", "z":
                path.closeSubpath()
                cx = sx; cy = sy
                lastCmd = cmd
                cmd = " "

            default:
                i = n
            }
        }
        return path
    }

    /** W3C SVG 1.1 F.6.5 endpoint-to-center elliptical arc conversion into cubic Beziers */
    private static func addSvgArc(
        to path: inout Path,
        fromX x1: Double, fromY y1: Double,
        toX x2: Double, toY y2: Double,
        rx rxIn: Double, ry ryIn: Double,
        angleDeg: Double, largeArc: Bool, sweep: Bool
    ) {
        if abs(x1 - x2) < 1e-9 && abs(y1 - y2) < 1e-9 { return }
        var rx = abs(rxIn), ry = abs(ryIn)
        if rx < 1e-9 || ry < 1e-9 {
            path.addLine(to: CGPoint(x: x2, y: y2))
            return
        }
        let phi = angleDeg * .pi / 180.0
        let cosPhi = cos(phi), sinPhi = sin(phi)
        let dx2 = (x1 - x2) / 2.0, dy2 = (y1 - y2) / 2.0
        let x1p = cosPhi * dx2 + sinPhi * dy2
        let y1p = -sinPhi * dx2 + cosPhi * dy2

        let lambda = (x1p * x1p) / (rx * rx) + (y1p * y1p) / (ry * ry)
        if lambda > 1.0 {
            let s = sqrt(lambda)
            rx *= s; ry *= s
        }

        let rx2 = rx * rx, ry2 = ry * ry, x1p2 = x1p * x1p, y1p2 = y1p * y1p
        let num = max(0.0, rx2 * ry2 - rx2 * y1p2 - ry2 * x1p2)
        let den = rx2 * y1p2 + ry2 * x1p2
        let factor = (largeArc == sweep ? -1.0 : 1.0) * (den > 1e-12 ? sqrt(num / den) : 0.0)
        let cxp = factor * (rx * y1p / ry)
        let cyp = factor * (-ry * x1p / rx)
        let cx = cosPhi * cxp - sinPhi * cyp + (x1 + x2) / 2.0
        let cy = sinPhi * cxp + cosPhi * cyp + (y1 + y2) / 2.0

        func angle(_ ux: Double, _ uy: Double, _ vx: Double, _ vy: Double) -> Double {
            let dot = ux * vx + uy * vy
            let mag = sqrt((ux * ux + uy * uy) * (vx * vx + vy * vy))
            let ratio = max(-1.0, min(1.0, mag > 1e-12 ? dot / mag : 1.0))
            return (ux * vy - uy * vx < 0 ? -1.0 : 1.0) * acos(ratio)
        }

        let ux = (x1p - cxp) / rx, uy = (y1p - cyp) / ry
        let vx = (-x1p - cxp) / rx, vy = (-y1p - cyp) / ry
        let theta1 = angle(1, 0, ux, uy)
        var dTheta = angle(ux, uy, vx, vy)
        if !sweep && dTheta > 0 { dTheta -= 2 * .pi }
        if sweep && dTheta < 0 { dTheta += 2 * .pi }

        let segments = max(1, Int(ceil(abs(dTheta) / (.pi / 2.0))))
        let delta = dTheta / Double(segments)
        let alpha = 4.0 / 3.0 * tan(delta / 4.0)

        for seg in 0..<segments {
            let t1 = theta1 + Double(seg) * delta
            let t2 = t1 + delta
            let cos1 = cos(t1), sin1 = sin(t1)
            let cos2 = cos(t2), sin2 = sin(t2)

            let p1x = cos1 - alpha * sin1, p1y = sin1 + alpha * cos1
            let p2x = cos2 + alpha * sin2, p2y = sin2 - alpha * cos2

            func map(_ px: Double, _ py: Double) -> CGPoint {
                let x = cosPhi * (rx * px) - sinPhi * (ry * py) + cx
                let y = sinPhi * (rx * px) + cosPhi * (ry * py) + cy
                return CGPoint(x: x, y: y)
            }

            path.addCurve(to: map(cos2, sin2), control1: map(p1x, p1y), control2: map(p2x, p2y))
        }
    }
}

// MARK: - Mood catalog & pure Create/Edit adult-gate rules (matching Android's SearchDiscoveryCatalog & VeraMoodSheets)

struct SearchMoodSubgenre: Identifiable, Hashable {
    var key: String
    var label: String
    var adultOnly: Bool = false
    var id: String { key }
}

struct SearchHomeGenre: Identifiable, Hashable {
    var id: String
    var name: String
    var fresh: Bool = false

    init(id: String, name: String, fresh: Bool = false) {
        self.id = id
        self.name = name
        self.fresh = fresh
    }

    init?(_ o: JSON) {
        let id = o.string("id")
        let name = o.string("name").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, !name.isEmpty else { return nil }
        self.id = id
        self.name = name
        fresh = o.bool("fresh")
    }

    var fields: JSON { ["id": id, "name": name, "fresh": fresh] }
}

/**
 * What Search's first screen last showed a viewer, kept on the phone so that it opens filled in and nothing moves when the
 * answers come (Android's `VeraFirstSeen`). By list, and for those that follow All / Films / Series by type too.
 */
struct SearchFirstSeen {
    private(set) var fields: JSON

    init(_ fields: JSON = [:]) { self.fields = fields }

    subscript(name: String) -> [JSON]? { fields[name] == nil ? nil : fields.objects(name) }

    func list(_ name: String, type: String) -> [JSON]? {
        guard let byType = fields.object(name), byType[type] != nil else { return nil }
        return byType.objects(type)
    }

    mutating func keep(_ name: String, _ value: Any) { fields[name] = value }

    mutating func keep(_ name: String, type: String, _ list: [JSON]) {
        var byType: JSON = fields.object(name) ?? [:]
        byType[type] = list
        fields[name] = byType
    }

    // (under the recent searches' name: signing out takes everything that starts with it off the phone)
    private static func key(_ tag: String) -> String { "recentSearches.first.\(tag)" }

    static func load(_ tag: String, from defaults: UserDefaults) -> SearchFirstSeen {
        let kept: JSON? = defaults.string(forKey: key(tag)).flatMap { Json.decode($0) as? JSON }
        return SearchFirstSeen(kept ?? [:])
    }

    func save(_ tag: String, to defaults: UserDefaults) {
        defaults.set(Json.encode(fields), forKey: Self.key(tag))
    }
}

/** One page of the Browse card: a list, and the titles whose posters it shows. nil: they aren't in yet */
struct SearchSpotCard: Identifiable {
    var spot: SearchSpotlight
    var titles: [Title]?
    var id: String { spot.id }

    /** No title on two cards, and no card for a list that has none of its own (Android's `veraDeduplicateSpotlights`) */
    static func arrange(_ spots: [SearchSpotlight], _ loaded: [String: [Title]]) -> [SearchSpotCard] {
        var taken: Set<String> = []
        var cards: [SearchSpotCard] = []
        for spot in spots {
            guard let all = loaded[spot.id] else {
                cards.append(SearchSpotCard(spot: spot, titles: nil))
                continue
            }
            let own = Array(all.filter { !taken.contains($0.id) }.prefix(3))
            taken.formUnion(own.map(\.id))
            if !own.isEmpty { cards.append(SearchSpotCard(spot: spot, titles: own)) }
        }
        return cards
    }
}

/** Parsed `phone.veraMoodsState` payload for Search Home & Create/Edit/Pin mood sheets */
struct SearchMoodStateInfo {
    var raw: JSON
    var aiEnabled: Bool
    var pinnedCount: Int
    var pinnedById: [String: (type: String?, sort: String)]
    var rawCustomById: [String: JSON]
    var suggestions: [(label: String, prompt: String)]
    /** `nil` when description search is not offered here */
    var descriptionSearch: Bool?
    /** `nil` when adult (18+) opt-in is not offered here */
    var adultContent: Bool?

    init(_ raw: JSON) {
        self.raw = raw
        aiEnabled = raw.bool("aiEnabled")
        // (moodsState in vera/reco/moods/state.js: the ids in order, and each one's row options by its id)
        let pinnedIds = raw.strings("pinnedHome").filter { !$0.isEmpty }
        pinnedCount = pinnedIds.count
        let pinCfg = raw.object("pinnedConfig") ?? [:]
        var pinMap: [String: (type: String?, sort: String)] = [:]
        for id in pinnedIds {
            let cfg = pinCfg.object(id)
            let rawType = cfg?.text("type")
            let type = (rawType == "all" || rawType == "movie" || rawType == "series") ? rawType : nil
            let rawSort = cfg?.text("sort")
            let sort = (rawSort == "newest" || rawSort == "rated") ? rawSort! : "popular"
            pinMap[id] = (type, sort)
        }
        pinnedById = pinMap
        var customMap: [String: JSON] = [:]
        for item in raw.objects("custom") {
            let id = item.string("id")
            if !id.isEmpty { customMap[id] = item }
        }
        rawCustomById = customMap
        suggestions = raw.objects("suggestions").compactMap { o in
            let l = o.string("label"), p = o.string("prompt")
            return (!l.isEmpty && !p.isEmpty) ? (l, p) : nil
        }
        if let ds = raw.object("descriptionSearch"), ds.bool("available") {
            descriptionSearch = ds.bool("on")
        } else {
            descriptionSearch = nil
        }
        if let ac = raw.object("adultContent"), ac.bool("available") {
            adultContent = ac.bool("on")
        } else {
            adultContent = nil
        }
    }
}

/** Pure per-mood Adult (18+) toggle state, matching Android's `moodAdultUiState` (`VeraMoodSheets.kt`) */
struct SearchMoodAdultState: Equatable {
    var visible: Bool
    var checked: Bool
    var enabled: Bool
    var countsAsActive: Bool
    var caption: String
    var includeAdultForSave: Bool?

    static func evaluate(
        kids: Bool,
        moodKidsSafe: Bool,
        isEdit: Bool,
        adultContent: Bool?,
        initialMoodAdultOnly: Bool,
        moodAdultOnly: Bool,
        moodAdultOnlyTouched: Bool,
        creating: Bool
    ) -> SearchMoodAdultState {
        let eligible = !kids && !moodKidsSafe
        let visible = eligible && adultContent != nil
        let adultAllowed = adultContent == true
        let canRestoreSaved = isEdit && initialMoodAdultOnly
        let effective = eligible && (adultAllowed ? moodAdultOnly : (canRestoreSaved && moodAdultOnly))
        let enabled = visible && !creating && (adultAllowed || canRestoreSaved)
        let includeAdultForSave: Bool?
        if !eligible {
            includeAdultForSave = nil
        } else if isEdit {
            includeAdultForSave = (moodAdultOnlyTouched && effective != initialMoodAdultOnly) ? effective : nil
        } else if adultAllowed && moodAdultOnly {
            includeAdultForSave = true
        } else {
            includeAdultForSave = nil
        }
        let caption: String
        if adultAllowed {
            caption = "Focus this mood on 18+ titles only. Off still allows 18+ titles while Include adult (18+) is on in Settings → Profile."
        } else if effective {
            caption = "Saved for this mood, but paused while Include adult (18+) is off in Settings → Profile."
        } else if canRestoreSaved {
            caption = "Cleared for this mood — save to apply, or switch back on to keep it paused."
        } else {
            caption = "Turn on Include adult (18+) in Settings → Profile for this viewer first."
        }
        return SearchMoodAdultState(
            visible: visible,
            checked: effective,
            enabled: enabled,
            countsAsActive: visible && effective,
            caption: caption,
            includeAdultForSave: includeAdultForSave
        )
    }
}

enum SearchMoodCatalog {
    static let maxHomeMoods = 5
    static let maxPinnedMoods = 4

    static let allSubgenres: [SearchMoodSubgenre] = [
        SearchMoodSubgenre(key: "cozy", label: "Cozy"),
        SearchMoodSubgenre(key: "slice-of-life", label: "Slice of life"),
        SearchMoodSubgenre(key: "slow-burn", label: "Slow burn"),
        SearchMoodSubgenre(key: "time-loop", label: "Time-bending"),
        SearchMoodSubgenre(key: "cyberpunk", label: "Cyberpunk"),
        SearchMoodSubgenre(key: "space-opera", label: "Space opera"),
        SearchMoodSubgenre(key: "coming-of-age", label: "Coming of age"),
        SearchMoodSubgenre(key: "found-family", label: "Found family"),
        SearchMoodSubgenre(key: "survival", label: "Survival"),
        SearchMoodSubgenre(key: "martial-arts", label: "Martial arts"),
        SearchMoodSubgenre(key: "isekai", label: "Isekai"),
        SearchMoodSubgenre(key: "iyashikei", label: "Iyashikei"),
        SearchMoodSubgenre(key: "mecha", label: "Mecha"),
        SearchMoodSubgenre(key: "period-piece", label: "Period piece"),
        SearchMoodSubgenre(key: "road-trip", label: "Road trip"),
        SearchMoodSubgenre(key: "biopic", label: "Biopic"),
        SearchMoodSubgenre(key: "nature", label: "Nature"),
        SearchMoodSubgenre(key: "musical", label: "Musical"),
        SearchMoodSubgenre(key: "noir", label: "Neo-noir", adultOnly: true),
        SearchMoodSubgenre(key: "whodunit", label: "Whodunit", adultOnly: true),
        SearchMoodSubgenre(key: "heist", label: "Heist", adultOnly: true),
        SearchMoodSubgenre(key: "psychological", label: "Psychological", adultOnly: true),
        SearchMoodSubgenre(key: "dark-comedy", label: "Dark comedy", adultOnly: true),
        SearchMoodSubgenre(key: "supernatural", label: "Supernatural", adultOnly: true),
        SearchMoodSubgenre(key: "folk-horror", label: "Folk horror", adultOnly: true),
        SearchMoodSubgenre(key: "true-crime", label: "True crime", adultOnly: true),
        SearchMoodSubgenre(key: "espionage", label: "Espionage", adultOnly: true),
        SearchMoodSubgenre(key: "revenge", label: "Revenge", adultOnly: true),
    ]

    static func visibleSubgenres(kids: Bool) -> [SearchMoodSubgenre] {
        allSubgenres.filter { !kids || !$0.adultOnly }
    }

    static let avoidGenres: [(id: Int, label: String)] = [
        (27, "Horror"),
        (10749, "Romance"),
        (35, "Comedy"),
        (10752, "War"),
        (80, "Crime"),
        (28, "Action"),
    ]

    static func starterChips(kids: Bool, suggestions: [(label: String, prompt: String)]) -> [(label: String, prompt: String)] {
        if !suggestions.isEmpty { return Array(suggestions.prefix(4)) }
        if kids {
            return [
                ("Magical animals", "Magical animals and talking creatures, nothing scary"),
                ("Cozy anime", "Cozy iyashikei anime adventure, warm and gentle"),
                ("Quick laugh", "Funny quick watch under 90 minutes for family"),
                ("Space adventure", "Space exploration and friendly robots"),
            ]
        }
        return [
            ("Rainy neo-noir", "Rainy night neo-noir, slow burn, no gore"),
            ("Korean thriller", "Korean revenge thriller, high tension"),
            ("Cozy 90s mystery", "Cozy 90s whodunit mystery, no gore"),
            ("Slow-burn sci-fi", "Slow-burn sci-fi mystery, hidden gems"),
        ]
    }

    static func shortGenreName(_ name: String) -> String {
        name.caseInsensitiveCompare("Science Fiction") == .orderedSame ? "Sci-Fi" : name
    }

    static func defaultHomeGenres(from genres: [SearchHomeGenre], kids: Bool) -> [SearchHomeGenre] {
        let preferred = kids
            ? ["Animation", "Family", "Adventure", "Comedy", "Fantasy", "Science Fiction"]
            : ["Action", "Comedy", "Drama", "Horror", "Science Fiction", "Animation"]
        var picked: [SearchHomeGenre] = []
        var seen: Set<String> = []
        for target in preferred {
            if let match = genres.first(where: { $0.name.caseInsensitiveCompare(target) == .orderedSame || shortGenreName($0.name).caseInsensitiveCompare(target) == .orderedSame }),
               seen.insert(match.id).inserted {
                picked.append(match)
            }
        }
        for g in genres where picked.count < 6 && seen.insert(g.id).inserted {
            picked.append(g)
        }
        return Array(picked.prefix(6))
    }

    static func defaultMoodLine(for name: String) -> String {
        switch name {
        case "Feel-good": "Warm comedies and family favorites"
        case "Mind-bending": "Twists, time loops and smart sci-fi"
        case "Adrenaline": "Action and thrillers rated 6.5+"
        case "Date night": "Romantic comedies and love stories"
        case "Together": "Family adventures and animated favorites"
        case "Cozy": "Slice-of-life series and warm animation"
        case "Scary": "Horror films and eerie supernatural series"
        default: ""
        }
    }

    /** SF Symbol fallback when an icon's SVG paths haven't loaded yet */
    static func sfSymbolFallback(for iconName: String) -> String {
        switch iconName.lowercased() {
        case "feelgood", "sun": "sun.max"
        case "mindbending", "spiral": "hurricane"
        case "adrenaline", "bolt": "bolt.fill"
        case "datenight", "romance", "heart": "heart.fill"
        case "cozy", "cup": "cup.and.saucer.fill"
        case "scary", "horror", "ghost": "moon.stars"
        case "latenight", "moon": "moon.fill"
        case "quickwatch", "timer": "timer"
        case "hiddengems", "gem": "diamond.fill"
        case "emotional", "drop": "drop.fill"
        case "anime", "star": "sparkles"
        case "truestories", "documentary", "book": "book.fill"
        case "together", "family": "person.3.fill"
        case "action": "flame.fill"
        case "adventure": "safari.fill"
        case "animation": "wand.and.stars"
        case "comedy": "face.smiling"
        case "crime": "shield.lefthalf.filled"
        case "drama": "theatermasks.fill"
        case "fantasy": "sparkles"
        case "history": "building.columns"
        case "music": "music.note"
        case "mystery": "magnifyingglass"
        case "scifi": "globe.americas.fill"
        case "thriller": "bolt.horizontal.fill"
        case "war": "flag.fill"
        case "western": "sun.dust.fill"
        default: "sparkles"
        }
    }
}

/** A person shortcut above typed results (from TMDB via `phone.veraSearchShortcuts`) */
struct SearchPersonShortcut: Identifiable, Hashable {
    var tmdbId: Int?
    var name: String
    var role: String
    var photo: URL?

    var id: String { tmdbId.map { "p:\($0)" } ?? "n:\(name)" }

    var initials: String {
        let words = name.split(whereSeparator: \.isWhitespace).prefix(2)
        return words.compactMap { $0.first.map { String($0).uppercased() } }.joined()
    }

    init(tmdbId: Int? = nil, name: String, role: String = "Person", photo: URL? = nil) {
        self.tmdbId = tmdbId
        self.name = name
        self.role = role
        self.photo = photo
    }

    init?(_ o: JSON) {
        let name = o.string("name").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { return nil }
        let rawId = o.int("id")
        tmdbId = rawId > 0 ? rawId : nil
        self.name = name.unescaped
        role = o.text("role") ?? "Person"
        photo = o.text("photo").flatMap(URL.init(string:))
    }
}

/** A genre known to Search (from `phone.veraSearchConfig`) */
struct SearchGenreShortcut: Identifiable, Hashable {
    var id: String
    var name: String

    init(id: String, name: String) {
        self.id = id
        self.name = name
    }

    init?(_ o: JSON) {
        let id = o.string("id")
        let name = o.string("name").trimmingCharacters(in: .whitespacesAndNewlines)
        guard !id.isEmpty, !name.isEmpty else { return nil }
        self.id = id
        self.name = name
    }
}

/** A genre as `Route.mood` has it: "genre:movie:27", or by its name while its id isn't known, "genre:series:name:Mystery" */
struct SearchGenreLink: Hashable {
    /** nil: the type Search is on */
    var type: String?
    var id: String?
    var name: String?

    init(type: String, id: String) {
        self.type = type
        self.id = id
    }

    init(type: String, name: String) {
        self.type = type
        self.name = name
    }

    init?(_ text: String) {
        guard text.hasPrefix("genre:") else { return nil }
        var rest = String(text.dropFirst(6))
        for one in ["all", "movie", "series"] where rest.hasPrefix(one + ":") {
            type = one
            rest = String(rest.dropFirst(one.count + 1))
            break
        }
        guard !rest.isEmpty else { return nil }
        if rest.hasPrefix("name:") { name = String(rest.dropFirst(5)) } else { id = rest }
    }

    var text: String {
        let kind: String = type.map { "\($0):" } ?? ""
        let which: String = id ?? "name:\(name ?? "")"
        return "genre:\(kind)\(which)"
    }
}

/** One saved recent search for the current viewer */
struct SearchRecent: Identifiable, Hashable {
    var query: String
    var poster: String?
    var id: String { query.lowercased() }
}

/** Decade steps for Search's filter slider, matching Android (`SearchSessionReducer.kt`) */
enum SearchDecades {
    enum DragEnd: Equatable { case lo, hi }

    static let all = [1900, 1930, 1940, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020]

    static func name(_ decade: Int) -> String { decade <= 1920 ? "Older" : "\(decade)s" }

    static func set(from lo: Int, to hi: Int) -> Set<Int> {
        let a = max(0, min(lo, all.count - 1))
        let b = max(a, min(hi, all.count - 1))
        return (a == 0 && b == all.count - 1) ? [] : Set(all[a...b])
    }

    static func range(of decades: Set<Int>) -> (lo: Int, hi: Int) {
        guard let low = decades.min(), let high = decades.max() else { return (0, all.count - 1) }
        let lo = all.firstIndex(of: low < 1930 ? 1900 : low) ?? 0
        let hi = all.firstIndex(of: high < 1930 ? 1900 : high) ?? (all.count - 1)
        return (min(lo, hi), max(lo, hi))
    }

    /** A drag moves the slider only when it goes sideways: up or down scrolls the sheet the slider is in */
    static func isSlide(_ moved: CGSize) -> Bool { abs(moved.width) > abs(moved.height) }

    /** Picks which thumb a drag should move, even when both thumbs coincide at an edge (e.g. 2020s) */
    static func pickDragEnd(lo: Int, hi: Int, startStep: Int, dragDeltaX: CGFloat) -> DragEnd {
        if lo == hi {
            if lo >= all.count - 1 { return .lo }
            if hi <= 0 { return .hi }
            return dragDeltaX < 0 ? .lo : .hi
        }
        return abs(startStep - lo) <= abs(startStep - hi) ? .lo : .hi
    }

    static func applyDrag(end: DragEnd, lo: Int, hi: Int, step: Int) -> (lo: Int, hi: Int) {
        let clamped = max(0, min(all.count - 1, step))
        switch end {
        case .lo: return (min(clamped, hi), hi)
        case .hi: return (lo, max(clamped, lo))
        }
    }

    /** Chip text: "1990s", "1990s–2010s", "Older–1960s"; nil when any */
    static func chipLabel(for decades: Set<Int>) -> String? {
        guard let low = decades.min(), let high = decades.max() else { return nil }
        let a = name(low)
        let b = name(high)
        return a == b ? a : "\(a)–\(b)"
    }

    /** Slider header value: "Any", "1990s", or "1990s – 2010s" */
    static func sliderLabel(lo: Int, hi: Int) -> String {
        let a = max(0, min(lo, all.count - 1))
        let b = max(a, min(hi, all.count - 1))
        if a == 0 && b == all.count - 1 { return "Any" }
        if a == b { return name(all[a]) }
        return "\(name(all[a])) – \(name(all[b]))"
    }
}

extension SearchChoices {
    /** What the count line calls typed results' order */
    var sortLabel: String { order == .rated && reverse ? "Lowest rated" : order.label }

    /** Direction note beside Highest rated in the Sort tab */
    var ratedDirectionLabel: String { reverse ? "Lowest first" : "Highest first" }

    /** Orders offered in the Sort tab: Highest rated needs TMDB ratings */
    static func orders(tmdb: Bool) -> [Order] {
        Order.allCases.filter { tmdb || $0 != .rated }
    }

    /** Whether Reset in the Filter & Sort sheet has anything to clear */
    var hasSheetChanges: Bool { count > 0 || order != .best || reverse }

    /** Clears filters while keeping the active type tab and sort order */
    var withoutFilters: SearchChoices {
        var next = cleared
        next.order = order
        next.reverse = reverse
        return next
    }

    /** Three-state genre toggle: off -> only -> hidden -> off */
    mutating func toggleGenre(_ name: String) {
        switch genres[name] {
        case nil: genres[name] = .only
        case .only: genres[name] = .hidden
        case .hidden: genres[name] = nil
        }
    }

    /** Selects a sort order; tapping Highest rated again flips direction */
    mutating func selectOrder(_ next: Order) {
        if order == next && next == .rated {
            reverse.toggle()
        } else {
            order = next
            reverse = false
        }
    }

    /** A fresh search from an empty box keeps only sort order and Hide watched */
    mutating func resetForNewQuery(homeType: String = "all") {
        type = homeType
        decades = []
        genres = [:]
        rating = 0
    }
}

extension FoundTitle {
    /** Kind badge/meta label matching Android (`searchKind` / `searchKindLabel`) */
    var kindLabel: String {
        if title.id.hasPrefix("kitsu:") || title.genres.contains("Anime") || genres.contains("Anime") {
            return "Anime"
        }
        return title.type == "movie" ? "Film" : "Series"
    }

    /** Micro badge on the All tab for non-film titles */
    var allTabBadge: String? {
        switch kindLabel {
        case "Anime": "ANIME"
        case "Series": "SERIES"
        default: nil
        }
    }

    /** Genres to show in the Top Result subtitle: TMDB genres first, else addon genres */
    var displayGenres: [String] { genres.isEmpty ? title.genres : genres }

    /** Short year string (e.g. "2024" from "2024" or "2021-") */
    var shortYear: String? {
        guard let y = title.year?.trimmingCharacters(in: .whitespaces), !y.isEmpty else { return nil }
        return y
    }

    /** Navigation target for this result: carries `openVideoId` so a merged season card opens the show at that season */
    func ref(play: Bool = false) -> TitleRef {
        let video = openVideoId.flatMap { $0.isEmpty ? nil : $0 }
        return TitleRef(type: title.type, id: title.id, name: title.name, play: play, videoId: video)
    }

    /** False on a merged season card: marking it would mark the whole parent show watched (Android's `veraHoldShowsWatched`) */
    var showsWatchedInHoldMenu: Bool { openVideoId?.isEmpty != false }
}

private final class SearchPathWatcher: @unchecked Sendable {
    private let monitor = NWPathMonitor()

    init(onUpdate: @escaping @Sendable (Bool) -> Void) {
        monitor.pathUpdateHandler = { path in
            onUpdate(path.status != .satisfied)
        }
        monitor.start(queue: DispatchQueue(label: "com.oldales.vera.search.net"))
    }

    deinit {
        monitor.cancel()
    }
}

/**
 * Settings → AI & API keys → "Addons' AI lists in Search": off unless switched on, and kept on this device only, for everyone
 * who watches here (Android's VeraLook.searchAi).
 */
@MainActor
@Observable
final class SearchAiLists {
    static let shared = SearchAiLists()

    @ObservationIgnored private let defaults: UserDefaults
    var on: Bool { didSet { defaults.set(on, forKey: Self.key) } }

    private static let key = "look.searchAi"

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        on = defaults.bool(forKey: Self.key)
    }
}

/** Search's own state (LaneState, Stremio.swift) */
@MainActor
@Observable
final class SearchLane: LaneState {
    /** How many recent searches are kept per viewer, newest first */
    static let maxRecents = 10

    /** How many times a search was asked for from another page: the Search tab comes forward, at its first screen */
    fileprivate(set) var asked = 0

    // MARK: - Typed search state (viewer-scoped, cleared in `forget()`)

    private(set) var activeQuery = ""
    private(set) var found: SearchFound?
    private(set) var page: SearchPage?
    /** Relaxed suggestions from `searchPage` when current filters/type leave 0 matches (viewer safety always applied) */
    private(set) var fallbackSuggestions: [FoundTitle] = []
    private(set) var choices = SearchChoices()
    private(set) var closeTo: [Title] = []
    private(set) var people: [SearchPersonShortcut] = []
    private(set) var configGenres: [SearchGenreShortcut] = []
    private(set) var hasTmdb = true
    private(set) var usingShared = false
    private(set) var sharedPending = false
    private(set) var recovering = false
    private(set) var isOffline = false
    private(set) var recents: [SearchRecent] = []
    /** True once a Discover request (such as a genre shortcut) is in flight so `discoverStart()` won't overwrite it */
    var discoverRequested = false
    /** Last Browse route link loaded by `BrowseView` so Back from a title page keeps the list in place */
    var lastBrowseLink: String?

    // MARK: - Search Home state (Moods, Spotlights, Genres, Studios — viewer-scoped, cleared in `forget()`)

    private(set) var homeType: String = "all"
    private(set) var moodsState: SearchMoodStateInfo?
    private(set) var moodsLoaded = false
    private(set) var moods: [SearchMood] = []
    private(set) var spotlights: [SearchSpotlight] = []
    private(set) var brands: [SearchBrand] = []
    private(set) var homeGenres: [SearchHomeGenre] = []
    private(set) var allHomeGenres: [SearchHomeGenre] = []
    private(set) var iconCache: [String: SearchIcon] = [:]
    private(set) var genreIconNames: [String: String] = [:]
    var lastSpotKey: String?
    /** The Browse card's titles, by its list's id */
    private(set) var spotTitles: [String: [Title]] = [:]
    /** The first screen's lists are being asked for */
    private(set) var homeLoading = false
    /** They have been, whether or not anything came */
    private(set) var homeAsked = false

    var spotCards: [SearchSpotCard] { SearchSpotCard.arrange(spotlights, spotTitles) }

    /** True once the shared engine / fixture has supplied Search Home sections (Moods, Spotlights, Genres, or Studios) */
    var hasRichHome: Bool { !spotlights.isEmpty || !moods.isEmpty || !brands.isEmpty || !homeGenres.isEmpty }

    var brandsSectionTitle: String {
        switch homeType {
        case "movie": "Studios"
        case "series": "Networks"
        default: "Studios & networks"
        }
    }

    @ObservationIgnored private let shared: VeraShared
    @ObservationIgnored private let defaults: UserDefaults
    @ObservationIgnored private var viewerId: String?
    @ObservationIgnored private var viewerTag: String?
    @ObservationIgnored private var lastWords = ""
    @ObservationIgnored private var searchGeneration = 0
    @ObservationIgnored private var pageGeneration = 0
    @ObservationIgnored private var homeGeneration = 0
    @ObservationIgnored private var searchTask: Task<Void, Never>?
    @ObservationIgnored private var pageTask: Task<Void, Never>?
    @ObservationIgnored private var closeToTask: Task<Void, Never>?
    @ObservationIgnored private var shortcutsTask: Task<Void, Never>?
    @ObservationIgnored private var homeTask: Task<Void, Never>?
    @ObservationIgnored private var spotTask: Task<Void, Never>?
    @ObservationIgnored private var homeLoadKey = ""
    @ObservationIgnored private var homeLoadHasMoods = false
    @ObservationIgnored private var firstSeen = SearchFirstSeen()
    /** The grids opened so far: a studio's stays open when its list is another type's by then */
    @ObservationIgnored private var openedGrids: [String: GridTarget] = [:]
    /** Goes up when one is added after its page opened, which is waiting for it */
    private var gridsFound = 0
    @ObservationIgnored private var iconTasks: [String: Task<Void, Never>] = [:]
    @ObservationIgnored private var pathWatcher: SearchPathWatcher?
    @ObservationIgnored private weak var retryHost: Stremio?
    @ObservationIgnored private var sawReconnectWhileLoading = false
    @ObservationIgnored private let aiLists: SearchAiLists

    init(shared: VeraShared = .shared, defaults: UserDefaults = .standard, aiLists: SearchAiLists? = nil) {
        self.shared = shared
        self.defaults = defaults
        self.aiLists = aiLists ?? .shared
    }

    func forget() {
        searchTask?.cancel()
        pageTask?.cancel()
        closeToTask?.cancel()
        shortcutsTask?.cancel()
        homeTask?.cancel()
        spotTask?.cancel()
        iconTasks.values.forEach { $0.cancel() }
        searchTask = nil
        pageTask = nil
        closeToTask = nil
        shortcutsTask = nil
        homeTask = nil
        spotTask = nil
        homeLoadKey = ""
        homeLoadHasMoods = false
        homeLoading = false
        homeAsked = false
        spotTitles = [:]
        firstSeen = SearchFirstSeen()
        openedGrids = [:]
        iconTasks = [:]
        searchGeneration += 1
        pageGeneration += 1
        homeGeneration += 1
        activeQuery = ""
        lastWords = ""
        found = nil
        page = nil
        fallbackSuggestions = []
        choices = SearchChoices()
        closeTo = []
        people = []
        configGenres = []
        hasTmdb = true
        usingShared = false
        sharedPending = false
        recovering = false
        sawReconnectWhileLoading = false
        recents = []
        discoverRequested = false
        lastBrowseLink = nil
        homeType = "all"
        moodsState = nil
        moodsLoaded = false
        moods = []
        spotlights = []
        brands = []
        homeGenres = []
        allHomeGenres = []
        lastSpotKey = nil
        viewerId = nil
        viewerTag = nil
    }

    // MARK: - Viewer & config lifecycle

    func syncViewer(id: String?, tag: String?, stremio: Stremio?) {
        if let prev = viewerTag, prev != tag { forget() }
        let opened = viewerTag == nil
        viewerId = id
        viewerTag = tag
        recents = Self.loadRecents(for: id, from: defaults)
        if opened, let tag { showFirstSeen(tag) }
    }

    func applyConfig(_ raw: JSON) {
        if !raw.isNull("keyed") {
            hasTmdb = raw.bool("keyed")
        } else if !raw.isNull("tmdb") {
            hasTmdb = raw.bool("tmdb")
        }
        let parsed: [SearchGenreShortcut] = raw.objects("genres").compactMap(SearchGenreShortcut.init)
        if !parsed.isEmpty || !raw.isNull("genres") {
            configGenres = parsed
            showGenres(parsed.map { SearchHomeGenre(id: $0.id, name: $0.name) })
        }
        if !hasTmdb && choices.order == .rated {
            choices.order = .best
            choices.reverse = false
        }
    }

    private var isKidsViewer: Bool { viewerTag?.hasSuffix(":1") == true }

    /** Every genre of this type. The chosen six stay as long as they are among them */
    private func showGenres(_ all: [SearchHomeGenre]) {
        allHomeGenres = all
        let known: Set<String> = Set(all.map(\.id))
        let still: Bool = !homeGenres.isEmpty && homeGenres.allSatisfy { known.contains($0.id) }
        if !still { homeGenres = SearchMoodCatalog.defaultHomeGenres(from: all, kids: isKidsViewer) }
    }

    /**
     * The page does it only for the viewer Search is showing. With another one by then it refuses, rather than give theirs or
     * save in their profile (`dx` in vera/bridge/engine-rpc.js)
     */
    private func asViewer(_ method: String, _ args: [Any], _ stremio: Stremio) async -> Any? {
        guard let who = viewerId, !who.isEmpty else { return nil }
        return await stremio.dxForViewerArray(who, method, args)
    }

    // MARK: - Search Home loading (Moods, Spotlights, Genres, Studios)

    /** The first screen as this viewer last saw it */
    private func showFirstSeen(_ tag: String) {
        firstSeen = SearchFirstSeen.load(tag, from: defaults)
        if !firstSeen.fields.isNull("keyed") { hasTmdb = firstSeen.fields.bool("keyed") }
        if let state = firstSeen.fields.object("moodsState") { moodsState = SearchMoodStateInfo(state) }
        moods = (firstSeen["moods"] ?? []).map(SearchMood.init)
        spotlights = (firstSeen["spotlights"] ?? []).map(SearchSpotlight.init)
        showTypeSeen()
    }

    /** The part of it that follows All / Films / Series */
    private func showTypeSeen() {
        spotTitles = [:]
        brands = (firstSeen.list("brands", type: homeType) ?? []).map(SearchBrand.init)
        homeGenres = (firstSeen.list("chosen", type: homeType) ?? []).compactMap(SearchHomeGenre.init)
        showGenres((firstSeen.list("genres", type: homeType) ?? []).compactMap(SearchHomeGenre.init))
    }

    private func saveFirstSeen() {
        if let viewerTag { firstSeen.save(viewerTag, to: defaults) }
    }

    func setHomeType(_ type: String, stremio: Stremio?) {
        let next = (type == "movie" || type == "series") ? type : "all"
        guard next != homeType else { return }
        homeType = next
        showTypeSeen()
        loadHome(stremio: stremio, includeMoods: false)
    }

    /** Asked for by several things when Search opens (the viewer, the page, the screen itself): one load does for all of them */
    func loadHome(stremio: Stremio?, includeMoods: Bool = true) {
        let key = "\(viewerTag ?? "")|\(homeType)"
        if homeLoading, homeLoadKey == key, homeLoadHasMoods || !includeMoods { return }
        // (a type chosen while the moods were still on their way: they are asked for again)
        let withMoods: Bool = includeMoods || (homeLoading && homeLoadHasMoods) || !moodsLoaded
        homeGeneration += 1
        let gen = homeGeneration
        homeLoadKey = key
        homeLoadHasMoods = withMoods
        homeLoading = true
        homeTask?.cancel()
        homeTask = Task { [weak self] in
            await self?.fillHome(stremio: stremio, withMoods: withMoods, generation: gen)
        }
    }

    /**
     * 18+ was switched, or a kids profile's age changed: nothing chosen by the limits from before stays. What was found by
     * typing is gone through again, and the first screen's lists are asked for again if they have been
     */
    func limitsChanged(stremio: Stremio?) {
        dropPosters()
        refreshPageIfNeeded()
        guard homeAsked || homeLoading else { return }
        let moods: Bool = homeLoading && homeLoadHasMoods
        // (one that's on its way asked with the old limits: it doesn't do for this one)
        homeLoading = false
        loadHome(stremio: stremio, includeMoods: moods)
    }

    /** The Browse card goes without until they're asked for again */
    func dropPosters() {
        spotTask?.cancel()
        spotTask = nil
        spotTitles = [:]
    }

    /** Still the same load, for the same viewer */
    private func isHome(_ gen: Int, _ whoTag: String?) -> Bool {
        !Task.isCancelled && gen == homeGeneration && viewerTag == whoTag
    }

    private func fillHome(stremio: Stremio?, withMoods: Bool, generation gen: Int) async {
        let whoTag = viewerTag
        let type = homeType
        if let stremio {
            let config = await asViewer("phone.veraSearchConfig", [type], stremio) as? JSON
            guard isHome(gen, whoTag) else { return }
            if let config {
                applyConfig(config)
                firstSeen.keep("keyed", hasTmdb)
                firstSeen.keep("genres", type: type, allHomeGenres.map(\.fields))
                saveFirstSeen()
            }
        }
        async let picks: Void = loadGenrePicks(stremio: stremio, type: type, generation: gen, viewerTag: whoTag)
        async let lists: Void = loadLists(stremio: stremio, type: type, generation: gen, viewerTag: whoTag)
        async let mine: Void = loadMoods(stremio: stremio, wanted: withMoods, generation: gen, viewerTag: whoTag)
        await lists
        await mine
        guard isHome(gen, whoTag) else { return }
        homeLoading = false
        homeAsked = true
        prefetchIcons()
        await picks
    }

    /** The viewer's moods, asked for twice before the built-in order shows (as on Android) */
    private func loadMoods(stremio: Stremio?, wanted: Bool, generation gen: Int, viewerTag whoTag: String?) async {
        guard wanted else { return }
        if let stremio {
            for attempt in 0..<2 {
                let answer = await asViewer("phone.veraMoodsState", [], stremio) as? JSON
                guard isHome(gen, whoTag) else { return }
                if let answer {
                    await applyMoodsState(answer)
                    return
                }
                if attempt == 0 { try? await Task.sleep(for: .seconds(1)) }
                guard isHome(gen, whoTag) else { return }
            }
        }
        await showMoods(moodsState?.raw)
    }

    private func loadLists(stremio: Stremio?, type: String, generation gen: Int, viewerTag whoTag: String?) async {
        guard shared.isHere else { return }
        let spots: [JSON]? = await sharedList("spotlights")
        guard isHome(gen, whoTag) else { return }
        if let spots {
            spotlights = spots.map(SearchSpotlight.init)
            firstSeen.keep("spotlights", spots)
        }
        let made: [JSON]? = await sharedList("brands", ["type": type])
        guard isHome(gen, whoTag) else { return }
        if let made {
            brands = made.map(SearchBrand.init)
            firstSeen.keep("brands", type: type, made)
        }
        saveFirstSeen()
        loadSpotTitles(stremio: stremio, type: type, generation: gen, viewerTag: whoTag)
    }

    private func sharedList(_ name: String, _ args: [String: Any?] = [:]) async -> [JSON]? {
        (await shared.ask(name, args) as? [Any])?.compactMap { $0 as? JSON }
    }

    /**
     * The posters on the Browse card. The page is asked for each list on its own, as on Android: a Browse would call off
     * the grid the viewer has open, because the page has one at a time.
     */
    private func loadSpotTitles(stremio: Stremio?, type: String, generation gen: Int, viewerTag whoTag: String?) {
        spotTask?.cancel()
        guard let stremio else { return }
        let wanted: [SearchSpotlight] = spotlights.filter { spotTitles[$0.id] == nil }
        guard !wanted.isEmpty else { return }
        let keyed = hasTmdb
        spotTask = Task { [weak self] in
            await withTaskGroup(of: Void.self) { group in
                for spot in wanted {
                    group.addTask { @MainActor [weak self] in
                        guard let self else { return }
                        // (the page looks these up on TMDB: without a key there's only Popular now, from the addons)
                        let titles: [Title]?
                        if keyed {
                            titles = await self.askSpot(spot, stremio: stremio, type: type, generation: gen, viewerTag: whoTag)
                        } else {
                            titles = await self.popularFromHome(stremio, type: type, generation: gen, viewerTag: whoTag)
                        }
                        guard let titles, self.isHome(gen, whoTag) else { return }
                        self.spotTitles[spot.id] = titles
                    }
                }
            }
        }
    }

    /** What a card's list is asked with: the engine's filter for it, in the type that is on */
    static func spotFilter(_ spot: SearchSpotlight, type: String) -> JSON {
        var fields: JSON = spot.filter.fields
        fields["type"] = type
        return fields
    }

    /** Up to three times while the page isn't done with it; nil when it never answered */
    private func askSpot(_ spot: SearchSpotlight, stremio: Stremio, type: String, generation gen: Int, viewerTag whoTag: String?) async -> [Title]? {
        var best: [Title]?
        for attempt in 0..<3 {
            if attempt > 0 { try? await Task.sleep(for: .seconds(3)) }
            guard isHome(gen, whoTag) else { return nil }
            guard let answer = await asViewer("phone.veraSearchSpotlight", [Self.spotFilter(spot, type: type)], stremio) as? JSON else { continue }
            let got: [Title] = answer.objects("items").map(Title.init)
            if got.count > (best?.count ?? -1) { best = got }
            if !answer.bool("incomplete") { break }
        }
        return best
    }

    /** Home's own Popular rows, which can come in after Search has opened */
    private func popularFromHome(_ stremio: Stremio, type: String, generation gen: Int, viewerTag whoTag: String?) async -> [Title]? {
        for attempt in 0..<10 {
            if attempt > 0 { try? await Task.sleep(for: .seconds(1)) }
            guard isHome(gen, whoTag) else { return nil }
            let home = stremio.homeLane
            let items: [Title] = Self.popularRows(stremio.allRows, type: type).flatMap { $0.items }
            // (as on Home: a kids profile's wait until their ages are known, and Home's rows can be from before the age changed)
            let kids: Bool = stremio.kidsNow || (home.rules?.kidsAge ?? 0) > 0
            let kept: [Title] = HomeTitleFilter.filter(
                items,
                rules: home.rules,
                gone: home.gone,
                allowedIds: home.allowedIds(for: stremio.currentAllowedLimits()),
                adultMarkedIds: home.adultMarkedIds,
                kids: stremio.kidsNow,
                requireAllowed: kids && shared.isHere && !home.allowedFixtureFallback
            )
            if !kept.isEmpty { return kept }
        }
        return nil
    }

    /** Never another row in their place: the card says Popular now */
    static func popularRows(_ rows: [Row], type: String) -> [Row] {
        rows.filter { row in
            let fits: Bool = type == "all" ? (row.type == "movie" || row.type == "series") : row.type == type
            return fits && row.name.localizedCaseInsensitiveContains("popular")
        }
    }

    /** The six genres picked for this viewer. While the page is still working them out it's asked again */
    private func loadGenrePicks(stremio: Stremio?, type: String, generation gen: Int, viewerTag whoTag: String?) async {
        guard let stremio, let whoId = viewerId, !allHomeGenres.isEmpty else { return }
        let kids = isKidsViewer
        let available: [JSON] = allHomeGenres.map { ["id": $0.id, "name": $0.name] }
        for attempt in 0..<8 {
            guard let answer = await asViewer("phone.veraSearchGenres", [available, kids], stremio) as? JSON else { return }
            guard isHome(gen, whoTag) else { return }
            if answer.string("viewer") == whoId {
                let picked: [SearchHomeGenre] = answer.objects("genres").compactMap(SearchHomeGenre.init)
                homeGenres = picked.isEmpty ? SearchMoodCatalog.defaultHomeGenres(from: allHomeGenres, kids: kids) : picked
                firstSeen.keep("chosen", type: type, picked.map(\.fields))
                saveFirstSeen()
                if !answer.bool("loading") { return }
            }
            if attempt < 7 { try? await Task.sleep(for: .seconds(2)) }
            guard isHome(gen, whoTag) else { return }
        }
    }

    /** Loads shared spotlights/brands/moods directly (also used in unit tests without a `Stremio` host) */
    func loadSharedHomeSections(includeMoods: Bool = true) {
        loadHome(stremio: nil, includeMoods: includeMoods)
    }

    func applyMoodsState(_ raw: JSON) async {
        moodsState = SearchMoodStateInfo(raw)
        firstSeen.keep("moodsState", raw)
        await showMoods(raw)
    }

    private func showMoods(_ raw: JSON?) async {
        let whoTag = viewerTag
        if shared.isHere {
            let list: [JSON]? = await sharedList("moods", ["saved": raw])
            guard viewerTag == whoTag else { return }
            if let list {
                moods = list.map(SearchMood.init)
                firstSeen.keep("moods", list)
            }
        }
        saveFirstSeen()
        moodsLoaded = true
    }

    /** The viewer's moods and what is offered with them, as they are now: when the editor opens */
    func refreshMoods(stremio: Stremio) async {
        let whoTag = viewerTag
        guard let raw = await asViewer("phone.veraMoodsState", [], stremio) as? JSON, viewerTag == whoTag else { return }
        await applyMoodsState(raw)
    }

    func rawCustomMood(id: String) -> JSON? {
        moodsState?.rawCustomById[id]
    }

    func pinnedOptions(for id: String) -> (type: String?, sort: String)? {
        moodsState?.pinnedById[id]
    }

    // MARK: - Icon cache (`VeraShared.icon` + `genreIcon`)

    func cachedIcon(name: String, small: Bool) -> SearchIcon? {
        iconCache["\(name):\(small ? "s" : "l")"]
    }

    func genreIconName(for genreName: String) -> String {
        genreIconNames[genreName] ?? Self.fallbackGenreIconName(genreName)
    }

    func ensureIcon(name: String, small: Bool) {
        let key = "\(name):\(small ? "s" : "l")"
        guard iconCache[key] == nil, iconTasks[key] == nil, shared.isHere else { return }
        iconTasks[key] = Task { [weak self] in
            guard let self else { return }
            if let icon = await self.shared.icon(name, small: small) {
                self.iconCache[key] = icon
            }
            self.iconTasks[key] = nil
        }
    }

    private func prefetchIcons() {
        guard shared.isHere else { return }
        for mood in moods {
            ensureIcon(name: mood.icon, small: true)
        }
        for genre in allHomeGenres {
            let name = genre.name
            if genreIconNames[name] == nil {
                Task { [weak self] in
                    guard let self else { return }
                    let iconName = await self.shared.genreIcon(name)
                    let fallback = Self.fallbackGenreIconName(name)
                    let resolved = (iconName == "tvmovie" && fallback != "tvmovie") ? fallback : iconName
                    self.genreIconNames[name] = resolved
                    self.ensureIcon(name: resolved, small: false)
                }
            } else if let iconName = genreIconNames[name] {
                ensureIcon(name: iconName, small: false)
            }
        }
    }

    private static func fallbackGenreIconName(_ genre: String) -> String {
        switch genre.lowercased().trimmingCharacters(in: .whitespacesAndNewlines) {
        case "action", "action & adventure": "action"
        case "adventure": "adventure"
        case "animation": "animation"
        case "comedy": "comedy"
        case "crime", "film-noir": "crime"
        case "documentary", "biography": "documentary"
        case "drama", "soap": "drama"
        case "family", "kids": "family"
        case "fantasy": "fantasy"
        case "history": "history"
        case "horror": "horror"
        case "music", "musical": "music"
        case "mystery": "mystery"
        case "romance": "romance"
        case "science fiction", "sci-fi", "sci-fi & fantasy": "scifi"
        case "thriller": "thriller"
        case "war", "war & politics": "war"
        case "western": "western"
        default: "tvmovie"
        }
    }

    // MARK: - Resolving `Route.mood(id:)` targets (Mood, Spotlight, Brand, Genre)

    struct GridTarget {
        var title: String
        var line: String
        var dot: Color?
        var grid: BrowseGrid
    }

    /** nil while its list isn't in yet */
    func gridTarget(for targetId: String) -> GridTarget? {
        _ = gridsFound
        if let found = listedGrid(targetId) {
            openedGrids[targetId] = found
            return found
        }
        return openedGrids[targetId]
    }

    private func listedGrid(_ targetId: String) -> GridTarget? {
        if targetId.hasPrefix("spot:") {
            let key = String(targetId.dropFirst(5))
            guard let spot = spotlights.first(where: { $0.id == key }) else { return nil }
            return GridTarget(title: spot.name, line: spot.line, dot: spot.tint, grid: spot.grid)
        }
        if targetId.hasPrefix("brand:") {
            let key = String(targetId.dropFirst(6))
            guard let brand = brands.first(where: { $0.id == key }) else { return nil }
            return GridTarget(title: brand.name, line: brand.line, dot: brand.tint, grid: brand.grid)
        }
        if let link = SearchGenreLink(targetId) {
            // (one known by its name only is looked for first: `findGenre`)
            guard let gid = link.id else { return nil }
            let known: SearchHomeGenre? = (allHomeGenres + homeGenres).first { $0.id == gid }
            return genreTarget(id: gid, name: known?.name ?? gid, type: link.type ?? homeType)
        }
        guard let mood = moods.first(where: { $0.id == targetId }) else { return nil }
        return GridTarget(title: mood.name, line: mood.displayLine, dot: mood.tint, grid: mood.grid)
    }

    private func genreTarget(id: String, name: String, type: String) -> GridTarget {
        var grid = BrowseGrid(["type": type])
        grid.genres = [id: 1]
        return GridTarget(title: name, line: "", dot: nil, grid: grid)
    }

    /** A genre typed in Search, by its name: a film genre and the same one for series have ids of their own */
    func findGenre(_ targetId: String, stremio: Stremio) async {
        guard let link = SearchGenreLink(targetId), let name = link.name, let type = link.type else { return }
        let whoTag = viewerTag
        guard let config = await asViewer("phone.veraSearchConfig", [type], stremio) as? JSON, viewerTag == whoTag else { return }
        let genres: [SearchGenreShortcut] = config.objects("genres").compactMap(SearchGenreShortcut.init)
        guard let found = genres.first(where: { $0.name.caseInsensitiveCompare(name) == .orderedSame }) else { return }
        openedGrids[targetId] = genreTarget(id: found.id, name: found.name, type: type)
        gridsFound += 1
    }

    // MARK: - Changes to the viewer's Moods (Favorite, Pin, Create, Edit, Delete + Undo, titles to start from, consent)

    /** A mood's row on Home follows, and with [layout] where it stands (`refreshMoodRows` is lane 1's, Stremio+Home.swift) */
    private func homeRowsChanged(layout: Bool, _ stremio: Stremio) {
        if layout {
            let gen = stremio.veraRefreshGen
            let whoTag = viewerTag
            Task { await stremio.refreshLayout(gen: gen, whoTag: whoTag) }
        }
        Task { await stremio.refreshMoodRows() }
    }

    func toggleFavoriteMood(_ mood: SearchMood, stremio: Stremio) async -> Bool {
        let whoTag = viewerTag
        guard let res = await asViewer("phone.veraMoodFavorite", [mood.id], stremio) as? JSON else { return false }
        guard viewerTag == whoTag, res.bool("ok") else { return false }
        if let state = res.object("state") { await applyMoodsState(state) }
        return true
    }

    func pinMood(_ mood: SearchMood, type: String, sort: String, stremio: Stremio) async -> (ok: Bool, message: String) {
        let whoTag = viewerTag
        let opts: JSON = ["type": type, "sort": sort]
        guard let res = await asViewer("phone.veraMoodPin", [mood.id, opts], stremio) as? JSON else {
            return (false, "Couldn't update Home row")
        }
        guard viewerTag == whoTag else { return (false, "") }
        if let state = res.object("state") { await applyMoodsState(state) }
        if res.bool("ok") {
            homeRowsChanged(layout: true, stremio)
            return (true, res.bool("updated") ? "\(mood.name) Home row updated" : "\(mood.name) added to Home")
        }
        if res.string("reason") == "limit" {
            let most: Int = res.int("max") > 0 ? res.int("max") : SearchMoodCatalog.maxPinnedMoods
            return (false, "You can pin up to \(most) moods on Home")
        }
        return (false, "Couldn't update Home row")
    }

    func unpinMood(_ mood: SearchMood, stremio: Stremio) async -> (ok: Bool, message: String) {
        let whoTag = viewerTag
        guard let res = await asViewer("phone.veraMoodPin", [mood.id], stremio) as? JSON else {
            return (false, "Couldn't update Home row")
        }
        guard viewerTag == whoTag else { return (false, "") }
        if let state = res.object("state") { await applyMoodsState(state) }
        guard res.bool("ok") else { return (false, "Couldn't update Home row") }
        homeRowsChanged(layout: true, stremio)
        return (true, "\(mood.name) removed from Home")
    }

    func deleteMood(_ mood: SearchMood, stremio: Stremio) async -> (ok: Bool, undo: JSON?, viewerTag: String?) {
        let whoTag = viewerTag
        guard let res = await asViewer("phone.veraMoodDelete", [mood.id], stremio) as? JSON else { return (false, nil, whoTag) }
        guard viewerTag == whoTag, res.bool("ok") else { return (false, nil, whoTag) }
        if let state = res.object("state") { await applyMoodsState(state) }
        homeRowsChanged(layout: mood.pinned, stremio)
        return (true, res.object("undo"), whoTag)
    }

    /** [pinned]: it had a row on Home when it was deleted */
    @discardableResult
    func restoreMood(_ undo: JSON, pinned: Bool, expectedViewerTag: String?, stremio: Stremio) async -> Bool {
        guard let whoTag = viewerTag, whoTag == expectedViewerTag else { return false }
        guard let res = await asViewer("phone.veraMoodRestore", [undo], stremio) as? JSON else { return false }
        guard viewerTag == whoTag, res.bool("ok") else { return false }
        if let state = res.object("state") { await applyMoodsState(state) }
        homeRowsChanged(layout: pinned, stremio)
        return true
    }

    func createMood(prompt: String, name: String, type: String, opts: JSON, kids: Bool, stremio: Stremio) async -> (moodId: String?, name: String?, error: String?) {
        let whoTag = viewerTag
        let failed = "Couldn't create mood. Try again."
        guard let res = await asViewer("phone.veraMoodCreate", [prompt, name, type, kids, opts], stremio) as? JSON else {
            return (nil, nil, viewerTag == whoTag ? failed : nil)
        }
        guard viewerTag == whoTag else { return (nil, nil, nil) }
        guard res.bool("ok") else { return (nil, nil, res.text("reason") ?? failed) }
        if let state = res.object("state") { await applyMoodsState(state) }
        let made: JSON? = res.object("mood")
        let shown: String = made?.text("name") ?? (name.isEmpty ? "Mood" : name)
        return (made?.text("id"), shown, nil)
    }

    func updateMood(id: String, patch: JSON, stremio: Stremio) async -> (name: String?, error: String?) {
        let whoTag = viewerTag
        let failed = "Couldn't save mood. Try again."
        guard let res = await asViewer("phone.veraMoodUpdate", [id, patch], stremio) as? JSON else {
            return (nil, viewerTag == whoTag ? failed : nil)
        }
        guard viewerTag == whoTag else { return (nil, nil) }
        if res.bool("ok") {
            if let state = res.object("state") { await applyMoodsState(state) }
            shared.moodsChanged()
            homeRowsChanged(layout: false, stremio)
            return (res.object("mood")?.text("name") ?? "Mood", nil)
        }
        switch res.string("reason") {
        case "conflict": return (nil, "This mood changed on another device — close and reopen to edit.")
        case "restricted": return (nil, "This mood can't be edited on a kids profile.")
        case "not found": return (nil, "This mood was deleted on another device.")
        case "": return (nil, failed)
        default: return (nil, res.string("reason"))
        }
    }

    func searchMoodSeeds(query: String, kids: Bool, stremio: Stremio) async -> [JSON] {
        let whoTag = viewerTag
        guard let res = await asViewer("phone.veraMoodSeeds", [query, kids], stremio) as? JSON else { return [] }
        guard viewerTag == whoTag else { return [] }
        return res.objects("items")
    }

    func setDescriptionSearch(_ on: Bool, stremio: Stremio) async -> String? {
        let whoTag = viewerTag
        let failed = "Couldn't change Search by description. Try again."
        let answer = await asViewer("phone.veraMoodSearchConsent", [on], stremio) as? JSON
        guard viewerTag == whoTag else { return nil }
        guard let answer else { return failed }
        await applyMoodsState(answer)
        shared.moodsChanged()
        return answer.object("descriptionSearch")?.bool("on") == on ? nil : failed
    }

    // MARK: - Network monitor (auto-retry failed search when back online)

    func startMonitoring(stremio: Stremio) {
        retryHost = stremio
        guard pathWatcher == nil else { return }
        pathWatcher = SearchPathWatcher { [weak self] offline in
            Task { @MainActor [weak self] in
                self?.handleConnectivity(offline: offline)
            }
        }
    }

    func handleConnectivity(offline: Bool, stremio: Stremio? = nil) {
        let wasOffline = isOffline
        isOffline = offline
        guard wasOffline && !offline && !activeQuery.isEmpty else { return }
        if found?.state == .failed {
            sawReconnectWhileLoading = false
            retry(stremio: stremio ?? retryHost)
        } else if (sharedPending || found?.state == .loading) && !recovering {
            sawReconnectWhileLoading = true
        }
    }

    // MARK: - Typed search lifecycle

    func clearQuery() {
        searchTask?.cancel()
        pageTask?.cancel()
        closeToTask?.cancel()
        shortcutsTask?.cancel()
        searchGeneration += 1
        pageGeneration += 1
        activeQuery = ""
        lastWords = ""
        found = nil
        page = nil
        fallbackSuggestions = []
        closeTo = []
        people = []
        usingShared = false
        sharedPending = false
        recovering = false
        sawReconnectWhileLoading = false
    }

    func runTypedSearch(_ rawQuery: String, stremio: Stremio?, again: Bool = false) {
        let trimmed = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed.count >= 2 else {
            clearQuery()
            return
        }
        let normalized = trimmed.lowercased()
        let startingFresh = lastWords.count < 2 && normalized.count >= 2
        if startingFresh {
            choices.resetForNewQuery(homeType: homeType)
        }
        lastWords = normalized
        activeQuery = trimmed

        searchTask?.cancel()
        pageTask?.cancel()
        closeToTask?.cancel()
        shortcutsTask?.cancel()
        searchGeneration += 1
        pageGeneration += 1
        let gen = searchGeneration
        let whoTag = viewerTag
        // (as it's set now: every search asks for itself, Try again too)
        let withAi = aiLists.on
        recovering = again
        sawReconnectWhileLoading = false

        if !again {
            closeTo = []
            people = []
            fallbackSuggestions = []
        }

        if let stremio, trimmed.count >= 2 {
            loadShortcuts(trimmed, stremio: stremio, generation: gen, viewerTag: whoTag)
        }

        guard shared.isHere else {
            usingShared = false
            sharedPending = false
            found = nil
            page = nil
            stremio?.search(trimmed)
            return
        }

        sharedPending = true
        if !again {
            found = nil
            page = nil
        }

        searchTask = Task { [weak self] in
            guard let self else { return }
            var receivedAny = false
            for await next in self.shared.search(trimmed, again: again, aiLists: withAi) {
                guard !Task.isCancelled, gen == self.searchGeneration, self.viewerTag == whoTag else { return }
                receivedAny = true
                self.usingShared = true
                self.sharedPending = false
                self.found = next
                switch next.state {
                case .results:
                    self.closeTo = []
                    self.requestPage(for: next, generation: gen, viewerTag: whoTag)
                case .empty:
                    self.page = nil
                    self.fallbackSuggestions = []
                    self.loadCloseTo(trimmed, generation: gen, viewerTag: whoTag)
                case .failed:
                    self.page = nil
                    self.fallbackSuggestions = []
                    self.closeTo = []
                    self.shortcutsTask?.cancel()
                    self.people = []
                    if self.sawReconnectWhileLoading && !self.isOffline && !again {
                        self.sawReconnectWhileLoading = false
                        self.retry(stremio: stremio ?? self.retryHost)
                        return
                    }
                case .loading:
                    self.page = nil
                    self.fallbackSuggestions = []
                }
            }
            guard !Task.isCancelled, gen == self.searchGeneration, self.viewerTag == whoTag else { return }
            self.sharedPending = false
            if !receivedAny {
                self.usingShared = false
                self.found = nil
                self.page = nil
                self.recovering = false
                stremio?.search(trimmed)
            }
        }
    }

    func retry(stremio: Stremio?) {
        guard !activeQuery.isEmpty else { return }
        runTypedSearch(activeQuery, stremio: stremio, again: true)
    }

    func updateChoices(_ next: SearchChoices) {
        choices = next
        if let current = found, current.state == .results {
            requestPage(for: current, generation: searchGeneration, viewerTag: viewerTag)
        }
    }

    /**
     * Re-runs `searchPage` so hidden/watched/kids rules hold on every read: back from a title page, and when a title was
     * marked watched or not (the engine has been told by then, so one that isn't watched any more is back in the list)
     */
    func refreshPageIfNeeded() {
        guard usingShared, let current = found, current.state == .results else { return }
        requestPage(for: current, generation: searchGeneration, viewerTag: viewerTag)
    }

    private func requestPage(for current: SearchFound, generation gen: Int, viewerTag whoTag: String?) {
        pageTask?.cancel()
        pageGeneration += 1
        let pGen = pageGeneration
        let activeChoices = choices
        pageTask = Task { [weak self] in
            guard let self else { return }
            let nextPage = await self.shared.searchPage(current, activeChoices)
            guard !Task.isCancelled, gen == self.searchGeneration, pGen == self.pageGeneration, self.viewerTag == whoTag else { return }

            var relaxedItems: [FoundTitle] = []
            if nextPage.count == 0 && !current.titles.isEmpty && !current.holding {
                let relaxedChoices: SearchChoices? = if activeChoices.count > 0 {
                    activeChoices.withoutFilters
                } else if activeChoices.type != "all" {
                    {
                        var allTypes = activeChoices
                        allTypes.type = "all"
                        return allTypes
                    }()
                } else {
                    nil
                }
                if let relaxedChoices {
                    let relaxedPage = await self.shared.searchPage(current, relaxedChoices)
                    guard !Task.isCancelled, gen == self.searchGeneration, pGen == self.pageGeneration, self.viewerTag == whoTag else { return }
                    let combined = [relaxedPage.top].compactMap { $0 } + relaxedPage.titles
                    let filtered = activeChoices.count == 0 && activeChoices.type != "all"
                        ? combined.filter { ($0.title.type == "movie" ? "movie" : "series") != activeChoices.type }
                        : combined
                    relaxedItems = Array(filtered.prefix(3))
                }
            }

            self.page = nextPage
            self.fallbackSuggestions = relaxedItems
        }
    }

    private func loadCloseTo(_ words: String, generation gen: Int, viewerTag whoTag: String?) {
        closeToTask?.cancel()
        closeToTask = Task { [weak self] in
            guard let self else { return }
            let near = await self.shared.closeTo(words)
            guard !Task.isCancelled, gen == self.searchGeneration, self.viewerTag == whoTag else { return }
            self.closeTo = Array(near.prefix(3))
        }
    }

    private func loadShortcuts(_ words: String, stremio: Stremio, generation gen: Int, viewerTag whoTag: String?) {
        shortcutsTask?.cancel()
        shortcutsTask = Task { [weak self] in
            try? await Task.sleep(for: .milliseconds(220))
            guard let self, !Task.isCancelled, gen == self.searchGeneration, self.viewerTag == whoTag else { return }
            guard let raw = await stremio.dx("phone.veraSearchShortcuts", words) as? JSON else { return }
            guard !Task.isCancelled, gen == self.searchGeneration, self.viewerTag == whoTag, self.found?.state != .failed else { return }
            self.applyShortcuts(raw, for: words)
        }
    }

    func applyShortcuts(_ raw: JSON, for words: String) {
        let tokens = words.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)
        people = raw.objects("people")
            .compactMap(SearchPersonShortcut.init)
            .filter { person in
                guard !tokens.isEmpty else { return false }
                let nameWords = person.name.lowercased().split { !$0.isLetter && !$0.isNumber }.map(String.init)
                return tokens.allSatisfy { token in nameWords.contains { $0.hasPrefix(token) } }
            }
    }

    // MARK: - Derived UI helpers (no second ranking or filtering)

    /** Still shown after what was hidden or marked watched a moment ago: the list's own answer is from before that */
    static func stays(_ title: Title, in home: HomeLane, hideWatched: Bool = false) -> Bool {
        !home.gone.contains(HomeTitleFilter.key(title)) && !(hideWatched && home.effectiveTitle(title).watched)
    }

    /** How many watched titles are hidden right now: always 0 when "Hide what I've watched" is off */
    var shownHiddenWatched: Int {
        choices.hideWatched ? (page?.hiddenWatched ?? 0) : 0
    }

    /** Whether the count line should still say "Searching…" (never true once `found.state == .empty`) */
    var isSearchingTitles: Bool {
        let count = page?.count ?? 0
        guard count == 0 else { return false }
        if sharedPending { return true }
        guard let found else { return true }
        return found.state == .loading || found.holding || (found.state == .results && page == nil)
    }

    /** Whether `discoverStart()` may load the default catalog without overwriting an explicit Discover request */
    func shouldAutoStartDiscover(hasRequest: Bool) -> Bool {
        !hasRequest && !discoverRequested
    }

    /** Builds a Discover genre link from a matching-type catalog row (never falls back to another type) */
    static func genreDiscoverLink(from rows: [Row], type: String, genre: String) -> String? {
        guard let link = rows.first(where: { $0.type == type && $0.discover != nil })?.discover else { return nil }
        let clean = link.split(separator: "?", maxSplits: 1).first.map(String.init) ?? link
        let encoded = genre.addingPercentEncoding(withAllowedCharacters: .urlQueryAllowed) ?? genre
        return "\(clean)?genre=\(encoded)"
    }

    var visibleTypes: [(id: String, label: String)] {
        let movies = found?.titles.filter { $0.title.type == "movie" }.count ?? 0
        let series = found?.titles.filter { $0.title.type != "movie" }.count ?? 0
        var tabs: [(String, String)] = [("all", "All")]
        if movies > 0 || choices.type == "movie" { tabs.append(("movie", "Films")) }
        if series > 0 || choices.type == "series" { tabs.append(("series", "Series")) }
        return tabs
    }

    var matchingGenres: [SearchGenreShortcut] {
        let q = activeQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2 else { return [] }
        return configGenres.filter { $0.name.localizedCaseInsensitiveContains(q) }
    }

    /** People shortcuts above typed results (tapping opens `Route.person`, so an exact-name query still shows them) */
    var visiblePeople: [SearchPersonShortcut] { people }

    struct ActiveChip: Identifiable {
        var id: String
        var label: String
        var without: SearchChoices
    }

    var activeChips: [ActiveChip] {
        var list: [ActiveChip] = []
        if let decadeLabel = SearchDecades.chipLabel(for: choices.decades) {
            var without = choices
            without.decades = []
            list.append(ActiveChip(id: "decades", label: decadeLabel, without: without))
        }
        for name in choices.genres.keys.sorted() {
            guard let pick = choices.genres[name] else { continue }
            var without = choices
            without.genres[name] = nil
            let label = pick == .hidden ? "Not \(name)" : name
            list.append(ActiveChip(id: "genre:\(name)", label: label, without: without))
        }
        if choices.rating > 0 {
            var without = choices
            without.rating = 0
            list.append(ActiveChip(id: "rating", label: "\(choices.rating)+", without: without))
        }
        if choices.hideWatched {
            var without = choices
            without.hideWatched = false
            list.append(ActiveChip(id: "watched", label: "Hiding watched", without: without))
        }
        return list
    }

    /** Genres shown inside the Filter sheet's Genres sub-page: engine's genres plus any already chosen */
    var filterGenres: [(name: String, count: Int)] {
        let fromPage = page?.genres ?? []
        var counts: [String: Int] = [:]
        var order: [String] = []
        for item in fromPage {
            if counts[item.name] == nil { order.append(item.name) }
            counts[item.name] = item.count
        }
        for name in choices.genres.keys.sorted() where counts[name] == nil {
            order.append(name)
            counts[name] = 0
        }
        return order.map { ($0, counts[$0] ?? 0) }
    }

    /** Summary text on the Filter sheet's Genres row */
    var genresSummary: String {
        guard !choices.genres.isEmpty else { return "Any" }
        let parts = choices.genres.keys.sorted().compactMap { name -> String? in
            guard let pick = choices.genres[name] else { return nil }
            return pick == .hidden ? "not \(name)" : name
        }
        guard let first = parts.first else { return "Any" }
        let joined = ([first.prefix(1).uppercased() + first.dropFirst()] + parts.dropFirst()).joined(separator: ", ")
        return joined
    }

    // MARK: - Per-viewer Recents (keyed by viewer id; never shared across viewers)

    private static func recentKey(for viewerId: String?) -> String? {
        guard let id = viewerId, !id.isEmpty else { return nil }
        return "recentSearches.\(id)"
    }

    private static func loadRecents(for viewerId: String?, from defaults: UserDefaults) -> [SearchRecent] {
        guard let key = recentKey(for: viewerId), let raw = defaults.string(forKey: key), !raw.isEmpty else { return [] }
        if raw.hasPrefix("["), let array = Json.decode(raw) as? [Any] {
            return array.compactMap { entry -> SearchRecent? in
                guard let o = entry as? JSON else { return nil }
                let q = o.string("q").trimmingCharacters(in: .whitespacesAndNewlines)
                guard q.count >= 2 else { return nil }
                return SearchRecent(query: q, poster: o.text("poster"))
            }.prefix(maxRecents).map { $0 }
        }
        // Backwards compatibility with earlier newline-delimited recents
        return raw.split(separator: "\n")
            .map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { $0.count >= 2 }
            .prefix(maxRecents)
            .map { SearchRecent(query: $0, poster: nil) }
    }

    private func saveRecents(_ list: [SearchRecent], for viewerId: String?) {
        guard let key = Self.recentKey(for: viewerId) else { return }
        if list.isEmpty {
            defaults.removeObject(forKey: key)
            return
        }
        let encoded = list.map { entry -> JSON in
            ["q": entry.query, "poster": entry.poster ?? NSNull()]
        }
        defaults.set(Json.encode(encoded), forKey: key)
    }

    func recordRecent(_ rawQuery: String, opened: Title? = nil) {
        let q = rawQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        guard q.count >= 2, let id = viewerId, !id.isEmpty else { return }
        let shown = (opened != nil && opened!.name.caseInsensitiveCompare(q) == .orderedSame) ? opened!.name : q
        let next = ([SearchRecent(query: shown, poster: opened?.poster)] + recents.filter { $0.query.caseInsensitiveCompare(q) != .orderedSame })
            .prefix(Self.maxRecents)
        recents = Array(next)
        saveRecents(recents, for: id)
    }

    @discardableResult
    func clearRecents() -> (viewerId: String?, previous: [SearchRecent]) {
        let before = recents
        let id = viewerId
        recents = []
        saveRecents([], for: id)
        return (id, before)
    }

    func restoreRecents(_ previous: [SearchRecent], for expectedViewerId: String?) {
        guard let id = viewerId, id == expectedViewerId else { return }
        recents = Array(previous.prefix(Self.maxRecents))
        saveRecents(recents, for: id)
    }
}

/** Search, and browsing the addons' catalogs (lane 3) */
extension Stremio {
    func search(_ query: String) {
        searchRequestId += 1
        search = []
        searchLoading = true
        let reqId = searchRequestId
        let reqViewer = veraTag(viewer) ?? ""
        Task {
            await ask("load", ["field": "search", "model": "CatalogsWithExtra", "args": ["extra": [["search", query]]], "veraSearchRequest": reqId, "veraSearchViewer": reqViewer])
            guard reqId == searchRequestId, (veraTag(viewer) ?? "") == reqViewer else { return }
            await ask("loadRange", ["field": "search", "start": 0, "end": 20])
        }
    }

    /** A Discover link (a row's See All: #/discover/<addon>/<type>/<catalog>?genre=…) */
    func discover(link: String) {
        guard let m = link.wholeMatch(of: /#\/discover\/([^\/]+)\/([^\/]+)\/([^\/?]+)(?:\?(.*))?/) else { return }
        let decode = { (s: Substring) in String(s).removingPercentEncoding ?? String(s) }
        var extra: [[String]] = []
        for pair in (m.output.4 ?? "").split(separator: "&") where pair.contains("=") {
            let kv = pair.split(separator: "=", maxSplits: 1)
            extra.append([decode(kv[0]), decode(kv[1])])
        }
        discover(base: decode(m.output.1), type: decode(m.output.2), catalog: decode(m.output.3), extra: extra)
    }

    func discover(base: String, type: String, catalog: String, extra: [[String]] = []) {
        searchLane.discoverRequested = true
        let request: JSON = ["base": base, "path": ["resource": "catalog", "type": type, "id": catalog, "extra": extra] as JSON]
        Task { await ask("load", ["field": "discover", "model": "CatalogWithFilters", "args": ["request": request]]) }
    }

    /** The same catalog with another genre (nil: all) */
    func discoverGenre(_ genre: String?) {
        guard let request = discover?.request, let path = request.object("path") else { return }
        var extra = ((path["extra"] as? [Any]) ?? []).compactMap { $0 as? [String] }.filter { $0.first != "genre" }
        if let genre { extra.append(["genre", genre]) }
        discover(base: request.string("base"), type: path.string("type"), catalog: path.string("id"), extra: extra)
    }

    func discoverMore() {
        Task { await ask("dispatch", ["field": "discover", "action": ["action": "CatalogWithFilters", "args": ["action": "LoadNextPage"]] as JSON]) }
    }

    /** Discover opened for the first time: Stremio's first catalog (Popular movies) */
    func discoverStart() {
        guard searchLane.shouldAutoStartDiscover(hasRequest: discover?.request != nil) else { return }
        if let link = allRows.first(where: { $0.type == "movie" })?.discover ?? allRows.first?.discover { discover(link: link) }
    }

    func hasDiscoverCatalog(for type: String) -> Bool {
        allRows.contains { $0.type == type && $0.discover != nil }
    }

    /** Opens a genre in Discover (from a typed search genre shortcut); returns false if no matching-type catalog exists */
    @discardableResult
    func discoverForGenre(type: String, genre: String) -> Bool {
        guard let link = SearchLane.genreDiscoverLink(from: allRows, type: type, genre: genre) else { return false }
        discover(link: link)
        return true
    }

    func searchFor(_ text: String) {
        pendingSearch = text
        searchLane.asked += 1
    }

    /** A title opened from a search counts for For You (never on a kids profile) */
    func noteSearchOpen(_ title: Title) {
        guard !kidsNow else { return }
        veraNoteSignal(kind: "searchOpen", type: title.type, id: title.id, name: title.name)
    }
}
