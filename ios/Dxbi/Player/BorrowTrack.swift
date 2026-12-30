import Darwin
import Foundation

/**
 * The sound of another copy, loaded ahead on a dedicated background thread as virtual audio-only container chunks
 * (`BorrowVirtualChunk`) for `BorrowServer` to stream into `mpv`. Matches Android's `BorrowTrack.kt` priming,
 * seek-cancellation, hysteresis (`START_US = 2s`), and single-shot `lost` semantics.
 */
final class BorrowTrack: @unchecked Sendable {
    static let startUs: Int64 = 2_000_000
    private static let behindUs: Int64 = 20_000_000
    /** Sound the video is past stays for a jump back, up to this much (Android's `DEFAULT_BEHIND_BYTES`). */
    private static let mostBehind = 12 << 20
    private static let restMs: Double = 0.5
    private static let againMs: Double = 2.0
    private static let nearUs: Int64 = 150_000
    /** How long the player may take to say where it reads on, after the start of the file. */
    private static let startMs: Double = 2.0
    /** What's this much further on than what's loaded is still waited for */
    private static let reachChunks = 17
    /** The player is given this long to follow a jump, before what it does ask for is loaded */
    private static let missedSec: Double = 1.0

    let format: BorrowAudioFormat
    let layout: BorrowVirtualLayout
    private let reader: BorrowChunkReader
    private let link: BorrowLink?
    private let lostCallback: (Error) -> Void

    private let condition = NSCondition()
    private var chunks: [Int: BorrowVirtualChunk] = [:]
    private var chunk0Cache: BorrowVirtualChunk?
    private var needChunk0: Bool
    private var windowStartChunk = 0
    private var highestContiguousChunk = -1
    private var playbackUs: Int64 = 0
    /** Where the player jumped to, until the video says that it's there. */
    private var soughtUs: Int64 = 0
    /** The last jump, until the video says that it's near there. */
    private var jumped: (us: Int64, at: Date)?
    private var filmBufMs = Int64.max
    private var jumpChunk: Int?
    private var wanted = false
    private var begun = false
    private var ended = false
    private var closed = false
    private var reportedLost = false
    private var dry = true
    private var activeReaderId: UInt64 = 0
    private var waitingReaders = 0
    private var thread: Thread?

    init(
        reader: BorrowChunkReader,
        format: BorrowAudioFormat,
        link: BorrowLink?,
        lost: @escaping (Error) -> Void
    ) {
        self.reader = reader
        self.layout = reader.layout
        self.format = format
        self.link = link
        self.lostCallback = lost
        self.needChunk0 = !reader.layout.chunkStarts.isEmpty
    }

    deinit { close() }

    func start() {
        condition.lock()
        guard !closed, thread == nil else {
            condition.unlock()
            return
        }
        let t = Thread { [weak self] in
            self?.loadLoop()
        }
        t.name = "vera-borrowed-sound"
        t.qualityOfService = .utility
        thread = t
        condition.unlock()
        t.start()
    }

    func close() {
        condition.lock()
        let already = closed
        closed = true
        chunks.removeAll()
        chunk0Cache = nil
        condition.broadcast()
        condition.unlock()
        if !already {
            link?.close()
        }
    }

    /** It was closed, or can't go on. */
    var over: Bool {
        condition.lock()
        defer { condition.unlock() }
        return closed
    }

    /** Updates actual video playback position (used to pace ahead-of-playback reading and eviction). */
    func setPlaybackPosition(us: Int64) {
        condition.lock()
        if let jumped {
            let sinceMs = Int64(max(0, min(60, Date().timeIntervalSince(jumped.at))) * 1000)
            if BorrowRules.stale(placeUs: max(0, us), soughtUs: jumped.us, sinceMs: sinceMs) {
                condition.unlock()
                return
            }
            self.jumped = nil
        }
        let old = playbackUs
        playbackUs = max(0, us)
        if playbackUs >= soughtUs { soughtUs = 0 }
        if abs(playbackUs - old) >= 500_000 {
            condition.broadcast()
        }
        condition.unlock()
    }

