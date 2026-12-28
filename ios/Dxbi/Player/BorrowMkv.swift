import Foundation

/**
 * An MKV's index only says where its keyframes are. From each, the blocks follow each other, and only the head of one
 * says how long it is: a reader (`Walk`) steps from head to head to find the sound between the pictures. A hundred
 * places are walked side by side, with one request for a step of all of them. Where sound is needed at once, the file
 * is read whole. Port of Android's `BorrowMkv.kt`, plus a virtual audio-only MKV serializer for `mpv`.
 */
final class BorrowMkv: BorrowFile {
    /** [lasts]: duration of one laced frame in ns. [before]: header-stripping bytes prepended to each frame. */
    struct Track: Sendable {
        let number: UInt64
        let lasts: Int64
        let before: Data?
        /** Raw TrackEntry payload with ContentEncodings removed, for building the single-track virtual MKV. */
        let cleanEntryPayload: Data
    }

    private let bytes: BorrowBytes
    private let tracks: [Track]
    private let starts: [Int64]
    private let timesUs: [Int64]
    private let scale: Int64
    private let ebmlHeader: Data
    private let infoPayload: Data

    private init(
        bytes: BorrowBytes,
        durationMs: Int64,
        sounds: [BorrowAudioFormat],
        tracks: [Track],
        starts: [Int64],
        timesUs: [Int64],
        scale: Int64,
        ebmlHeader: Data,
        infoPayload: Data,
        all: Bool
    ) {
        self.bytes = bytes
        self.tracks = tracks
        self.starts = starts
        self.timesUs = timesUs
        self.scale = scale
        self.ebmlHeader = ebmlHeader
        self.infoPayload = infoPayload
        super.init(durationMs: durationMs, sounds: sounds, all: all)
    }

    override func reader(sound: Int) -> BorrowReader {
        Reader(mkv: self, track: tracks[sound])
    }

    override func chunkReader(sound: Int) throws -> BorrowChunkReader {
        try ChunkReader(mkv: self, track: tracks[sound])
    }

    // MARK: - Walk (stepping from block to block inside one cue span)

    /** From one place the index names to the next. [out]: what it found, in order. */
    final class Walk {
        let index: Int
        private var at: Int64
        private let end: Int64
        private let track: Track
        private let scale: Int64
        private var cluster: Int64 = 0
        private var need: Int = 0
        var out: [BorrowSample] = []
        var done: Bool { at >= end }
        /** Some of its sound was handed out: it can't be gone through again. */
        var gave = false

        init(index: Int, at: Int64, end: Int64, track: Track, scale: Int64) {
            self.index = index
            self.at = at
            self.end = end
            self.track = track
            self.scale = scale
        }

        func want(look: Int) -> BorrowPiece {
            let length = min(end - at, Int64(max(need, look)))
            return BorrowPiece(at: at, length: Int(max(0, length)))
        }

        /** [data]: the file from [at] on, or the start of that. */
        func feed(_ data: Data, look: Int) throws {
            let b = [UInt8](data)
            var p = 0
            need = 0

            func lacks(_ length: Int64) throws -> Bool {
                if Int64(p) + length <= Int64(b.count) { return false }
                if at + length > end || length > Int64(BorrowMkv.mostBlock) {
                    throw BorrowRefused("a block is broken")
                }
                need = Int(length)
                return true
            }

            while at < end && p < b.count {
                let id = try BorrowMkv.readId(b, at: p)
                let size = try id.flatMap { try BorrowMkv.readSize(b, at: p + $0.length) }
                guard let id, let size else {
                    if at + Int64(b.count - p) >= end {
                        at = end
                    } else if p == 0 {
                        throw BorrowRefused("a block is broken")
                    }
                    return
                }
                let head = id.length + size.length
                if id.value == BorrowMkv.idCluster || id.value == BorrowMkv.idGroup {
                    at += Int64(head)
                    p += head
                    continue
                }
                if size.value == BorrowMkv.unknown {
                    throw BorrowRefused("a part without a length")
                }
                let whole = Int64(head) + size.value
                switch id.value {
                case BorrowMkv.idTime:
                    if try lacks(whole) { return }
                    let rawCluster = try BorrowMkv.readUInt(b, at: p + head, length: Int(size.value))
                    guard rawCluster <= UInt64(Int64.max / max(1, scale)) else {
                        throw BorrowRefused("a timestamp is broken")
                    }
                    cluster = Int64(rawCluster)
                case BorrowMkv.idSimple, BorrowMkv.idBlock:
                    if try lacks(Int64(head) + min(size.value, 12)) { return }
                    guard let number = try BorrowMkv.readSize(b, at: p + head), number.value >= 0 else {
                        throw BorrowRefused("a block is broken")
                    }
                    if UInt64(number.value) == track.number {
                        if try lacks(whole) {
                            need = Int(min(whole + Int64(look), end - at))
                            return
                        }
                        try parseBlock(b, from: p + head + number.length, to: p + Int(whole))
                    }
                default:
                    break
                }
                at += whole
                if Int64(p) + whole > Int64(b.count) { return }
                p += Int(whole)
            }
        }

