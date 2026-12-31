import Foundation

/** A bit of sound as the file has it. */
struct BorrowSample: Equatable, Sendable {
    let timeUs: Int64
    let data: Data
}

/** One audio track's parsed metadata from an MKV or MP4 header. */
struct BorrowAudioFormat: Equatable, Sendable {
    let lang: String?
    let label: String?
    let codec: String
    let channels: Int
    let sampleRate: Int
    let commentary: Bool
    /** TrueHD, PCM/RAW, AC-4: too large to be worth borrowing or framed differently than standalone decoders take. */
    let notAlone: Bool
    /** Supported audio codec for borrowing (mpv/FFmpeg plays it and it is not in `notAlone`). */
    let plays: Bool

    var spoken: BorrowSpoken {
        BorrowSpoken(lang: lang, label: label, plays: plays, commentary: commentary, channels: channels)
    }

    /** For `BorrowRules.lacks`: a file that has this language in TrueHD/PCM still has the language when switched to. */
    var spokenIncludingNotAlone: BorrowSpoken {
        BorrowSpoken(lang: lang, label: label, plays: plays || notAlone, commentary: commentary, channels: channels)
    }
}

/** One sound track of a file, read without the picture. One thread. */
protocol BorrowReader: AnyObject {
    /** The next sound is from here on (a little before). */
    func seek(timeUs: Int64)
    /**
     * Reads a bit, with [aheadMs] of sound already there from where the video is: the sound that follows on what
     * it gave before (it can be none yet), or nil when there's enough for now.
     */
    func read(aheadMs: Int64) throws -> [BorrowSample]?
    /** It gave the last sound of the file. */
    var ended: Bool { get }
}

/**
 * Virtual byte layout of a single-track audio-only container (MKV or MP4) served to `mpv` over loopback HTTP.
 * `[0 ..< header.count)` is served directly from `header`; each chunk `k` occupies `[chunkStarts[k], chunkEnds[k])`.
 * For MP4, chunk bytes fill the slot exactly; for MKV, chunk bytes are `Cluster(s) + Void header`, with the
 * remaining bytes of the slot served as virtual zeros without allocating memory.
 */
struct BorrowVirtualLayout: Sendable {
    let fileExtension: String
    let contentType: String
    let header: Data
    let chunkStarts: [Int64]
    let chunkEnds: [Int64]
    let chunkTimesUs: [Int64]
    let totalSize: Int64

    /** Binary search returning the chunk index covering virtual byte offset [offset], or nil if out of media range. */
    func chunkIndex(forOffset offset: Int64) -> Int? {
        guard !chunkStarts.isEmpty, offset >= chunkStarts[0], offset < totalSize else { return nil }
        var lo = 0
        var hi = chunkStarts.count - 1
        while lo <= hi {
            let mid = lo + (hi - lo) / 2
            if offset < chunkStarts[mid] {
                hi = mid - 1
            } else if offset >= chunkEnds[mid] {
                lo = mid + 1
            } else {
                return mid
            }
        }
        return nil
    }

    /** Binary search returning the chunk index whose timestamp is at or just before [timeUs]. */
    func chunkIndex(forTimeUs timeUs: Int64) -> Int {
        guard !chunkTimesUs.isEmpty else { return 0 }
        var lo = 0
        var hi = chunkTimesUs.count - 1
        var best = 0
        while lo <= hi {
            let mid = lo + (hi - lo) / 2
            if chunkTimesUs[mid] <= timeUs {
                best = mid
                lo = mid + 1
            } else {
                hi = mid - 1
            }
        }
        return best
    }
}

/** One materialized virtual container chunk ready to be served to `mpv`. */
struct BorrowVirtualChunk: Sendable {
    let index: Int
    let startTimeUs: Int64
    let endTimeUs: Int64
    let bytes: Data
}

