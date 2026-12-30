import Darwin
import Foundation
import XCTest
@testable import Dxbi

/**
 * Unit tests for iOS Borrowed Audio (`vera/proofs/BorrowAudioSpec.lean`, `BorrowRules.swift`,
 * `BorrowLink.swift`, `BorrowFile.swift`, `BorrowMkv.swift`, `BorrowMp4.swift`, `BorrowTrack.swift`).
 */
final class BorrowAudioTests: XCTestCase {

    // MARK: - In-memory BorrowBytes helper

    private final class MemoryBytes: BorrowBytes {
        let all: Data
        var left: Int64
        var asked: [[BorrowPiece]] = []

        init(_ data: Data, left: Int64 = Int64.max) {
            self.all = data
            self.left = left
        }

        var size: Int64 { Int64(all.count) }

        func read(pieces: [BorrowPiece]) throws -> [Data] {
            for i in 0..<max(0, pieces.count - 1) {
                XCTAssertLessThanOrEqual(pieces[i].end, pieces[i + 1].at, "pieces must be ordered and non-overlapping")
            }
            XCTAssertLessThanOrEqual(pieces.count, 100, "at most 100 pieces per request")
            asked.append(pieces)
            return pieces.map { p in
                let start = Int(max(0, p.at))
                let end = Int(min(p.end, size))
                guard start <= end, end <= all.count else { return Data() }
                return Data(all[start..<end])
            }
        }
    }

    private func drainAll(_ reader: BorrowReader, ahead: Int64 = 20_000) throws -> [BorrowSample] {
        var out: [BorrowSample] = []
        var idle = 0
        while !reader.ended {
            if let more = try reader.read(aheadMs: ahead) {
                out.append(contentsOf: more)
                idle = 0
            } else {
                idle += 1
                XCTAssertLessThan(idle, 3, "reader rested with sound still to come")
                if idle >= 3 { break }
            }
        }
        return out
    }

    // MARK: - 1. Pure Rules (BorrowAudioSpec.lean)

    func testOnlyACopyAsLongAsTheVideoLends() {
        XCTAssertTrue(BorrowRules.sameLength(videoMs: 2_700_000, copyMs: 2_700_500))
        XCTAssertTrue(BorrowRules.sameLength(videoMs: 2_700_500, copyMs: 2_700_000))
        XCTAssertFalse(BorrowRules.sameLength(videoMs: 2_700_000, copyMs: 2_700_501))
        XCTAssertFalse(BorrowRules.sameLength(videoMs: 2_700_000, copyMs: 120_000), "two-minute placeholder never fits")
        XCTAssertFalse(BorrowRules.sameLength(videoMs: 0, copyMs: 0))
        XCTAssertFalse(BorrowRules.sameLength(videoMs: 0, copyMs: 1000))
        XCTAssertFalse(BorrowRules.sameLength(videoMs: 1000, copyMs: 0))

        let good = BorrowFound(opened: true, spoken: true, lengthMs: 1000, pieces: true)
        XCTAssertTrue(BorrowRules.fits(videoMs: 1000, found: good))
        XCTAssertFalse(BorrowRules.fits(videoMs: 1000, found: BorrowFound(opened: false, spoken: true, lengthMs: 1000, pieces: true)))
        XCTAssertFalse(BorrowRules.fits(videoMs: 1000, found: BorrowFound(opened: true, spoken: false, lengthMs: 1000, pieces: true)))
        XCTAssertFalse(BorrowRules.fits(videoMs: 1000, found: BorrowFound(opened: true, spoken: true, lengthMs: 9000, pieces: true)))
        XCTAssertFalse(BorrowRules.fits(videoMs: 1000, found: BorrowFound(opened: true, spoken: true, lengthMs: 1000, pieces: false)))
    }

    func testSingleWebFileGate() {
        XCTAssertTrue(BorrowRules.isSingleWebFile(url: "https://cdn.example.com/movie.mkv"))
        XCTAssertTrue(BorrowRules.isSingleWebFile(url: "http://cdn.example.com/file.mp4?token=1"))
        XCTAssertFalse(BorrowRules.isSingleWebFile(url: "https://cdn.example.com/master.m3u8"))
        XCTAssertFalse(BorrowRules.isSingleWebFile(url: "https://cdn.example.com/manifest.mpd?x=1"))
        XCTAssertFalse(BorrowRules.isSingleWebFile(url: "https://cdn.example.com/stream", resolvedUrl: "https://cdn.example.com/live.m3u8"))
        XCTAssertFalse(BorrowRules.isSingleWebFile(url: "https://cdn.example.com/stream", mimeType: "application/vnd.apple.mpegurl"))
        XCTAssertFalse(BorrowRules.isSingleWebFile(url: "/var/mobile/file.mkv"))
        XCTAssertFalse(BorrowRules.isSingleWebFile(url: nil))
    }

    func testWhatIsReadNext() {
        let full = BorrowPace.full
        // a stretch of the file with its picture only for the first of the sound, and where the host may hardly be asked any more
        XCTAssertEqual(BorrowRules.next(aheadMs: 5_499, lowMs: 60_000, left: full, open: 3, more: true), .whole)
        XCTAssertEqual(BorrowRules.next(aheadMs: 5_500, lowMs: 60_000, left: full, open: 3, more: true), .round)
        XCTAssertEqual(BorrowRules.next(aheadMs: 14_999, lowMs: 60_000, left: BorrowPace.reserve, open: 3, more: true), .round)
        // a film with little loaded comes first
        XCTAssertEqual(BorrowRules.next(aheadMs: 3_499, lowMs: 60_000, left: full, open: 3, more: true, filmBufMs: 9_999), .whole)
        XCTAssertEqual(BorrowRules.next(aheadMs: 3_500, lowMs: 60_000, left: full, open: 3, more: true, filmBufMs: 9_999), .round)
        XCTAssertEqual(BorrowRules.next(aheadMs: 3_500, lowMs: 60_000, left: 0, open: 3, more: true, filmBufMs: 9_999), .rest)
        XCTAssertEqual(BorrowRules.next(aheadMs: 15_000, lowMs: 60_000, left: full, open: 3, more: true, filmBufMs: 9_999), .rest)
        XCTAssertEqual(BorrowRules.next(aheadMs: 5_500, lowMs: 60_000, left: full, open: 3, more: true, filmBufMs: 999), .rest)
        XCTAssertEqual(BorrowRules.window(aheadMs: 0), 8_000)
        XCTAssertEqual(BorrowRules.window(aheadMs: 10_000), 40_000)
        XCTAssertGreaterThan(BorrowRules.window(aheadMs: .max), 0)
        XCTAssertEqual(BorrowRules.next(aheadMs: 14_999, lowMs: 60_000, left: 0, open: 3, more: true), .whole)
        XCTAssertEqual(BorrowRules.next(aheadMs: 0, lowMs: 60_000, left: 0, open: 0, more: true), .widen)
        XCTAssertEqual(BorrowRules.next(aheadMs: 15_000, lowMs: 60_000, left: full, open: 3, more: true), .round)
        XCTAssertEqual(BorrowRules.next(aheadMs: 15_000, lowMs: 60_000, left: BorrowPace.reserve - 1, open: 3, more: true), .rest)
        XCTAssertEqual(BorrowRules.next(aheadMs: 59_000, lowMs: 60_000, left: full, open: 0, more: true), .widen)
        XCTAssertEqual(BorrowRules.next(aheadMs: 60_000, lowMs: 60_000, left: full, open: 0, more: true), .rest)
        XCTAssertEqual(BorrowRules.next(aheadMs: 0, lowMs: 60_000, left: full, open: 0, more: false), .rest)
    }

    func testWhenItTurnsToTheSoundAndWhenItLooksForTheLastOne() {
        XCTAssertTrue(BorrowRules.turnsNow(plays: true, aheadMs: 0))
        XCTAssertTrue(BorrowRules.turnsNow(plays: false, aheadMs: 3_500))
        XCTAssertFalse(BorrowRules.turnsNow(plays: false, aheadMs: 3_499))
        func may(video: Int64 = 60_000, ahead: Int64 = 5_000, left: Int64 = 60_000, playing: Bool = true, played: Int64 = 0) -> Bool {
            BorrowRules.mayResume(videoMs: video, aheadMs: ahead, leftMs: left, playing: playing, playedMs: played)
        }
        XCTAssertTrue(may())
        XCTAssertFalse(may(ahead: 4_999))
        XCTAssertTrue(may(ahead: 2_000, left: 2_000))
        XCTAssertTrue(may(ahead: 0, played: 30_000))
        XCTAssertFalse(may(playing: false, played: 30_000))
        XCTAssertFalse(may(video: 0, played: 30_000))
        XCTAssertTrue(BorrowRules.gone(status: 404, unreachable: false))
        XCTAssertTrue(BorrowRules.gone(status: 0, unreachable: true))
        for status in [0, 206, 408, 416, 429, 503] { XCTAssertFalse(BorrowRules.gone(status: status, unreachable: false), "\(status)") }
    }

    func testAHostIsNeverAskedOver210TimesAMinute() {
        for gap: Int64 in [0, 3, 200, 999] {
            var now: Int64 = 0
            let pace = BorrowPace { now }
            var sent: [Int64] = []
            while now < 600_000 {
                let wait = pace.ask()
                if wait == 0 {
                    sent.append(now)
                    now += gap
                } else {
                    now += wait
                }
            }
            for i in sent.indices {
                var j = i
                while j < sent.count && sent[j] < sent[i] + 60_000 { j += 1 }
                XCTAssertLessThanOrEqual(j - i, 210, "exceeded 210 req/min for gap \(gap)")
            }
        }
    }

    /** The names of one service share what they may be asked; two homes under a name that many share don't. */
    func testOneServiceIsOneHost() {
        for (host, service) in [
            ("store-01.example-cdn.st", "example-cdn.st"), ("STORE-02.Example-CDN.st.", "example-cdn.st"), ("example-cdn.st", "example-cdn.st"),
            ("cdn1.example.co.uk", "example.co.uk"), ("cdn.a.workers.dev", "a.workers.dev"), ("127.0.0.1", "127.0.0.1"),
            ("localhost", "localhost"), ("::1", "::1"), ("", ""),
        ] {
            XCTAssertEqual(BorrowRules.sameServiceKey(host), service)
        }
        for (one, two) in [("one.duckdns.org", "two.duckdns.org"), ("one.s3.amazonaws.com", "two.s3.amazonaws.com"), ("one.com.tr", "two.com.tr")] {
            XCTAssertFalse(BorrowPace.of(host: one) === BorrowPace.of(host: two), one)
        }
        XCTAssertTrue(BorrowPace.of(host: "a.example-cdn.st") === BorrowPace.of(host: "b.example-cdn.st"))
    }