        private func parseBlock(_ b: [UInt8], from: Int, to: Int) throws {
            guard from >= 0, to <= b.count, from + 3 <= to else {
                throw BorrowRefused("a block is broken")
            }
            let relRaw = (UInt16(b[from]) << 8) | UInt16(b[from + 1])
            let rel = Int16(bitPattern: relRaw)
            let time = cluster &+ Int64(rel)
            let (scaledTime, timeOverflow) = time.multipliedReportingOverflow(by: scale)
            guard !timeOverflow else { throw BorrowRefused("a timestamp is broken") }
            let first = scaledTime / 1000
            var p = from + 3
            let lacing = (Int(b[from + 2]) >> 1) & 3
            if lacing == 0 {
                addSample(b, timeUs: first, from: p, to: to)
                return
            }
            guard p < to else { throw BorrowRefused("a block is broken") }
            let count = Int(b[p]) + 1
            p += 1
            var lengths = [Int](repeating: 0, count: count)
            switch lacing {
            case 1: // Xiph lacing
                for i in 0..<(count - 1) {
                    var sum = 0
                    while true {
                        guard p < to else { throw BorrowRefused("a block is broken") }
                        let x = Int(b[p])
                        p += 1
                        sum += x
                        if sum > to - from { throw BorrowRefused("a block is broken") }
                        if x != 255 { break }
                    }
                    lengths[i] = sum
                }
            case 2: // Fixed-size lacing
                let bodyLen = to - p
                guard bodyLen >= 0, bodyLen % count == 0 else { throw BorrowRefused("a block is broken") }
                let each = bodyLen / count
                for i in 0..<count { lengths[i] = each }
            case 3: // EBML lacing
                for i in 0..<(count - 1) {
                    guard let x = try BorrowMkv.readSize(b, at: p), x.value != BorrowMkv.unknown else {
                        throw BorrowRefused("a block is broken")
                    }
                    p += x.length
                    let len: Int64
                    if i == 0 {
                        len = x.value
                    } else {
                        let bias = (Int64(1) << (7 * x.length - 1)) - 1
                        len = Int64(lengths[i - 1]) + (x.value - bias)
                    }
                    guard len >= 0, len <= Int64(to - from) else { throw BorrowRefused("a block is broken") }
                    lengths[i] = Int(len)
                }
            default:
                throw BorrowRefused("a block is broken")
            }
            if lacing != 2 {
                let prefixSum = lengths.dropLast().reduce(0, +)
                lengths[count - 1] = (to - p) - prefixSum
            }
            for (i, length) in lengths.enumerated() {
                guard length >= 0, p + length <= to else { throw BorrowRefused("a block is broken") }
                let (stepNs, stepOverflow) = Int64(i).multipliedReportingOverflow(by: track.lasts)
                guard !stepOverflow else { throw BorrowRefused("a timestamp is broken") }
                addSample(b, timeUs: first + stepNs / 1000, from: p, to: p + length)
                p += length
            }
        }

        private func addSample(_ b: [UInt8], timeUs: Int64, from: Int, to: Int) {
            if let before = track.before, !before.isEmpty {
                var data = Data(capacity: before.count + (to - from))
                data.append(before)
                data.append(contentsOf: b[from..<to])
                out.append(BorrowSample(timeUs: timeUs, data: data))
            } else {
                out.append(BorrowSample(timeUs: timeUs, data: Data(b[from..<to])))
            }
        }
    }

    // MARK: - Sample Reader (Android BorrowReader parity)

    private final class Reader: BorrowReader {
        private let mkv: BorrowMkv
        private let track: Track
        private var walks: [Walk] = []
        private var nextIndex = 0
        private var count: Int64 = 0
        private var totalBytes: Int64 = 0
        private var spanUs: Int64 = 0
        private var lastUs: Int64 = -1

        init(mkv: BorrowMkv, track: Track) {
            self.mkv = mkv
            self.track = track
        }

        var ended: Bool { walks.isEmpty && nextIndex >= mkv.starts.count }

        func seek(timeUs: Int64) {
            let target = timeUs - BorrowMkv.beforeUs
            var to = BorrowMkv.binarySearchFloor(mkv.timesUs, target)
            while to > 0 && mkv.starts[to] == mkv.starts[to - 1] { to -= 1 }
            if let first = walks.first, let last = walks.last, to >= first.index && to <= last.index {
                while let f = walks.first, f.index < to { walks.removeFirst() }
                if !walks.isEmpty && walks[0].gave {
                    walks[0] = makeWalk(to)
                }
            } else {
                walks.removeAll(keepingCapacity: true)
                nextIndex = to
            }
            lastUs = -1
        }

        private func makeWalk(_ i: Int) -> Walk {
            let end = i + 1 < mkv.starts.count ? mkv.starts[i + 1] : mkv.bytes.size
            return Walk(index: i, at: mkv.starts[i], end: end, track: track, scale: mkv.scale)
        }

        private func look() -> Int {
            let each = count == 0 ? 0 : Int(totalBytes / count)
            return (1...BorrowMkv.shortSample).contains(each) ? each + BorrowMkv.blockHead : BorrowMkv.blockHead
        }

        private func lotMs() -> Int64 {
            let perSec = spanUs < 2_000_000 ? Int64(80_000) : max(1, totalBytes * 1_000_000 / spanUs)
            return min(600_000, max(60_000, BorrowMkv.lotBytes * 1000 / perSec))
        }

