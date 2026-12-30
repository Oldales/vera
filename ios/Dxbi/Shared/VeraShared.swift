import Foundation

/**
 * The shared engine's front door: the Android app's own rules and lookups (Kotlin, `tv/`), for the iPhone's screens.
 *
 * What it can do is listed by part of the app: `SharedTitle.swift` (title page), `SharedSearch.swift` (Search and Browse) and
 * `SharedMore.swift` (the rest). A player's listener is an object of its own: `SharedSync.swift`. **The list is frozen:** a function here keeps its name, what it takes and what it gives
 * (`SharedTests` stops compiling otherwise), and new ones are only added. No screen sees anything of Kotlin.
 *
 * - Everything here waits (`await`) and does its work off the main thread.
 * - `nil` means it couldn't be found out: no answer, or another viewer by now. An empty list means it was, and there is nothing.
 * - A stream's every answer replaces the one before, and it ends by itself. Leave the loop, or cancel its task, to stop the work.
 * - A Kids profile's ages and hidden titles are already applied to every title it gives, saved ones too. With 18+ off, what
 *   TMDB and the catalog mark as adult isn't there either; an addon's own titles have no such mark, as on Android, so the
 *   page's check before playing is still the one that counts.
 *
 * Behind it is `KotlinEngine` (SharedEngine.swift), started by the first thing asked of it or told to it (SharedPage.swift). A
 * made-up account (Fixture.swift) has its answers in its file, under `shared`: by a function's name here, then the title's
 * id or the words asked for.
 */
final class VeraShared: Sendable {
    static let shared = VeraShared(built)

    let engine: any SharedEngine

    init(_ engine: any SharedEngine) { self.engine = engine }

    private static var built: any SharedEngine {
        #if DEBUG && targetEnvironment(simulator)
        if UserDefaults.standard.string(forKey: "VeraFixture") != nil { return FixtureEngine() }
        #endif
        return KotlinEngine()
    }

    /** Whether the shared engine is in this app. False: use what the page can do instead */
    var isHere: Bool { engine.isHere }

    // MARK: - What the list is made with

    /** One answer; nil when there is none */
    func ask(_ name: String, _ args: [String: Any?] = [:]) async -> Any? {
        guard let text = await engine.ask(name, Self.text(args)), !Task.isCancelled else { return nil }
        let answer = Json.decode(text)
        return answer is NSNull ? nil : answer
    }

    /** Answers as they get better. Only the newest is kept for a reader that's behind */
    func listen<T>(_ name: String, _ args: [String: Any?], _ read: @escaping (Any) -> T?) -> AsyncStream<T> {
        let texts = engine.listen(name, Self.text(args))
        return AsyncStream(bufferingPolicy: .bufferingNewest(1)) { answers in
            let reading = Task.detached {
                for await text in texts {
                    if let answer = Json.decode(text).flatMap(read) { answers.yield(answer) }
                }
                answers.finish()
            }
            answers.onTermination = { _ in reading.cancel() }
        }
    }

    /** Says something nobody waits for */
    func tell(_ name: String, _ args: [String: Any?] = [:]) { engine.tell(name, Self.text(args)) }

    private static func text(_ args: [String: Any?]) -> String { Json.encode(args.compactMapValues { $0 }) }
}

/**
 * What stands behind the list. Both ways it's JSON text, with the same fields the Android app gives its own screens, so
 * nothing else has to be agreed on. `args` is always an object.
 */
protocol SharedEngine: Sendable {
    var isHere: Bool { get }
    func ask(_ name: String, _ args: String) async -> String?
    /** Ending the stream stops the work */
    func listen(_ name: String, _ args: String) -> AsyncStream<String>
    func tell(_ name: String, _ args: String)
    /** The page to ask, and how wide a grid's poster is in the screen's own dots */
    @MainActor func join(_ page: any EnginePage, posterPx: Float)
    /** A listener for one video's subtitles (SharedSync.swift). [weights]: the speech detector's numbers, speech.bin */
    func subtitleSync(_ weights: Data) -> (any SharedSync)?
}

extension SharedEngine {
    /** (only the real one listens: never a made-up account's) */
    func subtitleSync(_ weights: Data) -> (any SharedSync)? { nil }
    @MainActor func join(_ page: any EnginePage, posterPx: Float) {}
}

/** No answers, and the log says what was asked for */
struct NoEngine: SharedEngine {
    let isHere = false

    func ask(_ name: String, _ args: String) async -> String? {
        print("[shared] \(name): there's no shared engine")
        return nil
    }

    func listen(_ name: String, _ args: String) -> AsyncStream<String> {
        print("[shared] \(name): there's no shared engine")
        return AsyncStream { $0.finish() }
    }

    func tell(_ name: String, _ args: String) {}
}

#if DEBUG && targetEnvironment(simulator)
/** A made-up account's answers. Nothing is asked of the web */
struct FixtureEngine: SharedEngine {
    let isHere = true

    func ask(_ name: String, _ args: String) async -> String? {
        await MainActor.run { VeraFixture.current?.shared(name, args, steps: false).first }
    }

    func listen(_ name: String, _ args: String) -> AsyncStream<String> {
        AsyncStream { answers in
            Task { @MainActor in
                VeraFixture.current?.shared(name, args, steps: true).forEach { answers.yield($0) }
                answers.finish()
            }
        }
    }

    func tell(_ name: String, _ args: String) {}
}
#endif