    func testTheRightTrack() {
        func t(_ lang: String?, _ label: String? = nil, plays: Bool = true, commentary: Bool = false, channels: Int = 0) -> BorrowSpoken {
            BorrowSpoken(lang: lang, label: label, plays: plays, commentary: commentary, channels: channels)
        }
        let spanish = BorrowLanguage(name: "Spanish", code: "spa")
        let latin = BorrowLanguage(name: "Spanish (Latino)", code: "spa", region: "latin")
        let brazil = BorrowLanguage(name: "Portuguese (Brazil)", code: "por", region: "brazil")

        XCTAssertEqual(BorrowRules.track([t("eng"), t("spa", "Comentarios"), t("es-ES"), t("es-419")], want: spanish), 2)
        XCTAssertEqual(BorrowRules.track([t("eng"), t("spa", "Comentarios"), t("es-ES"), t("es-419")], want: latin), 3)
        XCTAssertEqual(BorrowRules.track([t("spa"), t("spa", "Latinoamérica")], want: latin), 1)
        XCTAssertEqual(BorrowRules.track([t("pt-PT"), t("por", "Brazilian")], want: brazil), 1)
        XCTAssertEqual(BorrowRules.track([t("spa", plays: false), t("spa", commentary: true)], want: spanish), -1)
        XCTAssertEqual(BorrowRules.track([t("eng"), t(nil)], want: spanish), -1)

        // the most channels, but only of the right kind of the language (`track_region_first`)
        XCTAssertEqual(BorrowRules.track([t("spa", channels: 2), t("spa", channels: 6), t("spa", channels: 8)], want: spanish), 1)
        XCTAssertEqual(BorrowRules.track([t("es-419", channels: 6), t("es-ES", channels: 1)], want: spanish), 1)

        XCTAssertTrue(BorrowRules.lacks([t("eng"), t("spa", plays: false)], want: spanish))
        XCTAssertFalse(BorrowRules.lacks([t("eng"), t(nil)], want: spanish))
        XCTAssertFalse(BorrowRules.lacks([t("es-ES")], want: latin))

        XCTAssertTrue(BorrowRules.has([t("es")], want: spanish, original: ""))
        XCTAssertTrue(BorrowRules.has([t(nil)], want: BorrowLanguage(name: "Korean", code: "kor"), original: "ko"))
        XCTAssertFalse(BorrowRules.has([t("es-ES")], want: latin, original: ""))
    }

    func testOnlyTheLastChoiceCounts() {
        let t = BorrowTurns()
        let first = t.pick()
        XCTAssertEqual(t.sound, .getting)
        t.pickOwn()
        XCTAssertFalse(t.found(of: first, answer: .switch))
        XCTAssertFalse(t.found(of: first, answer: .borrow))
        XCTAssertEqual(t.sound, .own)

        let second = t.pick()
        XCTAssertTrue(t.found(of: second, answer: .borrow))
        XCTAssertEqual(t.sound, .borrowed)

        let third = t.pick()
        XCTAssertEqual(t.sound, .borrowed, "borrowed plays on until the next choice lands")
        XCTAssertTrue(t.found(of: third, answer: .stay))
        XCTAssertEqual(t.sound, .borrowed)

        XCTAssertFalse(t.lost(of: first))
        XCTAssertTrue(t.lost(of: second))
        XCTAssertEqual(t.sound, .own)
        XCTAssertFalse(t.lost(of: second))

        XCTAssertTrue(t.found(of: t.pick(), answer: .stay))
        XCTAssertEqual(t.sound, .own)

        for a in BorrowTurns.Answer.allCases {
            XCTAssertNotEqual(BorrowTurns.byItself(a), .switch)
        }
    }

    func testBorrowedPrefIsPerProfilePerTitleAndClearedOnSignOut() {
        let suite = "vera.test.borrow.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defer { defaults.removePersistentDomain(forName: suite) }

        let p1 = PlayerControlsModel.Prefs(viewer: "alice", title: "tt99999911", defaults: defaults)
        let p2 = PlayerControlsModel.Prefs(viewer: "bob", title: "tt99999911", defaults: defaults)
        let p3 = PlayerControlsModel.Prefs(viewer: "alice", title: "tt99999922", defaults: defaults)

        p1.borrowedAudio = "Spanish|spa|"
        XCTAssertEqual(p1.borrowedAudio, "Spanish|spa|")
        XCTAssertNil(p2.borrowedAudio)
        XCTAssertNil(p3.borrowedAudio)

        PlayerControlsModel.Prefs.clearViewerPrefs(defaults: defaults)
        XCTAssertNil(p1.borrowedAudio)
    }

    // MARK: - 2. MKV Parsing, Lacing, Seeking & Virtual Audio-Only MKV

    func testSeveralSoundsInOneMkvBlock() throws {
        func vint2(_ v: Int) -> [UInt8] { [UInt8(0x40 | (v >> 8)), UInt8(v & 0xFF)] }
        func block(lacing: Int, _ body: [UInt8]) -> [UInt8] {
            [0xA3] + vint2(4 + body.count) + [0x82, 0, 10, UInt8(lacing << 1)] + body
        }
        let cluster: [UInt8] = [0x1F, 0x43, 0xB6, 0x75, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xE7, 0x81, 5]
        let video: [UInt8] = [0xA3] + vint2(5) + [0x81, 0, 0, 0, 9]
        let raw = cluster + video
            + block(lacing: 0, [1, 2])
            + block(lacing: 1, [2, 1, 2, 3, 4, 5, 6])
            + block(lacing: 2, [1, 7, 7, 8, 8])
            + block(lacing: 3, [2, 0x82, 0xC0, 1, 2, 3, 4, 5, 6, 7])
        let file = Data(raw)

        for step in [24, 48, 4096] {
            let track = BorrowMkv.Track(number: 2, lasts: 32_000_000, before: Data([99]), cleanEntryPayload: Data())
            let walk = BorrowMkv.Walk(index: 0, at: 0, end: Int64(file.count), track: track, scale: 1_000_000)
            var steps = 0
            while !walk.done {
                let p = walk.want(look: step)
                try walk.feed(Data(file[Int(p.at)..<Int(p.end)]), look: step)
                steps += 1
                XCTAssertLessThan(steps, 50)
            }
            let summary = walk.out.map { s -> String in
                XCTAssertEqual(s.data.first, 99)
                let rest = s.data.dropFirst().map(String.init).joined(separator: " ")
                return "\(s.timeUs) \(rest)"
            }
            XCTAssertEqual(summary, [
                "15000 1 2",
                "15000 3",
                "47000 4 5",
                "79000 6",
                "15000 7 7",
                "47000 8 8",
                "15000 1 2",
                "47000 3 4 5",
                "79000 6 7",
            ])
        }
    }

    /** 256 sounds of nothing fit in ten bytes: a file of those would fill the memory. */
    func testABlockOfNothingIsRefused() {
        for (lacing, body) in [(2, [255]), (1, [2, 0, 3, 1, 2, 3]), (3, [1, 0x80, 1])] as [(Int, [UInt8])] {
            let block: [UInt8] = [0xA3, UInt8(0x80 | (4 + body.count)), 0x82, 0, 0, UInt8(lacing << 1)] + body
            let file = Data([0x1F, 0x43, 0xB6, 0x75, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xE7, 0x81, 5] + block)
            let track = BorrowMkv.Track(number: 2, lasts: 32_000_000, before: nil, cleanEntryPayload: Data())
            let walk = BorrowMkv.Walk(index: 0, at: 0, end: Int64(file.count), track: track, scale: 1_000_000)
            XCTAssertThrowsError(try walk.feed(file, look: 4096), "lacing \(lacing)") { XCTAssertTrue($0 is BorrowRefused) }
            XCTAssertLessThan(walk.out.count, 2)
        }
    }

    /** What a walk holds is counted, and is gone once it's taken. */
    func testAWalkCountsWhatItHolds() throws {
        let sound = [UInt8](repeating: 7, count: 100)
        var file = Data([0x1F, 0x43, 0xB6, 0x75, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xE7, 0x81, 5])
        for time in [UInt8(0), 9] { file.append(contentsOf: [0xA3, 0x80 | 104, 0x82, 0, time, 0] + sound) }
        let track = BorrowMkv.Track(number: 2, lasts: 32_000_000, before: Data([0x0B, 0x77]), cleanEntryPayload: Data())
        let walk = BorrowMkv.Walk(index: 0, at: 0, end: Int64(file.count), track: track, scale: 1_000_000)
        try walk.feed(file, look: 4096)
        XCTAssertEqual(walk.held, 204)
        XCTAssertEqual(walk.take().map(\.data.count), [102, 102])
        XCTAssertEqual(walk.held, 0)
        XCTAssertTrue(walk.out.isEmpty)
    }

    /** Large sounds: no more than 16 MB are asked for at once, and a file with too much in one place is refused. */
    func testAnMp4IsReadInLotsThatFitInMemory() throws {
        func file(_ each: UInt32, _ sounds: UInt32) throws -> (Zeros, BorrowFile) {
            let (small, _) = makeSyntheticMp4(moovAfterMdat: false)
            var data = [UInt8](small)
            // (the French track, the last one: how large a sound is, how many there are, and that they're all in one place)
            func put(_ name: String, _ skip: Int, _ value: UInt32) throws {
                let word = Array(name.utf8)
                let at = try XCTUnwrap(data.indices.last { data[$0...].starts(with: word) })
                data.replaceSubrange((at + 4 + skip)..<(at + 8 + skip), with: u32BE(value))
            }
            try put("stsz", 4, each)
            try put("stsz", 8, sounds)
            try put("stts", 8, sounds)
            try put("stsc", 12, sounds)
            try put("stco", 4, 1)
            let bytes = Zeros(Data(data), size: Int64(data.count) + Int64(each) * Int64(sounds))
            return (bytes, try BorrowFile.open(bytes: bytes))
        }
        let (bytes, open) = try file(200_000, 200)
        let reader = try open.chunkReader(sound: 1)
        var chunks = 0
        while !reader.ended {
            bytes.most = 0
            chunks += try reader.read(aheadMs: 0, filmBufMs: .max)?.count ?? 0
            XCTAssertLessThanOrEqual(bytes.most, 16 << 20)
        }
        XCTAssertEqual(chunks, 4)

        let (_, heavy) = try file(1_000_000, 50)
        XCTAssertThrowsError(try heavy.chunkReader(sound: 1)) { XCTAssertTrue($0 is BorrowRefused) }
    }

