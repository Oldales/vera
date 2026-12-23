package com.notdxbi.dxbi.tv.tvui

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

/** What Vera opens with (vera/proofs/TvNavSpec.lean, `firstScreen`). */
class TvFirstTest {

    private fun profiles(show: Boolean = false, mustChoose: Boolean = false, safe: Boolean = true, count: Int = 1) = JSONObject()
        .put("show", show).put("mustChoose", mustChoose).put("instantHomeSafe", safe).put("pinSet", false)
        .put("list", JSONArray().apply { repeat(count) { put(JSONObject().put("id", "$it")) } })

    private fun first(
        ready: Boolean = true, signedIn: Boolean? = true, guest: Boolean = false, picked: Boolean = false,
        profiles: JSONObject? = null, fresh: Boolean = false, problem: Boolean = false,
        unreachable: Boolean = false,
    ) = tvFirst(ready, signedIn, guest, picked, profiles, fresh, problem, unreachable)

    @Test
    fun `nothing opens before it is known who is signed in`() {
        assertEquals(TvFirst.LOADING, first(ready = false, picked = true, profiles = profiles(), fresh = true))
        assertEquals(TvFirst.LOADING, first(signedIn = null, picked = true))
        assertEquals(TvFirst.SIGN_IN, first(signedIn = false, picked = true, profiles = profiles(), fresh = true))
    }

    @Test
    fun `without an account it goes on once that is chosen`() {
        assertEquals(TvFirst.BROWSE, first(signedIn = false, guest = true, profiles = profiles(), fresh = true))
        assertEquals(TvFirst.LOADING, first(signedIn = false, guest = true))
    }

    @Test
    fun `one viewer opens at once, several pick`() {
        assertEquals(TvFirst.LOADING, first())
        assertEquals(TvFirst.BROWSE, first(profiles = profiles()))
        assertEquals(TvFirst.LOADING, first(profiles = profiles(safe = false)))
        assertEquals(TvFirst.WHO, first(profiles = profiles(show = true, count = 3)))
        assertEquals(TvFirst.WHO, first(profiles = profiles(show = true, count = 3), fresh = true))
        assertEquals(TvFirst.BROWSE, first(profiles = profiles(show = true, count = 3), fresh = true, picked = true))
    }

    @Test
    fun `a locked viewer is always asked for`() {
        assertEquals(TvFirst.WHO, first(profiles = profiles(mustChoose = true)))
        assertEquals(TvFirst.WHO, first(profiles = profiles(mustChoose = true), fresh = true))
    }

    @Test
    fun `profiles that did not load say so`() {
        assertEquals(TvFirst.PROBLEM, first(problem = true))
        assertEquals(TvFirst.PROBLEM, first(problem = true, profiles = profiles(show = true)))
    }

    @Test
    fun `a page that did not load says so until it is there`() {
        assertEquals(TvFirst.PROBLEM, first(ready = false, unreachable = true))
        assertEquals(TvFirst.PROBLEM, first(ready = false, signedIn = null, picked = true, unreachable = true))
        assertEquals(TvFirst.SIGN_IN, first(signedIn = false, unreachable = true))
        assertEquals(TvFirst.BROWSE, first(profiles = profiles(), unreachable = true))
    }
}
