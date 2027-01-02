package com.notdxbi.dxbi.tv.lab

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.graphics.Color
import android.os.SystemClock
import androidx.test.runner.lifecycle.ActivityLifecycleMonitorRegistry
import androidx.test.runner.lifecycle.Stage
import androidx.test.uiautomator.By
import com.notdxbi.dxbi.tv.NotesDevice
import com.notdxbi.dxbi.tv.PlayerActivity
import com.notdxbi.dxbi.tv.Updates
import com.notdxbi.dxbi.tv.castlab.CastLabActivity
import com.notdxbi.dxbi.tv.castlab.LabFrames
import com.notdxbi.dxbi.tv.phone.ui.cast.CastScreens
import com.notdxbi.dxbi.tv.phone.ui.settings.SECTIONS
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraWelcome
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt
import com.notdxbi.dxbi.tv.playback.VeraGestures
import com.notdxbi.dxbi.tv.releaseNotesFor
import java.util.concurrent.atomic.AtomicBoolean
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Test

/**
 * Every screen of the phone app. Each step says what has to be on it, so an empty screen fails, and keeps a picture: what
 * it looks like is for people to check. A new screen gets its step here (AGENTS.md), and what it asks for goes in
 * src/lab/assets/android.json. Names that the iPhone's tests have too (ios/Tests/UI) are the same screen.
 */
class ScreenTests : ScreenCase() {

    @Test
    fun home() {
        open()
        waitForHome()
        pages("home")
    }

    @Test
    fun homeMenus() {
        open()
        waitForHome()
        drag(0.3f)
        tap("More for North Station")
        waitFor("Remove")
        shot("home-continue-menu")
        back()
        gone("Remove")
        scrollTo("Row options, New")
        tap("Row options, New")
        waitFor("Hide")
        shot("home-row-menu")
        back()
        gone("Hide")
        hold("Glasshouse")
        waitFor("My List")
        shot("home-hold-menu")
    }

    @Test
    fun homeSeries() {
        open()
        waitForHome()
        tap("Series")
        gone("Films")
        shot("home-series")
    }

    /** The app's short notices: as wide as their words, over the tab bar */
    @Test
    fun notices() {
        open()
        waitForHome()
        fun say(words: String, name: String, show: () -> Unit) {
            instrumentation.runOnMainSync(show)
            // (what the test read of the screen before can stay as it was for the first notice: seen once, so it reads it anew)
            if (!until(8_000) { instrumentation.uiAutomation.clearCache(); shows(words, 0) }) throw AssertionError("\"$words\" never showed. On screen: ${words()}")
            SystemClock.sleep(400)
            keep(name)
        }
        say("Learned speeds", "notice") { VeraNotice.say(app, "Learned speeds forgotten") }
        // (with onGone they stay longer)
        say("Popular films hidden", "notice-undo") { VeraNotice.offer(app, "Popular films hidden", "Undo", onGone = {}) {} }
        say("still loading", "notice-long") { VeraNotice.say(app, "Your library is still loading. Try again in a moment.") }
    }

    @Test
    fun editHome() {
        open()
        waitForHome()
        scrollTo("Edit Home")
        tap("Edit Home")
        waitFor("Drag to reorder")
        pages("edit-home")
    }

    @Test
    fun film() {
        openFilm()
        pages("film")
    }

    @Test
    fun filmMenus() {
        openFilm()
        tap("More")
        waitFor("Hide from lists")
        shot("film-more")
        tap("Reviews")
        waitFor("nightshift")
        shot("reviews")
        back()
        waitFor("Two engineers")
        scrollTo("All cast and info")
        tap("All cast and info")
        waitFor("Cast & Info")
        shot("film-info")
        back()
        gone("Cast & Info")
        scrollTo("Ada Moreau")
        tap("Ada Moreau")
        waitFor("Born")
        shot("person")
    }

    @Test
    fun studio() {
        openFilm()
        scrollTo("NIGHT FERRY PICTURES")
        tap("NIGHT FERRY PICTURES")
        waitFor("Red Line")
        shot("studio")
    }

    @Test
    fun streams() {
        openFilm()
        tap("Streams")
        waitFor("Play the best stream")
        shot("streams")
        tap("Best match")
        waitFor("Most seeds")
        shot("streams-sort")
        back()
        tap("Any quality")
        // (the streams under the menu say 4K too, but an open menu is all there is to find)
        gone("Best match")
        waitFor("4K")
        shot("streams-quality")
        back()
        tap("More ways to play")
        waitFor("Cast to a TV")
        shot("streams-ways")
        back()
        gone("Cast to a TV")
        // (this one doesn't play: the list comes back with its stub gone. `torn` tries one again)
        tap("HDTV torrent")
        waitFor("Didn’t play")
        shot("streams-torn")
    }

