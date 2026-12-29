package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Title
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraAbout
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraHeroCandidate
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraHeroFace
import com.notdxbi.dxbi.tv.phone.ui.detail.veraFirstDistinctHeroCandidate
import com.notdxbi.dxbi.tv.phone.ui.detail.veraHeroBase
import com.notdxbi.dxbi.tv.phone.ui.detail.veraHeroBias
import com.notdxbi.dxbi.tv.phone.ui.detail.veraHeroFaceFrom
import com.notdxbi.dxbi.tv.phone.ui.detail.veraHeroPortrait
import com.notdxbi.dxbi.tv.phone.ui.detail.veraPosterWorded
import com.notdxbi.dxbi.tv.phone.ui.detail.veraResolveHeroChoice
import com.notdxbi.dxbi.tv.phone.ui.detail.veraSameTmdbImage

/** The title page's hero (VeraHero.kt): its frame chosen at entry, the art under it, and posters with words */
class VeraHeroTest {
    private val card = "https://image.tmdb.org/t/p/w500/card.jpg"
    private val bg = "https://image.tmdb.org/t/p/w1280/bg.jpg"
    private val t = Title("tt0000001", "movie", "Film", poster = card, background = bg)
    private fun about(hero: String? = null, text: Map<String, Boolean> = emptyMap()) =
        VeraAbout(writers = emptyList(), released = null, country = null, awards = null, cast = emptyList(), heroPoster = hero, posterText = text)

    @Test
    fun theFrameIsTallForATextlessPosterOrTheCardsPosterWhileAboutComes() {
        // About not here yet: the card's poster, tall
        assertTrue(veraHeroPortrait(false, false, card, bg, null))
        // About here: tall for its textless poster, else the backdrop's short frame
        assertTrue(veraHeroPortrait(false, false, card, bg, about(hero = "https://img/hero.jpg")))
        assertFalse(veraHeroPortrait(false, false, card, bg, about()))
        // ...unless there's no backdrop to show
        assertTrue(veraHeroPortrait(false, false, card, null, about()))
        // No poster while About comes: the backdrop
        assertFalse(veraHeroPortrait(false, false, null, bg, null))
        // A wide screen or a wide title: never tall
        assertFalse(veraHeroPortrait(true, false, card, bg, about(hero = "https://img/hero.jpg")))
        assertFalse(veraHeroPortrait(false, true, card, bg, null))
    }

    @Test
    fun theArtUnderTheHeroIsTheCardsPosterTallAndTheBackdropShort() {
        assertEquals(card, veraHeroBase(true, t).first())
        assertEquals(bg, veraHeroBase(false, t).first())
        // A card whose only art is its backdrop: no poster to put in the tall frame first
        val bgOnly = Title("tt0000002", "movie", "Film", poster = bg, background = bg)
        assertEquals(bg, veraHeroBase(true, bgOnly).first())
        // Nothing at all but an IMDb id: metahub's
        assertTrue(veraHeroBase(true, Title("tt0000003", "movie", "Film")).first().startsWith("https://images.metahub.space/poster/"))
    }

    @Test
    fun aTmdbPosterHasWordsOnItWhenAboutSaysSo() {
        val a = about(text = mapOf("card.jpg" to true, "plain.jpg" to false))
        assertEquals(true, veraPosterWorded(card, a))
        assertEquals(false, veraPosterWorded("https://image.tmdb.org/t/p/original/plain.jpg", a))
        // Not one of TMDB's, or not in its list, or no About: not known
        assertNull(veraPosterWorded("https://images.metahub.space/poster/small/tt0000001/img", a))
        assertNull(veraPosterWorded("https://image.tmdb.org/t/p/w500/other.jpg", a))
        assertNull(veraPosterWorded(card, null))
    }

    @Test
    fun aboutReadsWhichPostersHaveWords() {
        val o = JSONObject().put("posterText", JSONObject().put("a.jpg", true).put("b.jpg", false).put("c.jpg", "yes"))
        assertEquals(mapOf("a.jpg" to true, "b.jpg" to false), VeraAbout.from(o)!!.posterText)
        assertEquals(emptyMap<String, Boolean>(), VeraAbout.from(JSONObject())!!.posterText)
    }

    @Test
    fun theTallPosterKeepsItsFacesInViewAboveTheLogo() {
        // A 2:3 poster in a frame showing 74% of its height (a phone's tall hero): the crop moves through 26%
        val image = 1.5f
        val frame = 1.5f * 0.74f
        val usual = -0.58f
        // No face known: the usual crop
        assertEquals(usual, veraHeroBias(null, image, frame, usual), 0f)
        // A face high up (The Matrix, .19-.30): the poster's top
        assertEquals(-1f, veraHeroBias(VeraHeroFace(.19f, .30f), image, frame, usual), 1e-4f)
        // People low down (Inception, .59-.76): the poster's bottom, so they're above the logo, not under it
        assertEquals(1f, veraHeroBias(VeraHeroFace(.59f, .76f), image, frame, usual), 1e-4f)
        // A face in the middle (Oppenheimer, .29-.44): its middle at 38% of the frame
        val mid = veraHeroBias(VeraHeroFace(.29f, .44f), image, frame, usual)
        val offset = (mid + 1f) / 2f * 0.26f
        assertEquals(0.38f, ((.29f + .44f) / 2f - offset) / 0.74f, 1e-3f)
        // A box down the whole figure (Jujutsu Kaisen, .36-.98) counts only its top part as the face
        val tall = veraHeroBias(VeraHeroFace(.36f, .98f), image, frame, usual)
        assertEquals(veraHeroBias(VeraHeroFace(.36f, .56f), image, frame, usual), tall, 1e-4f)
        // The top of the face is never cut, even when its middle would like the frame lower
        val high = veraHeroBias(VeraHeroFace(.05f, .25f), image, frame, usual)
        assertTrue((high + 1f) / 2f * 0.26f <= .05f - .04f + 1e-4f)
        // A frame that shows the whole poster: nothing to move
        assertEquals(usual, veraHeroBias(VeraHeroFace(.5f, .6f), image, 1.6f, usual), 0f)
    }