    /** A file with nothing after its start */
    private final class Zeros: BorrowBytes {
        let start: Data
        let size: Int64
        var left: Int64 { .max }
        var most: Int64 = 0

        init(_ start: Data, size: Int64) {
            self.start = start
            self.size = size
        }

        func read(pieces: [BorrowPiece]) throws -> [Data] {
            most = max(most, pieces.reduce(0) { $0 + Int64($1.length) })
            return pieces.map { piece in
                var data = Data(count: Int(max(0, min(piece.end, size) - piece.at)))
                let from = Int(piece.at)
                if from < start.count {
                    let there = start[from..<min(start.count, from + data.count)]
                    data.replaceSubrange(0..<there.count, with: there)
                }
                return data
            }
        }
    }

    /** However it's built, a file isn't searched for its index for long. */
    func testTheLookForAnIndexHasAnEnd() throws {
        var mp4 = mp4Box("ftyp", Array("isom".utf8) + [0, 0, 0, 0])
        for _ in 0..<30 { mp4 += mp4Box("free", [UInt8](repeating: 0, count: 140_000)) }
        let far = MemoryBytes(Data(mp4))
        XCTAssertThrowsError(try BorrowFile.open(bytes: far)) { XCTAssertTrue($0 is BorrowRefused) }
        XCTAssertLessThanOrEqual(far.asked.count, 13)
        // (the first box says that it's longer than it can be)
        let long = MemoryBytes(Data([0, 0, 0x20, 0] + Array("ftypisom".utf8) + [UInt8](repeating: 0, count: 20_000)))
        XCTAssertThrowsError(try BorrowFile.open(bytes: long)) { XCTAssertTrue($0 is BorrowRefused) }
        XCTAssertEqual(long.asked.count, 1)
    }

    /** With little of the film loaded, sound from an MP4 gives way as well. */
    func testAnMp4GivesWayToTheFilm() throws {
        let (data, _) = makeSyntheticMp4(moovAfterMdat: false)
        let reader = try BorrowFile.open(bytes: MemoryBytes(data)).chunkReader(sound: 1)
        XCTAssertNil(try reader.read(aheadMs: BorrowRules.readyMarginMs, filmBufMs: 500))
        XCTAssertNil(try reader.read(aheadMs: BorrowRules.frontMs, filmBufMs: 9_000))
        XCTAssertNotNil(try reader.read(aheadMs: BorrowRules.frontMs, filmBufMs: 20_000))
    }

    func testSyntheticMkvParseSeekAndVirtualRoundTrip() throws {
        let (mkvData, expectedTrack2) = makeSyntheticMkv(cuesAtEnd: true)
        let bytes = MemoryBytes(mkvData)
        let open = try BorrowFile.open(bytes: bytes)

        XCTAssertEqual(open.durationMs, 10_000)
        XCTAssertEqual(open.sounds.count, 3)
        XCTAssertTrue(open.all)

        XCTAssertEqual(open.sounds[0].codec, "aac")
        XCTAssertEqual(open.sounds[0].lang, "eng")
        XCTAssertTrue(open.sounds[0].plays)

        XCTAssertEqual(open.sounds[1].codec, "ac3")
        XCTAssertEqual(open.sounds[1].lang, "spa")
        XCTAssertEqual(open.sounds[1].label, "Español (Latinoamérica)")
        XCTAssertEqual(open.sounds[1].channels, 6)
        XCTAssertTrue(open.sounds[1].plays)

        XCTAssertEqual(open.sounds[2].codec, "truehd")
        XCTAssertFalse(open.sounds[2].plays)
        XCTAssertTrue(open.sounds[2].notAlone)

        // BorrowRules picks the Latin Spanish AC-3 track (index 1).
        let picked = BorrowRules.track(open.sounds.map(\.spoken), want: BorrowLanguage(name: "Spanish (Latino)", code: "spa", region: "latin"))
        XCTAssertEqual(picked, 1)

        // Full read matches expected samples (with header-stripping syncword 0x0B 0x77 prepended).
        let reader = open.reader(sound: 1)
        let got = try drainAll(reader)
        XCTAssertEqual(got, expectedTrack2)

        // Urgent whole-read (ahead = 0) yields identical samples.
        let urgent = try drainAll(open.reader(sound: 1), ahead: 0)
        XCTAssertEqual(urgent, expectedTrack2)

        // Seek to 4s and read to end.
        reader.seek(timeUs: 4_000_000)
        let from4 = try drainAll(reader)
        XCTAssertFalse(from4.isEmpty)
        XCTAssertLessThanOrEqual(from4.first!.timeUs, 4_000_000)
        XCTAssertEqual(from4.last, expectedTrack2.last)

        // Small jump back into a slot that already gave samples re-reads it cleanly.
        reader.seek(timeUs: 4_000_000)
        var partial: [BorrowSample] = []
        while partial.isEmpty { partial = (try reader.read(aheadMs: 20_000)) ?? [] }
        reader.seek(timeUs: 4_000_000)
        let again = try drainAll(reader)
        XCTAssertEqual(again, from4)

        // The clusters between two places of the index are walked side by side, and the picture stays where it is.
        let (sparse, sparseSound) = makeSyntheticMkv(cuesAtEnd: true, cueEvery: 5, picture: 60_000)
        let sparseBytes = MemoryBytes(sparse)
        let sparseOpen = try BorrowFile.open(bytes: sparseBytes)
        sparseBytes.asked = []
        XCTAssertEqual(try drainAll(sparseOpen.reader(sound: 1)), sparseSound)
        let read = sparseBytes.asked.joined().reduce(0) { $0 + $1.length }
        XCTAssertLessThan(read, sparse.count / 4, "only what's around the sound is read")
        XCTAssertGreaterThan(sparseBytes.asked.map(\.count).max() ?? 0, 1, "a cluster and the next one in one request")
        // (and a stretch at a time gives the same)
        XCTAssertEqual(try drainAll(sparseOpen.reader(sound: 1), ahead: 0), sparseSound)
        var sparseChunks: [BorrowVirtualChunk] = []
        let sparseReader = try sparseOpen.chunkReader(sound: 1)
        while !sparseReader.ended { sparseChunks += try sparseReader.read(aheadMs: 20_000) ?? [] }
        XCTAssertEqual(sparseChunks.map(\.index), Array(0..<sparseReader.layout.chunkStarts.count))
        let sparseAgain = try BorrowFile.open(bytes: VirtualLayoutBytes(
            layout: sparseReader.layout, chunks: Dictionary(uniqueKeysWithValues: sparseChunks.map { ($0.index, $0) })
        ))
        XCTAssertEqual(try drainAll(sparseAgain.reader(sound: 0)), sparseSound)

        // Link with no requests left rests unless urgent (< 15s).
        let gatedBytes = MemoryBytes(mkvData)
        let gated = try BorrowFile.open(bytes: gatedBytes).reader(sound: 1)
        _ = try gated.read(aheadMs: 20_000)
        gatedBytes.left = 0
        let before = gatedBytes.asked.count
        XCTAssertNil(try gated.read(aheadMs: 20_000))
        XCTAssertEqual(gatedBytes.asked.count, before)
        XCTAssertNotNil(try gated.read(aheadMs: 1_000))

        // Virtual audio-only MKV materialization round-trips through BorrowMkv.open!
        let chunkReader = try open.chunkReader(sound: 1)
        var virtualChunks: [BorrowVirtualChunk] = []
        while !chunkReader.ended {
            if let more = try chunkReader.read(aheadMs: 0) {
                virtualChunks.append(contentsOf: more)
            }
        }
        let layout = chunkReader.layout
        XCTAssertEqual(virtualChunks.count, layout.chunkStarts.count)

        // Assemble a compact virtual bytes view (avoiding multi-MB zero allocations via virtual MemoryVirtualBytes).
        let virtualBytes = VirtualLayoutBytes(layout: layout, chunks: Dictionary(uniqueKeysWithValues: virtualChunks.map { ($0.index, $0) }))
        let reopened = try BorrowFile.open(bytes: virtualBytes)
        XCTAssertEqual(reopened.durationMs, 10_000)
        XCTAssertEqual(reopened.sounds.count, 1)
        XCTAssertEqual(reopened.sounds[0].codec, "ac3")
        XCTAssertEqual(reopened.sounds[0].lang, "spa")
        let roundTripSamples = try drainAll(reopened.reader(sound: 0))
        XCTAssertEqual(roundTripSamples, expectedTrack2)
    }

    // MARK: - 3. MP4 Parsing, Seeking & Virtual Audio-Only MP4

    func testSyntheticMp4ParseSeekAndVirtualRoundTrip() throws {
        for moovAfterMdat in [false, true] {
            let (mp4Data, expectedFrench) = makeSyntheticMp4(moovAfterMdat: moovAfterMdat)
            let bytes = MemoryBytes(mp4Data)
            let open = try BorrowFile.open(bytes: bytes)

            XCTAssertEqual(open.durationMs, 6_000)
            XCTAssertEqual(open.sounds.count, 2)
            XCTAssertTrue(open.all)

            XCTAssertEqual(open.sounds[0].lang, "eng")
            XCTAssertEqual(open.sounds[0].codec, "aac")
            XCTAssertEqual(open.sounds[0].channels, 2)

            XCTAssertEqual(open.sounds[1].lang, "fr-FR")
            XCTAssertEqual(open.sounds[1].codec, "ac3")
            XCTAssertEqual(open.sounds[1].channels, 6)

            let picked = BorrowRules.track(open.sounds.map(\.spoken), want: BorrowLanguage(name: "French", code: "fra"))
            XCTAssertEqual(picked, 1)

            let reader = open.reader(sound: 1)
            let got = try drainAll(reader)
            XCTAssertEqual(got, expectedFrench)

            // Seek to 3 seconds.
            reader.seek(timeUs: 3_000_000)
            let from3 = try drainAll(reader)
            XCTAssertFalse(from3.isEmpty)
            XCTAssertLessThanOrEqual(from3.first!.timeUs, 3_000_000)
            XCTAssertEqual(from3.last, expectedFrench.last)

            // Virtual audio-only MP4 round-trips through BorrowMp4.open!
            let chunkReader = try open.chunkReader(sound: 1)
            var virtualChunks: [BorrowVirtualChunk] = []
            while !chunkReader.ended {
                if let more = try chunkReader.read(aheadMs: 0) {
                    virtualChunks.append(contentsOf: more)
                }
            }
            let layout = chunkReader.layout
            var virtualFile = layout.header
            for idx in 0..<layout.chunkStarts.count {
                let c = try XCTUnwrap(virtualChunks.first(where: { $0.index == idx }))
                virtualFile.append(c.bytes)
            }
            XCTAssertEqual(Int64(virtualFile.count), layout.totalSize)

            let reopened = try BorrowFile.open(bytes: MemoryBytes(virtualFile))
            XCTAssertEqual(reopened.durationMs, 6_000)
            XCTAssertEqual(reopened.sounds.count, 1)
            XCTAssertEqual(reopened.sounds[0].codec, "ac3")
            XCTAssertEqual(reopened.sounds[0].lang, "fr-FR")
            let roundTrip = try drainAll(reopened.reader(sound: 0))
            XCTAssertEqual(roundTrip, expectedFrench)
        }
    }