    /** Vera's own pick doesn't play: the list isn't opened for that, and has its ticket torn when the viewer opens it. Called off, it stays torn; once it plays it's whole */
    @Test
    fun torn() {
        openFilm("android-torn")
        // (the guide holds the video at its first picture, and a slow phone can lose that one)
        VeraGestures.guideDone(app)
        tap("Streams")
        // (asked of the app itself: without a graphics card one look at the loading screen can take longer than the stream does to start)
        val failed = AtomicBoolean()
        val listening = CoroutineScope(Dispatchers.Default).launch(start = CoroutineStart.UNDISPATCHED) { VeraStarting.outcomes.collect { if (!it.played) failed.set(true) } }
        tap("Play the best stream")
        if (!until { failed.get() }) throw AssertionError("the stream never failed")
        listening.cancel()
        pageInFront()
        waitFor("Two engineers")
        tap("Streams")
        waitFor("Didn’t play · 4K HDR")
        shot("streams-best-torn")
        tap("Didn’t play · 4K HDR")
        // (Back before that would close the list)
        if (!until { VeraStarting.ticket.value?.covers == true }) throw AssertionError("the loading screen never came")
        SystemClock.sleep(2_500)
        back()
        waitFor("Didn’t play · 4K HDR")
        // (that try counted too: this one plays)
        tap("Didn’t play · 4K HDR")
        waitForVideo()
        back()
        waitFor("Two engineers")
        tap("Streams")
        waitFor("Play the best stream")
        gone("Didn’t play")
    }

    /** A stream picked from the list: its ticket is on the loading screen, and Back has the list again */
    @Test
    fun ticket() {
        openFilm("android-ticket")
        tap("Streams")
        tap("Play the best stream")
        waitFor("Starting…")
        SystemClock.sleep(2_500)
        keep("streams-ticket")
        back()
        waitFor("Any quality")
        tap("4K")
        waitFor("Starting…")
        back()
        waitFor("Any quality")
    }

    /** Taps beside and above Lumi while the video loads, on its three loading screens: the entrance goes on, and never starts over */
    @Test
    fun besideLumi() {
        openFilm("android-ticket")
        tap("Streams")
        for (style in listOf("lumi_flare", "lumi", "lumi_spiral")) {
            instrumentation.runOnMainSync { VeraLook.setStartScreenStyle(style) }
            tap("Play the best stream")
            waitFor("Starting…")
            val lumi = VeraStarting.activeStage.value ?: throw AssertionError("$style: no Lumi on the loading screen")
            for ((x, y) in listOf(0.2f to 0.42f, 0.8f to 0.42f, 0.2f to 0.42f)) {
                // (the test moves Lumi's clock on itself: GitHub's phone draws 3 frames a second, and the loading screen gives up after 40 s.
                // With the star on Lumi: while it's away, a tap did nothing before either)
                var tappedAt = 0f
                instrumentation.runOnMainSync {
                    while (!lumi.starReady) lumi.step(1f / 60f)
                    tappedAt = lumi.introElapsed
                }
                device.click((device.displayWidth * x).toInt(), (device.displayHeight * y).toInt())
                // (the eyes went to the finger's side, and it's gone again. Each tap is on the other side than the one before)
                val arrived = until {
                    var there = false
                    instrumentation.runOnMainSync { there = lumi.pointerX * (x - 0.5f) > 0f && !lumi.pointerActive }
                    there
                }
                if (!arrived) throw AssertionError("$style: the tap at $x, $y never reached Lumi")
                var startedOver = false
                instrumentation.runOnMainSync {
                    // (it would dip first, then start from 0: by now it can have done both)
                    startedOver = lumi.introElapsed < tappedAt
                    repeat(30) {
                        val before = lumi.introElapsed
                        lumi.step(1f / 60f)
                        if (lumi.replayDipRemaining > 0f || lumi.introElapsed <= before) startedOver = true
                    }
                }
                if (startedOver) throw AssertionError("$style: a tap at $x, $y started the entrance over")
            }
            if (VeraStarting.activeStage.value !== lumi) throw AssertionError("$style: the loading screen has another Lumi now")
            keep("beside-$style")
            back()
            waitFor("Any quality")
        }
    }

    @Test
    fun series() {
        openSeries()
        pages("series")
    }

