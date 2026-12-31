import Foundation

/**
 * Subtitles that sync themselves, for one video: Android's own listener and rules (`tv/engine-ios`, `front/Sync.kt`). It's told
 * which file shows and given the sound, and says how the file should show. One thread at a time, and never the main one: a look
 * at the timing takes a while.
 */
protocol SharedSync: AnyObject {
    /** A file shows, by the viewer's pick or by itself: a [SyncShow] as JSON text */
    func show(_ args: String)
    /** Auto-sync is off */
    func off()
    /** − or + */
    func press()
    /** Reset */
    func again()
    /** The files to read now, each once */
    func wanted() -> [String]
    /** nil: it can't be had */
    func fetched(_ file: String, _ text: Data?)
    /** The pieces of sound to get next, of [pieceSeconds] each: [most] at the most, with the video at [now] seconds. nil: none for the moment */
    func next(now: Double, pieces: Int, most: Int) -> Range<Int>?
    /** The sound of these [pieces]: one channel of 16 bits a sample, from [from] seconds. None: there's nothing to hear there */
    func hear(_ pieces: Range<Int>, from: Double, rate: Int, samples: Data)
    /** Another sound plays from here on */
    func afresh()
    /** What should show: a [SyncStep] as JSON text, nil while it's off. [deaf]: its sound can't be had. [why]: see [SyncStep.says] */
    func step(now: Double, deaf: Bool, why: String?) -> String?
}

extension SharedSync {
    static var pieceSeconds: Double { 5 }
}

struct SyncShow: Encodable, Equatable {
    struct Other: Encodable, Equatable {
        var file: String
        var lang: String
        /** The language itself behind the tag, "" for a tag that names none */
        var spoken: String
    }

    var file: String
    var picked: Bool
    var lang: String
    var spoken: String
    /** The others, of any language: the engine takes those in the same one */
    var others: [Other]
}

struct SyncStep: Decodable, Equatable {
    /** The file to show: another one than the one it was told of when that fits better */
    var file: String
    var speed: Double
    var shift: Double
    /** The timing is the viewer's, until Reset */
    var held: Bool
    /** It doesn't match this video, it seems */
    var told: Bool
    /** Android's `SyncSays`, by name: "OFF", "LISTENING", "FITS", "SWITCHED", "HELD", "WRONG", "FEW", "SILENT", "COUNTED", "BUSY" */
    var says: String
    /** The same, for the viewer */
    var words: String
}

extension VeraShared {
    /**
     * A listener for the video that starts. nil when the app can't: no shared engine, or a made-up account (its player shows
     * what its file says). Slow, so not on the main thread.
     */
    func subtitleSync() -> (any SharedSync)? {
        guard let file = Bundle.main.url(forResource: "speech", withExtension: "bin"), let weights = try? Data(contentsOf: file) else {
            print("[shared] subtitles can't sync themselves: speech.bin isn't in the app")
            return nil
        }
        return engine.subtitleSync(weights)
    }
}
