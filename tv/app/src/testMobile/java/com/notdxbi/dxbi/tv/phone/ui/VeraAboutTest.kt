package com.notdxbi.dxbi.tv.phone.ui

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraAbout

/** VeraAbout.from (phone.veraAbout's answer): one of each in the cast row, and the brand pills' heading */
class VeraAboutTest {
    private fun person(name: String, character: String?, id: Int?) = JSONObject().apply {
        put("name", name)
        put("character", character ?: JSONObject.NULL)
        put("id", id ?: JSONObject.NULL)
    }
    private fun brand(id: Int?, name: String) = JSONObject().apply { put("id", id ?: JSONObject.NULL); put("name", name) }

    @Test
    fun castRepeatsAreDroppedSoTheRowKeysStayUnique() {
        val o = JSONObject().put("cast", JSONArray(listOf(
            person("Ann", "Hero", null),
            person("Ann", "Hero", null),
            person("Ann", "Villain", null),
            person("Bob", null, 7),
            person("Robert", null, 7),
        )))
        val about = VeraAbout.from(o)!!
        assertEquals(listOf("Ann:Hero", "Ann:Villain", "7:"), about.cast.map { VeraAbout.personKey(it) })
    }

    @Test
    fun animeSeriesShowStudiosAndFallBackToNetworks() {
        val o = JSONObject()
            .put("anime", true)
            .put("networks", JSONArray(listOf(brand(1, "Nippon TV"))))
            .put("companies", JSONArray(listOf(brand(12, "Madhouse"), brand(10, "Aniplex"))))
        val about = VeraAbout.from(o)!!
        assertTrue(about.anime)
        val (heading, pills) = about.brands("series")
        assertEquals("Studio", heading)
        assertEquals(listOf("Madhouse", "Aniplex"), pills.map { it.name })
        assertEquals("company", pills[0].kind)

        val noStudio = VeraAbout.from(JSONObject().put("anime", true).put("networks", JSONArray(listOf(brand(null, "Tokyo MX")))))!!
        assertEquals("Network" to listOf("Tokyo MX"), noStudio.brands("series").let { it.first to it.second.map { b -> b.name } })
    }

    @Test
    fun otherSeriesAndFilmsKeepNetworkAndProduction() {
        val o = JSONObject()
            .put("networks", JSONArray(listOf(brand(49, "HBO"))))
            .put("companies", JSONArray(listOf(brand(3, "HBO"), brand(4, "Bad Wolf"), brand(5, "Other"))))
        val about = VeraAbout.from(o)!!
        assertFalse(about.anime)
        assertEquals("Network" to listOf("HBO", "Bad Wolf"), about.brands("series").let { it.first to it.second.map { b -> b.name } })
        assertEquals("Production", about.brands("movie").first)
        assertEquals(3, about.brands("movie").second.size)
    }

    @Test
    fun cartoonNetworkRegionalFeedsAndStudioEchoCollapseCleanly() {
        val o = JSONObject()
            .put("country", "US")
            .put("networks", JSONArray(listOf(
                brand(901, "Cartoon Network East"),
                brand(56, "Cartoon Network").put("logo", "https://img/cn.png").put("country", "US"),
                brand(902, "Cartoon Network UK").put("country", "GB"),
            )))
            .put("companies", JSONArray(listOf(
                brand(7899, "Cartoon Network Studios"),
                brand(4444, "Frederator Studios"),
            )))
        val about = VeraAbout.from(o)!!
        val (heading, pills) = about.brands("series")
        assertEquals("Network", heading)
        assertEquals(listOf(56 to "Cartoon Network", 4444 to "Frederator Studios"), pills.map { it.id to it.name })
    }

    @Test
    fun theLoadedTitleKeepsThePreviewsNameAndLogo() {
        val preview = Title("tt1", "series", "Frieren", logo = "https://a/preview.png")
        val loaded = Title("tt1", "series", "Sousou no Frieren", logo = "https://a/loaded.png", year = "2023")
        val kept = veraKeepPreview(loaded, preview)!!
        assertEquals("Frieren", kept.name)
        assertEquals("https://a/preview.png", kept.logo)
        assertEquals("2023", kept.year)
        // (a preview without a logo or name takes the loaded one's)
        val bare = veraKeepPreview(loaded, Title("tt1", "series", ""))!!
        assertEquals("Sousou no Frieren", bare.name)
        assertEquals("https://a/loaded.png", bare.logo)
        assertEquals(preview, veraKeepPreview(null, preview))
        assertEquals(loaded, veraKeepPreview(loaded, null))
    }
}
