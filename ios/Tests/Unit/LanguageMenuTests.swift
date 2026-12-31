import XCTest
@testable import Dxbi

/** The cases of vera/proofs/LanguageMenuSpec.lean and of Android's VeraLanguageMenuTest */
final class LanguageMenuTests: XCTestCase {
    private typealias Sub = PlayerControlsModel.RankedSubtitle

    private func sub(_ lang: String, _ title: String = "", _ source: PlayerControlsModel.SubtitleSource = .inFile, forced: Bool = false, caption: Bool = false) -> Sub {
        Sub(trackId: 0, lang: lang, title: title, forced: forced, source: source, selected: false, caption: caption)
    }

    private func rows(_ tags: String...) -> [MenuLanguage<Sub>] { LanguageMenu.subtitles(tags.map { sub($0) }, wanted: []) }
    private func titles<T>(_ row: MenuLanguage<T>) -> [String] { row.versions.map { [$0.title, $0.detail].filter { !$0.isEmpty }.joined(separator: " | ") } }

    private func opened<T>(_ all: [MenuLanguage<T>], _ wanted: [String], plays: String? = nil) -> LanguageMenu {
        let menu = LanguageMenu(wanted: wanted)
        menu.look(all, keep: plays)
        return menu
    }

    func testAFewLanguagesAreAllOnTheMenuTheViewersFirst() {
        let all = rows("de", "en", "fr")
        let menu = opened(all, ["fre", "ja"])
        XCTAssertEqual(menu.main(all).map(\.name), ["French", "English", "German"])
        XCTAssertTrue(menu.more(all).isEmpty)
    }

    func testWithManyTheMenuHasTheViewersAndWhatPlays() {
        let all = rows("ar", "da", "nl", "en", "fr", "de", "it")
        let menu = opened(all, ["en", "ja", "fr"], plays: "deu")
        XCTAssertEqual(menu.main(all).map(\.name), ["English", "French", "German"])
        XCTAssertEqual(menu.more(all).map(\.name), ["Arabic", "Danish", "Dutch", "German", "Italian"])
        // (none of the viewer's: the first there are)
        XCTAssertEqual(opened(all, [], plays: "ita").main(all).map(\.name), ["Arabic", "Danish", "Dutch", "Italian"])
    }

    func testPicksAndSubtitlesGoingOffMoveNoRow() {
        let all = rows("ar", "da", "nl", "en", "fr", "de", "it")
        let menu = opened(all, ["en", "fr"], plays: "deu")
        for plays in [nil, "dan", nil, "ara", "eng", "deu", "ita"] as [String?] {
            let before = menu.rows
            menu.look(all, keep: plays)
            XCTAssertEqual(Array(menu.rows.main.prefix(before.main.count)), before.main)
            XCTAssertEqual(menu.rows.more, before.more)
            let once = menu.rows
            menu.look(all, keep: plays)
            XCTAssertEqual(menu.rows, once, "a redraw changes nothing")
        }
        XCTAssertEqual(menu.main(all).map(\.name), ["English", "French", "German", "Danish", "Arabic", "Italian"])
    }

    func testLanguagesThatComeInLateMoveNoRow() {
        let own = rows("en", "fr", "de", "it", "es")
        let all = rows("en", "fr", "de", "it", "es", "ja", "ar")
        let menu = opened(own, ["en", "ja"], plays: "eng")
        menu.look(all, keep: "eng")
        // (Japanese is one of the viewer's, so it's on the menu itself)
        XCTAssertEqual(menu.main(all).map(\.name), ["English", "French", "German", "Italian", "Spanish", "Japanese"])
        XCTAssertEqual(menu.more(all).map(\.name), ["Arabic"])
        // Room for one more
        let three = rows("en", "it", "fr")
        let few = opened(rows("en", "it"), ["it"])
        few.look(three, keep: nil)
        XCTAssertEqual(few.main(three).map(\.name), ["Italian", "English", "French"])
        // More languages is by name again the next time it opens
        let late = rows("en", "de", "it", "nl", "pt", "sv", "ar")
        let grown = opened(rows("en", "de", "it", "nl", "pt", "sv"), ["en"])
        grown.look(late, keep: nil)
        XCTAssertEqual(grown.more(late).map(\.name), ["Dutch", "German", "Italian", "Portuguese", "Swedish", "Arabic"])
        grown.sort(late)
        XCTAssertEqual(grown.more(late).map(\.name), ["Arabic", "Dutch", "German", "Italian", "Portuguese", "Swedish"])
    }