        func read(aheadMs: Int64) throws -> [BorrowSample]? {
            switch BorrowRules.next(
                aheadMs: aheadMs,
                lowMs: lotMs() / 2,
                left: mkv.bytes.left,
                open: walks.count,
                more: nextIndex < mkv.starts.count
            ) {
            case .rest:
                return nil
            case .widen:
                let until = mkv.timesUs[nextIndex] + lotMs() * 1000
                while nextIndex < mkv.starts.count && walks.count < BorrowRules.sideBySide
                    && (walks.isEmpty || mkv.timesUs[nextIndex] < until) {
                    walks.append(makeWalk(nextIndex))
                    nextIndex += 1
                }
            case .whole:
                if let first = walks.first {
                    let piece = first.want(look: BorrowMkv.wholeBytes)
                    let data = try mkv.bytes.read(at: piece.at, length: piece.length)
                    try first.feed(data, look: look())
                }
            case .round:
                let l = look()
                var bytesLeft = Int64(BorrowMkv.wholeBytes)
                var open: [Walk] = []
                for w in walks where !w.done {
                    if open.count >= BorrowRules.sideBySide || bytesLeft <= 0 { break }
                    bytesLeft -= Int64(w.want(look: l).length)
                    open.append(w)
                }
                if !open.isEmpty {
                    let pieces = open.map { $0.want(look: l) }
                    let results = try mkv.bytes.read(pieces: pieces)
                    for (i, data) in results.enumerated() {
                        try open[i].feed(data, look: l)
                    }
                }
            }

            var out: [BorrowSample] = []
            while let first = walks.first {
                if !first.out.isEmpty {
                    first.gave = true
                    out.append(contentsOf: first.out)
                    first.out.removeAll(keepingCapacity: true)
                }
                if !first.done { break }
                walks.removeFirst()
            }
            for s in out {
                count += 1
                totalBytes += Int64(s.data.count)
                if lastUs >= 0 && s.timeUs >= lastUs { spanUs += s.timeUs - lastUs }
                lastUs = s.timeUs
            }
            return out
        }
    }

    // MARK: - Virtual Audio-Only MKV ChunkReader (feeds `mpv` over loopback HTTP)

    private final class ChunkReader: BorrowChunkReader {
        private let mkv: BorrowMkv
        private let track: Track
        let layout: BorrowVirtualLayout
        private let slotSizes: [Int64]

        private var walks: [Walk] = []
        private var nextIndex = 0
        private var count: Int64 = 0
        private var totalBytes: Int64 = 0
        private var spanUs: Int64 = 0
        private var lastUs: Int64 = -1

        var ended: Bool { walks.isEmpty && nextIndex >= mkv.starts.count }

        init(mkv: BorrowMkv, track: Track) throws {
            self.mkv = mkv
            self.track = track
            let beforeOverhead = Int64((track.before?.count ?? 0) + 1)
            var sizes: [Int64] = []
            sizes.reserveCapacity(mkv.starts.count)
            for i in 0..<mkv.starts.count {
                let end = i + 1 < mkv.starts.count ? mkv.starts[i + 1] : mkv.bytes.size
                let remoteSpan = max(Int64(0), end - mkv.starts[i])
                // Guaranteed >= serialized audio-only clusters for this cue span (bounded below 64 MiB per slot unless huge).
                let scaled = remoteSpan.multipliedReportingOverflow(by: min(beforeOverhead + 1, 16))
                let raw = scaled.overflow ? Int64(64 << 20) : scaled.partialValue
                let slot = max(Int64(1 << 20), raw + 65_536)
                sizes.append(slot)
            }
            self.slotSizes = sizes
            self.layout = try BorrowMkv.buildVirtualLayout(
                ebmlHeader: mkv.ebmlHeader,
                infoPayload: mkv.infoPayload,
                track: track,
                timesUs: mkv.timesUs,
                scale: mkv.scale,
                slotSizes: sizes
            )
        }

        func seek(chunkIndex: Int) {
            let clamped = max(0, min(chunkIndex, mkv.starts.count))
            if let first = walks.first, let last = walks.last, clamped >= first.index && clamped <= last.index {
                while let f = walks.first, f.index < clamped { walks.removeFirst() }
                if !walks.isEmpty && walks[0].gave {
                    walks[0] = makeWalk(clamped)
                }
            } else {
                walks.removeAll(keepingCapacity: true)
                nextIndex = clamped
            }
            lastUs = -1
        }

        private func makeWalk(_ i: Int) -> Walk {
            let end = i + 1 < mkv.starts.count ? mkv.starts[i + 1] : mkv.bytes.size
            return Walk(index: i, at: mkv.starts[i], end: end, track: track, scale: mkv.scale)
        }

        private func look() -> Int {
            let each = count == 0 ? 0 : Int(totalBytes / count)
            return (1...BorrowMkv.shortSample).contains(each) ? each + BorrowMkv.blockHead : BorrowMkv.blockHead
        }

        private func lotMs() -> Int64 {
            let perSec = spanUs < 2_000_000 ? Int64(80_000) : max(1, totalBytes * 1_000_000 / spanUs)
            return min(600_000, max(60_000, BorrowMkv.lotBytes * 1000 / perSec))
        }

