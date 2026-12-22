package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.Video
import com.notdxbi.dxbi.tv.phone.net.VeraAboutClient
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.detail.isoDay
import com.notdxbi.dxbi.tv.phone.ui.detail.veraEpisodeFilled
import com.notdxbi.dxbi.tv.phone.ui.detail.veraEpisodeUnnamed
import com.notdxbi.dxbi.tv.phone.ui.detail.veraTvdbEpisodes
import com.notdxbi.dxbi.tv.phone.ui.detail.veraTvdbMatch

/** VeraEpisodeFill.kt: TVDB's names and pictures for the episodes an addon leaves without */
class VeraEpisodeFillTest {
    private fun video(title: String, season: Int? = 1, episode: Int? = 2, thumb: String? = null, released: String? = "2020-01-08T05:00:00.000Z") =
        Video("tt1:$season:$episode", title, season, episode, thumb, released, null, false, null, false)

    private val eps = veraTvdbEpisodes(
        JSONObject()
            .put("1:2", JSONObject().put("name", "The Second").put("image", "https://artworks.thetvdb.com/2.jpg").put("aired", "2020-01-07"))
            .put("1:3", JSONObject().put("name", "Far Off").put("aired", "2020-03-01"))
            .put("1:4", JSONObject().put("image", "http://insecure/4.jpg")),
    )

    @Test
    fun standInNamesAreNotNames() {
        for (n in listOf("Episode 12", "episode 3", "Ep. 4", "E5", "TBA", " tbd ", "To Be Announced")) {
            assertTrue(n, VeraAboutClient.veraPlaceholderEpisodeName(n))
        }
        for (n in listOf("Pilot", "Episode 12: The Return", "The Ep 3 Show", "E.T.")) {
            assertFalse(n, VeraAboutClient.veraPlaceholderEpisodeName(n))
        }
        assertTrue(veraEpisodeUnnamed(video("")))
        assertFalse(veraEpisodeUnnamed(video("Pilot")))
    }

    @Test
    fun anUnnamedEpisodeTakesTvdbsNameAndAPictureOnlyWhenItHasNone() {
        val filled = veraEpisodeFilled(video("Episode 2"), eps)
        assertEquals("The Second", filled.title)
        assertEquals("https://artworks.thetvdb.com/2.jpg", filled.thumbnail)
        // Its own name and picture stay
        val own = video("Mine", thumb = "https://episodes.metahub.space/tt1/1/2/w780.jpg")
        assertSame(own, veraEpisodeFilled(own, eps))
        // ...but TVDB's picture is there for when its own won't load
        assertEquals("https://artworks.thetvdb.com/2.jpg", veraTvdbMatch(own, eps)?.image)
        // Only https pictures
        assertNull(veraTvdbMatch(video("", episode = 4, released = null), eps)?.image)
    }

    @Test
    fun aDifferentAirDateMeansDifferentNumberingAndNothingOfTvdbsIsUsed() {
        // a day apart (time zones): the same episode
        assertEquals("The Second", veraEpisodeFilled(video("", released = "2020-01-08"), eps).title)
        // weeks apart: not the same episode
        assertEquals("", veraEpisodeFilled(video("", episode = 3, released = "2020-02-01"), eps).title)
        // no date on one side: season and number are enough
        assertEquals("Far Off", veraEpisodeFilled(video("", episode = 3, released = null), eps).title)
        // no season or number, or no TVDB: as it was
        val loose = video("", season = null)
        assertSame(loose, veraEpisodeFilled(loose, eps))
        val plain = video("")
        assertSame(plain, veraEpisodeFilled(plain, null))
    }

    @Test
    fun isoDayCountsDaysFrom1970() {
        assertEquals(0L, isoDay("1970-01-01"))
        assertEquals(19_641L, isoDay("2023-10-11T00:00:00.000Z"))
        assertEquals(11_016L, isoDay("2000-02-29"))
        assertEquals(-1L, isoDay("1969-12-31"))
        assertNull(isoDay("soon"))
        assertNull(isoDay("2020-13-01"))
    }
}
