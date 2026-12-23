package com.notdxbi.dxbi.tv.tvui

import com.notdxbi.dxbi.tv.tvui.TvLink.Told
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Signing in with a code (vera/proofs/TvNavSpec.lean, `link`), and Stremio's answers about it */
class TvLinkTest {
    private val code = TvLinkCode("AB12", "https://link.stremio.com/AB12")
    private val states = listOf(TvLink.Asking(3), TvLink.Showing(3, code), TvLink.Entering(3, "k"), TvLink.Failed(3))
    private fun told(gen: Int) = listOf(
        Told.Code(gen, code), Told.NoCode(gen), Told.Waiting(gen), Told.Yes(gen, "k"), Told.Expired(gen), Told.Refused(gen),
    )

    @Test fun aCodeIsAskedForShownAndSaidYesTo() {
        val shown = TvLink.Asking(1).next(Told.Code(1, code))
        assertEquals(TvLink.Showing(1, code), shown)
        assertEquals(shown, shown.next(Told.Waiting(1)))
        assertEquals(TvLink.Entering(1, "k"), shown.next(Told.Yes(1, "k")))
    }

    @Test fun anAnswerAboutAnotherCodeDoesNothing() {
        for (state in states) for (told in told(2) + told(4)) assertEquals("$state $told", state, state.next(told))
    }

    @Test fun aCodeThatRanOutOrWasRefusedMakesAnother() {
        assertEquals(TvLink.Asking(4), TvLink.Showing(3, code).next(Told.Expired(3)))
        assertEquals(TvLink.Asking(4), TvLink.Entering(3, "k").next(Told.Refused(3)))
        assertEquals(TvLink.Failed(3), TvLink.Asking(3).next(Told.NoCode(3)))
    }

    @Test fun newCodeWorksEverywhereButWhileSigningIn() {
        for (state in states) {
            val expected = if (state is TvLink.Entering) state else TvLink.Asking(4)
            assertEquals(expected, state.next(Told.Fresh))
        }
    }

    @Test fun onlyAYesForTheCodeOnTheScreenSignsIn() {
        for (state in states) for (told in told(3) + Told.Fresh) {
            if (state.next(told) is TvLink.Entering && state !is TvLink.Entering) {
                assertTrue(state is TvLink.Showing && told is Told.Yes)
            }
        }
    }

    @Test fun theKeyIsNeverPrinted() {
        assertFalse(TvLink.Entering(1, "secret").toString().contains("secret"))
        assertFalse(Told.Yes(1, "secret").toString().contains("secret"))
    }

    @Test fun stremiosCode() {
        assertEquals(code, linkCode(200, """{"result":{"code":"AB12","link":"https://link.stremio.com/AB12"}}"""))
        assertEquals(code, linkCode(200, """{"result":{"code":"AB12"}}"""))
        assertNull(linkCode(200, """{"error":{"message":"no"}}"""))
        assertNull(linkCode(500, """{"result":{"code":"AB12"}}"""))
        assertNull(linkCode(200, "<html>"))
    }

    @Test fun stremiosAnswers() {
        assertEquals(Told.Yes(1, "k"), linkAnswer(1, 200, """{"result":{"authKey":"k"}}"""))
        assertEquals(Told.Waiting(1), linkAnswer(1, 200, """{"error":{"code":101,"message":"Invalid or expired token"}}"""))
        assertEquals(Told.Expired(1), linkAnswer(1, 200, """{"error":{"code":102,"message":"Expired"}}"""))
        assertEquals(Told.Expired(1), linkAnswer(1, 404, ""))
        for (passing in listOf(500, 502, 429, 0)) assertEquals(Told.Waiting(1), linkAnswer(1, passing, ""))
        assertEquals(Told.Waiting(1), linkAnswer(1, 200, "<html>"))
        assertEquals(Told.Waiting(1), linkAnswer(1, 200, """{"result":{"authKey":null}}"""))
    }
}
