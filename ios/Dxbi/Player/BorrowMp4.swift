import Foundation

/**
 * An MP4's index says where every bit of sound is: they're fetched a hundred at a time. Port of Android's
 * `BorrowMp4.kt`, plus a virtual audio-only MP4 builder for `mpv` (reusing the exact original `stsd`/`esds`/
 * `stts`/`stsz`/`elst`/`mdhd` boxes with rewritten `stsc`/`co64` pointing into a contiguous virtual `mdat`).
 */
final class BorrowMp4: BorrowFile {
    /** Where each sample is, how long, and when it plays. */
    struct Table: Sendable {
        let at: [Int64]
        let length: [Int]
        let timeUs: [Int64]
    }

    private struct TrackSource {
        let table: Table
        let rawTrak: [UInt8]
    }

    private let bytes: BorrowBytes
    private let tracks: [TrackSource]
    private let ftyp: [UInt8]
    private let mvhd: [UInt8]

    private init(
        bytes: BorrowBytes,
        durationMs: Int64,
        tracks: [TrackSource],
        sounds: [BorrowAudioFormat],
        ftyp: [UInt8],
        mvhd: [UInt8],
        all: Bool
    ) {
        self.bytes = bytes
        self.tracks = tracks
        self.ftyp = ftyp
        self.mvhd = mvhd
        super.init(durationMs: durationMs, sounds: sounds, all: all)
    }

    override func reader(sound: Int) -> BorrowReader {
        Reader(bytes: bytes, table: tracks[sound].table)
    }

    override func chunkReader(sound: Int) throws -> BorrowChunkReader {
        try ChunkReader(bytes: bytes, ftyp: ftyp, mvhd: mvhd, source: tracks[sound])
    }

    // MARK: - Sample Reader (Android BorrowReader parity)

    final class Reader: BorrowReader {
        private let bytes: BorrowBytes
        private let table: Table
        private var nextIndex = 0

        init(bytes: BorrowBytes, table: Table) {
            self.bytes = bytes
            self.table = table
        }

        var ended: Bool { nextIndex >= table.at.count }

        func seek(timeUs: Int64) {
            nextIndex = BorrowMp4.binarySearchFloor(table.timeUs, timeUs)
        }

        func read(aheadMs: Int64) throws -> [BorrowSample]? {
            if ended || aheadMs >= BorrowMp4.mostMs { return nil }
            var pieces: [BorrowPiece] = []
            let from = nextIndex
            var to = nextIndex
            while to < table.at.count {
                let at = table.at[to]
                let len = table.length[to]
                if let last = pieces.last,
                   at >= last.end,
                   at - last.end <= Int64(BorrowMp4.gapBytes),
                   (at + Int64(len) - last.at) <= Int64(BorrowMp4.mostBytes) {
                    pieces[pieces.count - 1] = BorrowPiece(at: last.at, length: Int(at + Int64(len) - last.at))
                } else {
                    if pieces.count == BorrowRules.sideBySide || (pieces.last != nil && at < pieces.last!.end) {
                        break
                    }
                    pieces.append(BorrowPiece(at: at, length: len))
                }
                to += 1
                if table.timeUs[to - 1] - table.timeUs[from] > BorrowMp4.lotUs { break }
            }
            let got = try bytes.read(pieces: pieces)
            var pieceIdx = 0
            var out: [BorrowSample] = []
            out.reserveCapacity(to - from)
            for i in from..<to {
                while table.at[i] >= pieces[pieceIdx].end { pieceIdx += 1 }
                let start = Int(table.at[i] - pieces[pieceIdx].at)
                let end = start + table.length[i]
                guard start >= 0, end <= got[pieceIdx].count else {
                    throw BorrowRefused("its index goes past its end")
                }
                let base = got[pieceIdx]
                let s = base.startIndex + start
                out.append(BorrowSample(timeUs: table.timeUs[i], data: Data(base[s..<(s + table.length[i])])))
            }
            nextIndex = to
            return out
        }
    }

    // MARK: - Virtual Audio-Only MP4 ChunkReader (feeds `mpv` over loopback HTTP)

    private final class ChunkReader: BorrowChunkReader {
        private static let samplesPerChunk = 50

        private let bytes: BorrowBytes
        private let table: Table
        let layout: BorrowVirtualLayout
        private var nextChunk = 0

        var ended: Bool { nextChunk >= layout.chunkStarts.count }

