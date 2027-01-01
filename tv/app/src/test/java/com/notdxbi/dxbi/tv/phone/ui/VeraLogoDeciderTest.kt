package com.notdxbi.dxbi.tv.phone.ui

import android.content.Context
import android.content.ContextWrapper
import android.content.SharedPreferences
import android.graphics.Bitmap
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoChoice
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoDecider
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoInk
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoLook
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoSource
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.withTimeoutOrNull
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.concurrent.atomic.AtomicInteger

/** What is decided for a dark logo, and how long it is kept */
class VeraLogoDeciderTest {
    private val title = Title(id = "tt1", type = "movie", name = "A")
    private val logo = "https://x/dark.png"
    private val white = "https://x/white.png"
    private val dark = VeraLogoInk(light = 0f, strong = 1f, outline = 40f, inner = 0f, lum = 0f, apart = true)
    private val painted = VeraLogoChoice(VeraLogoLook.Painted)
    private val found = VeraLogoChoice(VeraLogoLook.Painted, white)

    private val stored = HashMap<String, String>()
    private val context: Context = object : ContextWrapper(null) {
        override fun getApplicationContext(): Context = this
        override fun getSharedPreferences(name: String?, mode: Int): SharedPreferences = Prefs(stored)
        override fun deleteSharedPreferences(name: String?) = true
    }

    private inner class Source(var keyed: Boolean = true, var logos: suspend () -> List<String>?) : VeraLogoSource {
        val asked = AtomicInteger()
        val fetched = java.util.concurrent.CopyOnWriteArrayList<String>()
        var loads: suspend () -> Boolean = { true }
        override suspend fun logos(context: Context, t: Title): List<String>? { asked.incrementAndGet(); return logos() }
        override fun keyed(context: Context) = keyed
        override suspend fun ink(context: Context, url: String) = if (url == white) dark.copy(light = 1f, lum = 1f) else dark
        override suspend fun ink(bitmap: Bitmap) = dark
        override suspend fun fetch(context: Context, url: String): Boolean { fetched += url; return loads() }
    }

    private var up = 0L
    private var day = 1_000L
    private fun decider(source: VeraLogoSource, searchMs: Long = 5_000) =
        VeraLogoDecider(source, elapsed = { up }, clock = { day }, searchMs = searchMs)

    private suspend fun VeraLogoDecider.choose() = withTimeout(4_000) { choose(context, title, logo, VeraLogoLook.Painted) }
    private fun VeraLogoDecider.known() = known(context, title, logo)

    @Test
    fun aCertainAnswerIsKeptTwoWeeks() = runBlocking {
        val s = Source { listOf(logo, white) }
        assertEquals(found, decider(s).choose())
        assertEquals(listOf(white), s.fetched)
        // (the app started anew)
        assertEquals(found, decider(s).choose())
        assertEquals(1, s.asked.get())
        day += 14 * 86_400_000L + 1
        assertNull(decider(s).known())
    }

    @Test
    fun anUncertainOneStandsTenMinutes() = runBlocking {
        val s = Source { null }
        val d = decider(s)
        assertEquals(painted, d.choose())
        assertTrue(stored.isEmpty())
        up += 10 * 60_000L - 1
        assertEquals(painted, d.known())
        up += 1
        assertNull(d.known())
        s.logos = { listOf(white) }
        assertEquals(found, d.choose())
    }

    @Test
    fun withNoKeyToAskWithTheAnswerIsCertain() = runBlocking {
        assertEquals(painted, decider(Source(keyed = false) { null }).choose())
        assertEquals(painted, decider(Source { error("not asked") }).choose())
    }

    @Test
    fun aWhiteLogoWhosePictureDoesNotLoadIsNotKept() = runBlocking {
        val s = Source { listOf(white) }.apply { loads = { false } }
        assertEquals(painted, decider(s).choose())
        assertTrue(stored.isEmpty())
    }

    @Test
    fun aCardAndItsPageShareOneSearch() = runBlocking {
        val answer = CompletableDeferred<List<String>>()
        val s = Source { answer.await() }
        val d = decider(s)
        val card = async { d.prepare(context, title, logo) }
        val page = async { d.choose() }
        while (s.asked.get() == 0) delay(5)
        delay(50)
        answer.complete(listOf(white))
        card.await()
        assertEquals(found, page.await())
        assertEquals(1, s.asked.get())
    }

    @Test
    fun aSearchGoesOnWhenThePageStopsWaiting() = runBlocking {
        // (its picture counts as part of it)
        val picture = CompletableDeferred<Boolean>()
        val d = decider(Source { listOf(white) }.apply { loads = { picture.await() } })
        assertNull(withTimeoutOrNull(50) { d.choose() })
        assertNull(d.known())
        picture.complete(true)
        withTimeout(4_000) { while (d.known() == null) delay(5) }
        assertEquals(found, d.known())
    }