    /** How much of the video itself is loaded: with little, the sound waits for it. */
    func follow(filmBufMs: Int64) {
        condition.lock()
        self.filmBufMs = max(0, filmBufMs)
        condition.unlock()
    }

    /** Where the video is, or is about to be. */
    var placeUs: Int64 {
        condition.lock()
        defer { condition.unlock() }
        return max(playbackUs, soughtUs)
    }

    /** Loads from [timeUs] on, before the player asks for it. */
    func prime(timeUs: Int64) {
        condition.lock()
        wanted = true
        playbackUs = max(0, timeUs)
        condition.unlock()
        go(timeUs: timeUs)
    }

    /** The player plays another track for now: what's being asked for is called off. */
    func rest() {
        condition.lock()
        wanted = false
        link?.hurry()
        condition.unlock()
    }

    /** The player reads from [timeUs] on. */
    func go(timeUs: Int64) {
        let targetChunk = layout.chunkIndex(forTimeUs: max(0, timeUs))
        condition.lock()
        playbackUs = max(0, timeUs)
        condition.unlock()
        go(chunkIndex: targetChunk)
        condition.lock()
        soughtUs = max(0, timeUs)
        jumped = (max(0, timeUs), Date())
        condition.unlock()
    }

    /** Seeks the loader to [chunkIndex] if not already covered by the buffered window. */
    func go(chunkIndex: Int) {
        let target = max(0, min(chunkIndex, max(0, layout.chunkStarts.count - 1)))
        condition.lock()
        if closed {
            condition.unlock()
            return
        }
        wanted = true
        soughtUs = layout.chunkTimesUs.isEmpty ? 0 : max(0, layout.chunkTimesUs[target])
        if jumpChunk == nil && target >= windowStartChunk && target <= highestContiguousChunk && chunks[target] != nil {
            condition.broadcast()
            condition.unlock()
            return
        }
        if let pending = jumpChunk, pending == target, chunks.isEmpty, !ended {
            condition.unlock()
            return
        }
        chunks.removeAll(keepingCapacity: true)
        windowStartChunk = target
        highestContiguousChunk = target - 1
        ended = false
        dry = true
        jumpChunk = target
        begun = true
        // (before the loader can take the jump: a stop that comes after it would stay, and nothing would be loaded any more)
        link?.hurry()
        condition.broadcast()
        condition.unlock()
    }

    /** Sound without a gap after [timeUs], in microseconds; everything to EOF counts as a day. */
    func aheadUs(from timeUs: Int64) -> Int64 {
        condition.lock()
        defer { condition.unlock() }
        if closed || jumpChunk != nil { return 0 }
        // (it was loaded from further on: there's a gap before it)
        if windowStartChunk > 0, windowStartChunk < layout.chunkTimesUs.count,
           layout.chunkTimesUs[windowStartChunk] > timeUs + Self.nearUs { return 0 }
        if ended { return 86_400 * 1_000_000 }
        guard highestContiguousChunk >= windowStartChunk,
              let last = chunks[highestContiguousChunk] else {
            return 0
        }
        return max(0, last.endTimeUs - timeUs)
    }

    /** Sound the player still has in front of it, from the first of it there is: `ahead` in the proof. */
    private func aheadLocked() -> Int64 {
        guard highestContiguousChunk >= windowStartChunk, let last = chunks[highestContiguousChunk] else { return 0 }
        let first = chunks[windowStartChunk]?.startTimeUs ?? 0
        return max(0, last.endTimeUs - max(first, playbackUs, soughtUs))
    }

    /** The player waits for sound that isn't there yet. */
    var starving: Bool {
        condition.lock()
        defer { condition.unlock() }
        // (looking changes nothing: `servesLocked` says when a wait is over)
        return !closed && wanted && (waitingReaders > 0 || !ended && (jumpChunk != nil || highestContiguousChunk < windowStartChunk))
    }

    /** Claims exclusive media-reader ownership so any superseded HTTP connection exits immediately. */
    func claimMediaReader() -> UInt64 {
        condition.lock()
        activeReaderId &+= 1
        let id = activeReaderId
        condition.broadcast()
        condition.unlock()
        return id
    }