    func testOtherFilesAreRefused() {
        XCTAssertThrowsError(try BorrowFile.open(bytes: MemoryBytes(Data((0..<5000).map { UInt8($0 & 0xFF) })))) { err in
            XCTAssertTrue(err is BorrowRefused)
        }
        let (mkv, _) = makeSyntheticMkv(cuesAtEnd: true)
        XCTAssertThrowsError(try BorrowFile.open(bytes: MemoryBytes(Data(mkv.prefix(20))))) { err in
            XCTAssertTrue(err is BorrowRefused)
        }
        let (mp4, _) = makeSyntheticMp4(moovAfterMdat: true)
        XCTAssertThrowsError(try BorrowFile.open(bytes: MemoryBytes(Data(mp4.prefix(20))))) { err in
            XCTAssertTrue(err is BorrowRefused)
        }
    }

    /** Whatever the bytes say, the worst that happens is that the file is refused: it never closes the app, and never goes on for ever. */
    func testABrokenFileIsRefusedAndNothingMore() throws {
        var chance = SplitMix(state: 7)
        let files = [makeSyntheticMkv(cuesAtEnd: true).0, makeSyntheticMkv(cuesAtEnd: false).0, makeSyntheticMp4(moovAfterMdat: false).0, makeSyntheticMp4(moovAfterMdat: true).0]
        var opened = 0
        for file in files {
            for round in 0..<1500 {
                var bytes = [UInt8](file)
                // (the numbers of the header are the ones that matter: mostly large ones, over a few bytes)
                for _ in 0..<Int.random(in: 1...3, using: &chance) {
                    let at = Int.random(in: 0..<bytes.count, using: &chance)
                    for i in at..<min(bytes.count, at + Int.random(in: 1...8, using: &chance)) {
                        bytes[i] = round % 3 == 0 ? 0xFF : round % 3 == 1 ? 0 : UInt8.random(in: 0...255, using: &chance)
                    }
                }
                let memory = LooseBytes(Data(bytes))
                guard let open = try? BorrowFile.open(bytes: memory) else { continue }
                opened += 1
                for sound in open.sounds.indices {
                    guard let reader = try? open.chunkReader(sound: sound) else { continue }
                    memory.asked = 0
                    do {
                        while !reader.ended, memory.asked < 3000 { _ = try reader.read(aheadMs: round % 2 == 0 ? 0 : 20_000) }
                    } catch {}
                    XCTAssertLessThan(memory.asked, 3000, "it goes on for ever")
                }
            }
        }
        XCTAssertGreaterThan(opened, 100)
    }

    private struct SplitMix: RandomNumberGenerator {
        var state: UInt64
        mutating func next() -> UInt64 {
            state &+= 0x9E3779B97F4A7C15
            var z = state
            z = (z ^ (z >> 30)) &* 0xBF58476D1CE4E5B9
            z = (z ^ (z >> 27)) &* 0x94D049BB133111EB
            return z ^ (z >> 31)
        }
    }

    /** A host that sends what there is of what's asked for. Too much at once is what a link refuses as well. */
    private final class LooseBytes: BorrowBytes {
        let all: Data
        var asked = 0
        init(_ data: Data) { all = data }
        var size: Int64 { Int64(all.count) }
        func read(pieces: [BorrowPiece]) throws -> [Data] {
            asked += 1
            return try pieces.map { p in
                guard p.length > 0, p.at >= 0, p.at < size else { throw BorrowIOError("a piece is missing") }
                return Data(all[Int(p.at)..<Int(min(size, p.at + Int64(p.length)))])
            }
        }
    }

    // MARK: - 4. BorrowLink (Multipart Byteranges, Redirects, Rate Limit, Security)

    func testBorrowLinkMultiRangeAndQuotedBoundary() throws {
        let (mkv, expected) = makeSyntheticMkv(cuesAtEnd: false)
        let server = try MockRangeServer(file: mkv, quoteBoundary: true)
        defer { server.close() }

        let fastPace = BorrowPace { Int64(DispatchTime.now().uptimeNanoseconds / 1_000) }
        let link = BorrowLink(url: URL(string: server.url)!, allowPrivate: true, pace: { _ in fastPace })
        let open = try BorrowFile.open(bytes: link)
        let got = try drainAll(open.reader(sound: 1))
        XCTAssertEqual(got, expected)
    }

    func testBorrowLinkRefusesSinglePieceOnlyHost() throws {
        let (mkv, _) = makeSyntheticMkv(cuesAtEnd: false)
        let server = try MockRangeServer(file: mkv) { _, range in
            if range.contains(",") {
                let first = String(range.prefix(while: { $0 != "," }))
                return MockRangeServer.makeRangeResponse(file: mkv, range: first, quoteBoundary: false)
            }
            return nil
        }
        defer { server.close() }

        let link = BorrowLink(url: URL(string: server.url)!, allowPrivate: true)
        XCTAssertThrowsError(try link.read(pieces: [BorrowPiece(at: 0, length: 10), BorrowPiece(at: 500, length: 10)])) { err in
            XCTAssertTrue(err is BorrowRefused)
        }
    }

    func testBorrowLinkRefusesStatusCodesWithoutRetrying() throws {
        for code in [200, 403, 429, 503] {
            let server = try MockRangeServer(file: Data(count: 1000)) { _, _ in
                MockRangeServer.Response(code: code, headers: [:], body: Data())
            }
            defer { server.close() }
            let link = BorrowLink(url: URL(string: server.url)!, allowPrivate: true)
            XCTAssertThrowsError(try link.read(at: 0, length: 10)) { err in
                XCTAssertTrue(err is BorrowRefused, "code \(code) should throw BorrowRefused")
            }
            XCTAssertEqual(server.askedPaths.count, 1, "code \(code) must not be retried")
        }
    }

    func testBorrowLinkExpiredRedirectFallsBackToInitialURL() throws {
        let data = Data((0..<1000).map { UInt8($0 & 0xFF) })
        var ledCount = 0
        let server = try MockRangeServer(file: data) { path, range in
            if path == "/v" {
                ledCount += 1
                return MockRangeServer.Response(code: 302, headers: ["Location": "/to\(ledCount)"], body: Data())
            }
            if path == "/to1" && range == "bytes=20-29" {
                return MockRangeServer.Response(code: 403, headers: [:], body: Data())
            }
            return nil
        }
        defer { server.close() }

        let link = BorrowLink(url: URL(string: server.url)!, allowPrivate: true)
        let first = try link.read(at: 0, length: 10)
        let second = try link.read(at: 20, length: 10)
        XCTAssertEqual(first[0], 0)
        XCTAssertEqual(second[0], 20)
        XCTAssertEqual(link.size, 1000)
        XCTAssertEqual(server.askedPaths, ["/v", "/to1", "/to1", "/v", "/to2"])
    }

    func testAnotherFileUnderTheSameLinkIsRefused() throws {
        var size = 1000
        let server = try MockRangeServer(file: Data()) { _, range in
            let from = Int(range.dropFirst(6).prefix { $0 != "-" }) ?? 0
            return MockRangeServer.Response(code: 206, headers: ["Content-Range": "bytes \(from)-\(from + 9)/\(size)"], body: Data(count: 10))
        }
        defer { server.close() }
        let link = BorrowLink(url: URL(string: server.url)!, allowPrivate: true)
        _ = try link.read(at: 0, length: 10)
        _ = try link.read(at: 20, length: 10)
        size = 1001
        XCTAssertThrowsError(try link.read(at: 40, length: 10)) { XCTAssertTrue($0 is BorrowRefused) }
        // (nor is one that ends before its own last byte)
        size = 5
        let short = BorrowLink(url: URL(string: server.url)!, allowPrivate: true)
        XCTAssertThrowsError(try short.read(at: 0, length: 10)) { XCTAssertTrue($0 is BorrowRefused) }
    }

    func testALinkThatIsGoneSaysSo() throws {
        let server = try MockRangeServer(file: Data()) { _, _ in MockRangeServer.Response(code: 404, headers: [:], body: Data()) }
        let link = BorrowLink(url: URL(string: server.url)!, allowPrivate: true)
        XCTAssertFalse(link.gone)
        XCTAssertFalse(link.barred)
        XCTAssertThrowsError(try link.read(at: 0, length: 10))
        XCTAssertTrue(link.gone)
        XCTAssertTrue(link.barred)
        server.close()
    }

    /** Whoever waits is let go at once, however early or late that comes. */
    func testClosingOrHurryingNeverLeavesAReaderWaiting() throws {
        let server = try MockRangeServer(file: Data(count: 1000)) { _, _ in
            Thread.sleep(forTimeInterval: 1.5)
            return nil
        }
        defer { server.close() }
        for wait in [0, 0, 0.0002, 0.001, 0.005, 0.05] {
            for closes in [true, false] {
                let link = BorrowLink(url: URL(string: server.url)!, allowPrivate: true)
                let done = expectation(description: "let go after \(wait)")
                Thread {
                    do { _ = try link.read(at: 0, length: 10) } catch { XCTAssertTrue(error is BorrowStopped) }
                    done.fulfill()
                }.start()
                Thread.sleep(forTimeInterval: wait)
                if closes { link.close() } else { link.hurry() }
                self.wait(for: [done], timeout: 1)
                link.close()
            }
        }
    }

