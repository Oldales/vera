import SwiftUI
import UIKit
import XCTest
@testable import Dxbi

/** Settings catalog, search, dependency blocking, secret masking, and ProfilesLane isolation rules */
@MainActor
final class SettingsTests: XCTestCase {
    private func setting(
        _ key: String,
        type: String = "toggle",
        label: String = "",
        description: String = "",
        sharedBy: String = "",
        options: [(Any, String)] = [],
        value: Any = false
    ) -> Setting {
        Setting([
            "key": key,
            "type": type,
            "label": label.isEmpty ? key : label,
            "description": description,
            "group": "",
            "sharedBy": sharedBy,
            "options": options.map { ["value": $0.0, "label": $0.1] as JSON },
            "value": value,
        ])
    }

    func testIndexGroupAndSectionOrderMatchesAndroid() {
        XCTAssertEqual(SettingsCatalog.indexGroups.map(\.title), [
            "Look & Home",
            "Watching & playback",
            "Profile, keys & privacy",
        ])
        XCTAssertEqual(SettingsCatalog.sections.map(\.name), [
            "Look & sound",
            "Home",
            "Library",
            "Streams",
            "Player",
            "Episodes",
            "Subtitles & audio",
            "Watch party",
            "Reviews & ratings",
            "Profile",
            "AI & API keys",
            "Privacy & sync",
        ])
    }

    /** Anything new the page sends automatically lands in More without a hardcoded list in Swift */
    func testUnplacedPluginSettingsAppearInMore() {
        let known = setting("billboard", label: "Billboard on Home", value: true)
        let brandNew = setting("veraBrandNewToggle", label: "Future feature", description: "Sent only by the page", value: true)
        let withoutExtra = SettingsCatalog.sections(with: [known])
        XCTAssertFalse(withoutExtra.contains { $0.name == "More" })

        let withExtra = SettingsCatalog.sections(with: [known, brandNew])
        let more = withExtra.first { $0.name == "More" }
        XCTAssertNotNil(more)
        XCTAssertEqual(more?.keys, ["veraBrandNewToggle"])
    }

    /** API key summaries never expose the key value, and search never matches a key's raw characters */
    func testSecretKeysAreMaskedAndExcludedFromSearch() {
        let fakeSecret = "made-up-secret-998877"
        let tmdb = setting("tmdbKey", type: "input", label: "TMDB key", value: fakeSecret)
        let tvdb = setting("tvdbKey", type: "input", label: "TVDB key", sharedBy: "Alexandria", value: "")
        let mdb = setting("mdblistKey", type: "input", label: "MDBList key", value: "")

        let tmdbSummary = SettingsCatalog.summary(of: tmdb)
        XCTAssertTrue(tmdbSummary.hasPrefix("Added · "))
        XCTAssertFalse(tmdbSummary.contains(fakeSecret))
        XCTAssertTrue(SettingsCatalog.summary(of: tvdb).hasPrefix("Shared by Alexandria · "))
        XCTAssertTrue(SettingsCatalog.summary(of: mdb).hasPrefix("Not added · "))

        let byKey = Dictionary([tmdb, tvdb, mdb].map { ($0.key, $0) }, uniquingKeysWith: { _, latest in latest })
        let sections = SettingsCatalog.sections(with: [tmdb, tvdb, mdb])

        // Searching by name or purpose finds the key row
        let byPurpose = SettingsCatalog.search(query: "tmdb cast", sections: sections) { byKey[$0] }
        XCTAssertEqual(byPurpose.first?.section.name, "AI & API keys")
        XCTAssertEqual(byPurpose.first?.hits.map(\.key), ["tmdbKey"])

        // Searching for characters inside the saved secret never reveals a match
        let bySecret = SettingsCatalog.search(query: "998877", sections: sections) { byKey[$0] }
        XCTAssertTrue(bySecret.isEmpty)

        // Secret masking holds even if a malformed secret key arrives typed as a select
        let selectSecret = setting("veraOpenRouterKey", type: "select", label: "OpenRouter key", value: fakeSecret)
        let selectSummary = SettingsCatalog.summary(of: selectSecret)
        XCTAssertTrue(selectSummary.hasPrefix("Added · "))
        XCTAssertFalse(selectSummary.contains(fakeSecret))
    }

    func testDependencyAndKeyBlockingRules() {
        let allOff: [String: Setting] = [
            "billboard": setting("billboard", value: false),
            "skipButtons": setting("skipButtons", value: false),
            "watchParty": setting("watchParty", value: false),
            "tmdbKey": setting("tmdbKey", type: "input", value: ""),
            "veraOpenRouterKey": setting("veraOpenRouterKey", type: "input", value: ""),
        ]
        XCTAssertEqual(SettingsCatalog.whyBlocked("billboardSource", in: allOff), "Turn on Billboard on Home to choose")
        XCTAssertEqual(SettingsCatalog.whyBlocked("autoSkip", in: allOff), "Turn on Skip intro, recap & credits to choose")
        XCTAssertEqual(SettingsCatalog.whyBlocked("partyFollow", in: allOff), "Turn on Watch party first")
        XCTAssertEqual(SettingsCatalog.whyBlocked("veraAiRerank", in: allOff), "Needs an OpenRouter key")

        // Turning billboard + OpenRouter on still blocks AI billboard until TMDB is added or shared
        var withOpenRouter = allOff
        withOpenRouter["billboard"] = setting("billboard", value: true)
        withOpenRouter["veraOpenRouterKey"] = setting("veraOpenRouterKey", type: "input", value: "made-up-or")
        XCTAssertNil(SettingsCatalog.whyBlocked("billboardSource", in: withOpenRouter))
        XCTAssertNil(SettingsCatalog.whyBlocked("veraAiRerank", in: withOpenRouter))
        XCTAssertEqual(SettingsCatalog.whyBlocked("veraAiBillboard", in: withOpenRouter), "Needs a TMDB key")

        // Shared TMDB key satisfies the TMDB requirement
        withOpenRouter["tmdbKey"] = setting("tmdbKey", type: "input", sharedBy: "Sam", value: "")
        XCTAssertNil(SettingsCatalog.whyBlocked("veraAiBillboard", in: withOpenRouter))
    }