    /**
     * The player looked at the start of the file, and hasn't said where it goes on: mostly where the video is, and what's loaded
     * there would be thrown away for the second bit of the file. True: it does read on, or is slow to say.
     */
    func staysAfterStart(_ chunkIndex: Int, still open: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(Self.startMs)
        condition.lock()
        defer { condition.unlock() }
        let reader = activeReaderId
        while !closed && activeReaderId == reader {
            let there = jumpChunk == nil && chunkIndex >= windowStartChunk && chunkIndex <= highestContiguousChunk + 1
            if there || windowStartChunk == 0 || Date() >= deadline { return true }
            condition.wait(until: Date().addingTimeInterval(0.1))
            if !open() { return false }
        }
        return false
    }

    /** What's loaded doesn't begin at the start of the file: reading that would throw it away. */
    var isPastStart: Bool {
        condition.lock()
        defer { condition.unlock() }
        return (jumpChunk ?? windowStartChunk) > 0
    }

    func wakeReaders() {
        condition.lock()
        condition.broadcast()
        condition.unlock()
    }

    /** Returns cached chunk 0 without disturbing the loader's current window (for FFmpeg stream probe). */
    func cachedChunk0() -> BorrowVirtualChunk? {
        condition.lock()
        defer { condition.unlock() }
        return chunk0Cache ?? chunks[0]
    }

    /**
     * Waits until [chunkIndex] is ready to stream (with `START_US` of sound there after a jump),
     * or returns nil if closed, superseded by a newer HTTP connection, or when the player hung up ([open]).
     */
    func waitForChunk(_ chunkIndex: Int, readerId: UInt64, still open: () -> Bool = { true }) -> BorrowVirtualChunk? {
        guard chunkIndex >= 0, chunkIndex < layout.chunkStarts.count else { return nil }
        condition.lock()
        if closed || activeReaderId != readerId {
            condition.unlock()
            return nil
        }
        let needsSeek: Bool
        if let pending = jumpChunk {
            needsSeek = chunkIndex < pending || chunkIndex >= pending + Self.reachChunks
        } else if chunks[chunkIndex] != nil {
            needsSeek = false
        } else {
            // Sequential read right ahead of highestContiguousChunk doesn't need a seek.
            needsSeek = chunkIndex < windowStartChunk || chunkIndex > highestContiguousChunk + 4
        }
        condition.unlock()

        if needsSeek {
            go(chunkIndex: chunkIndex)
        }

        condition.lock()
        waitingReaders += 1
        defer {
            waitingReaders -= 1
            condition.unlock()
        }
        var missedSince: Date?
        while !closed && activeReaderId == readerId {
            // (a wait nobody is there for would say that the sound doesn't keep up)
            guard open() else { return nil }
            wanted = true
            if let chunk = chunks[chunkIndex], servesLocked(fromChunk: chunkIndex) {
                return chunk
            }
            if ended && chunkIndex > highestContiguousChunk {
                return nil
            }
            // Loaded from elsewhere since, for a jump the player didn't make: it still waits here, so it's loaded from here again.
            if jumpChunk == nil && (chunkIndex < windowStartChunk || chunkIndex > highestContiguousChunk + Self.reachChunks) {
                let since = missedSince ?? Date()
                missedSince = since
                if Date().timeIntervalSince(since) >= Self.missedSec {
                    missedSince = nil
                    condition.unlock()
                    go(chunkIndex: chunkIndex)
                    condition.lock()
                    continue
                }
            } else {
                missedSince = nil
            }
            condition.broadcast()
            condition.wait(until: Date().addingTimeInterval(0.25))
        }
        return nil
    }

    /** Waits while `mpv` is far ahead of `playbackUs` (e.g. paused), waking on playback advance, close, or timeout. */
    func waitForPlaybackOrClose(readerId: UInt64, untilPlaybackReaches targetUs: Int64, timeoutSeconds: Double) -> Bool {
        let deadline = Date().addingTimeInterval(timeoutSeconds)
        condition.lock()
        defer { condition.unlock() }
        while !closed && activeReaderId == readerId && max(playbackUs, soughtUs) < targetUs {
            if deadline.timeIntervalSinceNow <= 0 { return true }
            condition.wait(until: deadline)
        }
        return !closed && activeReaderId == readerId
    }