    @Test
    fun aSlowTmdbDoesNotHoldUpTheOtherCards() = runBlocking {
        val answer = CompletableDeferred<List<String>>()
        val d = decider(Source { answer.await() })
        withTimeout(1_000) { d.prepare(context, title, logo) }
        assertNull(d.known())
        answer.complete(listOf(white))
        withTimeout(4_000) { while (d.known() == null) delay(5) }
        assertEquals(found, d.known())
    }

    @Test
    fun aSearchThatHangsEnds() = runBlocking {
        val d = decider(Source { awaitCancellation() }, searchMs = 50)
        assertEquals(painted, d.choose())
        assertTrue(stored.isEmpty())
    }

    @Test
    fun aKeyChangedDuringASearchDropsItsAnswer() = runBlocking {
        val old = CompletableDeferred<List<String>?>()
        val s = Source { old.await() }
        val d = decider(s)
        val before = async { d.choose() }
        while (s.asked.get() == 0) delay(5)
        d.forget()
        s.logos = { listOf(white) }
        // (asked anew, not handed the old search)
        assertEquals(found, d.choose())
        old.complete(emptyList())
        assertEquals(painted, before.await())
        assertEquals(found, d.known())
        assertEquals(2, s.asked.get())
        d.forget()
        assertNull(d.known())
        assertTrue(stored.isEmpty())
    }

    @Test
    fun aWhiteLogoThatIsGoneIsLookedForAgainLater() = runBlocking {
        val s = Source { listOf(white) }
        val d = decider(s)
        d.choose()
        d.gone(context, title, logo, painted)
        assertEquals(painted, d.known())
        assertTrue(stored.isEmpty())
        up += 10 * 60_000L
        assertNull(d.known())
    }

    @Test
    fun theLogoATitleSettledOnIsKeptTwoWeeks() = runBlocking {
        val d = decider(Source { listOf(white) })
        assertNull(d.last(context, title))
        d.settled(context, title, logo)
        // (the app started anew; and what was decided for that logo is another matter)
        assertEquals(logo, decider(Source { null }).last(context, title))
        assertNull(d.known())
        assertNull(d.last(context, title.copy(id = "tt2")))
        // the visits after don't make it last longer
        day += 7 * 86_400_000L
        d.settled(context, title, logo)
        day += 7 * 86_400_000L
        assertEquals(logo, d.last(context, title))
        day += 1
        assertNull(d.last(context, title))
        // another one (the first is gone from its server) takes its place, and all go with the account
        d.settled(context, title, white)
        assertEquals(white, d.last(context, title))
        d.forget()
        assertNull(d.last(context, title))
    }

    @Test
    fun theOldestMakeRoom() = runBlocking {
        for (i in 0 until 480) stored["movie:old$i:x"] = VeraLogoChoice(VeraLogoLook.Painted).saved(i.toLong())
        decider(Source { listOf(white) }).choose()
        assertTrue(stored.size < 480)
        assertTrue("movie:tt1:$logo" in stored)
        assertTrue("movie:old479:x" in stored)
        assertTrue("movie:old0:x" !in stored)
    }

    @Test
    fun anExpiredChoiceMadeAgainIsNotAmongTheOldest() = runBlocking {
        stored["movie:tt1:$logo"] = painted.saved(0)
        for (i in 1..480) stored["movie:old$i:x"] = painted.saved(day + i)
        day += 14 * 86_400_000L
        val d = decider(Source { listOf(white) })
        assertNull(d.known())
        d.choose()
        assertEquals(found, VeraLogoChoice.read(stored["movie:tt1:$logo"], day, 1))
    }

    private class Prefs(private val map: MutableMap<String, String>) : SharedPreferences {
        override fun getAll(): MutableMap<String, *> = HashMap(map)
        override fun getString(key: String?, defValue: String?): String? = map[key] ?: defValue
        override fun getStringSet(key: String?, defValues: MutableSet<String>?) = defValues
        override fun getInt(key: String?, defValue: Int) = defValue
        override fun getLong(key: String?, defValue: Long) = defValue
        override fun getFloat(key: String?, defValue: Float) = defValue
        override fun getBoolean(key: String?, defValue: Boolean) = defValue
        override fun contains(key: String?) = key in map
        override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener?) {}
        override fun edit(): SharedPreferences.Editor = object : SharedPreferences.Editor {
            private val steps = ArrayList<() -> Unit>()
            override fun putString(key: String?, value: String?) = apply { steps += { map[key!!] = value!! } }
            override fun remove(key: String?) = apply { steps += { map.remove(key) } }
            override fun clear() = apply { steps.add(0) { map.clear() } }
            override fun putStringSet(key: String?, values: MutableSet<String>?) = this
            override fun putInt(key: String?, value: Int) = this
            override fun putLong(key: String?, value: Long) = this
            override fun putFloat(key: String?, value: Float) = this
            override fun putBoolean(key: String?, value: Boolean) = this
            override fun commit(): Boolean { steps.forEach { it() }; return true }
            override fun apply() { commit() }
        }
    }
}
