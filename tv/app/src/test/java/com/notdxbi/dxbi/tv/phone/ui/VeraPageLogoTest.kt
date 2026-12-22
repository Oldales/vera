package com.notdxbi.dxbi.tv.phone.ui

import android.content.Context
import android.content.ContextWrapper
import android.graphics.Bitmap
import coil3.network.HttpException
import coil3.network.NetworkResponse
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoChoice
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoDesk
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoInk
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraLogoLook
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPageLogo
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraPageLogos
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test

/** The logo a title's page holds, from the picture loading to its falling back */
class VeraPageLogoTest {
    private val own = "https://x/dark.png"
    private val white = "https://x/white.png"
    private val context = ContextWrapper(null)

    /** (the stub Bitmap can't be made: only passed along here) */
    private val picture: Bitmap = Class.forName("sun.misc.Unsafe").let { c ->
        val unsafe = c.getDeclaredField("theUnsafe").apply { isAccessible = true }.get(null)
        c.getMethod("allocateInstance", Class::class.java).invoke(unsafe, Bitmap::class.java) as Bitmap
    }

    private val plain = VeraLogoInk(light = 0f, strong = 1f, outline = 40f, inner = 0f, lum = 0f, apart = true)

    private inner class Desk(
        val drawn: ArrayDeque<VeraLogoInk?> = ArrayDeque(listOf(plain)),
        val found: suspend () -> VeraLogoChoice = { error("not asked") },
    ) : VeraLogoDesk {
        override val waitMs = 60L
        val gone = ArrayList<Pair<String, VeraLogoChoice>>()
        override suspend fun ink(bitmap: Bitmap) = drawn.removeFirst()
        override suspend fun choose(context: Context, t: Title, logo: String, own: VeraLogoLook) = found()
        override fun gone(context: Context, t: Title, logo: String, instead: VeraLogoChoice) { gone += logo to instead }
    }

    private fun page(choice: VeraLogoChoice?, logo: String? = own, desk: VeraLogoDesk = Desk()) =
        VeraPageLogo(Title(id = "tt1", type = "movie", name = "A"), logo, choice, desk)

    @Test
    fun aReadableLogoShowsOnceLoaded() {
        val p = page(null)
        assertFalse(p.ready)
        p.onLoaded(own, null)
        assertTrue(p.ready)
        assertEquals(own, p.url)
        assertFalse(p.painted)
    }

    @Test
    fun aHeroBuiltAgainFindsTheLogoReady() {
        val p = page(VeraLogoChoice(VeraLogoLook.Painted, white))
        p.onLoaded(white, null)
        assertTrue(p.ready)
        // (the new hero loads it again)
        p.onLoaded(white, null)
        assertTrue(p.ready)
        assertEquals(white, p.url)
    }

    @Test
    fun aWhiteLogoThatDoesNotLoadIsPaintedInstead() {
        val p = page(VeraLogoChoice(VeraLogoLook.Painted, white))
        assertTrue(p.onFailed(context, java.io.IOException("offline")))
        assertEquals(own, p.url)
        assertTrue(p.painted)
        assertFalse(p.ready)
        p.onLoaded(own, null)
        assertTrue(p.ready)
        // (and the page is told when that one fails too)
        assertFalse(p.onFailed(context, java.io.IOException("offline")))
    }

    @Test
    fun aLogoWithASecondColourKeepsItsColours() {
        val p = page(VeraLogoChoice(VeraLogoLook.AsIs))
        p.onLoaded(own, null)
        assertTrue(p.ready)
        assertEquals(own, p.url)
        assertFalse(p.painted)
    }

    @Test
    fun withNothingToShowTheTitleStaysInWords() {
        val p = page(VeraLogoChoice(VeraLogoLook.Written, white))
        assertTrue(p.onFailed(context, java.io.IOException("offline")))
        assertNull(p.url)
        assertFalse(p.ready)
        assertFalse(page(null, null).ready)
    }

    @Test
    fun wordsWaitForALogoTheDetailsMayStillBring() {
        // a card without a logo: nothing yet, then the details come with one
        val none = page(null, null)
        assertFalse(none.inWords(drawn = false, late = false, settled = false))
        val p = page(null)
        assertFalse(p.inWords(drawn = false, late = false, settled = true))
        p.onLoaded(own, null)
        assertFalse(p.inWords(drawn = true, late = false, settled = true))
        // it takes long: words, until the logo is drawn
        assertTrue(none.inWords(drawn = false, late = true, settled = false))
        assertTrue(p.inWords(drawn = false, late = true, settled = true))
        assertFalse(p.inWords(drawn = true, late = true, settled = true))
    }

    @Test
    fun aTitleSurelyWithoutALogoStandsInWordsAtOnce() {
        assertTrue(page(null, null).inWords(drawn = false, late = false, settled = true))
        val solid = page(VeraLogoChoice(VeraLogoLook.Written))
        assertNull(solid.url)
        assertTrue(solid.inWords(drawn = false, late = false, settled = false))
    }

    @Test
    fun aLogoThatIsNotDarkIsNeverAskedAbout() = runBlocking {
        // (or that can't be measured)
        for (drawn in listOf(plain.copy(lum = .5f), null)) {
            val p = page(null, desk = Desk(ArrayDeque(listOf(drawn))))
            p.onLoaded(own, picture)
            assertFalse(p.ready)
            p.decide(context)
            assertTrue(p.ready)
            assertEquals(own, p.url)
            assertFalse(p.painted)
        }
    }