    func testNamesShortLabelsAndSummaries() {
        XCTAssertEqual(SettingsCatalog.shortLabel("Watch party: follow the host"), "Follow the host")
        XCTAssertEqual(SettingsCatalog.shortLabel("Reviews: critics"), "Critics")
        XCTAssertEqual(SettingsCatalog.name(of: setting("profileSync", label: "Keep viewers and settings")), "Cloud sync")
        XCTAssertEqual(SettingsCatalog.summary(of: setting("veraStreamHide", type: "input", value: "")), "None")
        XCTAssertEqual(SettingsCatalog.summary(of: setting("veraStreamPrefer", type: "input", value: "Remux")), "Remux")
        XCTAssertEqual(SettingsCatalog.summary(of: setting("veraAiModel", type: "input", value: "")), "Default")
        XCTAssertEqual(
            SettingsCatalog.aiStatusLine(of: setting("veraAiModel", type: "input", description: "Model name.\nLast run: ok")),
            "Last run: ok"
        )
        XCTAssertNil(SettingsCatalog.aiStatusLine(of: setting("veraAiModel", type: "input", description: "Model name.")))
    }

    func testStremioLanguageAndSubtitleSettings() throws {
        let audio = try XCTUnwrap(SettingsCatalog.stremioSetting("st.audioLanguage") { _ in "fre" })
        XCTAssertEqual(SettingsCatalog.chosenLabel(of: audio), "French")

        let size = try XCTUnwrap(SettingsCatalog.stremioSetting("st.subtitlesSize") { _ in 125 })
        XCTAssertEqual(SettingsCatalog.chosenLabel(of: size), "125%")

        let outlineClear = try XCTUnwrap(SettingsCatalog.stremioSetting("st.subtitlesOutlineColor") { _ in "#12345600" })
        XCTAssertEqual(SettingsCatalog.chosenLabel(of: outlineClear), "None")

        let customColour = try XCTUnwrap(SettingsCatalog.stremioSetting("st.subtitlesTextColor") { _ in "#112233FF" })
        XCTAssertEqual(SettingsCatalog.chosenLabel(of: customColour), "Custom")

        // Subtitle preview scales monotonically across all picker percentages (75%..250%)
        let scales = [75, 100, 125, 150, 175, 200, 250].map(SubtitlePreviewCard.scaleFactor(for:))
        for i in 1..<scales.count {
            XCTAssertGreaterThan(scales[i], scales[i - 1])
        }
        XCTAssertEqual(SubtitlePreviewCard.scaleFactor(for: 100), 1.0, accuracy: 0.0001)
        XCTAssertTrue(SubtitlePreviewCard.isCustomHex("#112233FF"))
        XCTAssertFalse(SubtitlePreviewCard.isCustomHex("#FFFFFFFF"))
        XCTAssertFalse(SubtitlePreviewCard.isCustomHex("#11223300"))
    }

    func testProfilesLaneOptimisticSettingsAndViewerIsolation() {
        let lane = ProfilesLane()
        let firstGen = lane.generation
        lane.settings = [setting("billboard", value: true)]
        lane.accentKey = "blue"
        lane.adultOn = true
        XCTAssertTrue(lane.unlockKids(for: firstGen))
        XCTAssertTrue(lane.kidsUnlocked)
        lane.vaultConfigured = true
        lane.syncServerActive = "built-in"

        let token = lane.recordStremioChoice("subtitlesSize", value: 150)
        XCTAssertEqual(lane.stremioChosen["subtitlesSize"] as? Int, 150)

        // Matching answer from Stremio clears the optimistic override
        lane.reconcileStremio(["subtitlesSize": 150])
        XCTAssertNil(lane.stremioChosen["subtitlesSize"])

        // Unconfirmed choice is cleared by its own token, not a newer one
        let first = lane.recordStremioChoice("audioLanguage", value: "jpn")
        let second = lane.recordStremioChoice("audioLanguage", value: "kor")
        lane.clearStremioChoiceIfCurrent("audioLanguage", token: first, sessionGeneration: firstGen)
        XCTAssertEqual(lane.stremioChosen["audioLanguage"] as? String, "kor")
        lane.clearStremioChoiceIfCurrent("audioLanguage", token: second, sessionGeneration: firstGen)
        XCTAssertNil(lane.stremioChosen["audioLanguage"])

        // Rapid Stremio writes coalesce into one batch and drain cleanly
        lane.enqueueStremioWrite("audioLanguage", value: "jpn")
        lane.enqueueStremioWrite("subtitlesSize", value: 175)
        lane.enqueueStremioWrite("subtitlesLanguage", value: nil)
        let batch = lane.drainStremioWrites()
        XCTAssertEqual(batch?["audioLanguage"] as? String, "jpn")
        XCTAssertEqual(batch?["subtitlesSize"] as? Int, 175)
        XCTAssertTrue(batch?["subtitlesLanguage"] is NSNull)
        XCTAssertNil(lane.drainStremioWrites())

        // Viewer switch increments generation, clears queued writes, and rejects stale PIN unlocks
        _ = lane.recordStremioChoice("subtitlesBold", value: true)
        lane.enqueueStremioWrite("subtitlesBold", value: true)
        let saveToken = lane.beginPluginSave("billboard")
        XCTAssertTrue(lane.isCurrentPluginSave("billboard", token: saveToken))
        lane.forget()

        XCTAssertGreaterThan(lane.generation, firstGen)
        XCTAssertFalse(lane.shouldAcceptEdit(for: firstGen))
        XCTAssertTrue(lane.shouldAcceptEdit(for: lane.generation))
        XCTAssertFalse(lane.unlockKids(for: firstGen))
        XCTAssertFalse(lane.kidsUnlocked)
        XCTAssertNil(lane.drainStremioWrites())
        XCTAssertFalse(lane.isCurrentPluginSave("billboard", token: saveToken))
        XCTAssertNil(lane.settings)
        XCTAssertFalse(lane.settingsLoadFailed)
        XCTAssertEqual(lane.accentKey, "")
        XCTAssertNil(lane.adultOn)
        XCTAssertFalse(lane.vaultConfigured)
        XCTAssertEqual(lane.syncServerActive, "")
        XCTAssertTrue(lane.stremioChosen.isEmpty)
        XCTAssertGreaterThan(token, 0)
    }