    private func servesLocked(fromChunk: Int) -> Bool {
        if jumpChunk != nil { return false }
        if ended {
            dry = false
            return true
        }
        guard let cur = chunks[fromChunk],
              let last = chunks[highestContiguousChunk] else {
            dry = true
            return false
        }
        if last.endTimeUs - cur.startTimeUs >= Self.startUs {
            dry = false
        }
        return !dry
    }

    private func loadLoop() {
        // The start of the file was read in between, or tried: the reader goes back to where it was
        var strayed = false
        var laterChunk0 = false
        while true {
            var aheadMs: Int64 = 0
            var toChunk: Int? = nil
            var fetchChunk0 = false
            var filmBuf = Int64.max

            condition.lock()
            while !closed && !wanted {
                condition.wait()
            }
            if closed {
                condition.unlock()
                return
            }
            link?.again()
            if needChunk0 && chunk0Cache == nil && !laterChunk0 && (jumpChunk ?? windowStartChunk) > 0 {
                fetchChunk0 = true
            }
            if !fetchChunk0 {
                toChunk = jumpChunk ?? (strayed ? highestContiguousChunk + 1 : nil)
                strayed = false
                jumpChunk = nil
                aheadMs = aheadLocked() / 1000
                filmBuf = filmBufMs
            }
            condition.unlock()

            do {
                if fetchChunk0 {
                    strayed = true
                    reader.seek(chunkIndex: 0)
                    var got0: BorrowVirtualChunk?
                    while got0 == nil && !over {
                        if let batch = try reader.read(aheadMs: 0), let first = batch.first(where: { $0.index == 0 }) {
                            got0 = first
                            break
                        }
                        if reader.ended { break }
                    }
                    condition.lock()
                    if got0 != nil || reader.ended { needChunk0 = false }
                    if let got0 {
                        chunk0Cache = got0
                        if jumpChunk == nil && windowStartChunk == 0 {
                            takeLocked([got0])
                        }
                        condition.broadcast()
                    }
                    condition.unlock()
                    continue
                }

                if let toChunk {
                    reader.seek(chunkIndex: toChunk)
                }
                let more = try reader.read(aheadMs: aheadMs, filmBufMs: filmBuf)
                laterChunk0 = false

                condition.lock()
                if closed {
                    condition.unlock()
                    return
                }
                if jumpChunk != nil {
                    condition.unlock()
                    continue
                }
                if let more, !more.isEmpty {
                    takeLocked(more)
                }
                ended = reader.ended
                condition.broadcast()
                if more == nil || ended {
                    condition.wait(until: Date().addingTimeInterval(Self.restMs))
                }
                condition.unlock()
            } catch is BorrowStopped {
                if over { return }
            } catch let refused as BorrowRefused {
                fail(refused)
                return
            } catch where fetchChunk0 {
                // (the sound for where the video is goes first now)
                laterChunk0 = true
            } catch {
                // Transient connection failure: retry after a short pause (watch() decides starvation timeout).
                condition.lock()
                if !closed && jumpChunk == nil {
                    condition.wait(until: Date().addingTimeInterval(Self.againMs))
                }
                condition.unlock()
            }
        }
    }

    private func takeLocked(_ more: [BorrowVirtualChunk]) {
        for c in more {
            if c.index == 0 && chunk0Cache == nil {
                chunk0Cache = c
            }
            chunks[c.index] = c
            if c.index == highestContiguousChunk + 1 {
                highestContiguousChunk = c.index
                while chunks[highestContiguousChunk + 1] != nil {
                    highestContiguousChunk += 1
                }
            }
        }
        // Evict chunks well behind playbackUs (keeping 20s behind, and 12 MB, for jumps back).
        let cutoffUs = playbackUs - Self.behindUs
        guard cutoffUs > 0 else { return }
        var behind = 0
        var i = windowStartChunk
        while let c = chunks[i], c.endTimeUs < cutoffUs {
            behind += c.bytes.count
            i += 1
        }
        // (from the first on, so that what's left has no gap)
        while behind > Self.mostBehind, windowStartChunk < min(i, highestContiguousChunk - 4), let first = chunks[windowStartChunk] {
            behind -= first.bytes.count
            chunks.removeValue(forKey: windowStartChunk)
            windowStartChunk += 1
        }
    }