        func read(aheadMs: Int64) throws -> [BorrowVirtualChunk]? {
            switch BorrowRules.next(
                aheadMs: aheadMs,
                lowMs: lotMs() / 2,
                left: mkv.bytes.left,
                open: walks.count,
                more: nextIndex < mkv.starts.count
            ) {
            case .rest:
                return nil
            case .widen:
                let until = mkv.timesUs[nextIndex] + lotMs() * 1000
                while nextIndex < mkv.starts.count && walks.count < BorrowRules.sideBySide
                    && (walks.isEmpty || mkv.timesUs[nextIndex] < until) {
                    walks.append(makeWalk(nextIndex))
                    nextIndex += 1
                }
            case .whole:
                if let first = walks.first {
                    let piece = first.want(look: BorrowMkv.wholeBytes)
                    let data = try mkv.bytes.read(at: piece.at, length: piece.length)
                    try first.feed(data, look: look())
                }
            case .round:
                let l = look()
                var bytesLeft = Int64(BorrowMkv.wholeBytes)
                var open: [Walk] = []
                for w in walks where !w.done {
                    if open.count >= BorrowRules.sideBySide || bytesLeft <= 0 { break }
                    bytesLeft -= Int64(w.want(look: l).length)
                    open.append(w)
                }
                if !open.isEmpty {
                    let pieces = open.map { $0.want(look: l) }
                    let results = try mkv.bytes.read(pieces: pieces)
                    for (i, data) in results.enumerated() {
                        try open[i].feed(data, look: l)
                    }
                }
            }

            var out: [BorrowVirtualChunk] = []
            while let first = walks.first, first.done {
                let samples = first.out
                let idx = first.index
                walks.removeFirst()
                for s in samples {
                    count += 1
                    totalBytes += Int64(s.data.count)
                    if lastUs >= 0 && s.timeUs >= lastUs { spanUs += s.timeUs - lastUs }
                    lastUs = s.timeUs
                }
                let encoded = try BorrowMkv.encodeSlot(
                    samples: samples,
                    cueTimeUs: mkv.timesUs[idx],
                    trackNumber: track.number,
                    scale: mkv.scale,
                    slotSize: slotSizes[idx]
                )
                let startT = samples.first?.timeUs ?? mkv.timesUs[idx]
                let endT = samples.last?.timeUs ?? (idx + 1 < mkv.timesUs.count ? mkv.timesUs[idx + 1] : mkv.durationMs * 1000)
                out.append(BorrowVirtualChunk(index: idx, startTimeUs: startT, endTimeUs: max(startT, endT), bytes: encoded))
            }
            return out
        }
    }

    // MARK: - Virtual MKV header & cluster encoding

    static func buildVirtualLayout(
        ebmlHeader: Data,
        infoPayload: Data,
        track: Track,
        timesUs: [Int64],
        scale: Int64,
        slotSizes: [Int64]
    ) throws -> BorrowVirtualLayout {
        let infoElement = element(id: [0x15, 0x49, 0xA9, 0x66], payload: infoPayload)
        let trackEntryElement = element(id: [0xAE], payload: track.cleanEntryPayload)
        let tracksElement = element(id: [0x16, 0x54, 0xAE, 0x6B], payload: trackEntryElement)

        // Two-pass Cues construction so CueClusterPosition offsets are exact (8-byte CueClusterPosition keeps Cues size fixed).
        let placeholderCues = buildCues(
            timesUs: timesUs,
            scale: scale,
            trackNumber: track.number,
            clusterPositions: [UInt64](repeating: 0, count: timesUs.count)
        )
        let bodyBeforeClusters = Int64(infoElement.count + tracksElement.count + placeholderCues.count)
        let segmentHeaderSize = Int64(4 + 8) // Segment ID (4) + 8-byte VINT size (8)
        let headerSize = Int64(ebmlHeader.count) + segmentHeaderSize + bodyBeforeClusters

        var clusterPositions: [UInt64] = []
        var chunkStarts: [Int64] = []
        var chunkEnds: [Int64] = []
        clusterPositions.reserveCapacity(slotSizes.count)
        chunkStarts.reserveCapacity(slotSizes.count)
        chunkEnds.reserveCapacity(slotSizes.count)

        var segOffset = bodyBeforeClusters
        var fileOffset = headerSize
        for size in slotSizes {
            clusterPositions.append(UInt64(segOffset))
            chunkStarts.append(fileOffset)
            segOffset += size
            fileOffset += size
            chunkEnds.append(fileOffset)
        }

        let cuesElement = buildCues(
            timesUs: timesUs,
            scale: scale,
            trackNumber: track.number,
            clusterPositions: clusterPositions
        )
        assert(cuesElement.count == placeholderCues.count)

        var header = Data(capacity: Int(headerSize))
        header.append(ebmlHeader)
        header.append(contentsOf: [0x18, 0x53, 0x80, 0x67])
        header.append(vint8(UInt64(segOffset)))
        header.append(infoElement)
        header.append(tracksElement)
        header.append(cuesElement)

        return BorrowVirtualLayout(
            fileExtension: "mkv",
            contentType: "video/x-matroska",
            header: header,
            chunkStarts: chunkStarts,
            chunkEnds: chunkEnds,
            chunkTimesUs: timesUs,
            totalSize: fileOffset
        )
    }

    private static func buildCues(
        timesUs: [Int64],
        scale: Int64,
        trackNumber: UInt64,
        clusterPositions: [UInt64]
    ) -> Data {
        let safeScale = max(Int64(1), scale)
        var body = Data()
        body.reserveCapacity(timesUs.count * 28)
        for i in 0..<timesUs.count {
            let tick = UInt64(max(Int64(0), (timesUs[i] * 1000 + safeScale / 2) / safeScale))
            var posBody = Data()
            posBody.append(element(id: [0xF7], payload: uintBytes(trackNumber)))
            // Fixed 8-byte CueClusterPosition so Cues byte length is invariant across passes.
            posBody.append(element(id: [0xF1], payload: fixedUInt64Bytes(clusterPositions[i])))
            var pointBody = Data()
            pointBody.append(element(id: [0xB3], payload: uintBytes(tick)))
            pointBody.append(element(id: [0xB7], payload: posBody))
            body.append(element(id: [0xBB], payload: pointBody))
        }
        return element(id: [0x1C, 0x53, 0xBB, 0x6B], payload: body)
    }