    @Test
    fun jevsAnswerGivesAFaceOnlyWhenItsSureThereIsOne() {
        val face = JSONObject("""{"face":{"type":"box","box":{"top":0.29,"bottom":0.44,"left":0.42,"right":0.62},"confidence":0.46},"hasFace":{"type":"noul","noul":0.96}}""")
        assertEquals(VeraHeroFace(.29f, .44f), veraHeroFaceFrom(face)!!.getOrNull())
        val noFace = JSONObject("""{"face":{"type":"box","box":{"top":0.1,"bottom":0.9,"left":0,"right":1}},"hasFace":{"type":"noul","noul":0.2}}""")
        val none = veraHeroFaceFrom(noFace)!!
        assertTrue(none.isSuccess)
        assertNull(none.getOrNull())
        // No usable answer: asked again another time
        assertNull(veraHeroFaceFrom(null))
        assertNull(veraHeroFaceFrom(JSONObject("""{"hasFace":{"type":"noul","noul":0.9}}""")))
        assertNull(veraHeroFaceFrom(JSONObject("""{"face":{"box":{"top":0.6,"bottom":0.4}},"hasFace":{"noul":0.9}}""")))
    }

    @Test
    fun sameTmdbImageSkipsExactFileMatchAcrossSizes() {
        val c1 = VeraHeroCandidate("https://image.tmdb.org/t/p/w780/card.jpg", "https://image.tmdb.org/t/p/w185/card.jpg")
        val c2 = VeraHeroCandidate("https://image.tmdb.org/t/p/w780/alt.jpg", "https://image.tmdb.org/t/p/w185/alt.jpg")
        assertTrue(veraSameTmdbImage("https://image.tmdb.org/t/p/w342/card.jpg", c1.url))
        assertFalse(veraSameTmdbImage("https://image.tmdb.org/t/p/w342/card.jpg", c2.url))
        assertFalse(veraSameTmdbImage("https://images.metahub.space/poster/medium/tt0000001/img", c1.url))
        assertEquals(c2, veraFirstDistinctHeroCandidate("https://image.tmdb.org/t/p/w342/card.jpg", listOf(c1, c2)))
        assertEquals(c1, veraFirstDistinctHeroCandidate("https://image.tmdb.org/t/p/w342/card.jpg", listOf(c1)))
    }

    @Test
    fun provisionalHeroChoiceCachesOnlyConfirmedDistinctWideCandidateAndNeverLocksFallback() {
        // Confirmed distinct wide candidate wins provisionally and is safe to cache (same first-distinct as full list).
        val win = veraResolveHeroChoice(
            firstDistinctUrl = "https://img/wide2.jpg",
            fallbackUrl = "https://img/wide1.jpg",
            allPriorCompared = true,
            provisional = true,
        )
        assertEquals("https://img/wide2.jpg", win.url)
        assertTrue(win.decided)

        // All wide posters matched the card -> provisional returns null + decided=false (never locks in fallback or saves to 30-day disk).
        val allMatched = veraResolveHeroChoice(
            firstDistinctUrl = null,
            fallbackUrl = "https://img/wide1.jpg",
            allPriorCompared = true,
            provisional = true,
        )
        assertNull(allMatched.url)
        assertFalse(allMatched.decided)

        // Earlier wide candidate failed to decode before a later wide candidate matched -> provisional stays undecided.
        val decodeFailed = veraResolveHeroChoice(
            firstDistinctUrl = "https://img/wide2.jpg",
            fallbackUrl = "https://img/wide1.jpg",
            allPriorCompared = false,
            provisional = true,
        )
        assertNull(decodeFailed.url)
        assertFalse(decodeFailed.decided)

        // Final (non-provisional) list falls back to first candidate when all posters match the card.
        val finalFallback = veraResolveHeroChoice(
            firstDistinctUrl = null,
            fallbackUrl = "https://img/wide1.jpg",
            allPriorCompared = true,
            provisional = false,
        )
        assertEquals("https://img/wide1.jpg", finalFallback.url)
        assertTrue(finalFallback.decided)

        // VeraAbout parses heroProvisional accurately (default false).
        assertTrue(VeraAbout.from(JSONObject().put("heroProvisional", true))!!.heroProvisional)
        assertFalse(VeraAbout.from(JSONObject())!!.heroProvisional)
    }
}
