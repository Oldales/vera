package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.playback.CastSubtitleList
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Test

class CastSubtitleListTest {
    private val stream = JSONObject("""{"subtitles":[{"url":"https://subs.example/en.srt?x=1.ass","lang":"eng","label":"English","source":"stream"},
        {"url":" https://subs.example/1234 ","lang":"fre","label":""},{"url":"","lang":"spa"}]}""")

    @Test
    fun eachIsListedOnceWithWhatIsKnownOfIt() {
        CastSubtitleList.add(stream, JSONArray("""[{"url":"https://subs.example/late.vtt","lang":"eng","label":"English 2"}]"""))
        val list = CastSubtitleList.of(stream)
        assertEquals(listOf("English", "fre", "English 2"), list.map { it.name })
        assertEquals(listOf("With this stream · SRT", "", "From a subtitle addon · VTT"), list.map { it.detail })
        assertEquals("https://subs.example/1234", list[1].url)
    }

    @Test
    fun lateOnesAreAddedOnce() {
        val late = JSONArray("""[{"url":"https://subs.example/1234","lang":"fre"},{"url":"https://subs.example/new.ass","lang":"spa"},{"url":""}]""")
        assertEquals(listOf("https://subs.example/new.ass"), CastSubtitleList.add(stream, late).map { it.optString("url") })
        assertEquals(emptyList<JSONObject>(), CastSubtitleList.add(stream, late))
        assertEquals(3, CastSubtitleList.of(stream).size)
        val none = JSONObject()
        CastSubtitleList.add(none, late)
        assertEquals(2, CastSubtitleList.of(none).size)
    }
}