    @Test
    fun season() {
        openSeries()
        scrollTo("Season 2")
        tap("Season 2")
        waitFor("Signal Failure")
        shot("season")
        tap("Switch season")
        waitFor("Season 3")
        shot("season-picker")
        back()
        tap("Filter and sort episodes")
        waitFor("Not watched")
        shot("episode-filter")
        back()
        scrollTo("Episode actions for Signal Failure")
        tap("Episode actions for Signal Failure")
        waitFor("Mark as watched")
        shot("episode-menu")
    }

    @Test
    fun seasonExtras() {
        openSeries()
        scrollTo("Season 2")
        tap("Season 2")
        waitFor("Signal Failure")
        tap("Cast, Extras & More")
        waitFor("Trailers & Extras")
        shot("season-extras")
    }

    @Test
    fun search() {
        openTab("Search", "Feel-good")
        pages("search")
    }

    @Test
    fun moodsAndGenres() {
        openTab("Search", "Feel-good")
        tap("Feel-good")
        waitFor("Harbour Lights")
        shot("mood")
        back()
        tap("All moods")
        waitFor("Adrenaline")
        pages("moods")
    }

    @Test
    fun allGenres() {
        openTab("Search", "Feel-good")
        scrollTo("All genres")
        tap("All genres")
        waitFor("Fantasy")
        shot("genres")
    }

    @Test
    fun createMood() {
        openTab("Search", "Create a mood")
        tap("Create a mood")
        waitFor("What mood are you in?")
        shot("mood-create")
    }

    @Test
    fun browse() {
        openTab("Search", "Feel-good")
        tap("Open in Browse")
        waitFor("The Long Orbit")
        shot("browse")
        tap("Filter and sort")
        waitFor("Minimum rating")
        shot("browse-filter")
        tap("Sort")
        waitFor("Most watched")
        shot("browse-sort")
    }

    @Test
    fun results() {
        openTab("Search", "Feel-good")
        tap("Films, series, people")
        type("orbit")
        waitFor("The Long Orbit")
        shot("search-found")
    }

    @Test
    fun resultsPerson() {
        openTab("Search", "Feel-good")
        tap("Films, series, people")
        type("ada")
        waitFor("Ada Moreau")
        shot("search-person")
    }

    @Test
    fun resultsNone() {
        openTab("Search", "Feel-good")
        tap("Films, series, people")
        type("zzgh")
        waitFor("zzgh")
        SystemClock.sleep(3_000)
        shot("search-none")
    }

    @Test
    fun library() {
        openTab("Library", "The Long Orbit")
        shot("library")
        tap("Filter and sort")
        waitFor("Not started")
        shot("library-filter")
        back()
        tap("Search your library")
        type("pa")
        waitFor("Paper Tigers")
        shot("library-search")
    }

    @Test
    fun librarySelect() {
        openTab("Library", "The Long Orbit")
        hold("The Long Orbit")
        waitFor("Not interested")
        shot("library-hold")
    }

    @Test
    fun profile() {
        openTab("Profile, Sam", "Your stats")
        pages("profile")
        instrumentation.runOnMainSync { VeraUpdatePrompt.checked(VeraUpdatePrompt.CheckState.Looking, "Looking for an update…") }
        waitFor("Looking for an update")
        SystemClock.sleep(400)
        keep("profile-looking")
        instrumentation.runOnMainSync { VeraUpdatePrompt.checked(VeraUpdatePrompt.CheckState.Latest, "You have the latest: Vera 2.39.0") }
        waitFor("You have the latest")
        shot("profile-up-to-date")
        instrumentation.runOnMainSync { VeraUpdatePrompt.checked(VeraUpdatePrompt.CheckState.Failed, "Couldn't check right now. Tap to try again.") }
        waitFor("Tap to try again")
        shot("profile-check-failed")
        tap("Report a problem")
        waitFor("What went wrong")
        shot("report")
    }

    @Test
    fun editProfile() {
        openTab("Profile, Sam", "Edit profile")
        tap("Edit profile")
        waitFor("Kids profile")
        shot("profile-edit")
        tap("Change picture")
        waitFor("Nora Vane")
        shot("profile-picture")
        tap("Illustrated")
        gone("Nora Vane")
        shot("profile-picture-drawn")
    }

    @Test
    fun stats() {
        openTab("Profile, Sam", "Your stats")
        tap("Your stats")
        waitFor("Last 30 days")
        pages("stats")
    }