/** Chunk-oriented reader feeding a `BorrowVirtualLayout` to `BorrowTrack` + `BorrowServer`. One thread. */
protocol BorrowChunkReader: AnyObject {
    var layout: BorrowVirtualLayout { get }
    var ended: Bool { get }
    func seek(chunkIndex: Int)
    /** [filmBufMs]: how much of the video itself is loaded, which comes first. */
    func read(aheadMs: Int64, filmBufMs: Int64) throws -> [BorrowVirtualChunk]?
}

extension BorrowChunkReader {
    func read(aheadMs: Int64) throws -> [BorrowVirtualChunk]? { try read(aheadMs: aheadMs, filmBufMs: Int64.max) }
}

/**
 * Looks for a file's index. [head] is there already. A place further on comes with what follows it, so small parts one after the
 * other are one request, and after `mostAsks` of them the file is refused (`asks_bounded` in the proof).
 */
final class BorrowLook {
    private static let mostAsks = 12
    private static let mostSteps = 40
    private static let near = 4096

    private let bytes: BorrowBytes
    private let head: [UInt8]
    private var near: [UInt8] = []
    private var nearAt: Int64 = 0
    private var asks = 0
    private var steps = 0

    init(bytes: BorrowBytes, head: [UInt8]) {
        self.bytes = bytes
        self.head = head
    }

    /** Another part of the file is looked at. */
    func step(_ why: String) throws {
        steps += 1
        if steps > Self.mostSteps { throw BorrowRefused(why) }
    }

    /** Less than [length] when the file ends first. */
    func at(_ place: Int64, _ length: Int) throws -> [UInt8] {
        guard place >= 0, length >= 0, place < bytes.size else { throw BorrowRefused("it ends too soon") }
        let size = Int(min(Int64(length), bytes.size - place))
        if place + Int64(size) <= Int64(head.count) { return Array(head[Int(place)..<(Int(place) + size)]) }
        if place < nearAt || place + Int64(size) > nearAt + Int64(near.count) {
            asks += 1
            if asks > Self.mostAsks { throw BorrowRefused("its index is too far") }
            near = [UInt8](try bytes.read(at: place, length: Int(min(Int64(max(size, Self.near)), bytes.size - place))))
            nearAt = place
            guard near.count >= size else { throw BorrowIOError("a piece was cut off") }
        }
        let from = Int(place - nearAt)
        return from == 0 && size == near.count ? near : Array(near[from..<(from + size)])
    }
}

/** What a file has: `open` reads only what says so. [all]: no other audio track exists that couldn't be parsed. */
class BorrowFile {
    static let headSize = 128 * 1024
    /** No film is longer or larger: a file that says so is broken, and sums with its numbers would run over. */
    static let mostSize: Int64 = 1 << 50
    static let mostUs: Int64 = 1 << 43

    let durationMs: Int64
    let sounds: [BorrowAudioFormat]
    let all: Bool

    init(durationMs: Int64, sounds: [BorrowAudioFormat], all: Bool) {
        self.durationMs = durationMs
        self.sounds = sounds
        self.all = all
    }

    func reader(sound: Int) -> BorrowReader {
        fatalError("Subclass must override reader(sound:)")
    }

    func chunkReader(sound: Int) throws -> BorrowChunkReader {
        fatalError("Subclass must override chunkReader(sound:)")
    }

    /** Throws `BorrowRefused` for a file whose sound can't be read on its own. */
    static func open(bytes: BorrowBytes) throws -> BorrowFile {
        let head = try bytes.read(at: 0, length: headSize)
        let b = [UInt8](head)
        guard bytes.size > 0, bytes.size <= mostSize else { throw BorrowRefused("unknown file size") }
        if b.count > 12 && b[4] == 0x66 && b[5] == 0x74 && b[6] == 0x79 && b[7] == 0x70 {
            return try BorrowMp4.open(bytes: bytes, head: b)
        }
        if b.count > 12 && b[0] == 0x1A && b[1] == 0x45 && b[2] == 0xDF {
            return try BorrowMkv.open(bytes: bytes, start: b)
        }
        throw BorrowRefused("neither MKV nor MP4")
    }
}