    /** A sheet opened under one viewer session cannot remain valid or save after a viewer/account/kids switch */
    func testSettingsSheetTargetInvalidatesWhenItsSessionChanges() {
        let stremio = Stremio()
        let adult = Viewer(id: "main", name: "Sam")
        stremio.viewer = adult
        let target = SettingSheetTarget(key: "tmdbKey", session: stremio.profileWriteSession)

        XCTAssertTrue(target.isCurrent(in: stremio))
        stremio.viewer = Viewer(id: "main", name: "Sam", kids: true)
        XCTAssertFalse(target.isCurrent(in: stremio))
        stremio.viewer = adult

        stremio.veraSignOutSeq += 1
        XCTAssertFalse(target.isCurrent(in: stremio))
        stremio.setStremioSetting("subtitlesSize", value: 150, expectedSession: target.session)
        XCTAssertNil(stremio.profilesLane.stremioWriteTask)

        let nextTarget = SettingSheetTarget(key: "tmdbKey", session: stremio.profileWriteSession)
        stremio.profilesLane.forget()
        XCTAssertFalse(nextTarget.isCurrent(in: stremio))
    }

    func testProfileWritesRequireTheSameViewerAndSignOutSequence() {
        let stremio = Stremio()
        stremio.viewer = Viewer(id: "main", name: "Sam")
        let session = stremio.profileWriteSession
        XCTAssertTrue(stremio.canWriteProfile(for: session))
        XCTAssertTrue(stremio.canWriteAddons(for: session))

        stremio.veraSwitchDepth += 1
        XCTAssertFalse(stremio.canWriteProfile(for: session))
        XCTAssertFalse(stremio.canWriteAddons(for: session))
        stremio.setStremioSetting("subtitlesSize", value: 150)
        stremio.updateSettings(["audioLanguage": "jpn"])
        XCTAssertNil(stremio.profilesLane.stremioChosen["subtitlesSize"])
        XCTAssertNil(stremio.profilesLane.stremioWriteTask)
        stremio.veraSwitchDepth -= 1
        XCTAssertTrue(stremio.canWriteProfile(for: session))

        stremio.viewer = Viewer(id: "main", name: "Sam", kids: true)
        XCTAssertFalse(stremio.canWriteProfile(for: session))
        let kidsSession = stremio.profileWriteSession
        XCTAssertFalse(stremio.canWriteAddons(for: kidsSession))
        XCTAssertTrue(stremio.profilesLane.unlockKids(for: kidsSession.generation))
        XCTAssertTrue(stremio.canWriteAddons(for: kidsSession))

        stremio.veraSignOutSeq += 1
        XCTAssertFalse(stremio.canWriteProfile(for: kidsSession))
        XCTAssertFalse(stremio.canWriteAddons(for: kidsSession))
    }

    func testQueuedStremioWritesDropWhenSignOutSequenceChanges() async {
        let stremio = Stremio()
        stremio.viewer = Viewer(id: "main", name: "Sam")
        stremio.updateSettings(["audioLanguage": "jpn"])
        let task = stremio.profilesLane.stremioWriteTask
        XCTAssertNotNil(task)

        stremio.veraSignOutSeq += 1
        await task?.value

        XCTAssertNil(stremio.profilesLane.stremioWriteTask)
        XCTAssertNil(stremio.profilesLane.drainStremioWrites())
    }

    func testPinWaitFormatting() {
        XCTAssertEqual(PinWait.text(12_100), "Too many tries. Wait 13 s.")
        XCTAssertEqual(PinWait.text(90_000), "Too many tries. Wait 2 min.")
        XCTAssertEqual(PinWait.text(0), "Too many tries. Wait 30 s.")
    }

    func testSharePartsFormattingAndRules() {
        XCTAssertEqual(ShareParts.code("vera-share:k7p4 qx9m"), "K7P4QX9M")
        // Strips ambiguous characters I, O, 0, 1 and caps at 8 characters
        XCTAssertEqual(ShareParts.code("i0o1K7P4-QX9MZZ"), "K7P4QX9M")
        XCTAssertEqual(ShareParts.shown("K7P4QX9M"), "K7P4 QX9M")
        XCTAssertEqual(ShareParts.shown("K7P"), "K7P")

        XCTAssertEqual(ShareParts.mask("sam@example.com"), "s••••@example.com")
        XCTAssertEqual(ShareParts.mask("not-an-email"), "")
        XCTAssertEqual(ShareParts.mask(nil), "")

        XCTAssertEqual(ShareParts.what(home: false, settings: false), "addons")
        XCTAssertEqual(ShareParts.what(home: true, settings: false), "addons and Home")
        XCTAssertEqual(ShareParts.what(home: false, settings: true), "addons and settings")
        XCTAssertEqual(ShareParts.what(home: true, settings: true), "addons, Home and settings")

        XCTAssertEqual(ShareParts.addonKinds(["movie", "series", "movie"]), "Films, series")
        XCTAssertEqual(ShareParts.addonKinds([]), "Streams and more")

        XCTAssertNil(ShareParts.note(from: ["links": [Any](), "from": [Any]()]))
        XCTAssertEqual(ShareParts.note(from: ["links": [["name": "Alexandria"]]]), "Sharing with Alexandria")
        XCTAssertEqual(
            ShareParts.note(from: ["links": [["name": "Alexandria"], ["name": "Robin"]]]),
            "Sharing with Alexandria and Robin"
        )
        XCTAssertEqual(
            ShareParts.note(from: ["links": [["name": "A"], ["name": "B"], ["name": "C"], ["name": "D"]]]),
            "Sharing with A, B and 2 more"
        )
        XCTAssertEqual(
            ShareParts.note(from: ["links": [Any](), "from": [["name": "Jun"]]]),
            "You get Jun's setup"
        )

        XCTAssertFalse(ShareParts.canRetry(reason: "denied"))
        XCTAssertFalse(ShareParts.canRetry(reason: "ended"))
        XCTAssertFalse(ShareParts.canRetry(reason: "accountChanged"))
        XCTAssertTrue(ShareParts.canRetry(reason: "network"))
        XCTAssertTrue(ShareParts.canRetry(reason: ""))

        XCTAssertNotNil(ShareParts.qrImage(for: "vera-share:K7P4QX9M"))
    }

