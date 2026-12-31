package com.notdxbi.dxbi.tv

import com.notdxbi.dxbi.tv.phone.Details
import com.notdxbi.dxbi.tv.playback.CastExtras
import com.notdxbi.dxbi.tv.playback.CastNext
import com.notdxbi.dxbi.tv.playback.CastSkip
import com.notdxbi.dxbi.tv.playback.CastChoice
import com.notdxbi.dxbi.tv.playback.CastFit
import com.notdxbi.dxbi.tv.playback.CastSubtitleList
import com.notdxbi.dxbi.tv.playback.SubtitleFromTv
import com.notdxbi.dxbi.tv.playback.VeraSubtitles
import com.notdxbi.dxbi.tv.playback.subtitleFromTv
import com.notdxbi.dxbi.tv.playback.CastTiming
import com.notdxbi.dxbi.tv.playback.SyncTiming
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CastExtrasTest {
    private val hour = 3_600_000L
    private fun of(stream: String) = CastExtras.of(JSONObject(stream))
    private fun CastExtras.heard(command: String) = heard(JSONObject(command))

    @Test
    fun skipsAreThoseThatFitTheVideo() {
        val extras = of("""{"skips":[{"type":"intro","start":60,"end":150},{"type":"credits","start":3400,"end":null},
            {"type":"recap","start":0,"end":3000},{"type":"mixed-intro","start":5,"end":9}]}""")
        assertEquals("not before the TV says how long it is", emptyList<CastSkip>(), extras.skips(0))
        assertEquals(listOf(CastSkip("intro", 60_000, 150_000), CastSkip("credits", 3_400_000, hour)), extras.skips(hour))
        assertEquals(3400.0, extras.creditsAtSec(hour), 0.0)
        assertEquals("credits in the first half are none", 0.0, extras.creditsAtSec(2 * hour), 0.0)
    }

    @Test
    fun theCastScreensQualitiesAreTheTvsOwn() {
        val row = { link: String, label: String -> """{"link":"$link","label":"$label","castable":true}""" }
        val phone = """"qualities":[${row("#/av1", "4K")},${row("#/avc", "1080p")}]"""
        assertEquals(listOf("#/hevc", "#/avc"), of("""{$phone,"veraTvQualities":[${row("#/hevc", "4K")},${row("#/avc", "1080p")}]}""").streams.map { it.link })
        assertEquals("a page that sends none", listOf("#/av1", "#/avc"), of("{$phone}").streams.map { it.link })
    }

    /** movingKeepsEverything: phone to TV and back, with what came in between on either side */
    @Test
    fun aVideoGoesToTheTvAndBackWithAllThereIs() {
        val handed = JSONObject("""{"playbackId":"a","url":"https://v.example/a.mkv","hash":"#/player/a","startMs":0,"next":null,"veraTarget":"Player",
            "subtitles":[{"url":"https://s.example/1.srt","lang":"eng","label":"English","source":"stream"}],"skips":[{"type":"intro","start":60,"end":150}]}""")
        val late = LateSubtitle("https://s.example/2.srt", "fre", "French", "addon")
        // (attached ones come along with the page's own)
        val toTv = veraStreamNow(handed, listOf(LateSubtitle("https://s.example/1.srt", "eng", "English"), late), JSONObject("""{"title":"S1 · E2","thumbnail":""}"""),
            listOf(Segment("intro", 60.0, 150.0), Segment("credits", 3400.0, -1.0)))
        assertEquals("what the page handed over is as it was", 1, handed.getJSONArray("subtitles").length())
        val extras = CastExtras.of(toTv)
        assertEquals("S1 · E2", extras.next?.episode)
        assertEquals(listOf(CastSkip("intro", 60_000, 150_000), CastSkip("credits", 3_400_000, hour)), extras.skips(hour))
        // On the TV: times from the file's gaps, and a third subtitle
        CastSubtitleList.add(toTv, JSONArray("""[{"url":"https://s.example/3.srt","lang":"ger","label":"German"}]"""))
        val there = extras.heard("""{"cmd":"skips","source":"stremio","list":[{"type":"recap","start":1,"end":50}]}""")
        assertEquals(3, there.skips(hour).size)
        val back = there.forPhone(toTv.put("veraTarget", "Cast").put("veraCastAuto", true), 900_000, CastChoice("https://s.example/2.srt", 250), load = 7)
        assertEquals(listOf("a", 900_000L, 7, 250L), listOf(back.getString("playbackId"), back.getLong("startMs"), back.getInt("veraCastLoad"), back.getLong("veraHandoffSubtitleDelayMs")))
        assertEquals(listOf(false, false), listOf(back.has("veraTarget"), back.has("veraCastAuto")))
        assertEquals(listOf("stream", "addon", "addon"), (0..2).map { back.getJSONArray("subtitles").getJSONObject(it).optString("source", "addon") })
        assertEquals("the player looks for the others itself", listOf("intro", "credits"), (0 until back.getJSONArray("skips").length()).map { back.getJSONArray("skips").getJSONObject(it).getString("type") })
        assertEquals("S1 · E2", back.getJSONObject("next").getString("title"))
        assertEquals(SubtitleFromTv("addon:1", VeraSubtitles.lateId(late)), subtitleFromTv(back))
        assertEquals(SubtitleFromTv(null), subtitleFromTv(there.forPhone(toTv, 0, CastChoice(null), 1)))
        // Vera shows another file for the one that was chosen, and the viewer moved it: the phone gets what the TV had there
        val fitted = CastChoice("https://s.example/2.srt", 250, fit = CastFit("https://s.example/1.srt", SyncTiming(1.04, 2.0)))
        there.forPhone(toTv, 900_000, fitted, 1).let {
            assertEquals("https://s.example/1.srt", it.getString("veraHandoffSubtitleUrl"))
            assertEquals(fitted.timing.lateAt(900_000), it.getLong("veraHandoffSubtitleDelayMs"))
        }
        assertNull("not from a TV", subtitleFromTv(handed))
        // What the phone's player had, for a TV: Vera's timing to go on from, or the viewer's own on top of it
        val vera = SyncTiming(1.04, 2.0)
        val behind = CastTiming.of(vera).lateAt(900_000)
        val free = CastChoice.fromPhone("https://s.example/2.srt", vera, behind + 250, 900_000, held = false)
        assertEquals(listOf(0L, behind + 250), listOf(free.offsetMs, free.timing.lateAt(900_000)))
        val theirs = CastChoice.fromPhone("https://s.example/2.srt", vera, behind + 250, 900_000, held = true)
        assertEquals(CastChoice("https://s.example/2.srt", 250, fit = CastFit("https://s.example/2.srt", vera)), theirs)
        assertEquals(CastChoice("https://s.example/2.srt", 250), CastChoice.fromPhone("https://s.example/2.srt", SyncTiming.OWN, 250, 900_000, held = true))
        // And to a TV once more
        assertEquals(extras.next, CastExtras.of(veraStreamNow(back, emptyList(), back.getJSONObject("next"), emptyList())).next)
    }

    /** The first times stay, but Stremio's own make way for better ones (`veraMergeSkips`) */
    @Test
    fun lateTimesFillInWhatIsMissing() {
        val gaps = of("{}").heard("""{"cmd":"skips","source":"stremio","list":[{"type":"intro","start":10,"end":90}]}""")
        assertEquals(10_000L, gaps.skips(hour).single().startMs)
        val better = gaps.heard("""{"cmd":"skips","list":[{"type":"intro","start":20,"end":95}]}""")
        assertEquals(20_000L, better.skips(hour).single().startMs)
        assertEquals(better, better.heard("""{"cmd":"skips","list":[{"type":"intro","start":30,"end":95}]}"""))
        assertEquals(better, better.heard("""{"cmd":"toast","text":"hello"}"""))
    }

    @Test
    fun theNextEpisodeAndItsNameAreApart() {
        assertEquals(CastNext("The Fourth · Part 2", "S1 · E4", "https://img.example/4.jpg"),
            of("""{"next":{"title":"S1 · E4 · The Fourth · Part 2","thumbnail":"https://img.example/4.jpg"}}""").next)
        assertEquals(CastNext("Next episode", "E12"), of("""{"next":{"title":"E12","thumbnail":""}}""").next)
        assertEquals(CastNext("Next episode", ""), of("""{"next":{"title":"Next episode"}}""").next)
        assertNull(of("""{"next":null}""").next)
        val late = of("{}").heard("""{"cmd":"next","next":{"title":"S2 · E1"}}""")
        assertEquals("S2 · E1", late.next?.episode)
        assertNull(late.heard("""{"cmd":"next","next":null}""").next)
    }

    /** The page hands over only its name and picture; the title page has the rest, when it's this show's */
    @Test
    fun theTitlePageSaysMoreAboutTheNextEpisode() {
        val page = Details.from(JSONObject("""{"meta":{"id":"tt1","type":"series","name":"A show","runtime":"46 min",
            "videos":[{"id":"tt1:2:3","title":"Third","season":2,"episode":3,"overview":"They leave."},{"id":"tt1:2:4","season":2,"episode":4,"overview":"They return."}]}}"""))
        val next = of("""{"next":{"title":"S2 · E4 · Fourth"}}""")
        assertEquals(listOf("46 min", "They return."), next.told(page).next!!.let { listOf(it.facts, it.about) })
        assertEquals(next, next.told(null))
        assertEquals("", of("""{"next":{"title":"S3 · E1"}}""").told(page).next!!.about)
    }

    /** The one that plays stays in the list, whatever it is: it's where the viewer is */
    @Test
    fun onlyStreamsATvCanPlayAreListed() {
        val extras = of("""{"qualities":[{"link":"#a","label":"4K","castable":false},{"link":"#b","label":"1080p","castable":true},
            {"link":"#c","label":"720p","castable":false,"current":true},{"link":"#d","label":"480p"}]}""")
        assertEquals(listOf("#b", "#c", "#d"), extras.streams.map { it.link })
    }
}