    /** What the profile may not play isn't read: not the address, not where it leads, not by the name the server gives it. */
    func testBorrowLinkReadsOnlyWhatThePlayerMayPlay() throws {
        let policy = MediaDestination(["veraAdultTitle": "Arrival"])
        func denied(_ url: String) {
            let link = BorrowLink(url: URL(string: url)!, allowPrivate: true, permits: { policy.permits($0) }, permitsName: { policy.permitsName($0) })
            XCTAssertThrowsError(try link.read(at: 0, length: 10), url) { XCTAssertEqual($0 as? BorrowRefused, .blocked, url) }
            XCTAssertTrue(link.barred, url)
        }
        let file = Data(count: 1000)
        let server = try MockRangeServer(file: file) { path, _ in
            path == "/v" ? MockRangeServer.Response(code: 302, headers: ["Location": "/XXX/movie.mkv"], body: Data()) : nil
        }
        defer { server.close() }
        denied(server.url)
        XCTAssertEqual(server.askedPaths, ["/v"], "where it leads isn't asked, nor is the link tried again")
        denied(server.url.replacingOccurrences(of: "/v", with: "/XXX/movie.mkv"))
        XCTAssertEqual(server.askedPaths, ["/v"])

        let named = try MockRangeServer(file: file) { _, _ in
            MockRangeServer.Response(
                code: 206, headers: ["Content-Range": "bytes 0-9/1000", "Content-Disposition": "attachment; filename=Other.XXX2160p.mkv"], body: Data(count: 10)
            )
        }
        defer { named.close() }
        denied(named.url)
        XCTAssertEqual(named.askedPaths.count, 1)

        // (a stop on the way can name it too)
        let stop = try MockRangeServer(file: file) { path, _ in
            path == "/v" ? MockRangeServer.Response(
                code: 302, headers: ["Location": "/plain.mkv", "Content-Disposition": "attachment; filename=Other.XXX2160p.mkv"], body: Data()
            ) : nil
        }
        defer { stop.close() }
        denied(stop.url)
        XCTAssertEqual(stop.askedPaths, ["/v"])
    }

    /** Each stop on the way is a request of its own for the host. */
    func testRedirectsCountAsRequests() throws {
        let server = try MockRangeServer(file: Data(count: 1000)) { path, _ in
            guard let hop = Int(path.dropFirst(2)) ?? (path == "/v" ? 0 : nil), hop < 4 else { return nil }
            return MockRangeServer.Response(code: 302, headers: ["Location": "/s\(hop + 1)"], body: Data())
        }
        defer { server.close() }
        let pace = BorrowPace { 0 }
        let link = BorrowLink(url: URL(string: server.url)!, allowPrivate: true, pace: { _ in pace })
        _ = try link.read(at: 0, length: 10)
        XCTAssertEqual(server.askedPaths, ["/v", "/s1", "/s2", "/s3", "/s4"])
        XCTAssertEqual(pace.left(), BorrowPace.full - 5 * BorrowPace.one)
        // (it knows the way now)
        _ = try link.read(at: 20, length: 10)
        XCTAssertEqual(pace.left(), BorrowPace.full - 6 * BorrowPace.one)
    }

    /** Without a connection no name can be looked up: that isn't the phone's own network, and it's tried again. */
    func testANameThatIsNotFoundIsNoPrivateAddress() {
        XCTAssertEqual(NetGuard.place("127.0.0.1"), .own)
        XCTAssertEqual(NetGuard.place("nas.local"), .own)
        XCTAssertEqual(NetGuard.place("nothing-here.invalid"), .unknown)
        XCTAssertTrue(NetGuard.isPrivateHost("nothing-here.invalid"))

        let link = BorrowLink(url: URL(string: "https://nothing-here.invalid/v")!, allowPrivate: false)
        let done = expectation(description: "stopped")
        Thread {
            // (waiting for the next try, not refused)
            do { _ = try link.read(at: 0, length: 10) } catch { XCTAssertTrue(error is BorrowStopped, "\(error)") }
            done.fulfill()
        }.start()
        until("it says the server can't be reached") { link.gone }
        link.close()
        wait(for: [done], timeout: 2)
    }

    func testBorrowLinkBlocksPrivateHostByDefaultAndStopsWaitOnClose() throws {
        let blocked = BorrowLink(url: URL(string: "http://127.0.0.1:9/v")!, allowPrivate: false)
        XCTAssertThrowsError(try blocked.read(at: 0, length: 10)) { err in
            XCTAssertTrue(err is BorrowRefused)
        }

        let pace = BorrowPace { 0 }
        while pace.ask() == 0 {}
        let waiting = BorrowLink(url: URL(string: "http://127.0.0.1:9/v")!, allowPrivate: true, pace: { _ in pace })
        let exp = expectation(description: "wait interrupted")
        var caught: Error?
        DispatchQueue.global().async {
            do { _ = try waiting.read(at: 0, length: 10) } catch { caught = error }
            exp.fulfill()
        }
        Thread.sleep(forTimeInterval: 0.1)
        waiting.close()
        wait(for: [exp], timeout: 2)
        XCTAssertTrue(caught is BorrowStopped)
    }

    // MARK: - 5. BorrowTrack + BorrowServer Loopback Streaming

    func testBorrowServerServesHeaderChunksRangesAndRejectsBadToken() throws {
        let (mp4Data, _) = makeSyntheticMp4(moovAfterMdat: true)
        let open = try BorrowFile.open(bytes: MemoryBytes(mp4Data))
        let chunkReader = try open.chunkReader(sound: 1)
        let track = BorrowTrack(reader: chunkReader, format: open.sounds[1], link: nil) { err in
            XCTFail("unexpected loss: \(err)")
        }
        track.start()
        track.prime(timeUs: 0)
        let deadline = Date().addingTimeInterval(3)
        while track.aheadUs(from: 0) < 2_000_000 && Date() < deadline {
            Thread.sleep(forTimeInterval: 0.02)
        }

        let server = try BorrowServer(track: track)
        defer {
            server.close()
            track.close()
        }

        // 1. Valid URL returns full virtual MP4 with Accept-Ranges: bytes.
        let (data, response) = try syncHTTP(url: URL(string: server.url)!, method: "GET", range: nil)
        XCTAssertEqual(response.statusCode, 200)
        XCTAssertEqual(response.value(forHTTPHeaderField: "Accept-Ranges"), "bytes")
        XCTAssertEqual(Int64(data.count), chunkReader.layout.totalSize)

        // 2. Partial Range returns 206 with exact Content-Range.
        let (part, partResp) = try syncHTTP(url: URL(string: server.url)!, method: "GET", range: "bytes=0-15")
        XCTAssertEqual(partResp.statusCode, 206)
        XCTAssertEqual(part.count, 16)
        XCTAssertEqual(part, Data(chunkReader.layout.header.prefix(16)))

        // 3. Wrong token path returns 404.
        let badURL = URL(string: server.url)!.deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("wrong/audio.mp4")
        let (_, notFound) = try syncHTTP(url: badURL, method: "GET", range: nil)
        XCTAssertEqual(notFound.statusCode, 404)

        // 4. Out-of-bounds range returns 416.
        let (_, badRange) = try syncHTTP(url: URL(string: server.url)!, method: "GET", range: "bytes=999999999-")
        XCTAssertEqual(badRange.statusCode, 416)
    }

    /** Sound of ten minutes, two seconds and 1000 bytes a chunk */
    private final class SteadyChunks: BorrowChunkReader {
        let layout: BorrowVirtualLayout
        private let lock = NSLock()
        private var next = 0
        private var _seeks: [Int] = []
        private var _aheads: [Int64] = []
        var seeks: [Int] { lock.withLock { _seeks } }
        var aheads: [Int64] { lock.withLock { _aheads } }

        init(header: Int = 4) {
            let n = 300
            layout = BorrowVirtualLayout(
                fileExtension: "mp4", contentType: "audio/mp4", header: Data(count: header),
                chunkStarts: (0..<n).map { Int64(header + $0 * 1000) }, chunkEnds: (0..<n).map { Int64(header + $0 * 1000 + 1000) },
                chunkTimesUs: (0..<n).map { Int64($0) * 2_000_000 }, totalSize: Int64(header + n * 1000)
            )
        }
        var ended: Bool { lock.withLock { next >= 300 } }
        func seek(chunkIndex: Int) { lock.withLock { next = chunkIndex; _seeks.append(chunkIndex) } }
        func read(aheadMs: Int64, filmBufMs: Int64) throws -> [BorrowVirtualChunk]? {
            lock.withLock {
                _aheads.append(aheadMs)
                guard next < 300, aheadMs < 30_000 else { return nil }
                defer { next += 1 }
                let from = Int64(next) * 2_000_000
                return [BorrowVirtualChunk(index: next, startTimeUs: from, endTimeUs: from + 2_000_000, bytes: Data(repeating: UInt8(next & 0xFF), count: 1000))]
            }
        }
    }

    private func steady() -> (SteadyChunks, BorrowTrack) {
        let reader = SteadyChunks()
        let format = BorrowAudioFormat(lang: "spa", label: nil, codec: "aac", channels: 2, sampleRate: 48_000, commentary: false, notAlone: false, plays: true)
        let track = BorrowTrack(reader: reader, format: format, link: nil) { XCTFail("unexpected loss: \($0)") }
        track.start()
        return (reader, track)
    }

    private func until(_ what: String, _ seconds: Double = 3, _ done: () -> Bool) {
        let end = Date().addingTimeInterval(seconds)
        while !done() && Date() < end { Thread.sleep(forTimeInterval: 0.01) }
        XCTAssertTrue(done(), what)
    }

    /** The player asks for sound further on before the video says it's there: what's ahead counts from there, not from the old place. */
    func testAJumpForwardLoadsFromThere() throws {
        let (reader, track) = steady()
        defer { track.close() }
        track.prime(timeUs: 0)
        until("30 s are there") { track.aheadUs(from: 0) >= 30_000_000 }
        let id = track.claimMediaReader()
        XCTAssertEqual(track.waitForChunk(200, readerId: id)?.index, 200)
        XCTAssertEqual(reader.seeks.last, 200)
        XCTAssertEqual(track.placeUs, 400_000_000)
        until("it goes on loading") { track.aheadUs(from: 400_000_000) >= 30_000_000 }
        // (the video is still said to be at the old place for a moment)
        track.setPlaybackPosition(us: 4_000_000)
        XCTAssertEqual(track.placeUs, 400_000_000)
        track.setPlaybackPosition(us: 400_500_000)
        track.setPlaybackPosition(us: 402_000_000)
        XCTAssertEqual(track.placeUs, 402_000_000)
        // what was loaded from there on is nothing for where it was before
        XCTAssertEqual(track.aheadUs(from: 4_000_000), 0)
    }

    /** The player hung up while it waited: the wait ends, and nothing says that the sound doesn't keep up. */
    func testAWaitEndsWhenThePlayerHangsUp() throws {
        final class Never: BorrowChunkReader {
            let layout: BorrowVirtualLayout
            init(_ layout: BorrowVirtualLayout) { self.layout = layout }
            var ended: Bool { false }
            func seek(chunkIndex: Int) {}
            func read(aheadMs: Int64, filmBufMs: Int64) throws -> [BorrowVirtualChunk]? { nil }
        }
        let format = BorrowAudioFormat(lang: "spa", label: nil, codec: "aac", channels: 2, sampleRate: 48_000, commentary: false, notAlone: false, plays: true)
        let track = BorrowTrack(reader: Never(SteadyChunks().layout), format: format, link: nil) { XCTFail("unexpected loss: \($0)") }
        defer { track.close() }
        track.start()
        let hangsUp = Date().addingTimeInterval(0.6)
        XCTAssertNil(track.waitForChunk(3, readerId: track.claimMediaReader(), still: { Date() < hangsUp }))
        XCTAssertLessThan(Date().timeIntervalSince(hangsUp), 1)
    }