    private func fail(_ error: Error) {
        condition.lock()
        let shouldReport = !reportedLost
        reportedLost = true
        condition.unlock()
        close()
        if shouldReport {
            lostCallback(error)
        }
    }
}

/**
 * Local loopback-only (`127.0.0.1`) HTTP/1.1 range server feeding a `BorrowTrack`'s virtual audio-only MKV or MP4
 * into `mpv` via `audio-add`. Binds strictly to `INADDR_LOOPBACK` (never triggers the iOS Local Network prompt),
 * authenticates every request with a per-session random path token, ignores incoming headers from `mpv`, and
 * shuts down all sockets immediately on `close()`.
 */
final class BorrowServer: @unchecked Sendable {
    private static let zeroChunk = Data(count: 32 * 1024)
    private static let pauseAheadHighUs: Int64 = 90_000_000
    private static let pauseAheadResumeUs: Int64 = 75_000_000
    private static let trickleBytes = 16
    private static let trickleIntervalSec = 10.0

    let url: String
    private let token: String
    private let expectedPath: String
    private let track: BorrowTrack
    private let layout: BorrowVirtualLayout
    private let clientQueue = DispatchQueue(label: "dxbi.borrow.http", qos: .userInitiated, attributes: .concurrent)

    private let lock = NSLock()
    /** Each socket is closed by the one thread that reads from it, or its number could be another's by then. */
    private var clientFds: Set<Int32> = []
    private var closed = false
    private var acceptThread: Thread?
    /** Writing to it wakes the thread that waits for the player. */
    private var wakeFd: Int32 = -1