    /** Encodes a slot's samples into Matroska Cluster(s) + an EBML Void header padding the slot to exact `slotSize`. */
    static func encodeSlot(
        samples: [BorrowSample],
        cueTimeUs: Int64,
        trackNumber: UInt64,
        scale: Int64,
        slotSize: Int64
    ) throws -> Data {
        let safeScale = max(Int64(1), scale)
        let trackVint = try encodeVint(trackNumber)

        struct ClusterGroup {
            var baseTick: Int64
            var body: Data
        }

        var groups: [ClusterGroup] = []
        if samples.isEmpty {
            let tick = max(Int64(0), (cueTimeUs * 1000 + safeScale / 2) / safeScale)
            let ts = element(id: [0xE7], payload: uintBytes(UInt64(tick)))
            groups.append(ClusterGroup(baseTick: tick, body: ts))
        } else {
            for s in samples {
                let tick = max(Int64(0), (s.timeUs * 1000 + safeScale / 2) / safeScale)
                if groups.isEmpty || tick < groups[groups.count - 1].baseTick || tick - groups[groups.count - 1].baseTick > 30_000 {
                    let ts = element(id: [0xE7], payload: uintBytes(UInt64(tick)))
                    groups.append(ClusterGroup(baseTick: tick, body: ts))
                }
                let rel = Int16(tick - groups[groups.count - 1].baseTick)
                let relU = UInt16(bitPattern: rel)
                var block = Data(capacity: trackVint.count + 3 + s.data.count)
                block.append(trackVint)
                block.append(UInt8((relU >> 8) & 0xFF))
                block.append(UInt8(relU & 0xFF))
                block.append(0x80) // keyframe, no lacing
                block.append(s.data)
                groups[groups.count - 1].body.append(element(id: [0xA3], payload: block))
            }
        }

        var out = Data()
        for i in 0..<(groups.count - 1) {
            out.append(contentsOf: [0x1F, 0x43, 0xB6, 0x75])
            out.append(vintForSize(UInt64(groups[i].body.count)))
            out.append(groups[i].body)
        }

        let lastBody = groups[groups.count - 1].body
        var lastLenVint = vintForSize(UInt64(lastBody.count))
        var total = Int64(out.count + 4 + lastLenVint.count + lastBody.count)
        if slotSize - total == 1 && lastLenVint.count < 8 {
            // Widen the last Cluster's length VINT by 1 byte so remaining == 0 (Void requires >= 2 bytes).
            lastLenVint = vintFixed(UInt64(lastBody.count), width: lastLenVint.count + 1)
            total += 1
        }
        guard total <= slotSize else {
            throw BorrowRefused("a slot is too large")
        }

        out.append(contentsOf: [0x1F, 0x43, 0xB6, 0x75])
        out.append(lastLenVint)
        out.append(lastBody)

        let rem = slotSize - total
        if rem >= 2 {
            out.append(0xEC) // EBML Void
            if rem <= 128 {
                out.append(UInt8(0x80 | Int(rem - 2)))
            } else {
                out.append(vint8(UInt64(rem - 9)))
            }
        }
        return out
    }

    // MARK: - EBML parsing & opening

    private static let idCluster: UInt64 = 0x1F43B675
    private static let idGroup: UInt64 = 0xA0
    private static let idBlock: UInt64 = 0xA1
    private static let idSimple: UInt64 = 0xA3
    private static let idTime: UInt64 = 0xE7
    private static let idSegment: UInt64 = 0x18538067
    private static let idSeekHead: UInt64 = 0x114D9B74
    private static let idInfo: UInt64 = 0x1549A966
    private static let idTracks: UInt64 = 0x1654AE6B
    private static let idCues: UInt64 = 0x1C53BB6B
    private static let unknown: Int64 = -1

    private static let blockHead = 48
    private static let shortSample = 4096
    private static let wholeBytes = 4 << 20
    private static let mostBlock = 1 << 20
    private static let mostPart = 16 << 20
    private static let lotBytes: Int64 = 24 << 20
    private static let beforeUs: Int64 = 700_000

    private struct Part {
        let id: UInt64
        let rawFrom: Int
        let from: Int
        let to: Int
    }

    static func readId(_ b: [UInt8], at: Int) throws -> (value: UInt64, length: Int)? {
        guard at >= 0, at < b.count else { return nil }
        let first = b[at]
        if first == 0 { throw BorrowRefused("a block is broken") }
        let n = first.leadingZeroBitCount + 1
        if n > 4 { throw BorrowRefused("a block is broken") }
        guard at + n <= b.count else { return nil }
        return (try readUInt(b, at: at, length: n), n)
    }

    static func readSize(_ b: [UInt8], at: Int) throws -> (value: Int64, length: Int)? {
        guard at >= 0, at < b.count else { return nil }
        let first = b[at]
        if first == 0 { throw BorrowRefused("a block is broken") }
        let n = first.leadingZeroBitCount + 1
        if n > 8 { throw BorrowRefused("a block is broken") }
        guard at + n <= b.count else { return nil }
        let raw = try readUInt(b, at: at, length: n)
        let mask: UInt64 = (UInt64(1) << UInt64(7 * n)) - 1
        let v = raw & mask
        return (v == mask ? unknown : Int64(v), n)
    }