    /** The video says it jumped, but the player goes on asking for the old place: it gets it, and never waits for good. */
    func testWhatThePlayerWaitsForIsLoadedAfterAll() throws {
        for elsewhere in [Int64(500_000_000), 20_000_000] {
            let (reader, track) = steady()
            defer { track.close() }
            track.prime(timeUs: 300_000_000)
            until("sound at the first place") { track.aheadUs(from: 300_000_000) >= 30_000_000 }
            let id = track.claimMediaReader()
            XCTAssertNotNil(track.waitForChunk(150, readerId: id))
            let asks = Date()
            DispatchQueue.global().asyncAfter(deadline: .now() + 0.2) { track.go(timeUs: elsewhere) }
            // (just past what's loaded, so it waits)
            XCTAssertEqual(track.waitForChunk(167, readerId: id)?.index, 167)
            XCTAssertLessThan(Date().timeIntervalSince(asks), 4)
            XCTAssertEqual(reader.seeks.suffix(2), [Int(elsewhere / 2_000_000), 167])
        }
    }

    /** However a jump, a rest and the loader come between each other, a stop never stays: it goes on loading. */
    func testNoStopOutlivesItsJump() throws {
        final class Linked: BorrowChunkReader {
            let steady = SteadyChunks()
            let link: BorrowLink
            init(_ link: BorrowLink) { self.link = link }
            var layout: BorrowVirtualLayout { steady.layout }
            var ended: Bool { steady.ended }
            func seek(chunkIndex: Int) { steady.seek(chunkIndex: chunkIndex) }
            func read(aheadMs: Int64, filmBufMs: Int64) throws -> [BorrowVirtualChunk]? {
                try link.pause(ms: 0)
                // (it never rests, so that it's busy at every moment a jump can come)
                return try steady.read(aheadMs: 0, filmBufMs: filmBufMs)
            }
        }
        let link = BorrowLink(url: URL(string: "https://copy.invalid/v")!, permits: { _ in true }, permitsName: { _ in true })
        let format = BorrowAudioFormat(lang: "spa", label: nil, codec: "aac", channels: 2, sampleRate: 48_000, commentary: false, notAlone: false, plays: true)
        let track = BorrowTrack(reader: Linked(link), format: format, link: link) { XCTFail("unexpected loss: \($0)") }
        defer { track.close() }
        track.start()
        for round in 1...400 {
            let at = Int64(round % 200 + 1) * 2_000_000
            for jump in 1...30 {
                if jump % 7 == 0 { track.rest() }
                track.prime(timeUs: Int64((round * 31 + jump * 37) % 250) * 2_000_000)
            }
            track.prime(timeUs: at)
            until("round \(round)") { track.aheadUs(from: at) >= 4_000_000 }
            if track.aheadUs(from: at) < 4_000_000 { return }
        }
        XCTAssertTrue(track.isPastStart)
        track.prime(timeUs: 0)
        until("back at the start") { track.aheadUs(from: 0) >= 4_000_000 }
        XCTAssertFalse(track.isPastStart)
    }

    /** What stopped loading has nothing left to play, also when it had been loaded to the end. */
    func testAClosedTrackHasNothingAhead() throws {
        let (_, track) = steady()
        track.prime(timeUs: 590_000_000)
        until("loaded to the end") { track.aheadUs(from: 590_000_000) >= 86_400_000_000 }
        track.close()
        XCTAssertEqual(track.aheadUs(from: 590_000_000), 0)
        XCTAssertFalse(track.starving)
    }

    /** The player still says the old place for a moment after a jump back: nothing is thrown away for it. */
    func testAJumpBackLoadsFromThere() throws {
        let (reader, track) = steady()
        defer { track.close() }
        track.prime(timeUs: 500_000_000)
        until("sound at the first place") { track.aheadUs(from: 500_000_000) >= 30_000_000 }
        track.go(timeUs: 300_000_000)
        track.setPlaybackPosition(us: 500_500_000)
        XCTAssertEqual(track.placeUs, 300_000_000)
        until("sound at the second") { track.aheadUs(from: 300_000_000) >= 30_000_000 }
        XCTAssertEqual(reader.seeks.last, 150)
        track.setPlaybackPosition(us: 300_400_000)
        track.setPlaybackPosition(us: 306_000_000)
        XCTAssertEqual(track.placeUs, 306_000_000)

        XCTAssertTrue(BorrowRules.stale(placeUs: 500_000_000, soughtUs: 300_000_000, sinceMs: 100))
        XCTAssertFalse(BorrowRules.stale(placeUs: 302_000_000, soughtUs: 300_000_000, sinceMs: 100))
        // (the player went somewhere else after all)
        XCTAssertFalse(BorrowRules.stale(placeUs: 500_000_000, soughtUs: 300_000_000, sinceMs: 5_000))
    }

    /** A jump while the start of the file is read: it's read after that, and nothing that's there twice. */
    func testTheStartOfTheFileIsReadAfterAll() throws {
        final class Stops: BorrowChunkReader {
            let inner = SteadyChunks()
            var left = 2
            var layout: BorrowVirtualLayout { inner.layout }
            var ended: Bool { inner.ended }
            func seek(chunkIndex: Int) { inner.seek(chunkIndex: chunkIndex) }
            func read(aheadMs: Int64, filmBufMs: Int64) throws -> [BorrowVirtualChunk]? {
                if inner.seeks.last == 0, left > 0 {
                    left -= 1
                    if left == 1 { throw BorrowStopped() }
                    throw BorrowIOError("the connection was lost")
                }
                return try inner.read(aheadMs: aheadMs, filmBufMs: filmBufMs)
            }
        }
        let reader = Stops()
        let format = BorrowAudioFormat(lang: "spa", label: nil, codec: "aac", channels: 2, sampleRate: 48_000, commentary: false, notAlone: false, plays: true)
        let track = BorrowTrack(reader: reader, format: format, link: nil) { XCTFail("unexpected loss: \($0)") }
        track.start()
        defer { track.close() }
        track.prime(timeUs: 400_000_000)
        until("the start of the file") { track.cachedChunk0() != nil }
        until("sound for where the video is") { track.aheadUs(from: 400_000_000) >= 30_000_000 }
        // stopped, lost, then the sound itself, the start, and on from what was there
        XCTAssertEqual(reader.inner.seeks, [0, 0, 200, 0, 201])
    }

    /** A player that opens the file looks at its start first. That doesn't cost what was loaded for where the video is. */
    func testLookingAtTheStartOfTheFileKeepsWhatIsLoaded() throws {
        let (reader, track) = steady()
        let server = try BorrowServer(track: track)
        defer {
            server.close()
            track.close()
        }
        track.prime(timeUs: 400_000_000)
        until("sound for where the video is") { track.aheadUs(from: 400_000_000) >= 8_000_000 && track.cachedChunk0() != nil }
        let seeks = reader.seeks
        let start = Thread {
            // (asks for all of it, and hangs up once it has seen the first chunk)
            var request = URLRequest(url: URL(string: server.url)!)
            request.timeoutInterval = 0.4
            URLSession.shared.dataTask(with: request).resume()
        }
        start.start()
        Thread.sleep(forTimeInterval: 0.2)
        let (part, answer) = try syncHTTP(url: URL(string: server.url)!, method: "GET", range: "bytes=200004-201003")
        XCTAssertEqual(answer.statusCode, 206)
        XCTAssertEqual(part, Data(repeating: 200, count: 1000))
        Thread.sleep(forTimeInterval: 0.5)
        XCTAssertEqual(reader.seeks, seeks, "nothing was loaded anew")
    }

    /** Opened, read from and closed at any moment, by several at once: no socket is closed twice, and it's over every time. */
    func testTheServerClosesWhileItIsReadFrom() throws {
        for round in 0..<20 {
            let (_, track) = steady()
            track.prime(timeUs: 0)
            let server = try BorrowServer(track: track)
            let url = URL(string: server.url)!
            let group = DispatchGroup()
            for _ in 0..<4 {
                group.enter()
                URLSession.shared.dataTask(with: url) { _, _, _ in group.leave() }.resume()
            }
            Thread.sleep(forTimeInterval: Double(round) * 0.002)
            server.close()
            track.close()
            XCTAssertEqual(group.wait(timeout: .now() + 5), .success, "round \(round)")
        }
    }

    func testBorrowTrackReportsLossOnceOnRefused() {
        final class FailingChunkReader: BorrowChunkReader {
            let layout = BorrowVirtualLayout(
                fileExtension: "mkv",
                contentType: "video/x-matroska",
                header: Data([0x1A, 0x45, 0xDF, 0xA3]),
                chunkStarts: [4],
                chunkEnds: [104],
                chunkTimesUs: [0],
                totalSize: 104
            )
            var ended = false
            func seek(chunkIndex: Int) {}
            func read(aheadMs: Int64, filmBufMs: Int64) throws -> [BorrowVirtualChunk]? {
                throw BorrowRefused("no")
            }
        }

        let lock = NSLock()
        var lostCount = 0
        let exp = expectation(description: "lost called")
        let fmt = BorrowAudioFormat(lang: "spa", label: nil, codec: "aac", channels: 2, sampleRate: 48_000, commentary: false, notAlone: false, plays: true)
        let track = BorrowTrack(reader: FailingChunkReader(), format: fmt, link: nil) { _ in
            lock.lock()
            lostCount += 1
            let n = lostCount
            lock.unlock()
            if n == 1 { exp.fulfill() }
        }
        track.start()
        track.go(timeUs: 0)
        wait(for: [exp], timeout: 3)
        track.go(timeUs: 5_000_000)
        Thread.sleep(forTimeInterval: 0.05)
        XCTAssertEqual(lostCount, 1)
        XCTAssertTrue(track.over)
    }

    // MARK: - Synthetic container builders for deterministic unit tests

    private final class VirtualLayoutBytes: BorrowBytes {
        let layout: BorrowVirtualLayout
        let chunks: [Int: BorrowVirtualChunk]
        var size: Int64 { layout.totalSize }

        init(layout: BorrowVirtualLayout, chunks: [Int: BorrowVirtualChunk]) {
            self.layout = layout
            self.chunks = chunks
        }