    @Test
    fun statsYears() {
        openTab("Profile, Sam", "Your stats")
        tap("Your stats")
        waitFor("Last 30 days")
        tap("2025")
        waitFor("Month by month")
        shot("stats-last-year")
        tap("All time")
        waitFor("See all")
        shot("stats-all-time")
        scrollTo("See all")
        tap("See all")
        gone("All time")
        shot("stats-list")
        back()
        waitFor("See all")
        scrollTo("1990s")
        tap("1990s")
        waitFor("Not seen yet")
        shot("stats-decade")
    }

    /**
     * The December story: once through as it plays, then each slide with Remove animations on, which shows the moment a slide
     * comes to, so its picture is the same each time. Then holding one, and the message once its picture is saved.
     */
    @Test
    fun statsStory() {
        openTab("Profile, Sam", "Your stats")
        tap("Your stats")
        waitFor("Your 2026")
        tap("Your 2026")
        for (i in 1..13) {
            waitFor("Slide $i of 13")
            SystemClock.sleep(900)
            tap("Slide $i of 13")
        }
        // (past the last one it closes)
        waitFor("Last 30 days")
        device.executeShellCommand("settings put global animator_duration_scale 0")
        try {
            tap("Your 2026")
            for (i in 1..13) {
                waitFor("Slide $i of 13")
                shot("story-$i")
                if (i < 13) tap("Slide $i of 13")
            }
            hold("Slide 13 of 13")
            waitFor("Download")
            shot("story-hold")
            tap("Download")
            waitFor("Saved to Photos")
            keep("story-saved")
        } finally {
            device.executeShellCommand("settings put global animator_duration_scale 1")
        }
    }

    @Test
    fun statsHistory() {
        openHistory()
        pages("history", most = 2)
        drag(-0.6f)
        tap("Cold Harbour")
        waitFor("Your rating")
        shot("history-film")
        tap("Hide from stats")
        waitFor("Undo")
        keep("history-undo")
        tap("S4 E4")
        waitFor("Delete Episode 4")
        shot("history-episodes")
        back()
        gone("Your rating")
        tap("More")
        waitFor("Hidden from stats")
        shot("history-more")
        tap("Hidden from stats")
        waitFor("Show again")
        shot("stats-hidden")
    }

    @Test
    fun statsHistoryAsks() {
        openHistory()
        tap("Remove")
        waitFor("Keep them")
        shot("history-remove-import")
        tap("Keep them")
        gone("Keep them")
        tap("More")
        tap("Delete all history")
        waitFor("Delete all history?")
        SystemClock.sleep(700)
        shot("history-delete-all")
    }

    /** Your stats when there's nothing to count, nothing yet, no answer, nothing counted any more, and no room on the server */
    @Test
    fun statsStates() {
        openTab("Profile, Sam", "Your stats")
        for ((state, words) in listOf("empty" to "Nothing here yet", "loading" to "Stats", "off" to "Watch stats are off", "full" to "Your sync space is full", "failed" to "Your stats didn't load")) {
            Lab.fixture = "stats-$state"
            tap("Your stats")
            waitFor("History")
            waitFor(words)
            shot("stats-$state")
            back()
            waitFor("Edit profile")
        }
    }

    @Test
    fun downloads() {
        openTab("Profile, Sam", "Downloads")
        tap("Downloads")
        gone("Your stats")
        shot("downloads")
    }

    @Test
    fun addons() {
        openTab("Profile, Sam", "Your stats")
        scrollTo("Addons")
        tap("Addons")
        waitFor("First Addon")
        shot("addons")
    }

    @Test
    fun share() {
        openTab("Profile, Sam", "Your stats")
        tap("Share your setup")
        waitFor("Make a code")
        pages("share")
        tap("Alexandria")
        waitFor("Stop sharing")
        shot("share-person")
    }

    @Test
    fun shareCode() {
        openTab("Profile, Sam", "Your stats")
        tap("Share your setup")
        scrollTo("Make a code")
        tap("Make a code")
        waitFor("Waiting for them")
        shot("share-code")
    }

    @Test
    fun shareEnter() {
        openTab("Profile, Sam", "Your stats")
        tap("Share your setup")
        waitFor("Make a code")
        scrollTo("Use a code")
        tap("Use a code")
        gone("Make a code")
        keyboard()
        shot("share-enter")
        type("K7P4QX9M")
        tap("Continue")
        waitFor("From Alexandria")
        pages("share-setup")
        tap("Request setup")
        waitFor("Waiting for Alexandria")
        waitFor("482 913")
        shot("share-setup-waiting")
    }

