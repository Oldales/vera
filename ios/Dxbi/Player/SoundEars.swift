import Foundation
import MPVKit

/**
 * Hears a part of a video's sound, far faster than it plays: an mpv of its own, without a picture, that writes what it decodes to
 * a file (`ao=pcm`). So whatever the player can play it can hear, Dolby and DTS too, and the player itself isn't touched.
 * The bytes come from [SoundBytes], never from an address: mpv sees nothing of the network here.
 *
 * One part at a time, on a thread that may wait. [close] can come from any.
 */
final class SoundEars: @unchecked Sendable {
    static let rate = 16_000

    /** One channel, 16 bits a sample, [rate] a second. [from]: the video's time where it starts */
    struct Heard {
        var from: Double
        var samples: Data
        var seconds: Double { Double(samples.count / 2) / Double(SoundEars.rate) }
    }

    /** What mpv's own threads read through: it outlives each mpv, never the ears */
    private final class Source: @unchecked Sendable {
        let bytes: any SoundBytes
        private let lock = NSLock()
        private var why: SoundTrouble?
        private var left: Int64 = 0
        /** How much this part may read of a file that is so big */
        var budget: (Int64) -> Int64 = { $0 }
        init(_ bytes: any SoundBytes) { self.bytes = bytes }
        var trouble: SoundTrouble? {
            get { lock.withLock { why } }
            set { lock.withLock { why = newValue } }
        }
        /** Asked for as mpv opens it: that can be the first thing that waits for the network */
        func size() throws -> Int64 {
            let size = try bytes.size()
            lock.withLock { left = budget(size) }
            return size
        }
        func took(_ bytes: Int) throws {
            let over = lock.withLock {
                left -= Int64(bytes)
                return left < 0
            }
            if over { throw SoundTrouble.never("it reads far more than this part of the file") }
        }
        /** (being stopped is mpv's own way to end: it isn't what went wrong) */
        func failed(_ error: Error) {
            let trouble = error as? SoundTrouble ?? .later(error.localizedDescription)
            if trouble != .stopped { self.trouble = trouble }
        }
    }

    /** One opening of the source */
    private final class Place {
        let source: Source
        var at: Int64 = 0
        init(_ source: Source) { self.source = source }
    }

    private let source: Source
    private let lock = NSLock()
    private var closed = false

    init(_ bytes: any SoundBytes) { source = Source(bytes) }

    var isClosed: Bool { lock.withLock { closed } }

    /** For good */
    func close() {
        lock.withLock { closed = true }
        source.bytes.stop()
    }

    /**
     * The sound from [from] to [to] seconds of the video, which lasts [length]. [track]: the player's own number for it. Without
     * samples when there is none there, or a hole in it: where the rest belongs couldn't be told then. [wanted] is asked while it
     * reads: once it says no, the rest isn't got.
     */
    func hear(from: Double, to: Double, length: Double, track: Int?, wanted: @Sendable () -> Bool) throws -> Heard {
        source.trouble = nil
        source.bytes.again()
        guard !isClosed, wanted() else { throw SoundTrouble.stopped }
        // (a file without a list of where everything is would be read from its start each time)
        source.budget = { Self.budget(size: $0, seconds: to - from, length: length) }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent("ears-\(UUID().uuidString).pcm")
        defer { try? FileManager.default.removeItem(at: file) }
        try run(from: from, to: to, track: track, file: file.path, wanted: wanted)
        guard !isClosed else { throw SoundTrouble.stopped }
        let samples = (try? Data(contentsOf: file)) ?? Data()
        return Self.placed(Heard(from: from, samples: samples), to: to, length: length)
    }

    /** mpv leaves nothing where a sound that begins late isn't there yet, so from the start of the video what's missing comes first */
    static func placed(_ heard: Heard, to: Double, length: Double) -> Heard {
        let missing = min(to, length) - heard.from - heard.seconds
        guard missing > hole, to < length else { return heard }
        return heard.from == 0 ? Heard(from: missing, samples: heard.samples) : Heard(from: heard.from, samples: Data())
    }

    /** What a part of a file may cost: its share of it, and well over that for a part with much to see */
    static func budget(size: Int64, seconds: Double, length: Double) -> Int64 {
        guard length > 0 else { return size }
        return min(2 * size, Int64(Double(size) * (seconds + 10) / length * 4) + (64 << 20))
    }