        init(bytes: BorrowBytes, ftyp: [UInt8], mvhd: [UInt8], source: TrackSource) throws {
            self.bytes = bytes
            self.table = source.table
            self.layout = try BorrowMp4.buildVirtualLayout(
                ftyp: ftyp,
                mvhd: mvhd,
                rawTrak: source.rawTrak,
                table: source.table,
                samplesPerChunk: Self.samplesPerChunk
            )
            guard zip(layout.chunkStarts, layout.chunkEnds).allSatisfy({ $1 - $0 <= BorrowMp4.mostChunk }) else {
                throw BorrowRefused("too much sound in one place")
            }
        }

        func seek(chunkIndex: Int) {
            nextChunk = max(0, min(chunkIndex, layout.chunkStarts.count))
        }

        func read(aheadMs: Int64, filmBufMs: Int64) throws -> [BorrowVirtualChunk]? {
            // (the film comes first, as in an MKV)
            if ended || aheadMs >= min(BorrowMp4.mostMs, BorrowRules.restAt(filmBufMs: filmBufMs)) { return nil }
            let count = table.at.count
            let startChunk = nextChunk
            let firstSample = startChunk * Self.samplesPerChunk
            var endChunk = startChunk
            var pieces: [BorrowPiece] = []

            // Plan whole chunks up to one batch of <= 100 range pieces and <= 60s.
            while endChunk < layout.chunkStarts.count {
                if endChunk > startChunk, layout.chunkEnds[endChunk] - layout.chunkStarts[startChunk] > BorrowMp4.lotBytes { break }
                let sFrom = endChunk * Self.samplesPerChunk
                let sTo = min(sFrom + Self.samplesPerChunk, count)
                var candidatePieces = pieces
                var fits = true
                for i in sFrom..<sTo {
                    let at = table.at[i]
                    let len = table.length[i]
                    if let last = candidatePieces.last,
                       at >= last.end,
                       at - last.end <= Int64(BorrowMp4.gapBytes),
                       (at + Int64(len) - last.at) <= Int64(BorrowMp4.mostBytes) {
                        candidatePieces[candidatePieces.count - 1] = BorrowPiece(at: last.at, length: Int(at + Int64(len) - last.at))
                    } else {
                        if candidatePieces.count == BorrowRules.sideBySide || (candidatePieces.last != nil && at < candidatePieces.last!.end) {
                            fits = false
                            break
                        }
                        candidatePieces.append(BorrowPiece(at: at, length: len))
                    }
                }
                if !fits {
                    if endChunk == startChunk {
                        // One chunk spans non-monotonic or >100 disjoint remote pieces: read that single chunk in sub-batches.
                        let chunk = try readSingleChunk(chunkIndex: startChunk)
                        nextChunk = startChunk + 1
                        return [chunk]
                    }
                    break
                }
                pieces = candidatePieces
                endChunk += 1
                if table.timeUs[sTo - 1] - table.timeUs[firstSample] > BorrowMp4.lotUs { break }
            }

            let got = try bytes.read(pieces: pieces)
            var pieceIdx = 0
            var out: [BorrowVirtualChunk] = []
            out.reserveCapacity(endChunk - startChunk)

            for c in startChunk..<endChunk {
                let sFrom = c * Self.samplesPerChunk
                let sTo = min(sFrom + Self.samplesPerChunk, count)
                let totalLen = Int(layout.chunkEnds[c] - layout.chunkStarts[c])
                var chunkData = Data(capacity: totalLen)
                for i in sFrom..<sTo {
                    while table.at[i] >= pieces[pieceIdx].end { pieceIdx += 1 }
                    let start = Int(table.at[i] - pieces[pieceIdx].at)
                    let end = start + table.length[i]
                    guard start >= 0, end <= got[pieceIdx].count else {
                        throw BorrowRefused("its index goes past its end")
                    }
                    let base = got[pieceIdx]
                    let s = base.startIndex + start
                    chunkData.append(base[s..<(s + table.length[i])])
                }
                out.append(BorrowVirtualChunk(
                    index: c,
                    startTimeUs: table.timeUs[sFrom],
                    endTimeUs: table.timeUs[sTo - 1],
                    bytes: chunkData
                ))
            }
            nextChunk = endChunk
            return out
        }