    func testALanguageIsOneRowWhateverItsTagsSay() {
        let all = LanguageMenu.subtitles(
            [sub("pt-BR"), sub("por"), sub("pob", "3", .fromAddon), sub("en"), sub("eng", "eng", .fromAddon), sub("", "English SDH")], wanted: ["en"]
        )
        XCTAssertEqual(all.map(\.name), ["English", "Portuguese"])
        XCTAssertEqual(titles(all[0]), ["In the file", "SDH | In the file", "From a subtitle addon"])
        XCTAssertEqual(titles(all[1]), ["Brazil | In the file", "In the file", "Brazil | From a subtitle addon"])
    }

    func testATapPlaysAWholeSubtitleBeforeSignsOnlyAndTheNearestFirst() {
        let all = LanguageMenu.subtitles([
            sub("en", "Signs & Songs"), sub("en", forced: true), sub("en", "English", .fromAddon), sub("en", "English", .fromAddon), sub("en", "English (SDH)", .withStream),
        ], wanted: [])
        XCTAssertEqual(all.count, 1)
        XCTAssertEqual(titles(all[0]), ["SDH | With this stream", "From a subtitle addon", "From a subtitle addon 2", "Signs & Songs | In the file", "Signs only | In the file"])
    }

    func testANameInTheLanguagesOwnWordsAddsNothing() {
        XCTAssertEqual(titles(LanguageMenu.subtitles([sub("fr", "Français")], wanted: [])[0]), ["In the file"])
        XCTAssertEqual(titles(LanguageMenu.subtitles([sub("fr", "Français (Canada)")], wanted: [])[0]), ["Canada | In the file"])
    }

    func testThoseThatNameNoLanguageAreLast() {
        XCTAssertEqual(LanguageMenu.subtitles([sub("und", "Notes"), sub("fr")], wanted: ["en"]).map(\.name), ["French", "Notes"])
        let several = LanguageMenu.subtitles([sub("", "Notes"), sub("und"), sub("fr")], wanted: ["en"])
        XCTAssertEqual(several.map(\.name), ["French", "Other"])
        XCTAssertEqual(titles(several[1]), ["Notes | In the file", "In the file"])
        // (and "" is never one of the viewer's)
        XCTAssertEqual(opened(several, ["", "und"]).main(several).map(\.name), ["French", "Other"])
    }

    func testSoundIsNamedByWhatItIsAndACommentaryIsLast() {
        func track(_ id: Int, _ lang: String, _ title: String = "", _ channels: Int = 6, _ codec: String = "eac3") -> MPV.Track {
            MPV.Track(id: id, type: "audio", title: title, lang: lang, codec: codec, channels: channels, external: false, forced: false, file: "", selected: false)
        }
        let all = LanguageMenu.audio([track(1, "en", "Director's commentary", 2, "aac"), track(2, "en"), track(3, "", "English Stereo", 2, ""), track(4, "", "Main")], wanted: [])
        XCTAssertEqual(all.map(\.name), ["English", "Main"])
        XCTAssertEqual(titles(all[0]), ["5.1 | EAC3", "Stereo", "Director's commentary | Stereo · AAC"])
        // (one only the file's own mark tells about)
        var marked = track(1, "en", "", 2, "aac")
        marked.commentary = true
        XCTAssertEqual(titles(LanguageMenu.audio([marked, track(2, "en")], wanted: [])[0]), ["5.1 | EAC3", "Commentary | Stereo · AAC"])
    }

    func testATapOnWhatPlaysOpensItsVersionsAndNeverStartsItAnew() {
        XCTAssertEqual(LanguageMenu.tap(plays: false, count: 3), .play)
        XCTAssertEqual(LanguageMenu.tap(plays: true, count: 2), .versions)
        XCTAssertEqual(LanguageMenu.tap(plays: true, count: 1), .nothing)
        // (while another copy's sound is on its way, a tap on what plays keeps it)
        XCTAssertEqual(LanguageMenu.tap(plays: true, getting: true, count: 2), .keep)
        XCTAssertEqual(LanguageMenu.tap(plays: false, getting: true, count: 2), .play)
    }