    func testShareOptionTriesHandlesOverlappingEditsAndRollback() {
        let tries = ShareOptionTries()

        // Two quick edits that both fail roll back to the original confirmed state (false)
        let first = tries.begin("home", shown: false)
        let second = tries.begin("home", shown: true)
        XCTAssertNil(tries.end("home", id: first, saved: nil))
        XCTAssertEqual(tries.end("home", id: second, saved: nil), false)

        // First succeeds (true), second fails -> settles on the last confirmed value (true)
        let third = tries.begin("settings", shown: false)
        let fourth = tries.begin("settings", shown: true)
        XCTAssertNil(tries.end("settings", id: third, saved: true))
        XCTAssertEqual(tries.end("settings", id: fourth, saved: nil), true)

        // ProfilesLane forgets shareNote and sensitive clipboard ownership on viewer switch
        let lane = ProfilesLane()
        lane.shareNote = "Sharing with Alexandria"
        lane.recordSensitiveClipboardCopy(changeCount: 42)
        XCTAssertTrue(lane.shouldClearSensitiveClipboard(currentChangeCount: 42))
        XCTAssertFalse(lane.shouldClearSensitiveClipboard(currentChangeCount: 43))
        lane.forget()
        XCTAssertNil(lane.shareNote)
        XCTAssertFalse(lane.shouldClearSensitiveClipboard(currentChangeCount: 42))
    }

    func testProfilePolicyRulesAndPinValidation() {
        XCTAssertTrue(ProfilePolicy.canEditProfiles(mustChoose: false))
        XCTAssertFalse(ProfilePolicy.canEditProfiles(mustChoose: true))

        XCTAssertTrue(ProfilePolicy.canShowAddProfile(mustChoose: false, isKids: false, canAdd: true, canManage: true, pinVerified: false))
        XCTAssertFalse(ProfilePolicy.canShowAddProfile(mustChoose: true, isKids: false, canAdd: true, canManage: true, pinVerified: true))
        XCTAssertFalse(ProfilePolicy.canShowAddProfile(mustChoose: false, isKids: true, canAdd: true, canManage: true, pinVerified: false))
        XCTAssertTrue(ProfilePolicy.canShowAddProfile(mustChoose: false, isKids: true, canAdd: true, canManage: true, pinVerified: true))
        XCTAssertFalse(ProfilePolicy.canShowAddProfile(mustChoose: false, isKids: false, canAdd: true, canManage: false, pinVerified: true))
        XCTAssertFalse(ProfilePolicy.canShowAddProfile(mustChoose: false, isKids: false, canAdd: false, canManage: true, pinVerified: true))

        XCTAssertTrue(ProfilePolicy.canEditStremioPin(limited: false, mustChoose: false))
        XCTAssertFalse(ProfilePolicy.canEditStremioPin(limited: true, mustChoose: false))
        XCTAssertFalse(ProfilePolicy.canEditStremioPin(limited: false, mustChoose: true))

        // Active-profile deletion recovery clears cached offline open marker, viewers list, and bumps startup recheck seq
        let defaults = UserDefaults.standard
        let priorOpen = defaults.object(forKey: "x.openViewer")
        defer {
            if let priorOpen { defaults.set(priorOpen, forKey: "x.openViewer") } else { defaults.removeObject(forKey: "x.openViewer") }
        }
        let stremio = Stremio()
        defaults.set("v2:a:accA|main:0", forKey: "x.openViewer")
        stremio.viewers = [Viewer(id: "main", name: "Sam")]
        let seqBefore = stremio.veraSignOutSeq
        stremio.veraRequireViewerRecheck()
        XCTAssertNil(defaults.string(forKey: "x.openViewer"))
        XCTAssertTrue(stremio.viewers.isEmpty)
        XCTAssertGreaterThan(stremio.veraSignOutSeq, seqBefore)

        XCTAssertTrue(ProfilePolicy.canSubmitNewPin("1234", again: "1234", stremio: true))
        XCTAssertFalse(ProfilePolicy.canSubmitNewPin("12345", again: "12345", stremio: true))
        XCTAssertTrue(ProfilePolicy.canSubmitNewPin("123456", again: "123456", stremio: false))
        XCTAssertFalse(ProfilePolicy.canSubmitNewPin("123", again: "123", stremio: false))
        XCTAssertFalse(ProfilePolicy.canSubmitNewPin("1234", again: "1235", stremio: false))
        XCTAssertEqual(ProfilePolicy.sanitizedName("  Alexandria Bartholomew-Kensington  "), "Alexandria Bartholom")
        XCTAssertEqual(ProfilePolicy.sanitizedPin("12a34-56", maxDigits: 4), "1234")
    }

    /** Only an adult alone without a PIN may open the app offline next time, and only `phone.veraProfiles` says so */
    func testOfflineOpenGoesByThePagesOwnAnswers() {
        let closed = [PageAnswers.pin, PageAnswers.locked, PageAnswers.kids, PageAnswers.two, PageAnswers.twoUnasked]
        for answer in [PageAnswers.alone] + closed {
            XCTAssertFalse(PageAnswers.read(answer.who).isEmpty)
            XCTAssertEqual(PageAnswers.read(answer.profiles).objects("list").isEmpty, false)
            // veraWho never says it: on its own it opens nothing
            XCTAssertNil(PageAnswers.read(answer.who)["instantHomeSafe"])
            XCTAssertFalse(ProfilePolicy.mayMarkOfflineOpen(profiles: PageAnswers.read(answer.who)))
        }
        let alone = PageAnswers.read(PageAnswers.alone.profiles)
        XCTAssertTrue(ProfilePolicy.mayMarkOfflineOpen(profiles: alone))
        for answer in closed { XCTAssertFalse(ProfilePolicy.mayMarkOfflineOpen(profiles: PageAnswers.read(answer.profiles)), answer.profiles) }
        for key in ["show", "mustChoose"] {
            var blocked = alone
            blocked[key] = true
            XCTAssertFalse(ProfilePolicy.mayMarkOfflineOpen(profiles: blocked), key)
        }

        // veraWho takes the marker away where someone has to choose or type a PIN, and leaves it alone otherwise
        XCTAssertFalse(ProfilePolicy.endsOfflineOpen(who: PageAnswers.read(PageAnswers.alone.who), viewers: 1))
        for answer in [PageAnswers.pin, PageAnswers.locked] {
            XCTAssertTrue(ProfilePolicy.endsOfflineOpen(who: PageAnswers.read(answer.who), viewers: 1), answer.who)
        }
        for answer in [PageAnswers.two, PageAnswers.twoUnasked] {
            XCTAssertTrue(ProfilePolicy.endsOfflineOpen(who: PageAnswers.read(answer.who), viewers: 2), answer.who)
        }
    }

