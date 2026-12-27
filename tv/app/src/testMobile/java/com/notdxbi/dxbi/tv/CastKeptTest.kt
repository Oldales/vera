package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastChoice
import com.notdxbi.dxbi.tv.playback.CastFit
import com.notdxbi.dxbi.tv.playback.CastFound
import com.notdxbi.dxbi.tv.playback.CastKeeper
import com.notdxbi.dxbi.tv.playback.CastKeeper.Owner
import com.notdxbi.dxbi.tv.playback.CastKeeper.Place
import com.notdxbi.dxbi.tv.playback.CastKept
import com.notdxbi.dxbi.tv.playback.CastLoad
import com.notdxbi.dxbi.tv.playback.CastPickup
import com.notdxbi.dxbi.tv.playback.CastSubtitleLook
import com.notdxbi.dxbi.tv.playback.CastSubtitleStyle
import com.notdxbi.dxbi.tv.playback.CastTitle
import com.notdxbi.dxbi.tv.playback.CastTrack
import com.notdxbi.dxbi.tv.playback.CastTv
import com.notdxbi.dxbi.tv.playback.CastUiState
import com.notdxbi.dxbi.tv.playback.SyncTiming
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** What stays of a cast when Vera is closed: `CastSessionSpec.lean`, "Picking the cast up after a restart" and "A place no page was there for" */
class CastKeptTest {
    private val storage = HashMap<String, String>()
    /** Each is Vera, opened once more */
    private fun keeper() = CastKeeper(object : CastKeeper.Store {
        override fun read(name: String) = storage[name]
        override fun write(values: Map<String, String?>) = values.forEach { (name, value) -> if (value == null) storage.remove(name) else storage[name] = value }
    })

    private val plain = CastKept.Sent(CastLoad.Working(subtitles = false, converted = false), CastChoice(), null)
    private fun cast(playback: String) = CastKept(playback, "https://cdn.example/film.mkv", null, 1, plain, played = true, sound = null, look = CastSubtitleLook())
    private fun stream(playback: String, viewer: String) = JSONObject().put("playbackId", playback).put("viewer", viewer).put("title", "Sicario")
    private fun CastKeeper.leftFor(viewer: String) = left { it == Owner(viewer, "account") }

    @Test
    fun allOfACastIsKept() {
        val all = CastKept(
            "a", "https://cdn.example/film.mkv", "video/x-matroska", 7,
            CastKept.Sent(CastLoad.Working(subtitles = true, converted = true, own = CastLoad.Own.FAILED), CastChoice("https://subs.example/en.srt", -250, 80, CastFit("https://subs.example/en2.srt", SyncTiming(0.96, -3.21))), 2),
            played = true, sound = "2/eac3", look = CastSubtitleLook(1.5f, 0xFFFFFFFF.toInt(), 0), picked = false, held = true, reloads = 1,
            back = plain,
        )
        assertEquals(all, CastKept.of(JSONObject(all.json().toString())))
        assertEquals(cast("a"), CastKept.of(JSONObject(cast("a").json().toString())))
        keeper().keep("account", all, stream("a", "one"))
        assertEquals(listOf(all, Owner("one", "account"), "Sicario"), keeper().cast()!!.let { listOf(it.kept, it.owner, it.stream.getString("title")) })
    }

    /** `keptIsToldOnce` */
    @Test
    fun aPlaceNoPageWasThereForIsToldOnceAndToItsOwnViewer() {
        val swiped = keeper()
        swiped.keep("account", cast("a"), stream("a", "one"))
        swiped.heard(Place("a", 60_000, 100_000), toPage = false)
        swiped.heard(Place("a", 65_000, 100_000), toPage = false)
        // The TV was turned off, and this phone's Vera closed
        val opened = keeper()
        opened.over()
        assertNull("another viewer looks in", opened.leftFor("two"))
        assertNull("and the same one of another account", opened.left { it == Owner("one", "other") })
        val left = keeper().leftFor("one")!!
        assertEquals(listOf("Sicario", Place("a", 65_000, 100_000)), listOf(left.stream.getString("title"), left.place))
        keeper().told(left)
        assertNull(keeper().leftFor("one"))
        assertTrue(keeper().empty)
    }

    @Test
    fun whatThePageWroteItselfIsntToldAgain() {
        val keeper = keeper()
        keeper.keep("account", cast("a"), stream("a", "one"))
        keeper.heard(Place("a", 60_000, 100_000), toPage = false)
        // Vera was opened again, and its page took the cast up
        keeper.heard(Place("a", 70_000, 100_000), toPage = true)
        keeper.over()
        assertTrue(keeper.empty)
    }

    /** It ended at its end, which the last tick didn't know */
    @Test
    fun theEndIsWhatsToldAndNotTheLastTick() {
        val keeper = keeper()
        keeper.keep("account", cast("a"), stream("a", "one"))
        keeper.heard(Place("a", 95_000, 100_000), toPage = false)
        keeper.over()
        keeper.leave("account", stream("a", "one"), Place("a", 100_000, 100_000, ended = true))
        val left = keeper.leftFor("one")!!
        assertTrue(left.place.ended)
        keeper.told(left)
        assertTrue(keeper.empty)
    }

