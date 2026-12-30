package com.notdxbi.dxbi.tv.playback

import com.notdxbi.dxbi.tv.LateSubtitle
import java.util.concurrent.Callable
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.asCoroutineDispatcher
import okhttp3.OkHttpClient
import org.json.JSONObject
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** When another copy is asked for its subtitles, and when it isn't, over real connections to a server of the test's own */
class BorrowedSubtitlesTest {
    private lateinit var mainThread: Thread
    private val main = Executors.newSingleThreadExecutor { Thread(it, "main").also { t -> mainThread = t } }
    private val background = Executors.newCachedThreadPool()
    private val film = 60_000L

    private fun copy(ms: Long = film, vararg langs: String = arrayOf("eng", "spa")) = made(
        langs.mapIndexed { i, lang -> MadeTrack(i + 1L, "S_TEXT/UTF8", lang) }, lengthMs = ms.toDouble(),
        lines = (0 until 300).flatMap { n -> langs.indices.map { MadeLine(it + 1L, n * 200L, "${langs[it]} $n", 150) } },
    )
    private fun spacedCopy(ms: Long = film) = made(
        listOf(MadeTrack(1L, "S_TEXT/UTF8", "eng")), lengthMs = ms.toDouble(), between = 1024,
        lines = (0 until 150).map { n -> MadeLine(1L, n * 10_000L, "eng $n", 150) },
    )
    private val server = FileServer(mapOf("a" to copy(), "b" to copy(), "c" to copy(), "spaced" to spacedCopy(), "longer" to copy(63_000), "other" to copy(90_000)))

    private inner class Player(val names: List<String>) : BorrowSubtitleHost {
        var length = film
        override val filmMs: Long get() { assertSame("the player is asked on its own thread", mainThread, Thread.currentThread()); return length }
        override var autoSync = true
        @Volatile var may = true
        val rows = ArrayList<LateSubtitle>()
        var lists = 0
        var lost = 0
        override fun allowed() = may
        override suspend fun copies(opened: List<String>): List<BorrowCopySpec> { lists++; return names.map { BorrowCopySpec(server.url(it), emptyMap()) } }
        override fun link(copy: BorrowCopySpec, size: Long, onBlocked: () -> Unit) = BorrowLink(
            OkHttpClient.Builder().readTimeout(20, TimeUnit.SECONDS), copy.url, "test", VeraMediaGuard(JSONObject(), ::allowed), onBlocked, pace = { pace }, expects = size, reserve = BorrowPace.RESERVE,
        )
        override fun permits(url: String, led: String?, dispositions: List<String>) = may
        override fun found(subtitles: List<LateSubtitle>) { rows += subtitles }
        override fun lost() { lost++; rows.clear() }
    }

    private val pace = BorrowPace { System.nanoTime() / 1_000_000 }
    private val read = java.util.concurrent.CopyOnWriteArrayList<String>()
    private lateinit var player: Player
    private lateinit var subs: BorrowedSubtitles

    private fun <T> onMain(what: () -> T): T = main.submit(Callable(what)).get(10, TimeUnit.SECONDS)
    private fun start(vararg names: String) {
        player = Player(names.toList())
        val scope = CoroutineScope(SupervisorJob() + main.asCoroutineDispatcher())
        onMain { subs = BorrowedSubtitles(true, scope, player) { text, _, _ -> read += text; VeraSubtitleFile(emptyList(), replaces = false) } }
    }
    private fun menu(open: Boolean) = onMain { subs.menu(open) }
    private fun until(what: String, is_: () -> Boolean) {
        val end = System.nanoTime() + 8_000_000_000
        while (!onMain(is_)) { assertTrue("never: $what; asked ${server.asked}", System.nanoTime() < end); Thread.sleep(5) }
    }
    private fun looked() { until("a look") { subs.looking }; until("its end") { !subs.looking } }
    private fun pick(url: String) = onMain { subs.picked(url) }.let { background.submit(Callable { subs.read(url, null, VeraSignLines()) }) }

    @After fun end() {
        onMain { subs.release() }
        server.close(); main.shutdownNow(); background.shutdownNow()
    }

    @Test fun `the menu opens five times and two copies are asked once`() {
        start("a", "b", "c")
        Thread.sleep(400)
        assertEquals("nothing before the menu", 0, server.asked.size)
        menu(true); looked()
        assertEquals(listOf("a", "a", "b", "b"), server.asked)
        assertEquals(4, onMain { player.rows.size })
        assertTrue(onMain { player.rows.all { it.sameLength && it.source == "copy" && Regex("borrow-sub://\\d+/\\d+").matches(it.url) } })
        repeat(4) { menu(false); menu(true); Thread.sleep(350) }
        assertEquals(4, server.asked.size)
        assertEquals(1, onMain { player.lists })
        assertEquals(4, onMain { player.rows.size })
    }

    @Test fun `copies that say no count too`() {
        start("no1", "no2", "no3", "a")
        menu(true); looked()
        assertEquals(setOf("no1", "no2"), server.asked.toSet())
        val asked = server.asked.size
        menu(false); menu(true); Thread.sleep(400)
        assertEquals(asked, server.asked.size)
    }

    @Test fun `a menu that only passes asks nothing`() {
        start("a")
        menu(true); Thread.sleep(50); menu(false); Thread.sleep(400)
        assertEquals(0, server.asked.size)
    }

    @Test fun `closing the menu stops it halfway, and three times is enough`() {
        start("a", "b")
        server.holdFrom = 1
        for (n in 1..3) {
            menu(true)
            until("a request") { server.asked.size == n }
            menu(false)
            assertTrue(!onMain { subs.looking })
        }
        menu(true)
        until("the other one") { "b" in server.asked }
        assertEquals(3, server.asked.count { it == "a" })
        server.holdFrom = Int.MAX_VALUE
        until("its end") { !subs.looking }
        assertEquals(2, onMain { player.rows.size })
    }