    /** No answer isn't a wrong PIN, and a PIN too short to be one is never sent */
    func testPinProblemSaysWhatHappened() {
        XCTAssertEqual(ProfilePolicy.pinProblem(from: nil), ProfilePolicy.pinNoAnswer)
        // (phone.veraUnlock and phone.veraPinCheck)
        XCTAssertEqual(ProfilePolicy.pinProblem(from: ["wrongPin": true]), ProfilePolicy.pinWrong)
        XCTAssertEqual(ProfilePolicy.pinProblem(from: ["ok": false]), ProfilePolicy.pinWrong)
        XCTAssertEqual(ProfilePolicy.pinProblem(from: ["wrongPin": true, "locked": true, "retryAfterMs": 30_000]), PinWait.text(30_000))
        let changed: [JSON] = [["needPin": true], ["ok": false, "changed": true]]
        for answer in changed {
            let said = ProfilePolicy.pinProblem(from: answer)
            XCTAssertNotEqual(said, ProfilePolicy.pinWrong)
            XCTAssertNotEqual(said, ProfilePolicy.pinNoAnswer)
        }
        XCTAssertEqual(ProfilePolicy.pinProblem(from: ["error": "Sign in first."]), "Sign in first.")

        for short in ["", "1", "123"] { XCTAssertFalse(ProfilePolicy.canSubmitPin(short)) }
        for good in ["1234", "12345678"] { XCTAssertTrue(ProfilePolicy.canSubmitPin(good)) }
        XCTAssertFalse(ProfilePolicy.canSubmitPin("123456789"))
    }

    /** 18+ switched: nothing built with the old choice is left on the phone */
    func testAdultChoiceForgetsEveryKeptHomeRow() {
        let defaults = UserDefaults.standard
        let keys = ["x.forYou", "x.fresh", "x.moods", "x.homeLimits", "x.billboard", "x.billboardViewer"]
        let before = keys.map { defaults.object(forKey: $0) }
        defer { for (key, value) in zip(keys, before) { defaults.set(value, forKey: key) } }
        let stremio = Stremio()
        for key in keys { defaults.set("[]", forKey: key) }
        stremio.forgetAdultRows()
        for key in keys { XCTAssertNil(defaults.object(forKey: key), key) }
        XCTAssertNil(stremio.forYou)
        XCTAssertNil(stremio.homeLane.fresh)
        XCTAssertNil(stremio.homeLane.moodRows)
    }

    /** The page that knew the PIN is gone: its next one is locked, so the app is too */
    func testANewPageLocksKidsAgain() {
        let stremio = Stremio()
        XCTAssertTrue(stremio.profilesLane.unlockKids(for: stremio.profilesLane.generation))
        stremio.page.onGone?()
        XCTAssertFalse(stremio.profilesLane.kidsUnlocked)
        XCTAssertFalse(stremio.ready)
    }

    /** What's said about an old share code never lands on the one after it */
    func testLateShareAnswersLeaveTheNextCodeAlone() {
        let first = ShareCodeOnScreen(attempt: 0, code: "K7P4QX9M")
        XCTAssertTrue(ShareParts.mayApply(askedFor: first, now: first, waiting: true, acting: false))
        XCTAssertFalse(ShareParts.mayApply(askedFor: first, now: ShareCodeOnScreen(attempt: 1, code: "ABCD2345"), waiting: true, acting: false))
        XCTAssertFalse(ShareParts.mayApply(askedFor: first, now: ShareCodeOnScreen(attempt: 1, code: nil), waiting: true, acting: false))
        // (the server may give the same code again: still another try)
        XCTAssertFalse(ShareParts.mayApply(askedFor: first, now: ShareCodeOnScreen(attempt: 1, code: "K7P4QX9M"), waiting: true, acting: false))
        // approved or denied already, or on its way there
        XCTAssertFalse(ShareParts.mayApply(askedFor: first, now: first, waiting: false, acting: false))
        XCTAssertFalse(ShareParts.mayApply(askedFor: first, now: first, waiting: true, acting: true))
        let none = ShareCodeOnScreen()
        XCTAssertFalse(ShareParts.mayApply(askedFor: none, now: none, waiting: true, acting: false))
    }