        private func readSingleChunk(chunkIndex: Int) throws -> BorrowVirtualChunk {
            let count = table.at.count
            let sFrom = chunkIndex * Self.samplesPerChunk
            let sTo = min(sFrom + Self.samplesPerChunk, count)
            var chunkData = Data(capacity: Int(layout.chunkEnds[chunkIndex] - layout.chunkStarts[chunkIndex]))
            var i = sFrom
            while i < sTo {
                var pieces: [BorrowPiece] = []
                let batchStart = i
                while i < sTo {
                    let at = table.at[i]
                    let len = table.length[i]
                    if let last = pieces.last,
                       at >= last.end,
                       at - last.end <= Int64(BorrowMp4.gapBytes),
                       (at + Int64(len) - last.at) <= Int64(BorrowMp4.mostBytes) {
                        pieces[pieces.count - 1] = BorrowPiece(at: last.at, length: Int(at + Int64(len) - last.at))
                    } else {
                        if pieces.count == BorrowRules.sideBySide || (pieces.last != nil && at < pieces.last!.end) { break }
                        pieces.append(BorrowPiece(at: at, length: len))
                    }
                    i += 1
                }
                let got = try bytes.read(pieces: pieces)
                var p = 0
                for j in batchStart..<i {
                    while table.at[j] >= pieces[p].end { p += 1 }
                    let start = Int(table.at[j] - pieces[p].at)
                    let end = start + table.length[j]
                    guard start >= 0, end <= got[p].count else {
                        throw BorrowRefused("its index goes past its end")
                    }
                    let base = got[p]
                    let s = base.startIndex + start
                    chunkData.append(base[s..<(s + table.length[j])])
                }
            }
            return BorrowVirtualChunk(
                index: chunkIndex,
                startTimeUs: table.timeUs[sFrom],
                endTimeUs: table.timeUs[sTo - 1],
                bytes: chunkData
            )
        }
    }

    // MARK: - Virtual MP4 construction

    static func buildVirtualLayout(
        ftyp: [UInt8],
        mvhd: [UInt8],
        rawTrak: [UInt8],
        table: Table,
        samplesPerChunk: Int = 50
    ) throws -> BorrowVirtualLayout {
        let count = table.at.count
        guard count > 0 else { throw BorrowRefused("no audio samples") }
        let numChunks = (count + samplesPerChunk - 1) / samplesPerChunk

        // Build prefix sums of sample sizes.
        var prefix = [Int64](repeating: 0, count: count + 1)
        for i in 0..<count {
            prefix[i + 1] = prefix[i] + Int64(table.length[i])
        }
        let totalAudioBytes = prefix[count]

        // Build new stsc box (1 or 2 entries).
        var stscEntries: [(firstChunk: UInt32, perChunk: UInt32)] = []
        let fullChunks = count / samplesPerChunk
        let rem = count % samplesPerChunk
        if fullChunks > 0 {
            stscEntries.append((1, UInt32(samplesPerChunk)))
            if rem > 0 {
                stscEntries.append((UInt32(fullChunks + 1), UInt32(rem)))
            }
        } else {
            stscEntries.append((1, UInt32(rem)))
        }
        var stscPayload = Data(capacity: 8 + stscEntries.count * 12)
        appendUInt32BE(&stscPayload, 0) // version + flags
        appendUInt32BE(&stscPayload, UInt32(stscEntries.count))
        for e in stscEntries {
            appendUInt32BE(&stscPayload, e.firstChunk)
            appendUInt32BE(&stscPayload, e.perChunk)
            appendUInt32BE(&stscPayload, 1) // sample_description_index
        }
        let newStsc = makeBox(type: "stsc", payload: stscPayload)

        // Two-pass co64: build with zero offsets to learn exact header size, then rebuild with final mdat offsets.
        func makeCo64(baseOffset: Int64) -> Data {
            var payload = Data(capacity: 8 + numChunks * 8)
            appendUInt32BE(&payload, 0) // version + flags
            appendUInt32BE(&payload, UInt32(numChunks))
            for c in 0..<numChunks {
                appendUInt64BE(&payload, UInt64(baseOffset + prefix[c * samplesPerChunk]))
            }
            return makeBox(type: "co64", payload: payload)
        }

        let placeholderCo64 = makeCo64(baseOffset: 0)
        let placeholderTrak = try rewriteTrak(rawTrak, newStsc: newStsc, newCo64: placeholderCo64)
        let placeholderMoov = makeBox(type: "moov", payload: Data(mvhd) + placeholderTrak)
        let mdatDataOffset = Int64(ftyp.count + placeholderMoov.count + 16)

        let finalCo64 = makeCo64(baseOffset: mdatDataOffset)
        let finalTrak = try rewriteTrak(rawTrak, newStsc: newStsc, newCo64: finalCo64)
        let finalMoov = makeBox(type: "moov", payload: Data(mvhd) + finalTrak)
        assert(finalMoov.count == placeholderMoov.count)

        var header = Data(capacity: Int(mdatDataOffset))
        header.append(contentsOf: ftyp)
        header.append(finalMoov)
        // 64-bit mdat header: size=1, "mdat", largesize = 16 + totalAudioBytes
        appendUInt32BE(&header, 1)
        header.append(contentsOf: "mdat".utf8)
        appendUInt64BE(&header, UInt64(16 + totalAudioBytes))

        var chunkStarts: [Int64] = []
        var chunkEnds: [Int64] = []
        var chunkTimesUs: [Int64] = []
        chunkStarts.reserveCapacity(numChunks)
        chunkEnds.reserveCapacity(numChunks)
        chunkTimesUs.reserveCapacity(numChunks)
        for c in 0..<numChunks {
            let sFrom = c * samplesPerChunk
            let sTo = min(sFrom + samplesPerChunk, count)
            chunkStarts.append(mdatDataOffset + prefix[sFrom])
            chunkEnds.append(mdatDataOffset + prefix[sTo])
            chunkTimesUs.append(table.timeUs[sFrom])
        }

        return BorrowVirtualLayout(
            fileExtension: "mp4",
            contentType: "audio/mp4",
            header: header,
            chunkStarts: chunkStarts,
            chunkEnds: chunkEnds,
            chunkTimesUs: chunkTimesUs,
            totalSize: mdatDataOffset + totalAudioBytes
        )
    }

