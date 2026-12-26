#if DEBUG && targetEnvironment(simulator)
import UIKit

/**
 * A made-up account in place of Stremio's page, for tests and screenshots (ios/Tests): the screens are the real ones, but
 * what [Page] would answer comes from a JSON file. No account, no addons and no web address is used.
 *
 * Only in a debug build for the simulator, never on an iPhone: starting with one wipes the app's saved settings.
 *
 *     -VeraFixture <path to a JSON file>   (or `none`: the page answers, with nothing)
 *     -VeraFixtureTitle series/tt99999911   (opens that title's page)
 *
 * The file (ios/Tests/Fixtures): `from` (a file next to it that this one changes), `states` (what the page sends for each
 * watched field, as dxbi-engine.js does), `titles` (meta_details by title id), `dx` (answers by method), `settings`, and `shared`:
 * what the shared engine answers (ios/Dxbi/Shared), by function, then by the title's id or the words asked for, "" for any
 * other. A function that answers as it goes has a list of its answers.
 * A picture is `drawn:poster:Name`, `drawn:wide:Name` or `drawn:logo:Name`: a plain coloured card,
 * with the name on it except for a wide one (the app writes over those).
 */
@MainActor
final class VeraFixture {
    static let current: VeraFixture? = {
        guard let path = UserDefaults.standard.string(forKey: "VeraFixture") else { return nil }
        return VeraFixture(path == "none" ? [:] : read(path))
    }()

    /** Before anything reads the app's settings: nothing of the start before is left */
    static func prepare() {
        guard current != nil, let app = Bundle.main.bundleIdentifier else { return }
        UserDefaults.standard.removePersistentDomain(forName: app)
        URLCache.shared.removeAllCachedResponses()
    }

    /** The title to open at the start */
    static var title: TitleRef? {
        guard current != nil, let parts = UserDefaults.standard.string(forKey: "VeraFixtureTitle")?.split(separator: "/"), parts.count == 2 else { return nil }
        return TitleRef(type: String(parts[0]), id: String(parts[1]))
    }

    private let states: JSON
    private let titles: JSON
    private let dx: JSON
    private let settings: Any?
    private let engineAnswers: JSON
    private weak var page: Page?
    /** Who was chosen on Who's Watching since the start */
    private var chosen: String?

    private init(_ file: JSON) {
        let drawn = Self.draw(file) as? JSON ?? [:]
        states = drawn.object("states") ?? [:]
        titles = drawn.object("titles") ?? [:]
        dx = drawn.object("dx") ?? [:]
        settings = drawn["settings"]
        engineAnswers = drawn.object("shared") ?? [:]
    }

    /** For a test: only what the shared engine answers */
    convenience init(answers: JSON) { self.init(["shared": answers]) }

    // MARK: - In place of the page

    func start(_ page: Page) {
        self.page = page
        // (Stremio.swift listens once it has made the page: not before this turn is over)
        Task { @MainActor in
            send("ctx")
            page.onReady?()
        }
    }

    func answer(_ op: String, _ args: JSON) -> Any? {
        switch op {
        case "load":
            load(args.string("field"), args.object("args") ?? [:], args)
            return nil
        case "get": return states[args.string("field")]
        case "settings": return settings
        case "dx":
            let method = args.string("method")
            guard let answer = dx[method] else {
                print("[fixture] no answer for \(method)")
                return nil
            }
            if method == "phone.veraChooseViewer" { chosen = (args["args"] as? [Any])?.first as? String }
            if method == "phone.viewers", let chosen, var viewers = answer as? JSON {
                viewers["current"] = chosen
                return viewers
            }
            return answer is NSNull ? nil : answer
        default: return nil
        }
    }

    /** What `VeraShared` gets for [name]: nothing, its answer, or with [steps] its answers in order */
    func shared(_ name: String, _ args: String, steps: Bool) -> [String] {
        let args = Json.decode(args) as? JSON ?? [:]
        let keys = ["id", "words", "name", "key", "type"].compactMap { args.text($0) } + [""]
        let answers = engineAnswers.object(name) ?? [:]
        guard let answer = keys.lazy.compactMap({ answers[$0] }).first else {
            print("[fixture] no shared answer for \(name) \(keys[0])")
            return []
        }
        return (steps ? answer as? [Any] ?? [answer] : [answer]).map(Json.encode)
    }

    private func send(_ field: String) {
        if let state = states.object(field) { page?.onState?(field, state) }
    }