    @Test
    fun aReadableLogoLoadedAtAnotherSizeIsNotJudgedAgain() = runBlocking {
        val p = page(null, desk = Desk(ArrayDeque(listOf(plain.copy(lum = .101f), plain.copy(lum = .099f)))))
        repeat(2) {
            p.onLoaded(own, picture)
            p.decide(context)
            assertTrue(p.ready)
            assertNull(p.undecided)
            assertEquals(own, p.url)
            assertFalse(p.painted)
        }
    }

    @Test
    fun aDarkLogoWaitsForTheWhiteOne() = runBlocking {
        val p = page(null, desk = Desk { VeraLogoChoice(VeraLogoLook.Painted, white) })
        p.onLoaded(own, picture)
        assertFalse(p.ready)
        p.decide(context)
        assertEquals(white, p.url)
        assertFalse(p.painted)
        assertFalse(p.ready)
        p.onLoaded(white, picture)
        assertTrue(p.ready)
    }

    @Test
    fun aWhiteLogoFoundTooLateDoesNotReplaceTheOneShown() = runBlocking {
        val p = page(null, desk = Desk { delay(5_000); VeraLogoChoice(VeraLogoLook.Painted, white) })
        p.onLoaded(own, picture)
        withTimeout(2_000) { p.decide(context) }
        assertTrue(p.ready)
        assertTrue(p.painted)
        assertEquals(own, p.url)
        p.decide(context)
        assertEquals(own, p.url)
    }

    @Test
    fun onlyAWhiteLogoThatIsGoneIsForgotten() {
        fun http(code: Int) = HttpException(NetworkResponse(code = code))
        for ((error, forgotten) in listOf(http(404) to true, http(410) to true, http(503) to false, java.io.IOException("offline") to false)) {
            val desk = Desk()
            val p = page(VeraLogoChoice(VeraLogoLook.Painted, white), desk = desk)
            assertTrue(p.onFailed(context, error))
            assertEquals(if (forgotten) listOf(own to VeraLogoChoice(VeraLogoLook.Painted)) else emptyList<Any>(), desk.gone)
        }
    }

    @Test
    fun theSameLogoShowsWhicheverAnswerComesFirst() {
        val white = "https://x/white.png"
        // the details first, then About
        val slow = VeraPageLogos()
        assertNull(slow.next(slow.offer(null, false, own)))
        assertEquals(white, slow.next(slow.offer(white, true, own)))
        // About first
        val quick = VeraPageLogos()
        assertEquals(white, quick.next(quick.offer(white, true, null)))
        // About has none: the details' own
        assertEquals(own, quick.next(quick.offer(null, true, own)))
        // the card's own stays, whatever comes
        val card = VeraPageLogos("https://x/card.png")
        assertEquals("https://x/card.png", card.next(card.offer(null, false, "https://x/card.png")))
        assertEquals("https://x/card.png", card.next(card.offer(white, true, own)))
    }

    @Test
    fun aPageSettlesOnALogoItHasSeen() {
        val p = page(null)
        assertFalse(p.settled)
        p.onLoaded(own, null)
        assertTrue(p.settled)
        assertTrue(page(VeraLogoChoice(VeraLogoLook.Written)).settled)
        // still being decided on, or no logo at all
        assertFalse(page(null).apply { onLoaded(own, picture) }.settled)
        assertFalse(page(null, null).settled)
    }

    @Test
    fun theLogoOfTheLastVisitComesBeforeTheCards() {
        val other = "https://x/other.png"
        val card = VeraPageLogos(other)
        assertEquals(own, card.next(listOf(own) + card.offer(white, true, null)))
        // (it doesn't load any more)
        card.failed += own
        assertEquals(other, card.next(listOf(own) + card.offer(white, true, null)))
    }

    @Test
    fun aLogoNotReachedJustNowIsNotReplacedForGood() {
        fun http(code: Int) = HttpException(NetworkResponse(code = code))
        for ((error, lasting) in listOf(http(404) to true, http(410) to true, http(503) to false, java.io.IOException("offline") to false)) {
            val logos = VeraPageLogos()
            assertTrue(logos.lasting)
            logos.fail(own, error)
            assertEquals(white, logos.next(listOf(own, white)))
            assertEquals(lasting, logos.lasting)
            // (Try again: they all get their turn)
            logos.failed = emptySet()
            assertTrue(logos.lasting)
        }
    }

    @Test
    fun aPageBuiltAnewKeepsTheLogoOnScreen() {
        val held = VeraPageLogos()
        val other = "https://x/other.png"
        assertNull(held.next(listOf(null, null)))
        assertEquals(own, held.next(listOf(null, own)))
        val first = held.page(own) { page(null) }
        held.show(first)
        // (turned on its side, and the title's own logo came in since)
        assertEquals(own, held.next(listOf(other, own)))
        assertSame(first, held.page(own) { error("made again") })
        // it doesn't load: the next one, and all of them again on Try again
        held.failed += own
        assertEquals(other, held.next(listOf(other, own)))
        held.failed += other
        assertNull(held.next(listOf(other, own)))
        held.failed = emptySet()
        assertEquals(own, held.next(listOf(other, own)))
    }
}
