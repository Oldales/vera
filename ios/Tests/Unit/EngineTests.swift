import Network
import XCTest
@testable import Dxbi

/** The shared engine in the app: its requests (SharedWire), and the Kotlin behind the list (SharedEngine) */
final class EngineTests: XCTestCase {
    /** A site on this Mac: says what it was asked, and answers with whatever bytes a test gives it */
    private final class Site: @unchecked Sendable {
        private let listener: NWListener
        private let queue = DispatchQueue(label: "site")
        private let lock = NSLock()
        private var heard: [String] = []
        private var open: [NWConnection] = []
        var requests: [String] { lock.withLock { heard } }
        private(set) var address = ""

        /** [answer]: by what was asked, the pieces to send and the seconds to wait before each. The site then hangs up, unless the last is empty */
        init(_ answer: @escaping @Sendable (String) -> [(Double, String)]) async throws {
            listener = try NWListener(using: .tcp, on: .any)
            listener.newConnectionHandler = { [weak self] connection in
                guard let self else { return }
                lock.withLock { self.open.append(connection) }
                connection.start(queue: queue)
                read(connection, "", answer)
            }
            await withCheckedContinuation { ready in
                listener.stateUpdateHandler = { state in if case .ready = state { ready.resume() } }
                listener.start(queue: queue)
            }
            address = "http://127.0.0.1:\(listener.port!.rawValue)"
        }

        private func read(_ connection: NWConnection, _ before: String, _ answer: @escaping @Sendable (String) -> [(Double, String)]) {
            connection.receive(minimumIncompleteLength: 1, maximumLength: 65_536) { [weak self] data, _, _, _ in
                guard let self, let data else { return }
                let text = before + String(decoding: data, as: UTF8.self)
                let parts = text.components(separatedBy: "\r\n\r\n")
                let length = text.lowercased().components(separatedBy: "content-length: ").dropFirst().first.flatMap { Int($0.prefix { $0.isNumber }) } ?? 0
                guard parts.count > 1, parts[1].utf8.count >= length else { return read(connection, text, answer) }
                lock.withLock { self.heard.append(text) }
                var at = 0.0
                let pieces = answer(text)
                for (n, piece) in pieces.enumerated() {
                    at += piece.0
                    queue.asyncAfter(deadline: .now() + at) {
                        let last = n == pieces.count - 1
                        if last, piece.1.isEmpty { return }
                        connection.send(content: Data(piece.1.utf8), completion: .contentProcessed { _ in if last { connection.cancel() } })
                    }
                }
            }
        }

        func close() {
            listener.cancel()
            lock.withLock { open }.forEach { $0.cancel() }
        }
    }

    private static func ok(_ body: String, _ headers: String = "") -> [(Double, String)] {
        [(0, "HTTP/1.1 200 OK\r\nContent-Length: \(body.utf8.count)\r\n\(headers)\r\n\(body)")]
    }

    private let wire = SharedWire()
    override func tearDown() { wire.close() }

    private func send(_ ask: SharedWire.Ask) async -> Result<SharedWire.Answer, SharedWire.Failure> {
        await withCheckedContinuation { got in _ = wire.send(ask) { got.resume(returning: $0) } }
    }

    // MARK: - Requests

    func testAnAnswerComesBackWhole() async throws {
        let site = try await Site { _ in Self.ok("caf\u{e9}", "Cache-Control: no-store\r\n") }
        defer { site.close() }
        let got = try await send(.init(url: site.address + "/a?b=c%7C", headers: ["X-Key": "k", "Range": "bytes=0-9"], seconds: 5, limit: 100)).get()
        XCTAssertEqual(got, .init(status: 200, body: "caf\u{e9}", cacheControl: "no-store"))
        let asked = try XCTUnwrap(site.requests.first)
        XCTAssertTrue(asked.hasPrefix("GET /a?b=c%7C HTTP/1.1\r\n"), asked)
        XCTAssertTrue(asked.contains("X-Key: k\r\n") && asked.contains("Range: bytes=0-9\r\n"), asked)
    }

