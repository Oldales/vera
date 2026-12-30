import Foundation
import VeraEngine

/** The Android and iOS players check the same path words. Never give the matcher a host or query. */
struct MediaDestination: Sendable {
    private let title: String
    private let adultAllowed: Bool

    init(_ payload: JSON) {
        title = payload.string("veraAdultTitle")
        adultAllowed = payload["veraAdultAllowed"] as? Bool == true
    }

    func permits(_ url: URL) -> Bool {
        permitsName(url.path(percentEncoded: true))
    }

    func permitsName(_ name: String) -> Bool {
        EngineFront.companion.permitsMedia(path: name, title: title, adultAllowed: adultAllowed)
    }
}

/**
 * The shared engine itself: Android's Kotlin (`tv/engine-ios`), built into the app as VeraEngine.framework by ios/engine.sh.
 * Only this file knows that. It starts at the first thing asked or told, off the main thread like everything in it.
 */
final class KotlinEngine: SharedEngine, @unchecked Sendable {
    let isHere = true

    /** What's told and asked, in that order */
    private let line = DispatchQueue(label: "vera.engine", qos: .userInitiated)
    private let folder: URL
    private let settings: @Sendable () -> String?
    private let app = AppSide()
    /** (on `line` only) */
    private var front: EngineFront?
    private var posterPx: Float = 360

    /** [settings]: dx.bi's own, as JSON text. [folder]: what may be thrown away; the engine keeps its answers there */
    init(folder: URL = URL.cachesDirectory.appending(path: "vera-engine"), settings: @escaping @Sendable () -> String? = { SavedSettings.forEngine() }) {
        self.folder = folder
        self.settings = settings
    }

    @MainActor
    func join(_ page: any EnginePage, posterPx: Float) {
        app.page = page
        line.async { self.posterPx = posterPx }
    }

    private func started() -> EngineFront {
        if let front { return front }
        let info = Bundle.main.infoDictionary
        let new = EngineFront.companion.start(
            version: info?["CFBundleShortVersionString"] as? String ?? "0",
            beta: Bundle.main.bundleIdentifier?.hasSuffix(".beta") == true,
            folder: folder.path(percentEncoded: false),
            posterPx: posterPx,
            settings: settings(),
            app: app
        )
        front = new
        return new
    }

    func ask(_ name: String, _ args: String) async -> String? {
        let asked = Asked()
        return await withTaskCancellationHandler {
            await withCheckedContinuation { answer in
                line.async {
                    asked.began(self.started().ask(name: name, args: args) { answer.resume(returning: $0) })
                }
            }
        } onCancel: { asked.cancel() }
    }

    func listen(_ name: String, _ args: String) -> AsyncStream<String> {
        AsyncStream(bufferingPolicy: .bufferingNewest(1)) { answers in
            let asked = Asked()
            answers.onTermination = { _ in asked.cancel() }
            line.async {
                asked.began(self.started().listen(name: name, args: args, each: { answers.yield($0) }, done: { answers.finish() }))
            }
        }
    }

    func tell(_ name: String, _ args: String) { line.async { self.started().tell(name: name, args: args) } }

    func subtitleSync(_ weights: Data) -> (any SharedSync)? { EngineSync.companion.start(weights: weights).map(KotlinSync.init) }

    /** Something asked for. It can be called off before the engine has heard of it */
    private final class Asked: @unchecked Sendable {
        private let lock = NSLock()
        private var over = false
        private var job: EngineJob?

        func began(_ job: EngineJob) {
            let late = lock.withLock {
                self.job = job
                return over
            }
            if late { job.cancel() }
        }

        func cancel() {
            let job = lock.withLock {
                over = true
                return self.job
            }
            job?.cancel()
        }
    }
}

/** One video's listener. Nothing of the engine's own is in it: that needn't have started */
private final class KotlinSync: SharedSync {
    private let sync: EngineSync
    init(_ sync: EngineSync) { self.sync = sync }

    func show(_ args: String) { sync.show(args: args) }
    func off() { sync.off() }
    func press() { sync.press() }
    func again() { sync.again() }
    func wanted() -> [String] { sync.wanted() }
    func fetched(_ file: String, _ text: Data?) { sync.fetched(file: file, text: text) }
    func next(now: Double, pieces: Int, most: Int) -> Range<Int>? {
        sync.next(now: now, pieces: Int32(pieces), most: Int32(most)).map { Int($0.first)..<Int($0.first + $0.count) }
    }
    func hear(_ pieces: Range<Int>, from: Double, rate: Int, samples: Data) {
        sync.hear(first: Int32(pieces.lowerBound), count: Int32(pieces.count), timeUs: Int64(from * 1_000_000), rate: Int32(rate), sound: samples)
    }
    func afresh() { sync.afresh() }
    func step(now: Double, deaf: Bool, why: String?) -> String? { sync.step(now: now, deaf: deaf, why: why) }
}

/** Stremio's page, as the engine asks it things */
@MainActor
protocol EnginePage: AnyObject {
    /** What dx.bi's `method` gives as `viewer`. Throws when it can't say, or when that isn't who's watching */
    func answer(_ method: String, _ args: Any, viewer: String) async throws -> Any?
    /** Send the viewer's addons and rules again */
    func resend()
}

/** What the app does for the engine */
private final class AppSide: NSObject, EngineApp, @unchecked Sendable {
    private let wire = SharedWire()
    @MainActor weak var page: (any EnginePage)?

    func send(ask: EngineAsk, answer: EngineAnswer) -> any EngineStop {
        let request = SharedWire.Ask(
            url: ask.url, headers: ask.headers, post: ask.post,
            seconds: Double(ask.timeoutMs) / 1000, limit: Int(ask.maxBytes), statusOnly: ask.statusOnly
        )
        return Stop(wire.send(request) { got in
            switch got {
            case .success(let a): answer.got(code: Int32(a.status), body: a.body, location: a.location, cacheControl: a.cacheControl)
            case .failure(let why): answer.failed(why: why.rawValue)
            }
        })
    }

    func page(method: String, args: String, viewer: String, done: @escaping (String?) -> Void) {
        let list = Json.decode(args) ?? [Any]()
        Task { @MainActor in
            guard let page = self.page else { return done(nil) }
            do {
                let got = try await page.answer(method, list, viewer: viewer)
                // (text again, off the main thread)
                Task.detached { done(got.map { Json.encode($0) }) }
            } catch {
                print("[shared] \(method): the page had no answer")
                done(nil)
            }
        }
    }

    func resend() { Task { @MainActor in self.page?.resend() } }
    func log(text: String) { print("[shared] \(text)") }

    private final class Stop: NSObject, EngineStop {
        private let what: @Sendable () -> Void
        init(_ what: @escaping @Sendable () -> Void) { self.what = what }
        func stop() { what() }
    }
}