    /** Someone used your code */
    @Test
    fun shareCodeUsed() {
        openTab("Profile, Sam", "Your stats", "android-sharing")
        tap("Share your setup")
        waitFor("Waiting for your approval")
        shot("share-request")
        scrollTo("Make a code")
        tap("Make a code")
        waitFor("Request from")
        shot("share-code-used")
    }

    /** You have someone's setup, and another person says yes */
    @Test
    fun shareFrom() {
        openTab("Profile, Sam", "Your stats", "android-sharing")
        tap("Share your setup")
        waitFor("Waiting for your approval")
        scrollTo("Use a code")
        shot("share-from")
        tap("Alexandria")
        waitFor("Turn off automatic updates")
        shot("share-from-person")
        tap("Close")
        gone("Turn off automatic updates")
        tap("Use a code")
        gone("Make a code")
        type("K7P4QX9M")
        tap("Continue")
        waitFor("From Alexandria")
        tap("Request setup")
        waitFor("You're set")
        // (the ring stands still for a second, then Lumi takes its place)
        SystemClock.sleep(2_000)
        shot("share-setup-done")
    }

    /** Every page the app's own list has (VeraSettingsCatalog.kt): a new one is in the pictures by itself */
    @Test
    fun settings() {
        openSettings()
        pages("settings")
    }

    @Test
    fun settingsPages() {
        openSettings()
        for (section in SECTIONS.map { it.name }) {
            scrollTo(section)
            tap(section)
            gone("Search settings")
            if (section == "Player") waitFor("Subtitles on jump back")
            pages("settings-" + section.lowercase().replace(Regex("[^a-z]+"), "-"))
            back()
            waitFor("Search settings")
        }
    }

    @Test
    fun libraryCategories() {
        openSettings()
        scrollTo("Library")
        tap("Library")
        gone("Search settings")
        tap("Edit categories")
        waitFor("Rainy days")
        shot("library-categories")
    }

    @Test
    fun settingsSheets() {
        openSettings()
        tap("Look & sound")
        gone("Search settings")
        for ((row, name) in listOf("Accent colour" to "accent", "Poster colour" to "poster-colour", "Tab bar opacity" to "tab-bar", "Video loading screen" to "loading-screen", "App logo" to "app-logo", "Customise Lumi" to "lumi")) {
            scrollTo(row)
            tap(row)
            SystemClock.sleep(700)
            shot("settings-sheet-$name")
            back()
            SystemClock.sleep(700)
        }
    }

    @Test
    fun deleteAllHistory() {
        openSettings()
        scrollTo("Privacy & sync")
        tap("Privacy & sync")
        gone("Search settings")
        tap("Delete all history")
        waitFor("Delete all history?")
        SystemClock.sleep(700)
        shot("settings-delete-history")
    }

    @Test
    fun whoIsWatching() {
        open("android-viewers")
        waitFor("Alexandria")
        shot("who")
        tap("Alexandria")
        waitFor("PIN")
        shot("who-pin")
    }

    @Test
    fun signedOut() {
        open("android-signed-out")
        waitFor("Sign in")
        shot("welcome")
    }

    @Test
    fun setupWizard() {
        openTab("Profile, Sam", "Your stats")
        scrollTo("Setup guide")
        tap("Setup guide")
        waitFor("Your addons")
        shot("setup-addons")
        tap("Continue")
        waitFor("Who's watching?")
        shot("setup-profile")
        tap("Continue")
        waitFor("Database API keys")
        shot("setup-keys")
        tap("Skip for now")
        waitFor("Make Lumi yours")
        shot("setup-lumi")
        tap("Finish setup")
        waitFor("Your stats")
    }

    @Test
    fun starting() {
        open("android-starting")
        waitFor("Watch your downloads")
        shot("starting")
    }

    @Test
    fun nothingYet() {
        open("android-empty")
        waitFor("Welcome")
        // (once Home knows there's nothing for its big card: the page is dark where that was, with a row of cards under it.
        // No longer than it takes: Home gives up after 15 s)
        if (!until(12_000) { VeraWelcome.progress.floatValue >= 1f && Color.red(colour(0.5f, 0.428f)) < 16 && Color.red(colour(0.5f, 0.5f)) > 16 }) {
            keep("failed-${test.methodName}")
            throw AssertionError("too slow for a picture of Home while it loads")
        }
        keep("home-loading")
        if (shows("Couldn't reach your addons", 0)) throw AssertionError("too slow for a picture of Home while it loads")
        waitFor("Couldn't reach your addons")
        shot("home-failed")
        tap("Library")
        waitFor("Make it yours")
        shot("library-empty")
    }