    private func run(from: Double, to: Double, track: Int?, file: String, wanted: @Sendable () -> Bool) throws {
        guard let mpv = mpv_create() else { throw SoundTrouble.later("no second player") }
        // (what it wrote is all there only once it's gone; the source is let go after that)
        defer { withExtendedLifetime(source) { mpv_terminate_destroy(mpv) } }
        let options = [
            ("config", "no"), ("terminal", "no"), ("idle", "yes"),
            ("vid", "no"), ("sid", "no"), ("aid", track.map(String.init) ?? "auto"),
            ("ao", "pcm"), ("ao-pcm-file", file), ("ao-pcm-waveheader", "no"),
            ("audio-samplerate", String(Self.rate)), ("audio-channels", "mono"), ("audio-format", "s16"),
            // (only the part itself is read, and it starts at the sample)
            ("cache", "no"), ("demuxer-readahead-secs", "0"), ("hr-seek", "yes"),
            ("access-references", "no"), ("ordered-chapters", "no"), ("sub-auto", "no"), ("audio-file-auto", "no"),
            ("start", String(format: "%.3f", from)), ("end", String(format: "%.3f", to)),
        ]
        for (name, value) in options where mpv_set_option_string(mpv, name, value) < 0 {
            throw SoundTrouble.never("mpv won't take \(name)")
        }
        guard mpv_initialize(mpv) >= 0,
              mpv_stream_cb_add_ro(mpv, "verasound", Unmanaged.passUnretained(source).toOpaque(), Self.open) >= 0,
              mpv_command_string(mpv, "loadfile verasound://video") >= 0 else { throw SoundTrouble.later("the second player didn't start") }
        let end = Date().addingTimeInterval(Self.longest)
        while !isClosed {
            guard wanted() else {
                source.bytes.stop()
                throw SoundTrouble.stopped
            }
            guard Date() < end else {
                source.bytes.stop()
                throw SoundTrouble.later("it took too long")
            }
            guard let event = mpv_wait_event(mpv, 0.5)?.pointee else { continue }
            switch event.event_id {
            case MPV_EVENT_FILE_LOADED:
                source.bytes.opened()
            case MPV_EVENT_END_FILE:
                let over = event.data?.assumingMemoryBound(to: mpv_event_end_file.self).pointee
                if let trouble = source.trouble { throw trouble }
                if over?.reason == MPV_END_FILE_REASON_EOF { return }
                throw SoundTrouble.never(over.map { String(cString: mpv_error_string($0.error)) } ?? "it ended")
            case MPV_EVENT_SHUTDOWN:
                throw SoundTrouble.stopped
            default:
                break
            }
        }
        throw SoundTrouble.stopped
    }

    private static let open: mpv_stream_cb_open_ro_fn = { user, _, info in
        guard let user, let info else { return MPV_ERROR_LOADING_FAILED.rawValue }
        let source = Unmanaged<Source>.fromOpaque(user).takeUnretainedValue()
        do {
            _ = try source.size()
        } catch {
            source.failed(error)
            return MPV_ERROR_LOADING_FAILED.rawValue
        }
        info.pointee.cookie = Unmanaged.passRetained(Place(source)).toOpaque()
        info.pointee.read_fn = { cookie, buffer, most in
            guard let cookie, let buffer else { return -1 }
            let place = Unmanaged<Place>.fromOpaque(cookie).takeUnretainedValue()
            do {
                let data = try place.source.bytes.read(at: place.at, most: Int(min(most, 1 << 20)))
                try place.source.took(data.count)
                data.copyBytes(to: UnsafeMutableRawBufferPointer(start: buffer, count: data.count))
                place.at += Int64(data.count)
                return Int64(data.count)
            } catch {
                place.source.failed(error)
                return -1
            }
        }
        info.pointee.seek_fn = { cookie, to in
            guard let cookie, to >= 0 else { return Int64(MPV_ERROR_GENERIC.rawValue) }
            Unmanaged<Place>.fromOpaque(cookie).takeUnretainedValue().at = to
            return to
        }
        info.pointee.size_fn = { cookie in
            guard let cookie else { return Int64(MPV_ERROR_GENERIC.rawValue) }
            return (try? Unmanaged<Place>.fromOpaque(cookie).takeUnretainedValue().source.bytes.size()) ?? Int64(MPV_ERROR_GENERIC.rawValue)
        }
        info.pointee.close_fn = { cookie in
            if let cookie { Unmanaged<Place>.fromOpaque(cookie).release() }
        }
        info.pointee.cancel_fn = { cookie in
            if let cookie { Unmanaged<Place>.fromOpaque(cookie).takeUnretainedValue().source.bytes.stop() }
        }
        return 0
    }

    /** Less than this isn't there by the way sound is packed: more is a hole */
    private static let hole = 0.3
    private static let longest = 120.0
}