    /** Show and Hide change one field: typing goes on where it was, and what was there stays */
    func testSecretFieldKeepsItsTextWhenHiddenAgain() throws {
        XCTAssertEqual(SecretField.replacing("made-up", NSRange(location: 7, length: 0), with: "-key")?.text, "made-up-key")
        XCTAssertEqual(SecretField.replacing("made-up", NSRange(location: 6, length: 1), with: "")?.text, "made-u")
        let pasted = try XCTUnwrap(SecretField.replacing("ab", NSRange(location: 1, length: 0), with: "x\ny"))
        XCTAssertEqual(pasted.text, "axyb")
        XCTAssertEqual(pasted.caret, 3)
        XCTAssertNil(SecretField.replacing("ab", NSRange(location: 5, length: 1), with: "c"))

        var kept = "made-up"
        let coordinator = SecretField.Coordinator(Binding(get: { kept }, set: { kept = $0 }))
        let field = SecretField.Field()
        field.delegate = coordinator
        field.text = kept
        field.isSecureTextEntry = false
        XCTAssertTrue(coordinator.textField(field, shouldChangeCharactersIn: NSRange(location: 7, length: 0), replacementString: "!"))
        field.isSecureTextEntry = true
        XCTAssertFalse(coordinator.textField(field, shouldChangeCharactersIn: NSRange(location: 7, length: 0), replacementString: "!"))
        XCTAssertEqual(kept, "made-up!")
        XCTAssertEqual(field.text, "made-up!")
        // a shown key is pasted into the field, never copied out of it
        XCTAssertTrue(SecretField.Field.allowed.contains(#selector(UIResponderStandardEditActions.paste(_:))))
        XCTAssertFalse(SecretField.Field.allowed.contains(#selector(UIResponderStandardEditActions.copy(_:))))
        XCTAssertFalse(SecretField.Field.allowed.contains(#selector(UIResponderStandardEditActions.cut(_:))))
    }

    func testOfflineOpenMarkerBindsAccountAndDiscardsLegacy() {
        let defaults = UserDefaults.standard
        let priorOpen = defaults.object(forKey: "x.openViewer")
        let priorCacheViewer = defaults.object(forKey: "x.cacheViewer")
        let priorGuest = defaults.object(forKey: "guest")
        defer {
            if let priorOpen { defaults.set(priorOpen, forKey: "x.openViewer") } else { defaults.removeObject(forKey: "x.openViewer") }
            if let priorCacheViewer { defaults.set(priorCacheViewer, forKey: "x.cacheViewer") } else { defaults.removeObject(forKey: "x.cacheViewer") }
            if let priorGuest { defaults.set(priorGuest, forKey: "guest") } else { defaults.removeObject(forKey: "guest") }
        }

        // Legacy bare viewer-only marker is discarded on launch and never authorizes offline open
        defaults.set("main:0", forKey: "x.openViewer")
        defaults.set(false, forKey: "guest")
        let stremio = Stremio()
        XCTAssertNil(defaults.string(forKey: "x.openViewer"))

        stremio.veraCacheViewer = "main:0"
        stremio.account = Account(["signedIn": true, "veraShareAccount": "accA", "user": ["email": "a@example.com"]])
        defaults.set("main:0", forKey: "x.openViewer")
        XCTAssertFalse(stremio.veraWasOpen)

        // v2 marker matches only the bound account + viewer
        let markerA = stremio.veraOfflineOpenMarker(for: "main:0")
        XCTAssertEqual(markerA, "v2:a:accA|main:0")
        defaults.set(markerA, forKey: "x.openViewer")
        XCTAssertTrue(stremio.veraWasOpen)

        // Another signed-in account with the same viewer tag cannot reuse Account A's marker
        stremio.account = Account(["signedIn": true, "veraShareAccount": "accB", "user": ["email": "b@example.com"]])
        XCTAssertFalse(stremio.veraWasOpen)

        // Signed-out / guest cannot reuse Account A's marker either
        stremio.account = nil
        stremio.guest = true
        XCTAssertFalse(stremio.veraWasOpen)
        let guestMarker = stremio.veraOfflineOpenMarker(for: "main:0")
        XCTAssertEqual(guestMarker, "v2:guest|main:0")
        defaults.set(guestMarker, forKey: "x.openViewer")
        XCTAssertTrue(stremio.veraWasOpen)

        // Switching viewers immediately clears x.openViewer
        stremio.veraOnViewerSwitch(to: Viewer(id: "two", name: "Alexandria"))
        XCTAssertNil(defaults.string(forKey: "x.openViewer"))
        XCTAssertFalse(stremio.veraWasOpen)
    }

    func testPasswordResetURLMatchesAndroid() {
        XCTAssertNil(ProfilePolicy.passwordResetURLString(email: ""))
        XCTAssertNil(ProfilePolicy.passwordResetURLString(email: "no-at-sign"))
        XCTAssertNil(ProfilePolicy.passwordResetURLString(email: "@example.com"))
        XCTAssertNil(ProfilePolicy.passwordResetURLString(email: "sam@"))
        XCTAssertNil(ProfilePolicy.passwordResetURLString(email: "a@b@example.com"))
        XCTAssertNil(ProfilePolicy.passwordResetURLString(email: "sam doe@example.com"))
        XCTAssertEqual(
            ProfilePolicy.passwordResetURLString(email: "  sam+vera@example.com "),
            "https://www.strem.io/reset-password/sam+vera@example.com"
        )
        // Characters outside @._+- (such as slash or non-ASCII) are UTF-8 percent-encoded
        XCTAssertEqual(
            ProfilePolicy.passwordResetURLString(email: "sam/1@example.com"),
            "https://www.strem.io/reset-password/sam%2F1@example.com"
        )
        XCTAssertEqual(
            ProfilePolicy.passwordResetURLString(email: "josé@example.com"),
            "https://www.strem.io/reset-password/jos%C3%A9@example.com"
        )
    }

    func testPhotoCropRectAndEncoding() throws {
        XCTAssertNil(ProfilePolicy.photoCropRect(width: 0, height: 100))
        XCTAssertNil(ProfilePolicy.photoCropRect(width: 100, height: 0))

        // Landscape crops centered horizontally
        let wide = try XCTUnwrap(ProfilePolicy.photoCropRect(width: 800, height: 400))
        XCTAssertEqual(wide, CGRect(x: 200, y: 0, width: 400, height: 400))

        // Portrait uses top-weighted 25% vertical crop for faces
        let tall = try XCTUnwrap(ProfilePolicy.photoCropRect(width: 400, height: 800))
        XCTAssertEqual(tall, CGRect(x: 0, y: 100, width: 400, height: 400))

        // Real UIImage encodes to a valid JPEG data URL under veraPhotoOk's 70,000 char ceiling
        let renderer = UIGraphicsImageRenderer(size: CGSize(width: 600, height: 400))
        let sample = renderer.image { ctx in
            ctx.cgContext.setFillColor(red: 0.25, green: 0.5, blue: 0.4, alpha: 1)
            ctx.cgContext.fill(CGRect(x: 0, y: 0, width: 600, height: 400))
        }
        let encoded = try XCTUnwrap(ProfilePolicy.encodeProfilePhoto(sample))
        XCTAssertTrue(encoded.hasPrefix("data:image/jpeg;base64,"))
        XCTAssertLessThanOrEqual(encoded.count, ProfilePolicy.maxPhotoDataLength)
    }

    /** A large photo is read small, straight from its file */
    func testPhotoIsReadSmall() throws {
        XCTAssertEqual(ProfilePolicy.readPixels(width: 8064, height: 6048), 854)
        XCTAssertEqual(ProfilePolicy.readPixels(width: 600, height: 400), 600)
        XCTAssertEqual(ProfilePolicy.readPixels(width: 60_000, height: 1_000), 8192)
        XCTAssertEqual(ProfilePolicy.readPixels(width: 0, height: 100), 0)

        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let large = UIGraphicsImageRenderer(size: CGSize(width: 3000, height: 4000), format: format).jpegData(withCompressionQuality: 0.5) { ctx in
            ctx.cgContext.setFillColor(red: 0.25, green: 0.5, blue: 0.4, alpha: 1)
            ctx.cgContext.fill(CGRect(x: 0, y: 0, width: 3000, height: 4000))
        }
        let file = folder.appendingPathComponent("large.jpg")
        try large.write(to: file)
        let photo = try XCTUnwrap(ProfilePolicy.readPhoto(file))
        XCTAssertEqual(photo.size.width, 640, accuracy: 2)
        XCTAssertEqual(photo.size.height, 854, accuracy: 2)
        XCTAssertNotNil(ProfilePolicy.encodeProfilePhoto(photo))

        let broken = folder.appendingPathComponent("broken.jpg")
        try Data("not a picture".utf8).write(to: broken)
        XCTAssertNil(ProfilePolicy.readPhoto(broken))
        XCTAssertNil(ProfilePolicy.readPhoto(folder.appendingPathComponent("missing.jpg")))
    }

    func testProfilesDataParsingAndFallback() {
        let full = ProfilesData([
            "current": "main",
            "mustChoose": false,
            "stremio": true,
            "canManage": true,
            "canAdd": true,
            "pinSet": true,
            "editNeedsPin": true,
            "ages": [["age": 7, "label": "up to 7"], ["age": 12, "label": "up to 12"]],
            "list": [
                ["id": "main", "name": "Sam", "colour": "#3f7a68", "kids": 0, "admin": true, "stremioPin": true],
                ["id": "kid", "name": "Robin", "colour": "#41679a", "kids": 12, "pinToOpen": false],
            ],
        ])
        XCTAssertTrue(full.full)
        XCTAssertTrue(full.stremio)
        XCTAssertEqual(full.ages.map(\.age), [7, 12])
        XCTAssertEqual(full.list.count, 2)
        XCTAssertTrue(full.list[0].admin)
        XCTAssertTrue(full.list[0].stremioPin)
        XCTAssertEqual(full.list[1].kids, 12)
        XCTAssertEqual(full.list[1].kidsBadgeText, "KIDS 12")

        // Fallback from phone.viewers + phone.veraWho keeps bool kids flag intact
        let fallback = ProfilesData.fromFallback(
            viewers: [
                "current": "main",
                "list": [
                    ["id": "main", "name": "Sam", "kids": false, "colour": "#3f7a68"],
                    ["id": "three", "name": "Robin", "kids": true, "colour": "#41679a"],
                ],
            ],
            who: ["show": true, "mustChoose": false, "canAdd": true]
        )
        XCTAssertFalse(fallback.full)
        XCTAssertEqual(fallback.list.count, 2)
        XCTAssertFalse(fallback.list[0].isKids)
        XCTAssertTrue(fallback.list[1].isKids)
        XCTAssertEqual(fallback.list[1].kidsBadgeText, "KIDS")
    }

    func testAvatarTileRetryAndPacer() {
        XCTAssertEqual(AvatarTileRetry.backoffMs(failures: 0), 0)
        XCTAssertEqual(AvatarTileRetry.backoffMs(failures: 1), 1_000)
        XCTAssertEqual(AvatarTileRetry.backoffMs(failures: 2), 2_000)
        XCTAssertEqual(AvatarTileRetry.backoffMs(failures: 3), 4_000)
        XCTAssertEqual(AvatarTileRetry.backoffMs(failures: 4), 8_000)
        XCTAssertEqual(AvatarTileRetry.backoffMs(failures: 9), 8_000)

        var st = AvatarTileState()
        XCTAssertTrue(AvatarTileRetry.tapPicks(st))
        for expectedFailures in 1...AvatarTileRetry.maxAuto {
            st = AvatarTileRetry.failed(st)
            XCTAssertEqual(st.phase, .waiting)
            XCTAssertEqual(st.failures, expectedFailures)
            XCTAssertTrue(AvatarTileRetry.tapPicks(st))
            st = AvatarTileRetry.retryDue(st)
            XCTAssertEqual(st.phase, .loading)
            XCTAssertEqual(st.attempt, expectedFailures)
        }
        // One more failure after maxAuto flips to .failed and disables pick-on-tap until retried
        st = AvatarTileRetry.failed(st)
        XCTAssertEqual(st.phase, .failed)
        XCTAssertFalse(AvatarTileRetry.tapPicks(st))
        let retried = AvatarTileRetry.tapped(st)
        XCTAssertEqual(retried.phase, .loading)
        XCTAssertEqual(retried.failures, 0)
        XCTAssertEqual(retried.attempt, st.attempt + 1)
        let shown = AvatarTileRetry.loaded(retried)
        XCTAssertEqual(shown.phase, .shown)
        XCTAssertEqual(shown.failures, 0)

        let pacer = AvatarTilePacer(spacingMs: 125)
        XCTAssertEqual(pacer.reserve(nowMs: 1_000, earliestMs: 1_500), 1_500)
        XCTAssertEqual(pacer.reserve(nowMs: 1_000, earliestMs: 1_500), 1_625)
        XCTAssertEqual(pacer.reserve(nowMs: 1_000, earliestMs: 1_500), 1_750)
        XCTAssertEqual(pacer.reserve(nowMs: 2_000, earliestMs: 1_500), 2_000)
    }
}

/** What `phone.veraWho` and `phone.veraProfiles` really answer, word for word: vera/test/sync/viewer-safety.test.mjs asks the
    page's own code and fails when one of these isn't it */
private enum PageAnswers {
    static func read(_ text: String) -> JSON { Json.decode(text) as? JSON ?? [:] }

    /** An adult alone, no PIN */
    static let alone = (
        who: #"""
        {"show":false,"mustChoose":false,"pinSet":false,"canAdd":true}
        """#,
        profiles: #"""
        {"current":"main","show":false,"mustChoose":false,"instantHomeSafe":true,"backdrop":"","stremio":false,"canManage":true,"avatars":[],"pinSet":false,"canAdd":true,"editNeedsPin":false,"colours":[],"pictures":[],"accents":[{"key":"amber","hex":"#e5a93c","label":"amber"}],"ages":[{"age":7,"label":"up to 7"},{"age":12,"label":"up to 12"},{"age":15,"label":"up to 15"}],"list":[{"id":"main","name":"Sam","colour":"#e5a93c","icon":null,"image":null,"kids":0,"accent":"","pinToOpen":false,"autoplay":true,"admin":false,"stremioPin":false,"manageAddons":true}]}
        """#
    )

    /** The same one, with a parental PIN on the phone */
    static let pin = (
        who: #"""
        {"show":false,"mustChoose":false,"pinSet":true,"canAdd":true}
        """#,
        profiles: #"""
        {"current":"main","show":false,"mustChoose":false,"instantHomeSafe":false,"backdrop":"","stremio":false,"canManage":true,"avatars":[],"pinSet":true,"canAdd":true,"editNeedsPin":false,"colours":[],"pictures":[],"accents":[{"key":"amber","hex":"#e5a93c","label":"amber"}],"ages":[{"age":7,"label":"up to 7"},{"age":12,"label":"up to 12"},{"age":15,"label":"up to 15"}],"list":[{"id":"main","name":"Sam","colour":"#e5a93c","icon":null,"image":null,"kids":0,"accent":"","pinToOpen":false,"autoplay":true,"admin":false,"stremioPin":false,"manageAddons":true}]}
        """#
    )

    /** The same one, locked with "Ask for the PIN" */
    static let locked = (
        who: #"""
        {"show":true,"mustChoose":true,"pinSet":true,"canAdd":false}
        """#,
        profiles: #"""
        {"current":"main","show":true,"mustChoose":true,"instantHomeSafe":false,"backdrop":"","stremio":false,"canManage":false,"avatars":[],"pinSet":true,"canAdd":false,"editNeedsPin":true,"colours":[],"pictures":[],"accents":[{"key":"amber","hex":"#e5a93c","label":"amber"}],"ages":[{"age":7,"label":"up to 7"},{"age":12,"label":"up to 12"},{"age":15,"label":"up to 15"}],"list":[{"id":"main","name":"Sam","colour":"#e5a93c","icon":null,"image":null,"kids":0,"accent":"","pinToOpen":true,"autoplay":true,"admin":false,"stremioPin":false,"manageAddons":true}]}
        """#
    )

    /** A kids profile alone */
    static let kids = (
        who: #"""
        {"show":false,"mustChoose":false,"pinSet":false,"canAdd":false}
        """#,
        profiles: #"""
        {"current":"main","show":false,"mustChoose":false,"instantHomeSafe":false,"backdrop":"","stremio":false,"canManage":true,"avatars":[],"pinSet":false,"canAdd":false,"editNeedsPin":false,"colours":[],"pictures":[],"accents":[{"key":"amber","hex":"#e5a93c","label":"amber"}],"ages":[{"age":7,"label":"up to 7"},{"age":12,"label":"up to 12"},{"age":15,"label":"up to 15"}],"list":[{"id":"main","name":"Sam","colour":"#e5a93c","icon":null,"image":null,"kids":7,"accent":"","pinToOpen":false,"autoplay":true,"admin":false,"stremioPin":false,"manageAddons":true}]}
        """#
    )

    /** Two adults, asked who is watching */
    static let two = (
        who: #"""
        {"show":true,"mustChoose":false,"pinSet":false,"canAdd":true}
        """#,
        profiles: #"""
        {"current":"main","show":true,"mustChoose":false,"instantHomeSafe":false,"backdrop":"","stremio":false,"canManage":true,"avatars":[],"pinSet":false,"canAdd":true,"editNeedsPin":false,"colours":[],"pictures":[],"accents":[{"key":"amber","hex":"#e5a93c","label":"amber"}],"ages":[{"age":7,"label":"up to 7"},{"age":12,"label":"up to 12"},{"age":15,"label":"up to 15"}],"list":[{"id":"main","name":"Sam","colour":"#e5a93c","icon":null,"image":null,"kids":0,"accent":"","pinToOpen":false,"autoplay":true,"admin":false,"stremioPin":false,"manageAddons":true},{"id":"two","name":"Alexandria","colour":"#e5a93c","icon":null,"image":null,"kids":0,"accent":"","pinToOpen":false,"autoplay":true,"admin":false,"stremioPin":false,"manageAddons":true}]}
        """#
    )

    /** Two adults, with Who's watching off */
    static let twoUnasked = (
        who: #"""
        {"show":false,"mustChoose":false,"pinSet":false,"canAdd":true}
        """#,
        profiles: #"""
        {"current":"main","show":false,"mustChoose":false,"instantHomeSafe":false,"backdrop":"","stremio":false,"canManage":true,"avatars":[],"pinSet":false,"canAdd":true,"editNeedsPin":false,"colours":[],"pictures":[],"accents":[{"key":"amber","hex":"#e5a93c","label":"amber"}],"ages":[{"age":7,"label":"up to 7"},{"age":12,"label":"up to 12"},{"age":15,"label":"up to 15"}],"list":[{"id":"main","name":"Sam","colour":"#e5a93c","icon":null,"image":null,"kids":0,"accent":"","pinToOpen":false,"autoplay":true,"admin":false,"stremioPin":false,"manageAddons":true},{"id":"two","name":"Alexandria","colour":"#e5a93c","icon":null,"image":null,"kids":0,"accent":"","pinToOpen":false,"autoplay":true,"admin":false,"stremioPin":false,"manageAddons":true}]}
        """#
    )
}