    @Test
    fun kids() {
        open("android-kids")
        waitForHome()
        shot("home-kids")
    }

    @Test
    fun party() {
        open()
        waitForHome()
        tap("Watch party")
        waitFor("Start a party")
        shot("party-lobby")
    }

    @Test
    fun partyRunning() {
        open("android-party")
        waitForHome()
        tap("Watch party")
        waitFor("LAMP-42")
        pages("party")
    }

    @Test
    fun update() {
        open()
        waitForHome()
        instrumentation.runOnMainSync {
            VeraUpdatePrompt.show("2.38.600", "2.39.0", 48_000_000, notes())
        }
        waitFor("2.39.0")
        groupedNotes()
        shot("update")
        instrumentation.runOnMainSync { VeraUpdatePrompt.updatePhase(Updates.Phase.Available) }
    }

    @Test
    fun whatsNew() {
        open()
        waitForHome()
        instrumentation.runOnMainSync { VeraUpdatePrompt.showWhatsNew(VeraUpdatePrompt.WhatsNew("2.39.0", notes()) {}) }
        waitFor("What's new in Vera")
        groupedNotes()
        shot("whats-new")
    }

    /** What the app keeps of a release's notes for a phone, as it hands them to the sheets */
    private fun notes() = checkNotNull(releaseNotesFor(NOTES, NotesDevice.PHONE))

    private fun groupedNotes() {
        // (word for word: waitFor would take "What's new" for New)
        for (heading in listOf("New", "Improved", "Fixed")) {
            if (!until { device.hasObject(By.text(heading)) }) throw AssertionError("no heading \"$heading\". On screen: ${words()}")
        }
        for (other in listOf("All devices", "Not for this device")) gone(other)
    }

    /** Upright and sideways, on a drawn video (src/lab/assets/video.mp4) */
    @Test
    fun player() {
        play(startMs = 600_000, guideSeen = false)
        waitFor("Gestures in the player")
        // (the guide lets little of the video through)
        waitForVideo(5)
        shot("player-gestures")
        tap("Got it")
        gone("Gestures in the player")
        press("Subtitles on") { shows("Subtitles off", 0) }
        SystemClock.sleep(6_000)
        waitForVideo()
        keep("player-watching")
        moment("player")
        // (by how the screen is, not by its button: the buttons hide themselves after 5 s)
        press("Sideways") { device.displayWidth > device.displayHeight }
        moment("player-sideways")
        lock()
        SystemClock.sleep(400)
        keep("player-locked")
    }

    @Test
    fun playerSheets() {
        play(startMs = 600_000)
        waitForVideo()
        press("Settings") { shows("Stream info", 0) }
        shot("player-settings")
        for (page in listOf("Subtitles", "Audio", "Speed", "Quality", "Picture", "Stream info")) {
            tap(page)
            gone("Play in another app")
            shot("player-" + page.lowercase().replace(' ', '-'))
            back()
            waitFor("Play in another app")
        }
    }

    /** What a language's row opens, More languages, and what is at the end of the Subtitles and Audio menus */
    @Test
    fun playerLanguages() {
        play(startMs = 600_000)
        waitForVideo()
        press("Settings") { shows("Stream info", 0) }
        tap("Subtitles")
        gone("Play in another app")
        tap("English")
        waitFor("Chosen")
        tap("English")
        waitFor("SDH")
        // (the switch follows a language's row)
        fun on() = device.findObject(By.desc("Subtitles").checkable(true))?.isChecked
        if (!until { on() == true }) throw AssertionError("English shows, and the switch says ${on()}")
        shot("player-subtitles-versions")
        tap("SDH")
        SystemClock.sleep(1_000)
        fun flip(to: Boolean) {
            device.findObject(By.desc("Subtitles").checkable(true)).click()
            if (!until { on() == to && shows("Chosen", 0) == to }) throw AssertionError("the switch says ${on()}. On screen: ${words()}")
        }
        flip(false)
        flip(true)
        tap("More languages")
        waitFor("Danish")
        shot("player-subtitles-more")
        // (one picked there has a row on the menu, and keeps it when subtitles go off)
        tap("Danish")
        waitFor("Chosen")
        back()
        waitFor("Size and timing")
        flip(false)
        SystemClock.sleep(600)
        if (!shows("Danish", 0)) throw AssertionError("the row of what played went. On screen: ${words()}")
        tap("English")
        waitFor("Chosen")
        tap("Size and timing")
        waitFor("Timing")
        tap("+")
        waitFor("Reset")
        shot("player-subtitles-size")
        back()
        waitFor("More languages")
        back()
        tap("Audio")
        tap("More languages")
        waitFor("Japanese")
        shot("player-audio-more")
        // (nothing here has it: the row says so, and what plays goes on)
        tap("Spanish")
        waitFor("Couldn't get it")
        shot("player-audio-failed")
        // (only another stream has it: that's asked)
        tap("Italian")
        waitFor("In another stream")
        shot("player-audio-offer")
        back()
        tap("Sound")
        waitFor("Night mode")
        shot("player-audio-sound")
        repeat(3) { back(); SystemClock.sleep(600) }
        press("Sideways") { device.displayWidth > device.displayHeight }
        press("Settings") { shows("Stream info", 0) }
        tap("Subtitles")
        gone("Stream info")
        tap("English")
        waitFor("SDH")
        shot("player-subtitles-sideways")
    }