    private func load(_ field: String, _ args: JSON, _ request: JSON) {
        switch field {
        case "meta_details":
            let id = args.object("metaPath")?.string("id") ?? ""
            var details = titles.object(id) ?? ["state": "Err"]
            var selected: JSON = ["metaPath": args["metaPath"] ?? NSNull()]
            // (as the page does for a film: its streams are its own)
            selected["streamPath"] = args.object("streamPath") ?? details.object("selected")?["streamPath"] ?? NSNull()
            details["selected"] = selected
            page?.onState?(field, details)
        case "search":
            guard var found = states.object(field) else { return }
            found["request"] = request["veraSearchRequest"]
            found["viewer"] = request["veraSearchViewer"]
            page?.onState?(field, found)
        case "library":
            guard var library = states.object(field) else { return }
            if let type = args.object("request")?.text("type") {
                library["items"] = library.objects("items").filter { $0.string("type") == type }
            }
            page?.onState?(field, library)
        default: send(field)
        }
    }

    // MARK: - The file

    private static func read(_ path: String) -> JSON {
        let url = URL(fileURLWithPath: path)
        guard let text = try? String(contentsOf: url, encoding: .utf8), let file = Json.decode(text) as? JSON else {
            fatalError("[fixture] can't read \(path)")
        }
        guard let base = file.text("from") else { return file }
        return merge(read(url.deletingLastPathComponent().appending(path: base).path), file)
    }

    /** [over] wins; objects are joined key by key, everything else is replaced */
    private static func merge(_ under: JSON, _ over: JSON) -> JSON {
        under.merging(over) { old, new in
            guard let old = old as? JSON, let new = new as? JSON else { return new }
            return merge(old, new)
        }
    }

    // MARK: - Drawn pictures

    private static func draw(_ value: Any) -> Any {
        if let object = value as? JSON { return object.mapValues { draw($0) } }
        if let list = value as? [Any] { return list.map { draw($0) } }
        if let text = value as? String, text.hasPrefix("drawn:") { return picture(text) }
        return value
    }

    /** The picture [spec] names, as a file's address. The same name has the same colour every time */
    private static func picture(_ spec: String) -> String {
        let parts = spec.split(separator: ":", maxSplits: 2).map(String.init)
        guard parts.count == 3 else { return "" }
        let seed = spec.utf8.reduce(UInt64(14_695_981_039_346_656_037)) { ($0 ^ UInt64($1)) &* 1_099_511_628_211 }
        let file = FileManager.default.temporaryDirectory.appending(path: "fixture-\(seed).png")
        if FileManager.default.fileExists(atPath: file.path) { return file.absoluteString }

        let logo = parts[1] == "logo"
        let size = logo ? CGSize(width: 640, height: 200) : parts[1] == "wide" ? CGSize(width: 1280, height: 720) : CGSize(width: 400, height: 600)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        format.opaque = !logo
        let hue = CGFloat(parts[2].utf8.reduce(0) { ($0 * 31 + Int($1)) % 360 }) / 360
        let image = UIGraphicsImageRenderer(size: size, format: format).image { context in
            if !logo {
                UIColor(hue: hue, saturation: 0.45, brightness: 0.45, alpha: 1).setFill()
                context.fill(CGRect(origin: .zero, size: size))
                UIColor(hue: hue, saturation: 0.5, brightness: 0.62, alpha: 1).setFill()
                context.cgContext.fillEllipse(in: CGRect(x: size.width * 0.45, y: size.height * 0.08, width: size.width * 0.7, height: size.width * 0.7))
            }
            if parts[1] == "wide" { return }
            let centred = NSMutableParagraphStyle()
            centred.alignment = .center
            let text = NSAttributedString(string: parts[2], attributes: [
                .font: UIFont.systemFont(ofSize: logo ? 76 : size.width / 9, weight: .heavy), .foregroundColor: UIColor.white, .paragraphStyle: centred,
            ])
            let box = text.boundingRect(with: CGSize(width: size.width * 0.86, height: size.height), options: [.usesLineFragmentOrigin], context: nil)
            text.draw(with: CGRect(x: size.width * 0.07, y: (size.height - box.height) / 2, width: size.width * 0.86, height: box.height), options: [.usesLineFragmentOrigin], context: nil)
        }
        guard let png = image.pngData(), (try? png.write(to: file)) != nil else { return "" }
        return file.absoluteString
    }
}
#endif
