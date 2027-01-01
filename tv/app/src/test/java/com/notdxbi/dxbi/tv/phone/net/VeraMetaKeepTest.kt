package com.notdxbi.dxbi.tv.phone.net

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Rule
import org.junit.Test
import org.junit.rules.TemporaryFolder

class VeraMetaKeepTest {
    @get:Rule val tmp = TemporaryFolder()

    private fun meta() = JSONObject(
        """
        {"id":"tt1","type":"series","name":"A &amp; B","poster":"https://p.example/1.jpg","background":"https://p.example/b.jpg",
         "logo":"https://p.example/l.png","posterShape":"poster","releaseInfo":"2020-","runtime":"40 min","imdbRating":"8.1",
         "description":"About it","genres":["Drama"],"cast":["One","Two"],"director":["Three"],"awards":"many",
         "behaviorHints":{"defaultVideoId":"tt1:1:1"},
         "links":[{"name":"Four","category":"Cast","url":"stremio:///secret-key/search"},{"name":"Five","category":"Directors","url":"https://secret-key.example"}],
         "trailers":[{"source":"yt1","type":"Trailer"}],"trailerStreams":[{"ytId":"yt1","title":"t"}],
         "videos":[
           {"id":"tt1:1:1","title":"One","season":1,"episode":1,"thumbnail":"https://p.example/e1.jpg","released":"2020-01-01T00:00:00.000Z","overview":"o","streams":[{"url":"https://secret-key.example/v"}]},
           {"id":"tt1:1:2","name":"Two","number":2,"seriesInfo":{"season":1,"episode":2,"x":1},"description":"d"}]}
        """.trimIndent(),
    )

    @Test
    fun theSavedPageDrawsAsTheOriginalDid() {
        val saved = JSONObject(VeraMetaKeep.slim(meta()).toString())
        assertEquals(tree(metaJsonToDetailsJson(meta())), tree(metaJsonToDetailsJson(saved)))
    }

    @Test
    fun anEpisodeStillToComeIsKeptAsThatOnlyWithoutADate() {
        val m = meta()
        for (i in 0..1) m.getJSONArray("videos").getJSONObject(i).put("upcoming", true)
        val videos = VeraMetaKeep.slim(m).getJSONArray("videos")
        assertFalse("its date says it", videos.getJSONObject(0).has("upcoming"))
        assertTrue(videos.getJSONObject(1).getBoolean("upcoming"))
        for (no in listOf("", "TBA", "2027-02-30")) {
            m.getJSONArray("videos").getJSONObject(0).put("released", no)
            assertTrue(no, VeraMetaKeep.slim(m).getJSONArray("videos").getJSONObject(0).getBoolean("upcoming"))
        }
    }

    @Test
    fun aMergedNameIsStillKnownAsOne() {
        val m = meta().put(VeraAddonClient.MERGED_NAME_KEY, true)
        assertTrue(VeraMetaKeep.slim(m).optBoolean(VeraAddonClient.MERGED_NAME_KEY))
    }

    @Test
    fun addonLinksStreamsAndTheViewersMarksAreNotSaved() {
        val m = meta().put("watched", true).put("inLibrary", true)
        m.getJSONArray("videos").getJSONObject(0).put("watched", true).put("progress", 40)
        val text = VeraMetaKeep.slim(m).toString()
        for (no in listOf("secret-key", "watched", "progress", "inLibrary", "behaviorHints", "awards")) assertFalse(no, no in text)
    }

    @Test
    fun eachViewerHasTheirOwnPageAndClearingDropsAll() {
        val keep = VeraMetaKeep(VeraDiskCache(tmp.newFolder(), VeraMetaKeep.ENTRIES))
        val slim = VeraMetaKeep.slim(meta())
        keep.put("a", "series", "tt1", slim)
        assertTrue(VeraMetaKeep.same(slim, keep.get("a", "series", "tt1")!!))
        assertNull(keep.get("b", "series", "tt1"))
        assertNull(keep.get("a", "movie", "tt1"))
        keep.clear()
        assertNull(keep.get("a", "series", "tt1"))
    }

    @Test
    fun aChangedAnswerIsTold() {
        val slim = VeraMetaKeep.slim(meta())
        assertTrue(VeraMetaKeep.same(slim, VeraMetaKeep.slim(meta())))
        assertFalse(VeraMetaKeep.same(slim, VeraMetaKeep.slim(meta().put("description", "Other"))))
    }

    /** Plain maps and lists: org.json's own objects don't compare */
    private fun tree(v: Any?): Any? = when (v) {
        is JSONObject -> v.keys().asSequence().associateWith { tree(v.get(it)) }
        is org.json.JSONArray -> (0 until v.length()).map { tree(v.get(it)) }
        JSONObject.NULL -> null
        else -> v
    }
}