    private static func readUInt(_ b: [UInt8], at: Int, length: Int) throws -> UInt64 {
        guard length >= 0, length <= 8, at >= 0, at + length <= b.count else {
            throw BorrowRefused("a number is broken")
        }
        var v: UInt64 = 0
        for i in at..<(at + length) {
            v = (v << 8) | UInt64(b[i])
        }
        return v
    }

    private static func readFloat(_ b: [UInt8], _ p: Part) throws -> Double {
        let len = p.to - p.from
        if len == 4 {
            return Double(Float(bitPattern: UInt32(try readUInt(b, at: p.from, length: 4))))
        }
        if len == 8 {
            return Double(bitPattern: try readUInt(b, at: p.from, length: 8))
        }
        throw BorrowRefused("a number is broken")
    }

    private static func readString(_ b: [UInt8], _ p: Part) -> String {
        var end = p.to
        while end > p.from && b[end - 1] == 0 { end -= 1 }
        return String(decoding: b[p.from..<end], as: UTF8.self)
    }

    private static func parseParts(_ b: [UInt8], from: Int, to: Int) throws -> [Part] {
        var out: [Part] = []
        var at = from
        while at < to {
            guard let id = try readId(b, at: at),
                  let size = try readSize(b, at: at + id.length) else { break }
            let start = at + id.length + size.length
            let end = size.value == unknown ? Int64(to) : Int64(start) + size.value
            guard end >= Int64(start), end <= Int64(to) else { throw BorrowRefused("a part is broken") }
            out.append(Part(id: id.value, rawFrom: at, from: start, to: Int(end)))
            at = Int(end)
        }
        return out
    }