    @Test fun `nothing is asked while the film buffers, also from halfway on`() {
        start("a")
        onMain { subs.busy(true) }
        menu(true); Thread.sleep(500)
        assertEquals(0, server.asked.size)
        server.holdFrom = 2
        onMain { subs.busy(false) }
        until("the second request") { server.asked.size == 2 }
        onMain { subs.busy(true) }
        server.holdFrom = Int.MAX_VALUE
        Thread.sleep(500)
        assertEquals(2, server.asked.size)
        assertEquals(0, onMain { player.rows.size })
        onMain { subs.busy(false) }
        until("the rows") { player.rows.size == 2 }
        // (only the one that was stopped goes again)
        assertEquals(3, server.asked.size)
    }

    @Test fun `and one that was picked waits as well`() {
        start("spaced"); menu(true); looked()
        val before = server.asked.size
        server.holdFrom = before + 2
        val file = pick(player.rows[0].url)
        until("halfway") { server.asked.size == before + 2 }
        onMain { subs.busy(true) }
        server.holdFrom = Int.MAX_VALUE
        Thread.sleep(400)
        assertEquals(before + 2, server.asked.size)
        assertTrue(!file.isDone)
        onMain { subs.busy(false) }
        assertNotNull(file.get(8, TimeUnit.SECONDS))
        assertEquals(150, Regex("eng \\d+").findAll(read.single()).count())
        // (again costs nothing)
        val asked = server.asked.size
        assertNotNull(pick(player.rows[0].url).get(1, TimeUnit.SECONDS))
        assertEquals(asked, server.asked.size)
    }

    @Test fun `the last pick counts, and off stops it`() {
        start("a"); menu(true); looked()
        val (one, two) = player.rows.map { it.url }
        server.holdFrom = server.asked.size + 1
        val first = pick(one)
        until("on its way") { subs.getting == one }
        val second = pick(two)
        assertNull("the first is given up at once", first.get(2, TimeUnit.SECONDS))
        until("the other on its way") { subs.getting == two }
        onMain { subs.picked(null) }
        assertNull(second.get(2, TimeUnit.SECONDS))
        assertNull(onMain { subs.getting })
        assertEquals(emptySet<String>(), onMain { subs.failed })
        // (nobody picked it: nothing is fetched)
        val asked = server.asked.size
        assertNull(subs.read(one, null, VeraSignLines()))
        assertEquals(asked, server.asked.size)
    }

    @Test fun `one that failed can be picked again`() {
        start("a"); menu(true); looked()
        val url = player.rows[0].url
        server.no = true
        assertNull(pick(url).get(8, TimeUnit.SECONDS))
        until("the menu says so") { url in subs.failed && subs.getting == null }
        server.no = false
        assertNotNull(pick(url).get(8, TimeUnit.SECONDS))
        assertEquals(emptySet<String>(), onMain { subs.failed })
    }

    @Test fun `what may no longer be seen goes at once, also while it's fetched`() {
        start("a"); menu(true); looked()
        server.holdFrom = server.asked.size + 1
        val file = pick(player.rows[0].url)
        until("on its way") { subs.getting != null }
        player.may = false
        assertNull(file.get(3, TimeUnit.SECONDS))
        until("they're gone") { player.lost == 1 && player.rows.isEmpty() }
        assertNull(subs.read("borrow-sub://1/1", null, VeraSignLines()))
    }

    @Test fun `another length only with auto-sync, and never a length nobody knows`() {
        start("longer", "other")
        player.autoSync = false
        menu(true); looked()
        assertEquals(0, onMain { player.rows.size })
        player.autoSync = true
        menu(false); menu(true)
        until("the one that's a little longer") { player.rows.size == 2 && player.rows.none { it.sameLength } }
        assertEquals(4, server.asked.size)
        onMain { subs.release() }

        start("a")
        player.length = 0
        menu(true); looked()
        assertEquals(4, server.asked.size)
        assertEquals(0, player.lists)
    }

    @Test fun `a copy that was opened for its sound costs nothing`() {
        start("a", "b", "c")
        val index = BorrowSubtitleMkv.open(HeldBytes(copy()))!!
        subs.remember(BorrowCopySpec(server.url("c"), emptyMap()), index, copy().size.toLong(), null, emptyList())
        menu(true); looked()
        assertEquals(setOf("a", "b"), server.asked.toSet())
        assertEquals(6, onMain { player.rows.size })
        assertNotNull(pick(player.rows[0].url).get(5, TimeUnit.SECONDS))
        assertTrue("c" in server.asked)
    }

    @Test fun `the player closes and everything stops`() {
        start("a", "b")
        server.holdFrom = 1
        menu(true)
        until("a request") { server.asked.size == 1 }
        onMain { subs.release() }
        server.holdFrom = Int.MAX_VALUE
        Thread.sleep(300)
        assertEquals(1, server.asked.size)
        assertEquals(0, player.rows.size)
    }

    @Test fun `the sound's share of what a host allows stays`() {
        start("a"); menu(true); looked()
        while (pace.left() >= BorrowPace.RESERVE + BorrowPace.ONE) pace.ask()
        val asked = server.asked.size
        val file = pick(player.rows[0].url)
        Thread.sleep(300)
        assertEquals(asked, server.asked.size)
        assertEquals(0L, pace.ask())
        onMain { subs.picked(null) }
        assertNull(file.get(2, TimeUnit.SECONDS))
    }
}