    private static func rewriteTrak(_ rawTrak: [UInt8], newStsc: Data, newCo64: Data) throws -> Data {
        guard let trakBox = try parseBoxes(rawTrak, from: 0, to: rawTrak.count).first else {
            throw BorrowRefused("a box is broken")
        }
        return try rewriteContainer(rawTrak, box: trakBox) { child in
            guard child.type == "mdia" else { return nil }
            return try rewriteContainer(rawTrak, box: child) { mdiaChild in
                guard mdiaChild.type == "minf" else { return nil }
                return try rewriteContainer(rawTrak, box: mdiaChild) { minfChild in
                    guard minfChild.type == "stbl" else { return nil }
                    var stblPayload = Data()
                    for stblChild in try parseBoxes(rawTrak, from: minfChild.from, to: minfChild.to) {
                        if stblChild.type == "stsc" || stblChild.type == "stco" || stblChild.type == "co64" { continue }
                        stblPayload.append(contentsOf: rawTrak[stblChild.start..<stblChild.to])
                    }
                    stblPayload.append(newStsc)
                    stblPayload.append(newCo64)
                    return makeBox(type: "stbl", payload: stblPayload)
                }
            }
        }
    }

    private static func rewriteContainer(_ b: [UInt8], box: Box, replace: (Box) throws -> Data?) throws -> Data {
        var payload = Data()
        for child in try parseBoxes(b, from: box.from, to: box.to) {
            if let replaced = try replace(child) {
                payload.append(replaced)
            } else {
                payload.append(contentsOf: b[child.start..<child.to])
            }
        }
        return makeBox(type: box.type, payload: payload)
    }

    private static func makeBox(type: String, payload: Data) -> Data {
        var out = Data(capacity: 8 + payload.count)
        appendUInt32BE(&out, UInt32(8 + payload.count))
        out.append(contentsOf: type.utf8.prefix(4))
        out.append(payload)
        return out
    }

    private static func appendUInt32BE(_ data: inout Data, _ value: UInt32) {
        var be = value.bigEndian
        withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
    }

    private static func appendUInt64BE(_ data: inout Data, _ value: UInt64) {
        var be = value.bigEndian
        withUnsafeBytes(of: &be) { data.append(contentsOf: $0) }
    }

    // MARK: - Box parsing & opening

    private static let gapBytes = 120
    private static let mostBytes = 2 << 20
    private static let lotUs: Int64 = 60_000_000
    private static let lotBytes: Int64 = 16 << 20
    /** Fifty sounds, about a second */
    private static let mostChunk: Int64 = 32 << 20
    private static let mostMs: Int64 = 120_000
    private static let mostIndex: Int64 = 24 << 20
    /** For all its tracks: eleven hours of AAC. Uncompressed PCM has a sample per frame/point. */
    private static let mostSamples = 2_000_000

    private struct Box {
        let type: String
        let from: Int
        let to: Int
        let start: Int
    }