    static func open(bytes: BorrowBytes, start: [UInt8]) throws -> BorrowMkv {
        func readAt(_ place: Int64, _ length: Int) throws -> [UInt8] {
            guard place >= 0, length > 0 else { throw BorrowRefused("it ends too soon") }
            if place + Int64(length) <= Int64(start.count) {
                let s = Int(place)
                return Array(start[s..<(s + length)])
            }
            let avail = min(Int64(length), bytes.size - place)
            guard avail > 0 else { throw BorrowRefused("it ends too soon") }
            return [UInt8](try bytes.read(at: place, length: Int(avail)))
        }

        guard let topId = try readId(start, at: 0),
              let topSize = try readSize(start, at: topId.length),
              topSize.value != unknown else {
            throw BorrowRefused("no header")
        }
        let top64 = Int64(topId.length + topSize.length) + topSize.value
        guard top64 >= 1, top64 <= 4096, Int(top64) < start.count else {
            throw BorrowRefused("no header")
        }
        let top = Int(top64)
        guard let segmentId = try readId(start, at: top),
              segmentId.value == idSegment,
              let segmentSize = try readSize(start, at: top + segmentId.length) else {
            throw BorrowRefused("no segment")
        }
        let body = Int64(top + segmentId.length + segmentSize.length)

        var info: [UInt8]?
        var tracks: [UInt8]?
        var cues: [UInt8]?
        var cuesAt: Int64 = -1
        var place = body
        var steps = 0
        var firstCluster: Int64 = -1

        func readWhole(_ atPlace: Int64, _ head: Int, _ size: Int64) throws -> [UInt8] {
            guard size >= 0, size <= Int64(mostPart) else { throw BorrowRefused("its index is too large") }
            return try readAt(atPlace + Int64(head), Int(size))
        }

        while firstCluster < 0 {
            steps += 1
            if steps > 40 || place >= bytes.size { throw BorrowRefused("no picture") }
            let h = try readAt(place, 12)
            guard let id = try readId(h, at: 0),
                  let size = try readSize(h, at: id.length) else {
                throw BorrowRefused("a part is broken")
            }
            let head = id.length + size.length
            if id.value == idCluster {
                firstCluster = place
                break
            }
            if size.value == unknown { throw BorrowRefused("a part without a length") }
            switch id.value {
            case idInfo:
                info = try readWhole(place, head, size.value)
            case idTracks:
                tracks = try readWhole(place, head, size.value)
            case idCues:
                cues = try readWhole(place, head, size.value)
            case idSeekHead:
                let b = try readWhole(place, head, size.value)
                for seek in try parseParts(b, from: 0, to: b.count) where seek.id == 0x4DBB {
                    let say = try parseParts(b, from: seek.from, to: seek.to)
                    guard let what = say.first(where: { $0.id == 0x53AB }),
                          let wherePart = say.first(where: { $0.id == 0x53AC }) else { continue }
                    if try readUInt(b, at: what.from, length: what.to - what.from) == idCues {
                        let rel = try readUInt(b, at: wherePart.from, length: wherePart.to - wherePart.from)
                        if rel <= UInt64(Int64.max - body) {
                            cuesAt = body + Int64(rel)
                        }
                    }
                }
            default:
                break
            }
            place += Int64(head) + size.value
        }

        guard let info, let tracks else { throw BorrowRefused("no tracks") }
        if cues == nil {
            guard cuesAt >= 0 else { throw BorrowRefused("no index") }
            let h = try readAt(cuesAt, 12)
            guard let id = try readId(h, at: 0), id.value == idCues,
                  let size = try readSize(h, at: id.length), size.value != unknown else {
                throw BorrowRefused("no index")
            }
            cues = try readWhole(cuesAt, id.length + size.length, size.value)
        }
        guard let cues else { throw BorrowRefused("no index") }

        let facts = try parseParts(info, from: 0, to: info.count)
        let scale: Int64 = try facts.first(where: { $0.id == 0x2AD7B1 }).map {
            let v = try readUInt(info, at: $0.from, length: $0.to - $0.from)
            return v > 0 ? Int64(min(v, UInt64(Int64.max))) : 1_000_000
        } ?? 1_000_000
        guard let durationPart = facts.first(where: { $0.id == 0x4489 }) else {
            throw BorrowRefused("it doesn't say how long it is")
        }
        let durationTicks = try readFloat(info, durationPart)
        let durationMsDouble = durationTicks * Double(scale) / 1_000_000.0
        guard durationMsDouble.isFinite, durationMsDouble > 0, durationMsDouble < Double(Int64.max) else {
            throw BorrowRefused("it doesn't say how long it is")
        }
        let durationMs = Int64(durationMsDouble)

        var timesByOffset: [Int64: Int64] = [firstCluster: 0]
        for cue in try parseParts(cues, from: 0, to: cues.count) where cue.id == 0xBB {
            let say = try parseParts(cues, from: cue.from, to: cue.to)
            guard let timePart = say.first(where: { $0.id == 0xB3 }) else { continue }
            let cueTick = try readUInt(cues, at: timePart.from, length: timePart.to - timePart.from)
            let timeUs = Int64(min(cueTick, UInt64(Int64.max / max(1, scale)))) * scale / 1000
            for wherePart in say where wherePart.id == 0xB7 {
                guard let posPart = try parseParts(cues, from: wherePart.from, to: wherePart.to).first(where: { $0.id == 0xF1 }) else { continue }
                let rel = try readUInt(cues, at: posPart.from, length: posPart.to - posPart.from)
                guard rel <= UInt64(Int64.max - body) else { continue }
                let atOffset = body + Int64(rel)
                if atOffset >= firstCluster && atOffset < bytes.size {
                    if let existing = timesByOffset[atOffset] {
                        timesByOffset[atOffset] = min(existing, timeUs)
                    } else {
                        timesByOffset[atOffset] = timeUs
                    }
                }
            }
        }
        guard timesByOffset.count >= 2 else { throw BorrowRefused("no index") }

        let sortedOffsets = timesByOffset.keys.sorted()
        var least: Int64 = 0
        var timesUs: [Int64] = []
        timesUs.reserveCapacity(sortedOffsets.count)
        for off in sortedOffsets {
            least = max(least, timesByOffset[off] ?? 0)
            timesUs.append(least)
        }

        // Parse audio tracks directly from TrackEntry elements.
        var known: [Track] = []
        var sounds: [BorrowAudioFormat] = []
        var spokenCount = 0
        for entry in try parseParts(tracks, from: 0, to: tracks.count) where entry.id == 0xAE {
            let say = try parseParts(tracks, from: entry.from, to: entry.to)
            func uintVal(_ id: UInt64) throws -> UInt64? {
                guard let p = say.first(where: { $0.id == id }) else { return nil }
                return try readUInt(tracks, at: p.from, length: p.to - p.from)
            }
            guard try uintVal(0x83) == 2 else { continue }
            spokenCount += 1
            guard let trackNumber = try uintVal(0xD7), trackNumber > 0 else { continue }
            guard let codecPart = say.first(where: { $0.id == 0x86 }) else { continue }
            let codecId = readString(tracks, codecPart)
            let codecInfo = classifyMkvCodec(codecId)

            var before: Data? = nil
            if let coding = say.first(where: { $0.id == 0x6D80 }) {
                guard let stripped = try parseHeaderStripping(tracks, coding: coding) else { continue }
                before = stripped
            }

            let bcp47 = say.first(where: { $0.id == 0x22B59D }).map { readString(tracks, $0) }
            let iso639 = say.first(where: { $0.id == 0x22B59C }).map { readString(tracks, $0) }
            // Matroska spec default Language is "eng" when neither Language nor LanguageBCP47 is set.
            let lang: String? = (bcp47?.isEmpty == false ? bcp47 : nil)
                ?? (iso639?.isEmpty == false ? iso639 : nil)
                ?? "eng"
            let label = say.first(where: { $0.id == 0x536E }).map { readString(tracks, $0) }
            let flagCommentary = (try uintVal(0x55AF) ?? 0) != 0 || (try uintVal(0x55AC) ?? 0) != 0
            let commentary = flagCommentary || BorrowRules.isCommentaryLabel(label)

            var sampleRate = 8000
            var channels = 1
            if let audioPart = say.first(where: { $0.id == 0xE1 }) {
                let audioFields = try parseParts(tracks, from: audioPart.from, to: audioPart.to)
                if let sf = audioFields.first(where: { $0.id == 0xB5 }) {
                    let rate = try readFloat(tracks, sf)
                    if rate.isFinite && rate > 0 { sampleRate = Int(rate.rounded()) }
                }
                if let ch = audioFields.first(where: { $0.id == 0x9F }) {
                    channels = Int(try readUInt(tracks, at: ch.from, length: ch.to - ch.from))
                }
            }

            let defaultDuration = try uintVal(0x23E383).map { Int64(min($0, UInt64(Int64.max))) }
                ?? defaultFrameDurationNs(codec: codecInfo.codec, sampleRate: sampleRate)

            // Copy TrackEntry sub-elements except ContentEncodings (0x6D80) since Walk prepends `before`.
            var cleanPayload = Data()
            for sub in say where sub.id != 0x6D80 {
                cleanPayload.append(contentsOf: tracks[sub.rawFrom..<sub.to])
            }

            let format = BorrowAudioFormat(
                lang: lang,
                label: label?.isEmpty == false ? label : nil,
                codec: codecInfo.codec,
                channels: channels,
                sampleRate: sampleRate,
                commentary: commentary,
                notAlone: codecInfo.notAlone,
                plays: codecInfo.plays
            )
            known.append(Track(number: trackNumber, lasts: defaultDuration, before: before, cleanEntryPayload: cleanPayload))
            sounds.append(format)
        }

        return BorrowMkv(
            bytes: bytes,
            durationMs: durationMs,
            sounds: sounds,
            tracks: known,
            starts: sortedOffsets,
            timesUs: timesUs,
            scale: scale,
            ebmlHeader: Data(start[0..<top]),
            infoPayload: Data(info),
            all: sounds.count == spokenCount
        )
    }