        func read(pieces: [BorrowPiece]) throws -> [Data] {
            pieces.map { piece in
                var out = Data(capacity: piece.length)
                var pos = piece.at
                let end = min(piece.end, layout.totalSize)
                while pos < end {
                    if pos < Int64(layout.header.count) {
                        let stop = min(end, Int64(layout.header.count))
                        out.append(layout.header[Int(pos)..<Int(stop)])
                        pos = stop
                    } else if let idx = layout.chunkIndex(forOffset: pos), let chunk = chunks[idx] {
                        let cStart = layout.chunkStarts[idx]
                        let cEnd = layout.chunkEnds[idx]
                        let stop = min(end, cEnd)
                        let rel = pos - cStart
                        let dataLen = Int64(chunk.bytes.count)
                        if rel < dataLen {
                            let n = Int(min(dataLen - rel, stop - pos))
                            out.append(chunk.bytes[Int(rel)..<(Int(rel) + n)])
                            pos += Int64(n)
                        } else {
                            let n = Int(stop - pos)
                            out.append(Data(count: n))
                            pos += Int64(n)
                        }
                    } else {
                        break
                    }
                }
                return out
            }
        }
    }

    private func ebmlElem(_ id: [UInt8], _ payload: [UInt8]) -> [UInt8] {
        let len = payload.count
        let vint: [UInt8]
        if len < 127 {
            vint = [UInt8(0x80 | len)]
        } else if len < 16383 {
            vint = [UInt8(0x40 | (len >> 8)), UInt8(len & 0xFF)]
        } else {
            vint = [0x10, UInt8((len >> 16) & 0xFF), UInt8((len >> 8) & 0xFF), UInt8(len & 0xFF)]
        }
        return id + vint + payload
    }

    private func ebmlUInt(_ v: UInt64) -> [UInt8] {
        if v == 0 { return [0] }
        var out: [UInt8] = []
        var x = v
        while x > 0 { out.append(UInt8(x & 0xFF)); x >>= 8 }
        return out.reversed()
    }

    private func ebmlFloat64(_ v: Double) -> [UInt8] {
        var be = v.bitPattern.bigEndian
        return withUnsafeBytes(of: &be) { Array($0) }
    }

    /** [cueEvery]: the index names one cluster in this many. [picture]: bytes of each frame. */
    private func makeSyntheticMkv(cuesAtEnd: Bool, cueEvery: Int = 1, picture: Int = 64) -> (Data, [BorrowSample]) {
        let ebmlHeader = ebmlElem([0x1A, 0x45, 0xDF, 0xA3],
                                  ebmlElem([0x42, 0x82], Array("matroska".utf8)))
        let infoPayload = ebmlElem([0x2A, 0xD7, 0xB1], ebmlUInt(1_000_000))
            + ebmlElem([0x44, 0x89], ebmlFloat64(10_000.0))
        let info = ebmlElem([0x15, 0x49, 0xA9, 0x66], infoPayload)

        let audio48kStereo = ebmlElem([0xE1], ebmlElem([0xB5], ebmlFloat64(48_000)) + ebmlElem([0x9F], [2]))
        let audio48k51 = ebmlElem([0xE1], ebmlElem([0xB5], ebmlFloat64(48_000)) + ebmlElem([0x9F], [6]))

        let track1 = ebmlElem([0xAE],
                              ebmlElem([0xD7], [1])
                                + ebmlElem([0x83], [2])
                                + ebmlElem([0x86], Array("A_AAC".utf8))
                                + audio48kStereo)

        let headerStrip = ebmlElem([0x6D, 0x80],
                                   ebmlElem([0x62, 0x40],
                                            ebmlElem([0x50, 0x34],
                                                     ebmlElem([0x42, 0x54], [3])
                                                       + ebmlElem([0x42, 0x55], [0x0B, 0x77]))))
        let track2 = ebmlElem([0xAE],
                              ebmlElem([0xD7], [2])
                                + ebmlElem([0x83], [2])
                                + ebmlElem([0x86], Array("A_AC3".utf8))
                                + ebmlElem([0x22, 0xB5, 0x9C], Array("spa".utf8))
                                + ebmlElem([0x53, 0x6E], Array("Español (Latinoamérica)".utf8))
                                + audio48k51
                                + headerStrip)

        let track3 = ebmlElem([0xAE],
                              ebmlElem([0xD7], [3])
                                + ebmlElem([0x83], [2])
                                + ebmlElem([0x86], Array("A_TRUEHD".utf8))
                                + ebmlElem([0x22, 0xB5, 0x9C], Array("eng".utf8))
                                + audio48k51)

        let tracks = ebmlElem([0x16, 0x54, 0xAE, 0x6B], track1 + track2 + track3)

        // Build 5 clusters (0s, 2s, 4s, 6s, 8s) with interleaved video (track 4) and audio (track 1 & 2).
        var clusters: [[UInt8]] = []
        var expected: [BorrowSample] = []
        for c in 0..<5 {
            let baseMs = c * 2000
            var body = ebmlElem([0xE7], ebmlUInt(UInt64(baseMs)))
            for s in 0..<4 {
                let relMs = UInt16(s * 500)
                let relHi = UInt8(relMs >> 8)
                let relLo = UInt8(relMs & 0xFF)
                // Fake video frame (track 4)
                body += ebmlElem([0xA3], [0x84, relHi, relLo, 0x80] + [UInt8](repeating: 0xAA, count: picture))
                // Track 1 (English AAC)
                body += ebmlElem([0xA3], [0x81, relHi, relLo, 0x80, UInt8(c), UInt8(s)])
                // Track 2 (Spanish AC-3, stripped of 0x0B 0x77)
                let rawPayload: [UInt8] = [0x10 + UInt8(c), 0x20 + UInt8(s), 0x33, 0x44]
                body += ebmlElem([0xA3], [0x82, relHi, relLo, 0x80] + rawPayload)
                expected.append(BorrowSample(timeUs: Int64(baseMs + s * 500) * 1000, data: Data([0x0B, 0x77] + rawPayload)))
            }
            clusters.append(ebmlElem([0x1F, 0x43, 0xB6, 0x75], body))
        }

        func makeCues(clusterOffsets: [UInt64]) -> [UInt8] {
            var body: [UInt8] = []
            for (i, pos) in clusterOffsets.enumerated() where i % cueEvery == 0 || i == clusterOffsets.count - 1 {
                let tp = ebmlElem([0xB7], ebmlElem([0xF7], [4]) + ebmlElem([0xF1], u32BE(UInt32(pos))))
                let cp = ebmlElem([0xBB], ebmlElem([0xB3], ebmlUInt(UInt64(i * 2000))) + tp)
                body += cp
            }
            return ebmlElem([0x1C, 0x53, 0xBB, 0x6B], body)
        }

        let segBody: [UInt8]
        if cuesAtEnd {
            let seekEntrySizePlaceholder = ebmlElem([0x11, 0x4D, 0x9B, 0x74],
                                                    ebmlElem([0x4D, 0xBB],
                                                             ebmlElem([0x53, 0xAB], [0x1C, 0x53, 0xBB, 0x6B])
                                                               + ebmlElem([0x53, 0xAC], [0, 0, 0, 0])))
            let clusterBase = seekEntrySizePlaceholder.count + info.count + tracks.count
            var offsets: [UInt64] = []
            var cur = clusterBase
            for cl in clusters {
                offsets.append(UInt64(cur))
                cur += cl.count
            }
            let seekHead = ebmlElem([0x11, 0x4D, 0x9B, 0x74],
                                    ebmlElem([0x4D, 0xBB],
                                             ebmlElem([0x53, 0xAB], [0x1C, 0x53, 0xBB, 0x6B])
                                               + ebmlElem([0x53, 0xAC], u32BE(UInt32(cur)))))
            let cues = makeCues(clusterOffsets: offsets)
            segBody = seekHead + info + tracks + clusters.flatMap { $0 } + cues
        } else {
            // Fixed 4-byte CueClusterPosition keeps Cues byte length invariant across passes.
            let dummy = makeCues(clusterOffsets: [UInt64](repeating: 0, count: clusters.count))
            var offsets: [UInt64] = []
            var cur = info.count + tracks.count + dummy.count
            for cl in clusters {
                offsets.append(UInt64(cur))
                cur += cl.count
            }
            let finalCues = makeCues(clusterOffsets: offsets)
            segBody = info + tracks + finalCues + clusters.flatMap { $0 }
        }

        let segment = [UInt8]([0x18, 0x53, 0x80, 0x67, 0x01, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF, 0xFF]) + segBody
        return (Data(ebmlHeader + segment), expected)
    }

    private func mp4Box(_ type: String, _ payload: [UInt8]) -> [UInt8] {
        var sz = UInt32(8 + payload.count).bigEndian
        let szBytes = withUnsafeBytes(of: &sz) { Array($0) }
        return szBytes + Array(type.utf8.prefix(4)) + payload
    }

    private func u32BE(_ v: UInt32) -> [UInt8] {
        var be = v.bigEndian
        return withUnsafeBytes(of: &be) { Array($0) }
    }

    private func u16BE(_ v: UInt16) -> [UInt8] {
        var be = v.bigEndian
        return withUnsafeBytes(of: &be) { Array($0) }
    }

    private func packIsoLang(_ code: String) -> [UInt8] {
        let chars = Array(code.utf8)
        let v: UInt16 = ((UInt16(chars[0] - 0x60) & 0x1F) << 10)
            | ((UInt16(chars[1] - 0x60) & 0x1F) << 5)
            | (UInt16(chars[2] - 0x60) & 0x1F)
        return u16BE(v)
    }