    /** One row a language, whatever copy it's from: the video's own first, and another copy's says so */
    func testAnotherCopysLanguagesAreInTheSameList() {
        func track(_ id: Int, _ lang: String, _ title: String = "", file: String = "") -> MPV.Track {
            MPV.Track(id: id, type: "audio", title: title, lang: lang, codec: "ac3", channels: 6, external: !file.isEmpty, forced: false, file: file, selected: false)
        }
        let latin = BorrowLanguage(name: "Spanish (Latino)", code: "spa", region: "latin")
        let all = LanguageMenu.audio(
            [track(1, "eng"), track(2, "es-419", "Spanish (Latino)", file: "borrowed")], borrowed: { $0.file == "borrowed" },
            others: [BorrowLanguage(name: "Spanish", code: "spa"), BorrowLanguage(name: "German", code: "deu"), BorrowLanguage(name: "English", code: "eng")], wanted: ["eng"]
        )
        XCTAssertEqual(all.map(\.name), ["English", "German", "Spanish"])
        XCTAssertEqual(titles(all[0]), ["5.1 | AC3", "From another copy"])
        XCTAssertEqual(titles(all[1]), ["From another copy"])
        XCTAssertEqual(titles(all[2]), ["Latin America | 5.1 · AC3 · From another copy", "From another copy"])
        // (the same words before and after it was got)
        XCTAssertEqual(titles(LanguageMenu.audio([], others: [latin], wanted: [])[0]), ["Latin America | From another copy"])
        // one that couldn't be had makes way for the next, until none is left
        XCTAssertEqual(LanguageMenu.best(all[0].versions) { $0 == all[0].versions[0].of }, all[0].versions[1].of)
        XCTAssertEqual(LanguageMenu.best(all[0].versions) { _ in true }, all[0].versions[0].of)
    }

    func testTheAudioMenuSaysWhyItHasNothingFromOtherCopies() {
        XCTAssertEqual(BorrowNote.of(possible: false, looking: true, found: nil), "")
        XCTAssertEqual(BorrowNote.of(possible: true, looking: true, found: 0), BorrowNote.looking)
        XCTAssertEqual(BorrowNote.of(possible: true, looking: false, found: nil), BorrowNote.missed)
        XCTAssertEqual(BorrowNote.of(possible: true, looking: false, found: 0), BorrowNote.none)
        XCTAssertEqual(BorrowNote.of(possible: true, looking: false, found: 2), "")
        XCTAssertTrue(BorrowNote.looks(looking: false, found: nil))
        XCTAssertTrue(BorrowNote.looks(looking: false, found: 0))
        XCTAssertFalse(BorrowNote.looks(looking: false, found: 1))
        XCTAssertFalse(BorrowNote.looks(looking: true, found: nil))
    }

    func testOnADubInTheSameLanguageCaptionAndDubLabelsBeatRegularAndSignsStayLast() {
        let regular = sub("en", "English", .inFile)
        let addonDub = sub("en", "English (Dubtitles)", .fromAddon)
        let fileSdh = sub("en", "English (SDH)", .inFile)
        let signsDub = sub("en", "English Dub (Signs & Songs)", .inFile, forced: true)
        let row = LanguageMenu.subtitles([signsDub, regular, addonDub, fileSdh], wanted: [], dubLanguage: "eng")[0]
        XCTAssertEqual(row.versions.map(\.of), [fileSdh, addonDub, regular, signsDub])
    }

    func testNotOnADubKeepsRegularAheadOfSdhWithinASource() {
        let fileSdh = sub("en", "English [SDH]", .inFile, caption: true)
        let fileRegular = sub("en", "English", .inFile)
        let streamSdh = sub("en", "English (SDH)", .withStream)
        let addonRegular = sub("en", "English", .fromAddon)
        for dub in [nil, "fra"] as [String?] {
            let row = LanguageMenu.subtitles([addonRegular, streamSdh, fileSdh, fileRegular], wanted: [], dubLanguage: dub)[0]
            XCTAssertEqual(row.versions.map(\.of), [fileRegular, fileSdh, streamSdh, addonRegular])
        }
    }

    func testHearingImpairedFlagWithoutALabelShowsSdhAndWinsOnADub() {
        let plain = sub("en", "", .inFile)
        let flagged = sub("en", "", .inFile, caption: true)
        let dubRow = LanguageMenu.subtitles([plain, flagged], wanted: [], dubLanguage: "en")[0]
        XCTAssertEqual(dubRow.versions.map(\.of), [flagged, plain])
        XCTAssertEqual(titles(dubRow), ["SDH | In the file", "In the file"])
        XCTAssertEqual(PlayerControlsModel.dubLanguage(audioLang: "en", originalLanguage: "ja"), "eng")
        XCTAssertNil(PlayerControlsModel.dubLanguage(audioLang: "en", originalLanguage: "en"))
        XCTAssertNil(PlayerControlsModel.dubLanguage(audioLang: "en", originalLanguage: ""))
    }
}