    private static func u16(_ b: [UInt8], _ at: Int) throws -> UInt16 {
        guard at >= 0, at + 2 <= b.count else { throw BorrowRefused("a box is broken") }
        return (UInt16(b[at]) << 8) | UInt16(b[at + 1])
    }

    private static func u32(_ b: [UInt8], _ at: Int) throws -> UInt32 {
        guard at >= 0, at + 4 <= b.count else { throw BorrowRefused("a box is broken") }
        return (UInt32(b[at]) << 24) | (UInt32(b[at + 1]) << 16) | (UInt32(b[at + 2]) << 8) | UInt32(b[at + 3])
    }

    private static func i32(_ b: [UInt8], _ at: Int) throws -> Int32 {
        Int32(bitPattern: try u32(b, at))
    }

    private static func u64(_ b: [UInt8], _ at: Int) throws -> UInt64 {
        guard at >= 0, at + 8 <= b.count else { throw BorrowRefused("a box is broken") }
        let hi = UInt64(try u32(b, at))
        let lo = UInt64(try u32(b, at + 4))
        return (hi << 32) | lo
    }

    private static func i64(_ b: [UInt8], _ at: Int) throws -> Int64 {
        Int64(bitPattern: try u64(b, at))
    }

    private static func fourCC(_ b: [UInt8], _ at: Int) throws -> String {
        guard at >= 0, at + 4 <= b.count else { throw BorrowRefused("a box is broken") }
        return String(bytes: b[at..<(at + 4)], encoding: .isoLatin1) ?? ""
    }

    private static func parseBoxes(_ b: [UInt8], from: Int, to: Int) throws -> [Box] {
        var out: [Box] = []
        var at = from
        while at + 8 <= to {
            var size = Int64(try u32(b, at))
            var head = 8
            if size == 1 {
                if at + 16 > to { break }
                let large = try u64(b, at + 8)
                guard large <= UInt64(Int.max) else { throw BorrowRefused("a box is broken") }
                size = Int64(large)
                head = 16
            }
            if size == 0 { size = Int64(to - at) }
            guard size >= Int64(head), size <= Int64(to - at) else {
                throw BorrowRefused("a box is broken")
            }
            out.append(Box(type: try fourCC(b, at + 4), from: at + head, to: at + Int(size), start: at))
            at += Int(size)
        }
        return out
    }

    static func open(bytes: BorrowBytes, head: [UInt8]) throws -> BorrowMp4 {
        guard head.count >= 16 else { throw BorrowRefused("no index") }
        let ftypSize = Int(try u32(head, 0))
        guard ftypSize >= 8, ftypSize <= min(4096, head.count) else { throw BorrowRefused("a box is broken") }
        let ftyp = Array(head[0..<ftypSize])
        let look = BorrowLook(bytes: bytes, head: head)
        var at: Int64 = 0
        var moov: [UInt8]?

        while true {
            try look.step("no index")
            if at >= bytes.size { throw BorrowRefused("no index") }
            let probe = try look.at(at, 16)
            guard probe.count >= 8 else { throw BorrowRefused("no index") }
            var size = Int64(try u32(probe, 0))
            if size == 1 {
                guard probe.count >= 16 else { throw BorrowRefused("no index") }
                let large = try u64(probe, 8)
                guard large <= UInt64(Int64.max) else { throw BorrowRefused("no index") }
                size = Int64(large)
            } else if size == 0 {
                size = bytes.size - at
            }
            if try fourCC(probe, 4) == "moov" {
                guard size >= 16, size <= mostIndex else { throw BorrowRefused("its index is too large") }
                guard size <= bytes.size - at else { throw BorrowRefused("no index") }
                moov = try look.at(at, Int(size))
                break
            }
            guard size >= 8, size < bytes.size - at else { throw BorrowRefused("no index") }
            at += size
        }

        guard let moov else { throw BorrowRefused("no index") }
        return try read(bytes: bytes, ftyp: ftyp, moov: moov)
    }