    @Test
    fun playerIntro() {
        play(startMs = 65_000)
        waitFor("Skip intro")
        waitForVideo()
        shot("player-skip")
    }

    /** A video too heavy for the line, still loading: a lighter copy is offered, clear of Lumi upright and sideways */
    @Test
    fun playerSlow() {
        play(startMs = 0) {
            // (the loading screen with the most on it)
            VeraLook.startScreenStyle.value = "lumi"
            put("url", "https://lab.invalid/slow/video.mp4").put("veraLighter", JSONArray().put(JSONObject().put("label", "720p").put("res", 720).put("mbps", 0.7).put("link", "https://lab.invalid/file/video.mp4?720")))
        }
        try {
            waitFor("Slow connection")
            SystemClock.sleep(600)
            keep("player-slow")
            device.setOrientationLeft()
            if (!until { device.displayWidth > device.displayHeight }) throw AssertionError("the player stayed upright")
            waitFor("Slow connection")
            SystemClock.sleep(600)
            keep("player-slow-sideways")
        } finally {
            VeraLook.startScreenStyle.value = "cinema"
            device.setOrientationNatural()
            device.unfreezeRotation()
        }
        tap("Not now")
        gone("Slow connection")
    }

    @Test
    fun playerNext() {
        play(startMs = 1_372_000)
        waitFor("Watch credits")
        waitForVideo()
        shot("player-next")
    }

    @Test
    fun playerChapters() {
        play(startMs = 45_000, file = "chapters.mkv")
        waitForVideo()
        press("Settings") { shows("Chapters", 0) }
        tap("Chapters")
        waitFor("Prologue")
        shot("player-chapters")
    }