    private func makeSyntheticMp4(moovAfterMdat: Bool) -> (Data, [BorrowSample]) {
        let ftyp = mp4Box("ftyp", Array("isom".utf8) + u32BE(0) + Array("isom".utf8))
        let mvhd = mp4Box("mvhd",
                          [0, 0, 0, 0] // v0
                            + u32BE(0) + u32BE(0)
                            + u32BE(1000) // timescale
                            + u32BE(6000) // duration = 6s
                            + [UInt8](repeating: 0, count: 80))

        // Build 12 samples (500ms each = 6s) for track 1 (English) and track 2 (French).
        var mdatPayload: [UInt8] = []
        var engRel: [Int] = []
        var fraRel: [Int] = []
        var expectedFra: [BorrowSample] = []

        for i in 0..<12 {
            // Interleave fake video bytes
            mdatPayload += [UInt8](repeating: 0xEE, count: 40)
            engRel.append(mdatPayload.count)
            mdatPayload += [0x01, UInt8(i), 0xAA, 0xBB]
            fraRel.append(mdatPayload.count)
            let fraBytes: [UInt8] = [0x02, UInt8(i), 0xCC, 0xDD, 0xEE, 0xFF]
            mdatPayload += fraBytes
            expectedFra.append(BorrowSample(timeUs: Int64(i) * 500_000, data: Data(fraBytes)))
        }

        func makeAudioTrak(
            fourcc: String,
            channels: UInt16,
            isoLang: String,
            elngTag: String?,
            sampleOffsets: [UInt32],
            sampleSize: UInt32
        ) -> [UInt8] {
            let mdhd = mp4Box("mdhd",
                              [0, 0, 0, 0]
                                + u32BE(0) + u32BE(0)
                                + u32BE(1000) // timescale
                                + u32BE(6000)
                                + packIsoLang(isoLang)
                                + [0, 0])
            let hdlr = mp4Box("hdlr",
                              [0, 0, 0, 0] + u32BE(0)
                                + Array("soun".utf8)
                                + [UInt8](repeating: 0, count: 12)
                                + Array("SoundHandler\0".utf8))
            let sampleEntry = mp4Box(fourcc,
                                     [UInt8](repeating: 0, count: 6)
                                       + u16BE(1) // data_reference_index
                                       + u16BE(0) // version 0
                                       + [UInt8](repeating: 0, count: 6)
                                       + u16BE(channels)
                                       + u16BE(16)
                                       + u32BE(0)
                                       + u32BE(48_000 << 16))
            let stsd = mp4Box("stsd", [0, 0, 0, 0] + u32BE(1) + sampleEntry)
            let stts = mp4Box("stts", [0, 0, 0, 0] + u32BE(1) + u32BE(12) + u32BE(500))
            let stsc = mp4Box("stsc", [0, 0, 0, 0] + u32BE(1) + u32BE(1) + u32BE(1) + u32BE(1))
            let stsz = mp4Box("stsz", [0, 0, 0, 0] + u32BE(sampleSize) + u32BE(12))
            let stco = mp4Box("stco", [0, 0, 0, 0] + u32BE(UInt32(sampleOffsets.count)) + sampleOffsets.flatMap(u32BE))
            let stbl = mp4Box("stbl", stsd + stts + stsc + stsz + stco)
            let minf = mp4Box("minf", stbl)
            let elng = elngTag.map { mp4Box("elng", [0, 0, 0, 0] + Array(($0 + "\0").utf8)) } ?? []
            let mdia = mp4Box("mdia", mdhd + hdlr + elng + minf)
            return mp4Box("trak", mdia)
        }

        func buildMoov(mdatDataStart: Int) -> [UInt8] {
            let t1 = makeAudioTrak(fourcc: "mp4a", channels: 2, isoLang: "eng", elngTag: nil,
                                   sampleOffsets: engRel.map { UInt32(mdatDataStart + $0) }, sampleSize: 4)
            let t2 = makeAudioTrak(fourcc: "ac-3", channels: 6, isoLang: "fra", elngTag: "fr-FR",
                                   sampleOffsets: fraRel.map { UInt32(mdatDataStart + $0) }, sampleSize: 6)
            return mp4Box("moov", mvhd + t1 + t2)
        }

        let mdat = mp4Box("mdat", mdatPayload)
        if moovAfterMdat {
            let mdatDataStart = ftyp.count + 8
            let moov = buildMoov(mdatDataStart: mdatDataStart)
            return (Data(ftyp + mdat + moov), expectedFra)
        } else {
            let dummyMoov = buildMoov(mdatDataStart: 0)
            let mdatDataStart = ftyp.count + dummyMoov.count + 8
            let moov = buildMoov(mdatDataStart: mdatDataStart)
            return (Data(ftyp + moov + mdat), expectedFra)
        }
    }

    // MARK: - Minimal POSIX mock range server for BorrowLink tests

    private final class MockRangeServer {
        struct Response {
            let code: Int
            let headers: [String: String]
            let body: Data
        }

        let url: String
        private let file: Data
        private let quoteBoundary: Bool
        private let custom: ((String, String) -> Response?)?
        private let lock = NSLock()
        private var _askedPaths: [String] = []
        private var listenFd: Int32 = -1
        private var closed = false

        var askedPaths: [String] {
            lock.lock()
            defer { lock.unlock() }
            return _askedPaths
        }

        init(file: Data, quoteBoundary: Bool = false, custom: ((String, String) -> Response?)? = nil) throws {
            self.file = file
            self.quoteBoundary = quoteBoundary
            self.custom = custom

            let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
            guard fd >= 0 else { throw NSError(domain: "MockRangeServer", code: 1) }
            var one: Int32 = 1
            _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout<Int32>.size))
            _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
            var addr = sockaddr_in()
            addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
            addr.sin_family = sa_family_t(AF_INET)
            addr.sin_port = 0
            addr.sin_addr = in_addr(s_addr: INADDR_LOOPBACK.bigEndian)
            let b = withUnsafePointer(to: &addr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
                }
            }
            guard b == 0, Darwin.listen(fd, 16) == 0 else {
                Darwin.close(fd)
                throw NSError(domain: "MockRangeServer", code: 2)
            }
            var bound = sockaddr_in()
            var len = socklen_t(MemoryLayout<sockaddr_in>.size)
            _ = withUnsafeMutablePointer(to: &bound) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.getsockname(fd, $0, &len)
                }
            }
            self.listenFd = fd
            self.url = "http://127.0.0.1:\(UInt16(bigEndian: bound.sin_port))/v"
            Thread { [weak self] in self?.loop() }.start()
        }

        deinit { close() }

        func close() {
            lock.lock()
            if closed { lock.unlock(); return }
            closed = true
            let fd = listenFd
            listenFd = -1
            lock.unlock()
            if fd >= 0 {
                _ = Darwin.shutdown(fd, SHUT_RDWR)
                Darwin.close(fd)
            }
        }

        private func loop() {
            while true {
                lock.lock()
                let fd = listenFd
                let stop = closed
                lock.unlock()
                if stop || fd < 0 { return }
                var ca = sockaddr_in()
                var cl = socklen_t(MemoryLayout<sockaddr_in>.size)
                let cfd = withUnsafeMutablePointer(to: &ca) { ptr in
                    ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { Darwin.accept(fd, $0, &cl) }
                }
                if cfd < 0 { if errno == EINTR { continue }; return }
                var one: Int32 = 1
                _ = Darwin.setsockopt(cfd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
                DispatchQueue.global().async { [weak self] in self?.handle(cfd) }
            }
        }

        private func handle(_ cfd: Int32) {
            defer { Darwin.close(cfd) }
            var buf = Data()
            var tmp = [UInt8](repeating: 0, count: 4096)
            let sep = Data([0x0D, 0x0A, 0x0D, 0x0A])
            while buf.count < 32_768 {
                let n = Darwin.recv(cfd, &tmp, tmp.count, 0)
                if n <= 0 { return }
                buf.append(tmp, count: n)
                if buf.range(of: sep) != nil { break }
            }
            guard let text = String(data: buf, encoding: .isoLatin1) else { return }
            let lines = text.components(separatedBy: "\r\n")
            guard let first = lines.first else { return }
            let parts = first.split(separator: " ")
            guard parts.count >= 2 else { return }
            let path = String(parts[1])
            let range = lines.first(where: { $0.lowercased().hasPrefix("range:") })
                .map { String($0.dropFirst(6)).trimmingCharacters(in: .whitespaces) } ?? ""
            lock.lock()
            _askedPaths.append(path)
            lock.unlock()
            let resp = custom?(path, range) ?? Self.makeRangeResponse(file: file, range: range, quoteBoundary: quoteBoundary)
            var head = "HTTP/1.1 \(resp.code) x\r\nContent-Length: \(resp.body.count)\r\nConnection: close\r\n"
            for (k, v) in resp.headers { head += "\(k): \(v)\r\n" }
            head += "\r\n"
            let payload = Data(head.utf8) + resp.body
            payload.withUnsafeBytes { raw in
                guard let base = raw.baseAddress else { return }
                var sent = 0
                while sent < payload.count {
                    let n = Darwin.send(cfd, base.advanced(by: sent), payload.count - sent, 0)
                    if n <= 0 { break }
                    sent += n
                }
            }
        }

        static func makeRangeResponse(file: Data, range: String, quoteBoundary: Bool) -> Response {
            let specs = range.replacingOccurrences(of: "bytes=", with: "").split(separator: ",").map(String.init)
            let ranges: [ClosedRange<Int>] = specs.compactMap { s in
                let p = s.split(separator: "-")
                guard p.count == 2, let a = Int(p[0]), let b = Int(p[1]) else { return nil }
                return a...min(b, file.count - 1)
            }
            if ranges.count == 1, let r = ranges.first {
                return Response(
                    code: 206,
                    headers: ["Content-Range": "bytes \(r.lowerBound)-\(r.upperBound)/\(file.count)"],
                    body: Data(file[r.lowerBound...r.upperBound])
                )
            }
            var body = Data()
            for r in ranges {
                body.append(Data("\r\n--THIS_IS_IT\r\nContent-Type: video/x-matroska\r\nContent-Range: bytes \(r.lowerBound)-\(r.upperBound)/\(file.count)\r\n\r\n".utf8))
                body.append(file[r.lowerBound...r.upperBound])
            }
            body.append(Data("\r\n--THIS_IS_IT--\r\n".utf8))
            let b = quoteBoundary ? "\"THIS_IS_IT\"" : "THIS_IS_IT"
            return Response(code: 206, headers: ["Content-Type": "multipart/byteranges; boundary=\(b)"], body: body)
        }
    }

    private func syncHTTP(url: URL, method: String, range: String?) throws -> (Data, HTTPURLResponse) {
        var req = URLRequest(url: url)
        req.httpMethod = method
        if let range { req.setValue(range, forHTTPHeaderField: "Range") }
        let sem = DispatchSemaphore(value: 0)
        var result: Result<(Data, HTTPURLResponse), Error>?
        URLSession.shared.dataTask(with: req) { data, response, error in
            if let error {
                result = .failure(error)
            } else if let http = response as? HTTPURLResponse {
                result = .success((data ?? Data(), http))
            } else {
                result = .failure(NSError(domain: "BorrowAudioTests", code: 1))
            }
            sem.signal()
        }.resume()
        _ = sem.wait(timeout: .now() + 5)
        return try XCTUnwrap(result).get()
    }
}

private extension BorrowLink {
    /** (these are about the reading: any address and name will do) */
    convenience init(url: URL, allowPrivate: Bool, pace: @escaping (String) -> BorrowPace = BorrowPace.of(host:)) {
        self.init(url: url, allowPrivate: allowPrivate, permits: { _ in true }, permitsName: { _ in true }, pace: pace)
    }
}
