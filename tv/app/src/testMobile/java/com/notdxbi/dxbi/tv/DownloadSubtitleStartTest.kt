package com.notdxbi.dxbi.tv

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A download the app plays from its own copy follows "Subtitles when a video starts" as it is now (withSubtitleStart) */
class DownloadSubtitleStartTest {
    // (saved by an older version: the first file always started)
    private fun saved() = JSONObject().put("url", "https://x/a.mkv").put("originalLanguage", "ja").put(
        "subtitles", JSONArray().put(JSONObject().put("lang", "fre").put("start", true)).put(JSONObject().put("lang", "eng").put("start", false)),
    )

    private fun now(start: Int) = JSONObject().put("subtitleLanguage", if (start < 0) "" else "eng").put("subtitleMenuLanguage", "eng")
        .put("subtitlesForeign", start < 0).put("start", start)

    private fun starts(stream: JSONObject) = stream.getJSONArray("subtitles").let { l -> (0 until l.length()).map { l.getJSONObject(it).optBoolean("start") } }

    @Test
    fun theSettingNowReplacesTheOneItWasSavedWith() {
        val foreign = withSubtitleStart(saved(), now(-1))
        assertEquals(listOf(false, false), starts(foreign))
        assertTrue(foreign.getBoolean("subtitlesForeign"))
        assertEquals("ja", foreign.getString("originalLanguage"))
        assertFalse(foreign.has("start"))
        assertEquals(listOf(false, true), starts(withSubtitleStart(saved(), now(1))))
    }

    @Test
    fun thePageNotAnsweringKeepsWhatWasSavedAndTheSavedCopyIsNeverChanged() {
        val item = saved()
        assertEquals(listOf(true, false), starts(withSubtitleStart(item, null)))
        withSubtitleStart(item, now(-1))
        assertEquals(listOf(true, false), starts(item))
        assertFalse(item.has("subtitlesForeign"))
    }
}