    /** The cast screens are the ones the cast lab has (src/castLab, LabFrames.kt), with a TV that isn't there */
    @Test
    fun cast() {
        LabFrames.pkg = app.packageName
        // (portrait first, landscape second: one orientation switch instead of six)
        val frames = LabFrames.all()
            .filter { it.id != "app" && !it.id.startsWith("motion") }
            .sortedBy { it.wide > it.tall }
        val first = frames.first()
        app.startActivity(
            Intent().setComponent(ComponentName(app.packageName, "com.notdxbi.dxbi.tv.castlab.CastLabActivity"))
                .putExtra("frame", first.id)
                .putExtra("notch", true)
                .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK),
        )
        try {
            if (!until { CastLabActivity.here != null }) throw AssertionError("cast lab never started")
            val activity = CastLabActivity.here!!
            for ((index, frame) in frames.withIndex()) {
                var target = 0
                instrumentation.runOnMainSync {
                    target = if (index == 0) activity.currentTurn else activity.show(frame.id, notch = true)
                }
                val landscape = frame.wide > frame.tall
                if (!until(30_000) {
                        CastLabActivity.drawnTurn == target &&
                            (device.displayWidth > device.displayHeight) == landscape &&
                            // (its screen covers the page, or is gone from it)
                            (if (frame.open) CastScreens.covers && CastScreens.contents == 1f && !CastScreens.flying else CastScreens.ground == 0f)
                    }) {
                    throw AssertionError("cast screen ${frame.id} stayed empty")
                }
                // (sheets show the status bar in their own dialog window)
                if (frame.streams || frame.asks != null) statusBar()
                val shown = settled(maxMs = 4_000, stepMs = 250, stillMs = if (index == 0) 1_500 else 750)
                    ?: throw AssertionError("no picture of cast screen ${frame.id}")
                try {
                    // (a frame has the size it was drawn for, and pink beside it: CastLabActivity.Lab)
                    val scale = minOf(shown.width / frame.wide.toFloat(), shown.height / frame.tall.toFloat())
                    saveCorner("cast-${frame.id}", shown, (frame.wide * scale).toInt(), (frame.tall * scale).toInt(), copyNow = false)
                } finally {
                    shown.recycle()
                }
            }
        } catch (e: Throwable) {
            keep("failed-${test.methodName}")
            throw e
        } finally {
            flushShots()
        }
    }

    private fun play(startMs: Long, guideSeen: Boolean = true, file: String? = null, change: JSONObject.() -> Unit = {}) {
        open()
        waitForHome()
        if (guideSeen) VeraGestures.guideDone(app)
        val stream = app.assets.open("android-player.json").use { JSONObject(it.reader().readText()) }.put("startMs", startMs).apply(change)
        if (file != null) {
            stream.put("url", "https://lab.invalid/file/$file")
            stream.put("skips", org.json.JSONArray())
        }
        instrumentation.runOnMainSync { PlayerActivity.start(app, stream.toString()) }
    }

    /** The player is gone and the app's own page takes taps again */
    private fun pageInFront() {
        val there = until {
            var resumed: Collection<Activity> = emptyList()
            instrumentation.runOnMainSync { resumed = ActivityLifecycleMonitorRegistry.getInstance().getActivitiesInStage(Stage.RESUMED).toList() }
            resumed.isNotEmpty() && resumed.none { it is PlayerActivity }
        }
        if (!there) throw AssertionError("the player never closed")
    }

    /** The drawn video is blue here, upright and sideways: on a slow phone its words are there before its picture */
    private fun waitForVideo(blue: Int = 20) {
        if (until { colour(0.85f, 0.4f).let { Color.blue(it) - Color.red(it) > blue } }) return
        keep("failed-${test.methodName}")
        throw AssertionError("the video never had a picture")
    }

    /** The player's buttons, which go away by themselves: a tap on the picture has them back */
    private fun controls() {
        repeat(10) {
            if (shows("Lock the screen", 1_500)) return
            device.click(device.displayWidth / 2, device.displayHeight / 4)
        }
        waitFor("Lock the screen")
    }

    /** One of the player's buttons, until it has [done] its work: on a slow phone they're gone again before the tap */
    private fun press(button: String, done: () -> Boolean) {
        repeat(10) {
            controls()
            runCatching { find(button)?.click() }
            if (until(4_000, done)) return
        }
        keep("failed-player")
        throw AssertionError("\"$button\" of the player did nothing. On screen: ${words()}")
    }

    /** Locked, with the button that unlocks it. Again when the button was gone before the tap reached it */
    private fun lock() {
        repeat(5) {
            controls()
            runCatching { find("Lock the screen")?.click() }
            SystemClock.sleep(2_500)
            repeat(3) {
                device.click(device.displayWidth / 2, device.displayHeight / 3)
                if (shows("Unlock the screen", 1_500)) return
            }
        }
        waitFor("Unlock the screen")
    }

    /** With the player's buttons, once they've come in: they're gone again before [shot] is sure nothing moves */
    private fun moment(name: String) {
        SystemClock.sleep(2_000)
        waitForVideo()
        controls()
        SystemClock.sleep(500)
        keep(name)
    }

    private fun openFilm(fixture: String = "android") {
        open(fixture)
        waitForHome()
        tap("More Info")
        waitFor("Two engineers")
        waitFor("Streams")
    }

    private fun openSeries() {
        open()
        waitForHome()
        drag(0.3f)
        tap("Details: North Station")
        waitFor("The night shift")
    }

    private fun openTab(tab: String, has: String, fixture: String = "android") {
        open(fixture)
        waitForHome()
        tap(tab)
        waitFor(has)
    }

    private fun openHistory() {
        openTab("Profile, Sam", "Your stats")
        tap("Your stats")
        waitFor("Last 30 days")
        tap("History")
        waitFor("Yesterday")
    }

    private fun openSettings() {
        openTab("Profile, Sam", "Your stats")
        tap("Settings")
        waitFor("Search settings")
    }

    private companion object {
        val NOTES = """
            ## What's new
            ### All devices
            #### New
            - **Watch together:** Start a party from any title.
            #### Fixed
            - **Loading:** Lumi waits with you while a stream is found.
            ### Android phone and tablet
            #### Improved
            - **A new look:** Every screen has Vera's own colours, type and buttons.
            #### Fixed
            - **Subtitles:** They stay in time after you skip ahead.
            ### TV
            #### New
            - **Not for this device:** This line never shows on a phone.
        """.trimIndent()
    }
}