    @Test
    fun aCastThatDoesntComeBackIsToldAndCanStillGoOn() {
        val keeper = keeper()
        keeper.keep("account", cast("a"), stream("a", "one"))
        keeper.heard(Place("a", 60_000, 100_000), toPage = false)
        keeper.isLeft()
        assertEquals(60_000L, keeper.leftFor("one")!!.place.placeMs)
        assertEquals("a", keeper.cast()!!.kept.playback)
    }

    @Test
    fun theNextCastTakesNothingFromTheOneBefore() {
        val keeper = keeper()
        keeper.keep("account", cast("a"), stream("a", "one"))
        keeper.heard(Place("a", 60_000, 100_000), toPage = false)
        keeper.keep("account", cast("b"), stream("b", "two"))
        keeper.heard(Place("b", 5_000, 100_000), toPage = false)
        keeper.over()
        assertEquals(listOf("a", "b"), listOf(keeper.leftFor("one")!!.place.playback, keeper.leftFor("two")!!.place.playback))
        keeper.forget()
        assertTrue(keeper.empty)
    }

    // --- picking it up ---

    private fun kept() = keeper().also { it.keep("account", cast("a"), stream("a", "one")) }.cast()
    private fun ready(
        page: Boolean = true, viewer: String? = "one", session: Boolean = true, playing: Boolean = false, onTv: String? = "a",
    ) = CastPickup.Ready(page, viewer?.let { v -> { it: Owner -> it.viewer == v } }, session, playing, onTv)

    /** `usedOnlyWhenAllIsReady`: every one of them is needed */
    @Test
    fun aCastGoesOnOnlyWhenAllIsThere() {
        assertEquals(CastPickup.USE, CastPickup.of(ready(), kept()))
        assertEquals(CastPickup.WAIT, CastPickup.of(ready(page = false), kept()))
        assertEquals(CastPickup.WAIT, CastPickup.of(ready(viewer = null), kept()))
        assertEquals(CastPickup.WAIT, CastPickup.of(ready(session = false), kept()))
        assertEquals("used once", CastPickup.LEAVE, CastPickup.of(ready(playing = true), kept()))
    }

    @Test
    fun anotherViewersCastIsOnlyToDisconnect() = assertEquals(CastPickup.DISCONNECT_ONLY, CastPickup.of(ready(viewer = "two"), kept()))

    @Test
    fun anythingElseOnTheTvIsOnlySteered() {
        assertEquals(CastPickup.CONTROLS_ONLY, CastPickup.of(ready(onTv = null), kept()))
        assertEquals(CastPickup.CONTROLS_ONLY, CastPickup.of(ready(onTv = "b"), kept()))
        assertEquals(CastPickup.CONTROLS_ONLY, CastPickup.of(ready(), null))
    }

    private class Tv : CastTv {
        override val connected = true
        override var told: CastTv.Told? = null
        override val placeMs = 61_000L
        override val durationMs = 100_000L
        val asked = ArrayList<String>()
        var ear: CastTv.Ear? = null
        override fun listen(ear: CastTv.Ear?) { this.ear = ear }
        override fun load(load: CastTv.Load, answer: (CastTv.Answer) -> Unit) { asked += "load" }
        override fun setPlaying(on: Boolean, done: (Boolean) -> Unit) { asked += "play $on" }
        override fun seek(placeMs: Long, done: (Boolean) -> Unit) { asked += "seek $placeMs" }
        override fun setSpeed(speed: Double, done: (Boolean) -> Unit) { asked += "speed $speed" }
        override fun show(tracks: List<CastTrack>, done: (Boolean) -> Unit) { asked += "show" }
        override fun setStyle(style: CastSubtitleStyle, done: (Boolean) -> Unit) { asked += "style" }
        override fun ask(done: (Boolean) -> Unit) { asked += "ask" }
        override fun stop() { asked += "stop" }
    }

    /** `unlabelledIsNeverSaved` */
    @Test
    fun aVideoThatIsntVerasCanBeSteeredAndGoesByTheTvsTitle() {
        val tv = Tv()
        var changes = 0
        val found = CastFound(tv, { 5L }) { changes++ }
        assertNull("nothing plays", found.ui("TV"))
        tv.told = CastTv.Told(null, "https://elsewhere.example/x.mp4", CastTv.Says.PLAYING, null, 60_000, 1.0, speedSupported = true)
        tv.ear!!.status()
        assertEquals(1, changes)
        val ui = found.ui("TV")!!
        assertEquals(
            CastUiState(
                CastUiState.Connection.CONNECTED, "TV", CastUiState.Playback.PLAYING, positionMs = 61_000, positionAtMs = 5, durationMs = 100_000,
                speedSupported = true, controlsOnly = true,
            ), ui,
        )
        val title = CastTitle("Big Buck Bunny", "Blender", "https://elsewhere.example/art.jpg")
        tv.told = tv.told!!.copy(title = title)
        assertEquals(ui.copy(title = title), found.ui("TV"))
        found.setPlaying(false); found.seek(-3); found.setSpeed(1.5); found.stop(); found.over()
        assertEquals(listOf("play false", "seek 0", "speed 1.5", "stop"), tv.asked)
        assertNull(tv.ear)
    }
}