    init(track: BorrowTrack) throws {
        self.track = track
        self.layout = track.layout
        let tok = UUID().uuidString.replacingOccurrences(of: "-", with: "")
        self.token = tok
        self.expectedPath = "/\(tok)/audio.\(layout.fileExtension)"

        let fd = Darwin.socket(AF_INET, SOCK_STREAM, 0)
        guard fd >= 0 else {
            throw BorrowIOError("couldn't create local audio socket")
        }
        var one: Int32 = 1
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &one, socklen_t(MemoryLayout<Int32>.size))
        _ = Darwin.setsockopt(fd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))

        var addr = sockaddr_in()
        addr.sin_len = UInt8(MemoryLayout<sockaddr_in>.size)
        addr.sin_family = sa_family_t(AF_INET)
        addr.sin_port = 0
        addr.sin_addr = in_addr(s_addr: INADDR_LOOPBACK.bigEndian)

        let bindResult = withUnsafePointer(to: &addr) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.bind(fd, $0, socklen_t(MemoryLayout<sockaddr_in>.size))
            }
        }
        guard bindResult == 0 else {
            Darwin.close(fd)
            throw BorrowIOError("couldn't bind local audio socket")
        }
        guard Darwin.listen(fd, 16) == 0 else {
            Darwin.close(fd)
            throw BorrowIOError("couldn't listen on local audio socket")
        }

        var bound = sockaddr_in()
        var boundLen = socklen_t(MemoryLayout<sockaddr_in>.size)
        let nameResult = withUnsafeMutablePointer(to: &bound) { ptr in
            ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                Darwin.getsockname(fd, $0, &boundLen)
            }
        }
        guard nameResult == 0 else {
            Darwin.close(fd)
            throw BorrowIOError("couldn't read local audio port")
        }
        var ends: [Int32] = [-1, -1]
        guard Darwin.pipe(&ends) == 0 else {
            Darwin.close(fd)
            throw BorrowIOError("couldn't make a pipe")
        }
        let (wakeRead, wakeWrite) = (ends[0], ends[1])
        // (the player can be gone by the time it's accepted: then there's nothing to wait for)
        _ = Darwin.fcntl(fd, F_SETFL, Darwin.fcntl(fd, F_GETFL) | O_NONBLOCK)
        let port = UInt16(bigEndian: bound.sin_port)
        self.wakeFd = wakeWrite
        self.url = "http://127.0.0.1:\(port)\(expectedPath)"

        let t = Thread { [weak self] in
            while Self.waits(fd, wakeRead), let self, self.accept(fd) {}
            Darwin.close(fd)
            Darwin.close(wakeRead)
        }
        t.name = "vera-borrow-http"
        t.qualityOfService = .userInitiated
        self.acceptThread = t
        t.start()
    }

    deinit { close() }

    private var isClosed: Bool {
        lock.lock()
        defer { lock.unlock() }
        return closed
    }

    func close() {
        lock.lock()
        if closed {
            lock.unlock()
            return
        }
        closed = true
        // (whoever reads from one closes it, once it has seen this)
        for cfd in clientFds { _ = Darwin.shutdown(cfd, SHUT_RDWR) }
        var one: UInt8 = 1
        _ = Darwin.write(wakeFd, &one, 1)
        Darwin.close(wakeFd)
        wakeFd = -1
        lock.unlock()
        track.wakeReaders()
    }

    /** Until the player asks for something. False: it was closed. */
    private static func waits(_ fd: Int32, _ wake: Int32) -> Bool {
        while true {
            var both = [pollfd(fd: fd, events: Int16(POLLIN), revents: 0), pollfd(fd: wake, events: Int16(POLLIN), revents: 0)]
            let n = Darwin.poll(&both, 2, -1)
            if n < 0 && errno == EINTR { continue }
            return n > 0 && both[1].revents == 0
        }
    }

    /** False: nothing can come any more. */
    private func accept(_ lfd: Int32) -> Bool {
        while !isClosed {
            var clientAddr = sockaddr_in()
            var clientLen = socklen_t(MemoryLayout<sockaddr_in>.size)
            let cfd = withUnsafeMutablePointer(to: &clientAddr) { ptr in
                ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) {
                    Darwin.accept(lfd, $0, &clientLen)
                }
            }
            if cfd < 0 {
                if errno == EINTR { continue }
                return errno == EAGAIN || errno == EWOULDBLOCK || errno == ECONNABORTED
            }

            // Strictly loopback peers only.
            if UInt32(bigEndian: clientAddr.sin_addr.s_addr) != INADDR_LOOPBACK {
                Darwin.close(cfd)
                continue
            }

            // (it takes after the listening one)
            _ = Darwin.fcntl(cfd, F_SETFL, Darwin.fcntl(cfd, F_GETFL) & ~O_NONBLOCK)
            var one: Int32 = 1
            _ = Darwin.setsockopt(cfd, SOL_SOCKET, SO_NOSIGPIPE, &one, socklen_t(MemoryLayout<Int32>.size))
            var timeout = timeval(tv_sec: 5, tv_usec: 0)
            _ = Darwin.setsockopt(cfd, SOL_SOCKET, SO_RCVTIMEO, &timeout, socklen_t(MemoryLayout<timeval>.size))

            lock.lock()
            if closed {
                lock.unlock()
                Darwin.close(cfd)
                return false
            }
            clientFds.insert(cfd)
            lock.unlock()

            clientQueue.async { self.handleClient(cfd) }
        }
        return false
    }

    /** The player hung up: it reads on from somewhere else. */
    private static func isOpen(_ fd: Int32) -> Bool {
        var one: UInt8 = 0
        let n = Darwin.recv(fd, &one, 1, Int32(MSG_PEEK) | Int32(MSG_DONTWAIT))
        return n > 0 || n < 0 && (errno == EAGAIN || errno == EWOULDBLOCK || errno == EINTR)
    }

    private func removeClient(_ fd: Int32) {
        lock.lock()
        clientFds.remove(fd)
        lock.unlock()
        _ = Darwin.shutdown(fd, SHUT_RDWR)
        Darwin.close(fd)
    }

    private func handleClient(_ fd: Int32) {
        defer { removeClient(fd) }
        guard let request = readRequest(fd) else { return }

        guard (request.method == "GET" || request.method == "HEAD"),
              request.path == expectedPath else {
            _ = sendAll(fd, Data("HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8))
            return
        }

        let total = layout.totalSize
        let start: Int64
        let end: Int64
        let isPartial: Bool

        if let rangeHeader = request.range {
            guard let parsed = Self.parseSingleRange(rangeHeader, total: total) else {
                _ = sendAll(fd, Data("HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */\(total)\r\nContent-Length: 0\r\nConnection: close\r\n\r\n".utf8))
                return
            }
            start = parsed.lowerBound
            end = parsed.upperBound
            isPartial = true
        } else {
            start = 0
            end = max(0, total - 1)
            isPartial = false
        }

        let contentLength = total > 0 ? (end - start + 1) : 0
        var head = isPartial ? "HTTP/1.1 206 Partial Content\r\n" : "HTTP/1.1 200 OK\r\n"
        head += "Content-Type: \(layout.contentType)\r\n"
        head += "Accept-Ranges: bytes\r\n"
        if isPartial {
            head += "Content-Range: bytes \(start)-\(end)/\(total)\r\n"
        }
        head += "Content-Length: \(contentLength)\r\n"
        head += "Connection: close\r\n\r\n"
        guard sendAll(fd, Data(head.utf8)) else { return }
        if request.method == "HEAD" || contentLength == 0 { return }

        streamBytes(fd, from: start, to: end)
    }

    private func streamBytes(_ fd: Int32, from start: Int64, to end: Int64) {
        let headerLen = Int64(layout.header.count)
        var pos = start
        var claimedReaderId: UInt64?
        var servedStart = false

        while pos <= end && !isClosed && !track.over {
            // 1. In-memory container header: served immediately without waking or moving BorrowTrack.
            if pos < headerLen {
                let sliceEnd = min(end + 1, headerLen)
                let slice = layout.header[Int(pos)..<Int(sliceEnd)]
                guard sendAll(fd, slice) else { return }
                pos = sliceEnd
                continue
            }

            // 2. Virtual media chunk.
            guard let chunkIdx = layout.chunkIndex(forOffset: pos) else { return }
            let chunkStart = layout.chunkStarts[chunkIdx]
            let chunkEnd = layout.chunkEnds[chunkIdx]

            let chunk: BorrowVirtualChunk
            // Serve cached chunk 0 directly for initial FFmpeg probe without disturbing a seeked BorrowTrack.
            if chunkIdx == 0, claimedReaderId == nil, let cached0 = track.cachedChunk0(),
               (track.isPastStart || (end - start) < 256 * 1024) {
                chunk = cached0
                servedStart = true
            } else {
                if servedStart, claimedReaderId == nil {
                    guard track.staysAfterStart(chunkIdx, still: { Self.isOpen(fd) }) else { return }
                }
                let readerId = claimedReaderId ?? {
                    let id = track.claimMediaReader()
                    claimedReaderId = id
                    return id
                }()
                guard let ready = track.waitForChunk(chunkIdx, readerId: readerId, still: { Self.isOpen(fd) }) else { return }
                chunk = ready
            }

            let dataLen = Int64(chunk.bytes.count)
            let chunkStop = min(chunkEnd, end + 1)

            while pos < chunkStop && !isClosed && !track.over {
                let rel = pos - chunkStart

                // Pace mpv when it is already >90s ahead of actual playback (e.g. paused), trickling 16 bytes
                // every 10s so mpv's 30s network-timeout never fires and remote hosts aren't drained.
                if let readerId = claimedReaderId,
                   layout.chunkTimesUs[chunkIdx] > track.placeUs + Self.pauseAheadHighUs {
                    let keepGoing = track.waitForPlaybackOrClose(
                        readerId: readerId,
                        untilPlaybackReaches: layout.chunkTimesUs[chunkIdx] - Self.pauseAheadResumeUs,
                        timeoutSeconds: Self.trickleIntervalSec
                    )
                    if !keepGoing || isClosed || track.over { return }
                    if layout.chunkTimesUs[chunkIdx] > track.placeUs + Self.pauseAheadHighUs {
                        let step = min(Int64(Self.trickleBytes), chunkStop - pos)
                        if rel < dataLen {
                            let n = Int(min(step, dataLen - rel))
                            let base = chunk.bytes.startIndex + Int(rel)
                            guard sendAll(fd, chunk.bytes[base..<(base + n)]) else { return }
                            pos += Int64(n)
                        } else {
                            let n = Int(step)
                            guard sendAll(fd, Self.zeroChunk[0..<n]) else { return }
                            pos += Int64(n)
                        }
                        continue
                    }
                }

                if rel < dataLen {
                    let available = min(dataLen - rel, chunkStop - pos)
                    let base = chunk.bytes.startIndex + Int(rel)
                    guard sendAll(fd, chunk.bytes[base..<(base + Int(available))]) else { return }
                    pos += available
                } else {
                    // Virtual MKV Void zero padding (FFmpeg normally seeks right over this).
                    let remaining = chunkStop - pos
                    let step = Int(min(remaining, Int64(Self.zeroChunk.count)))
                    guard sendAll(fd, Self.zeroChunk[0..<step]) else { return }
                    pos += Int64(step)
                }
            }
        }
    }

    private struct HTTPRequest {
        let method: String
        let path: String
        let range: String?
    }

    private func readRequest(_ fd: Int32) -> HTTPRequest? {
        var buffer = Data()
        var scratch = [UInt8](repeating: 0, count: 2048)
        let terminator = Data([0x0D, 0x0A, 0x0D, 0x0A])
        while buffer.count < 16 * 1024 {
            let n = Darwin.recv(fd, &scratch, scratch.count, 0)
            if n <= 0 {
                if n < 0 && errno == EINTR { continue }
                return nil
            }
            buffer.append(scratch, count: n)
            if buffer.range(of: terminator) != nil { break }
        }
        guard let text = String(data: buffer, encoding: .isoLatin1) else { return nil }
        let lines = text.components(separatedBy: "\r\n")
        guard let first = lines.first else { return nil }
        let parts = first.split(separator: " ")
        guard parts.count >= 2 else { return nil }
        let method = String(parts[0]).uppercased()
        let path = String(parts[1])
        var range: String?
        for line in lines.dropFirst() {
            if line.isEmpty { break }
            if line.lowercased().hasPrefix("range:") {
                range = String(line.dropFirst(6)).trimmingCharacters(in: .whitespaces)
            }
        }
        return HTTPRequest(method: method, path: path, range: range)
    }

    static func parseSingleRange(_ header: String, total: Int64) -> ClosedRange<Int64>? {
        guard total > 0 else { return nil }
        let trimmed = header.trimmingCharacters(in: .whitespaces)
        guard trimmed.lowercased().hasPrefix("bytes=") else { return nil }
        let spec = String(trimmed.dropFirst(6)).trimmingCharacters(in: .whitespaces)
        // Take first range if a comma list was sent.
        let first = spec.split(separator: ",").first.map(String.init) ?? spec
        let bounds = first.split(separator: "-", omittingEmptySubsequences: false).map { $0.trimmingCharacters(in: .whitespaces) }
        guard bounds.count == 2 else { return nil }
        if bounds[0].isEmpty {
            // Suffix range: bytes=-N
            guard let suffix = Int64(bounds[1]), suffix > 0 else { return nil }
            let start = max(0, total - suffix)
            return start...(total - 1)
        }
        guard let start = Int64(bounds[0]), start >= 0, start < total else { return nil }
        if bounds[1].isEmpty {
            return start...(total - 1)
        }
        guard let rawEnd = Int64(bounds[1]), rawEnd >= start else { return nil }
        return start...min(rawEnd, total - 1)
    }

    private func sendAll(_ fd: Int32, _ data: Data) -> Bool {
        guard !data.isEmpty else { return true }
        return data.withUnsafeBytes { raw -> Bool in
            guard let base = raw.baseAddress else { return true }
            var sent = 0
            while sent < raw.count {
                let n = Darwin.send(fd, base.advanced(by: sent), raw.count - sent, 0)
                if n > 0 {
                    sent += n
                } else if n < 0 && errno == EINTR {
                    continue
                } else {
                    return false
                }
            }
            return true
        }
    }
}