    private static func read(bytes: BorrowBytes, ftyp: [UInt8], moov: [UInt8]) throws -> BorrowMp4 {
        guard moov.count >= 16 else { throw BorrowRefused("no header") }
        if try u32(moov, 0) == 1 { throw BorrowRefused("its index is too large") }
        let top = try parseBoxes(moov, from: 8, to: moov.count)
        guard let mvhd = top.first(where: { $0.type == "mvhd" }), mvhd.from < mvhd.to else {
            throw BorrowRefused("no header")
        }
        let isLong = moov[mvhd.from] == 1
        let movieScale = max(Int64(1), Int64(try u32(moov, mvhd.from + (isLong ? 20 : 12))))
        let movieLength: Int64 = isLong
            ? Int64(min(try u64(moov, mvhd.from + 24), UInt64(Int64.max)))
            : Int64(try u32(moov, mvhd.from + 16))
        let durationMs = try scaleTime(movieLength, multiplier: 1000, divisor: movieScale)

        var sources: [TrackSource] = []
        var formats: [BorrowAudioFormat] = []
        var spokenCount = 0
        var totalSamples = 0

        for trak in top where trak.type == "trak" {
            func find(_ path: String...) throws -> Box? {
                var cur: Box? = trak
                for type in path {
                    guard let c = cur else { return nil }
                    cur = try parseBoxes(moov, from: c.from, to: c.to).first(where: { $0.type == type })
                }
                return cur
            }

            guard let hdlr = try find("mdia", "hdlr"), hdlr.from + 12 <= hdlr.to else { continue }
            guard try fourCC(moov, hdlr.from + 8) == "soun" else { continue }
            spokenCount += 1

            guard let stblBox = try find("mdia", "minf", "stbl"),
                  let mdhd = try find("mdia", "mdhd") else { continue }
            let stblChildren = try parseBoxes(moov, from: stblBox.from, to: stblBox.to)
            var stbl: [String: Box] = [:]
            for child in stblChildren where stbl[child.type] == nil { stbl[child.type] = child }

            let elst = try find("edts", "elst")
            guard let table = try parseTable(
                b: moov,
                stbl: stbl,
                mdhd: mdhd,
                elst: elst,
                movieScale: movieScale,
                most: mostSamples - totalSamples
            ) else { continue }

            guard let stsd = stbl["stsd"],
                  let format = try parseAudioFormat(
                    b: moov,
                    stsd: stsd,
                    mdhd: mdhd,
                    elng: try find("mdia", "elng"),
                    hdlr: hdlr,
                    udtaName: try find("udta", "name")
                  ) else { continue }

            totalSamples += table.at.count
            sources.append(TrackSource(table: table, rawTrak: Array(moov[trak.start..<trak.to])))
            formats.append(format)
        }

        return BorrowMp4(
            bytes: bytes,
            durationMs: durationMs,
            tracks: sources,
            sounds: formats,
            ftyp: ftyp,
            mvhd: Array(moov[mvhd.start..<mvhd.to]),
            all: formats.count == spokenCount
        )
    }

    private static func parseAudioFormat(
        b: [UInt8],
        stsd: Box,
        mdhd: Box,
        elng: Box?,
        hdlr: Box,
        udtaName: Box?
    ) throws -> BorrowAudioFormat? {
        guard stsd.from + 16 <= stsd.to else { return nil }
        let entryCount = try u32(b, stsd.from + 4)
        guard entryCount >= 1 else { return nil }
        let entryStart = stsd.from + 8
        let entrySize = Int(try u32(b, entryStart))
        guard entrySize >= 36, entryStart + entrySize <= stsd.to else { return nil }
        let fourcc = try fourCC(b, entryStart + 4)
        if fourcc == "enca" { return nil } // Encrypted audio (DRM)

        let version = try u16(b, entryStart + 16)
        let channels = Int(try u16(b, entryStart + 24))
        let sampleRate = Int(try u32(b, entryStart + 32) >> 16)

        // Check child boxes inside AudioSampleEntry for `sinf` (DRM).
        let childStart: Int
        switch version {
        case 1: childStart = entryStart + 52
        case 2: childStart = entryStart + 72
        default: childStart = entryStart + 36
        }
        if childStart + 8 <= entryStart + entrySize {
            if let children = try? parseBoxes(b, from: childStart, to: entryStart + entrySize),
               children.contains(where: { $0.type == "sinf" }) {
                return nil
            }
        }

        let codecInfo = classifyMp4Codec(fourcc)

        // Language: `elng` BCP-47 overrides `mdhd` 15-bit ISO-639-2/T.
        var lang: String? = nil
        if let elng, elng.from + 4 < elng.to {
            let s = readTrimmedString(b, from: elng.from + 4, to: elng.to)
            if !s.isEmpty && s.lowercased() != "und" { lang = s }
        }
        if lang == nil {
            let isLong = mdhd.from < mdhd.to && b[mdhd.from] == 1
            let langOff = mdhd.from + (isLong ? 32 : 20)
            if langOff + 2 <= mdhd.to {
                let raw = try u16(b, langOff)
                let c1 = ((raw >> 10) & 0x1F) + 0x60
                let c2 = ((raw >> 5) & 0x1F) + 0x60
                let c3 = (raw & 0x1F) + 0x60
                if (0x61...0x7A).contains(c1) && (0x61...0x7A).contains(c2) && (0x61...0x7A).contains(c3) {
                    let code = String(bytes: [UInt8(c1), UInt8(c2), UInt8(c3)], encoding: .ascii)
                    if code != "und" { lang = code }
                }
            }
        }

        // Label: `udta/name` else `hdlr` name (ignoring generic muxer names).
        var label: String? = nil
        if let udtaName, udtaName.from < udtaName.to {
            let s = readTrimmedString(b, from: udtaName.from, to: udtaName.to)
            if !s.isEmpty { label = s }
        }
        if label == nil, hdlr.from + 24 < hdlr.to {
            let s = readHdlrName(b, from: hdlr.from + 24, to: hdlr.to)
            let generic: Set<String> = ["soundhandler", "core media audio", "gpac iso audio handler", "audio"]
            if !s.isEmpty && !generic.contains(s.lowercased()) { label = s }
        }

        return BorrowAudioFormat(
            lang: lang,
            label: label,
            codec: codecInfo.codec,
            channels: channels,
            sampleRate: sampleRate,
            commentary: BorrowRules.isCommentaryLabel(label),
            notAlone: codecInfo.notAlone,
            plays: codecInfo.plays
        )
    }