    /** Bytes taken off the start of each sound to save room; nil for encryption or any other compression. */
    private static func parseHeaderStripping(_ b: [UInt8], coding: Part) throws -> Data? {
        let encodings = try parseParts(b, from: coding.from, to: coding.to).filter { $0.id == 0x6240 }
        guard encodings.count == 1, let one = encodings.first else { return nil }
        let fields = try parseParts(b, from: one.from, to: one.to)
        // ContentEncodingType: 0 = compression, 1 = encryption (DRM)
        if let encType = fields.first(where: { $0.id == 0x5033 }),
           try readUInt(b, at: encType.from, length: encType.to - encType.from) != 0 {
            return nil
        }
        guard let pack = fields.first(where: { $0.id == 0x5034 }) else { return nil }
        let say = try parseParts(b, from: pack.from, to: pack.to)
        let way = try say.first(where: { $0.id == 0x4254 }).map { try readUInt(b, at: $0.from, length: $0.to - $0.from) } ?? 0
        guard way == 3 else { return nil }
        if let settings = say.first(where: { $0.id == 0x4255 }) {
            return Data(b[settings.from..<settings.to])
        }
        return Data()
    }

    private static func classifyMkvCodec(_ codecId: String) -> (codec: String, plays: Bool, notAlone: Bool) {
        if codecId == "A_AAC" || codecId.hasPrefix("A_AAC/") { return ("aac", true, false) }
        if codecId == "A_AC3" { return ("ac3", true, false) }
        if codecId == "A_EAC3" { return ("eac3", true, false) }
        if codecId == "A_OPUS" { return ("opus", true, false) }
        if codecId == "A_VORBIS" { return ("vorbis", true, false) }
        if codecId == "A_FLAC" { return ("flac", true, false) }
        if codecId == "A_ALAC" { return ("alac", true, false) }
        if codecId == "A_MPEG/L3" || codecId == "A_MPEG/L2" || codecId == "A_MPEG/L1" { return ("mp3", true, false) }
        if codecId == "A_DTS" || codecId.hasPrefix("A_DTS/") { return ("dts", true, false) }
        if codecId == "A_TRUEHD" || codecId == "A_MLP" { return ("truehd", false, true) }
        if codecId.hasPrefix("A_PCM/") { return ("pcm", false, true) }
        if codecId == "A_AC4" { return ("ac4", false, true) }
        return (codecId.lowercased(), false, false)
    }

    private static func defaultFrameDurationNs(codec: String, sampleRate: Int) -> Int64 {
        guard sampleRate > 0 else { return 0 }
        let samples: Int64
        switch codec {
        case "ac3", "eac3": samples = 1536
        case "aac": samples = 1024
        case "mp3": samples = 1152
        case "dts": samples = 512
        default: samples = 0
        }
        return samples * 1_000_000_000 / Int64(sampleRate)
    }

    // MARK: - EBML encoding helpers

    private static func element(id: [UInt8], payload: Data) -> Data {
        let len = vintForSize(UInt64(payload.count))
        var out = Data(capacity: id.count + len.count + payload.count)
        out.append(contentsOf: id)
        out.append(len)
        out.append(payload)
        return out
    }

    private static func vintForSize(_ value: UInt64) -> Data {
        for width in 1...8 {
            let maxVal: UInt64 = (UInt64(1) << UInt64(7 * width)) - 2 // reserve all-ones for unknown size
            if value <= maxVal {
                return vintFixed(value, width: width)
            }
        }
        return vint8(value)
    }

    private static func encodeVint(_ value: UInt64) throws -> Data {
        for width in 1...8 {
            let maxVal: UInt64 = (UInt64(1) << UInt64(7 * width)) - 2
            if value <= maxVal {
                return vintFixed(value, width: width)
            }
        }
        throw BorrowRefused("a number is too large")
    }

    private static func vint8(_ value: UInt64) -> Data {
        vintFixed(value, width: 8)
    }

    private static func vintFixed(_ value: UInt64, width: Int) -> Data {
        var bytes = [UInt8](repeating: 0, count: width)
        var v = value
        for i in stride(from: width - 1, through: 0, by: -1) {
            bytes[i] = UInt8(v & 0xFF)
            v >>= 8
        }
        bytes[0] |= UInt8(1 << (8 - width))
        return Data(bytes)
    }

    private static func uintBytes(_ value: UInt64) -> Data {
        if value == 0 { return Data([0]) }
        var bytes: [UInt8] = []
        var v = value
        while v > 0 {
            bytes.append(UInt8(v & 0xFF))
            v >>= 8
        }
        return Data(bytes.reversed())
    }

    private static func fixedUInt64Bytes(_ value: UInt64) -> Data {
        var be = value.bigEndian
        return withUnsafeBytes(of: &be) { Data($0) }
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