    func testAPostCarriesItsBody() async throws {
        let site = try await Site { _ in Self.ok("{}") }
        defer { site.close() }
        _ = try await send(.init(url: site.address, post: #"{"a":"é"}"#, seconds: 5, limit: 100)).get()
        let asked = try XCTUnwrap(site.requests.first)
        XCTAssertTrue(asked.hasPrefix("POST / "), asked)
        XCTAssertTrue(asked.lowercased().contains("content-type: application/json; charset=utf-8"), asked)
        XCTAssertTrue(asked.hasSuffix(#"{"a":"é"}"#), asked)
    }

    /** The engine decides whether to go on, and with which headers: here it stays with the first site */
    func testARedirectIsTheAnswer() async throws {
        let site = try await Site { _ in [(0, "HTTP/1.1 302 Found\r\nLocation: /next\r\nContent-Length: 0\r\n\r\n")] }
        defer { site.close() }
        let got = try await send(.init(url: site.address, headers: ["Authorization": "x"], seconds: 5, limit: 100)).get()
        XCTAssertEqual(got.status, 302)
        XCTAssertEqual(got.location, "/next")
        XCTAssertEqual(site.requests.count, 1)
    }

    func testTooMuchStopsTheRequest() async throws {
        let said = try await Site { _ in Self.ok(String(repeating: "a", count: 101)) }
        defer { said.close() }
        let saidGot = await send(.init(url: said.address, seconds: 5, limit: 100))
        XCTAssertEqual(saidGot, .failure(.tooLarge))
        // (one that doesn't say how long it is, and never ends)
        let endless = try await Site { _ in [(0, "HTTP/1.1 200 OK\r\n\r\n")] + (0..<200).map { _ in (0.02, String(repeating: "a", count: 60)) } }
        defer { endless.close() }
        let began = Date()
        let endlessGot = await send(.init(url: endless.address, seconds: 5, limit: 100))
        XCTAssertEqual(endlessGot, .failure(.tooLarge))
        XCTAssertLessThan(Date().timeIntervalSince(began), 2)
        let just = try await Site { _ in Self.ok(String(repeating: "a", count: 100)) }
        defer { just.close() }
        let justGot = try await send(.init(url: just.address, seconds: 5, limit: 100)).get()
        XCTAssertEqual(justGot.body.count, 100)
    }

    /** The time is for all of it: a byte now and then doesn't make it longer */
    func testASlowAnswerIsGivenUp() async throws {
        let site = try await Site { _ in [(0, "HTTP/1.1 200 OK\r\n\r\n")] + (0..<40).map { _ in (0.1, "a") } }
        defer { site.close() }
        let began = Date()
        let got = await send(.init(url: site.address, seconds: 0.6, limit: 100))
        XCTAssertEqual(got, .failure(.timedOut))
        XCTAssertLessThan(Date().timeIntervalSince(began), 2)
    }

    func testStoppingAnswersOnce() async throws {
        let site = try await Site { _ in [(0, "")] }
        defer { site.close() }
        let ended = expectation(description: "answered once")
        let stop = wire.send(.init(url: site.address, seconds: 5, limit: 100)) { got in
            XCTAssertEqual(got, .failure(.noAnswer))
            ended.fulfill()
        }
        stop()
        stop()
        await fulfillment(of: [ended], timeout: 2)
    }

    func testNobodyThereAndNotTheWeb() async {
        let nobody = await send(.init(url: "http://127.0.0.1:1/", seconds: 5, limit: 100))
        XCTAssertEqual(nobody, .failure(.noConnection))
        let file = await send(.init(url: "file:///etc/hosts", seconds: 5, limit: 100))
        XCTAssertEqual(file, .failure(.noAnswer))
    }

    func testCookiesAreNeitherKeptNorSent() async throws {
        let site = try await Site { _ in Self.ok("{}", "Set-Cookie: who=me\r\n") }
        defer { site.close() }
        for _ in 0..<2 { _ = await send(.init(url: site.address, seconds: 5, limit: 100)) }
        XCTAssertEqual(site.requests.count, 2)
        XCTAssertFalse(site.requests.contains { $0.lowercased().contains("cookie:") })
    }

    func testLettersOfAnotherAlphabet() {
        XCTAssertEqual(SharedWire.text(Data([0x63, 0xE9]), "iso-8859-1"), "cé")
        XCTAssertEqual(SharedWire.text(Data([0xEF, 0xBB, 0xBF, 0x61]), nil), "a")
        XCTAssertEqual(SharedWire.text(Data([0x61, 0xFF, 0x62]), "utf-8"), "a\u{FFFD}b")
    }

    // MARK: - The engine

    @MainActor
    private final class FakePage: EnginePage {
        var answers: [String: Any] = [:]
        private(set) var asked: [String] = []
        func answer(_ method: String, _ args: Any, viewer: String) async throws -> Any? {
            asked.append("\(viewer) \(method)")
            return answers[method]
        }
        func resend() {}
    }

    private func engine(_ settings: String = "{}") -> KotlinEngine {
        let folder = FileManager.default.temporaryDirectory.appending(path: UUID().uuidString)
        addTeardownBlock { try? FileManager.default.removeItem(at: folder) }
        return KotlinEngine(folder: folder) { settings }
    }

    private func watching(_ shared: VeraShared, kidsAge: Int = 0, addon: String? = nil) {
        shared.pageSaid(Json.encode(["type": "rules", "data": ["viewerId": "ann", "viewerName": "Ann", "kidsAge": kidsAge, "hidden": [String](), "allowed": [String]()] as JSON]))
        let manifest: JSON = [
            "id": "example", "name": "Example", "types": ["movie"], "idPrefixes": ["tt"], "resources": ["catalog", "meta"],
            "catalogs": [["id": "top", "type": "movie", "name": "Films", "extra": [["name": "search", "isRequired": true]]] as JSON],
        ]
        let addons: [JSON] = addon.map { [["transportUrl": $0 + "/manifest.json", "manifest": manifest]] } ?? []
        shared.pageSaid(Json.encode(["type": "addons", "data": ["viewer": "ann", "settled": true, "addons": addons] as JSON]))
        shared.pageIs(ready: true)
    }

    func testTheEngineAnswersThroughTheList() async throws {
        let shared = VeraShared(engine())
        XCTAssertTrue(shared.isHere)
        watching(shared)
        let moods = await shared.moods(nil)
        XCTAssertTrue(moods.contains { $0.id == "cozy" && $0.name == "Cozy" })
        let icon = await shared.icon("cozy")
        XCTAssertFalse(try XCTUnwrap(icon).line.isEmpty)
        let problem = await shared.categoryProblem("Comfort", others: ["comfort"])
        XCTAssertNotNil(problem)
        let nothing = await shared.ask("nothing")
        XCTAssertNil(nothing)
    }

    @MainActor
    func testMoreLikeThisComesFromThePageWhenAIOrdersIt() async throws {
        let page = FakePage()
        page.answers["phone.veraMore"] = ["like": [["id": "tt0000002", "type": "movie", "name": "Two"]]] as JSON
        let kotlin = engine(#"{"veraOpenRouterKey":"k"}"#)
        kotlin.join(page, posterPx: 342)
        let shared = VeraShared(kotlin)
        watching(shared)
        let more = await shared.more("movie", "tt0000001")
        XCTAssertEqual(more?.titles.map(\.id), ["tt0000002"])
        // (it's asked for the ages it knows too, once and beside this)
        XCTAssertEqual(page.asked.filter { $0 != "ann phone.veraKnownAges" }, ["ann phone.veraMore"])
    }

    /** From the words to the titles: Kotlin, URLSession and an addon */
    func testASearchThroughAnAddon() async throws {
        let site = try await Site { asked in
            asked.hasPrefix("GET /catalog/movie/top/search=lighthouse.json ")
                ? Self.ok(#"{"metas":[{"id":"tt0000002","type":"movie","name":"The Lighthouse Road"},{"id":"tt0000001","type":"movie","name":"Lighthouse"}]}"#)
                : [(0, "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\n\r\n")]
        }
        defer { site.close() }
        let shared = VeraShared(engine())
        watching(shared, addon: site.address)
        var last: SearchFound?
        for await found in shared.search("lighthouse") { last = found }
        let found = try XCTUnwrap(last)
        XCTAssertEqual(found.state, .results)
        XCTAssertFalse(found.waiting)
        let page = await shared.searchPage(found, SearchChoices())
        XCTAssertEqual(page.top?.title.id, "tt0000001")
        XCTAssertEqual(page.titles.map(\.title.id), ["tt0000002"])
    }

    func testLeavingAnAskStopsIt() async throws {
        let shared = VeraShared(engine())
        let over = expectation(description: "the ask is over")
        // (no viewer yet: it waits for one as long as it takes, and asks nothing of the web before)
        let asking = Task {
            let got = await shared.more("movie", "tt0000001")
            XCTAssertNil(got)
            over.fulfill()
        }
        try await Task.sleep(for: .milliseconds(200))
        asking.cancel()
        await fulfillment(of: [over], timeout: 5)
    }
}