    private static func readTrimmedString(_ b: [UInt8], from: Int, to: Int) -> String {
        var end = to
        while end > from && b[end - 1] == 0 { end -= 1 }
        return String(decoding: b[from..<end], as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    }

    private static func readHdlrName(_ b: [UInt8], from: Int, to: Int) -> String {
        guard from < to else { return "" }
        // QuickTime uses a leading Pascal length byte; ISO BMFF uses a null-terminated UTF-8 string.
        let len = to - from
        if Int(b[from]) == len - 1 && len > 1 && b[from + 1] >= 0x20 {
            return readTrimmedString(b, from: from + 1, to: to)
        }
        return readTrimmedString(b, from: from, to: to)
    }

    private static func classifyMp4Codec(_ fourcc: String) -> (codec: String, plays: Bool, notAlone: Bool) {
        switch fourcc {
        case "mp4a": return ("aac", true, false)
        case "ac-3": return ("ac3", true, false)
        case "ec-3": return ("eac3", true, false)
        case "Opus", "opus": return ("opus", true, false)
        case "fLaC", "flac": return ("flac", true, false)
        case "alac": return ("alac", true, false)
        case ".mp3": return ("mp3", true, false)
        case "dtsc", "dtsh", "dtsl", "dtse", "dtsx": return ("dts", true, false)
        case "mlpa": return ("truehd", false, true)
        case "ac-4": return ("ac4", false, true)
        case "raw ", "twos", "sowt", "lpcm", "in24", "in32", "fl32", "fl64", "ipcm", "fpcm":
            return ("pcm", false, true)
        default:
            return (fourcc.lowercased(), false, false)
        }
    }

    /** nil: empty (fragmented MP4) or malformed table. */
    private static func parseTable(
        b: [UInt8],
        stbl: [String: Box],
        mdhd: Box,
        elst: Box?,
        movieScale: Int64,
        most: Int
    ) throws -> Table? {
        guard let stsz = stbl["stsz"], stsz.from + 12 <= stsz.to else { return nil }
        let each = Int(try u32(b, stsz.from + 4))
        let count = Int(try u32(b, stsz.from + 8))
        guard count > 0, count <= most else { return nil }
        if each == 0 && stsz.from + 12 + 4 * count > stsz.to { return nil }
        var length = [Int](repeating: 0, count: count)
        for i in 0..<count {
            let l = each != 0 ? each : Int(try u32(b, stsz.from + 12 + 4 * i))
            // (nothing can be asked for that has no length)
            if l < 1 || l > (1 << 20) { return nil }
            length[i] = l
        }

        let far = stbl["co64"]
        guard let stco = far ?? stbl["stco"], stco.from + 8 <= stco.to else { return nil }
        let chunks = Int(try u32(b, stco.from + 4))
        let entryWidth = far != nil ? 8 : 4
        guard chunks >= 0, stco.from + 8 + entryWidth * chunks <= stco.to else { return nil }

        guard let stsc = stbl["stsc"], stsc.from + 8 <= stsc.to else { return nil }
        let runs = Int(try u32(b, stsc.from + 4))
        guard runs >= 0, stsc.from + 8 + 12 * runs <= stsc.to else { return nil }

        var at = [Int64](repeating: 0, count: count)
        var sample = 0
        for run in 0..<runs {
            let first = Int(try u32(b, stsc.from + 8 + 12 * run)) - 1
            let per = Int(try u32(b, stsc.from + 12 + 12 * run))
            let end = (run + 1 < runs) ? Int(try u32(b, stsc.from + 20 + 12 * run)) - 1 : chunks
            guard first >= 0, end > first || run + 1 == runs && end == first, per > 0 else { return nil }
            for chunk in first..<max(first, min(end, chunks)) where sample < count {
                var place: Int64 = far != nil
                    ? Int64(min(try u64(b, stco.from + 8 + 8 * chunk), UInt64(Int64.max)))
                    : Int64(try u32(b, stco.from + 8 + 4 * chunk))
                guard place <= BorrowFile.mostSize else { return nil }
                let n = min(per, count - sample)
                for _ in 0..<n {
                    at[sample] = place
                    place += Int64(length[sample])
                    sample += 1
                }
            }
        }
        guard sample == count else { return nil }

        guard mdhd.from < mdhd.to else { return nil }
        let mdhdScaleOff = mdhd.from + (b[mdhd.from] == 1 ? 20 : 12)
        guard mdhdScaleOff + 4 <= mdhd.to else { return nil }
        let scale = max(Int64(1), Int64(try u32(b, mdhdScaleOff)))

        // Edit list (where the track begins: a wait, and what is skipped of its start).
        var shift: Int64 = 0
        if let elst, elst.from + 8 <= elst.to {
            let wide = b[elst.from] == 1
            let step = wide ? 20 : 12
            let entries = Int(try u32(b, elst.from + 4))
            if elst.from + 8 + step * entries <= elst.to {
                for i in 0..<entries {
                    let e = elst.from + 8 + step * i
                    let lasts: Int64 = wide
                        ? Int64(min(try u64(b, e), UInt64(Int64.max)))
                        : Int64(try u32(b, e))
                    let from: Int64 = wide
                        ? try i64(b, e + 8)
                        : Int64(try i32(b, e + 4))
                    guard abs(shift) <= BorrowFile.mostUs else { throw BorrowRefused("a timestamp is broken") }
                    if from == -1 {
                        shift += try scaleTime(lasts, multiplier: 1_000_000, divisor: movieScale)
                    } else {
                        shift -= try scaleTime(from, multiplier: 1_000_000, divisor: scale)
                        break
                    }
                }
            }
        }

        guard let stts = stbl["stts"], stts.from + 8 <= stts.to else { return nil }
        let sttsRuns = Int(try u32(b, stts.from + 4))
        guard sttsRuns >= 0, stts.from + 8 + 8 * sttsRuns <= stts.to else { return nil }
        var timeUs = [Int64](repeating: 0, count: count)
        var t: Int64 = 0
        sample = 0
        for run in 0..<sttsRuns {
            let n = min(Int(try u32(b, stts.from + 8 + 8 * run)), count - sample)
            let lasts = Int64(try u32(b, stts.from + 12 + 8 * run))
            for _ in 0..<n {
                timeUs[sample] = try scaleTime(t, multiplier: 1_000_000, divisor: scale) + shift
                sample += 1
                t += lasts
            }
        }
        guard sample == count else { return nil }
        return Table(at: at, length: length, timeUs: timeUs)
    }

    /** Computes `value * multiplier / divisor` without intermediate Int64 overflow. */
    private static func scaleTime(_ value: Int64, multiplier: Int64, divisor: Int64) throws -> Int64 {
        let d = max(Int64(1), divisor)
        guard abs(Double(value) * Double(multiplier) / Double(d)) <= Double(BorrowFile.mostUs) else {
            throw BorrowRefused("a timestamp is broken")
        }
        let q = value / d
        let r = value % d
        return q &* multiplier &+ (r &* multiplier) / d
    }

    private static func binarySearchFloor(_ values: [Int64], _ target: Int64) -> Int {
        guard !values.isEmpty else { return 0 }
        var lo = 0
        var hi = values.count - 1
        var best = 0
        while lo <= hi {
            let mid = lo + (hi - lo) / 2
            if values[mid] <= target {
                best = mid
                lo = mid + 1
            } else {
                hi = mid - 1
            }
        }
        return best
    }
}
