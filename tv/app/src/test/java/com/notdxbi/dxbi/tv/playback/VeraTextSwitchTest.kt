package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.Player
import androidx.media3.common.TrackGroup
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.TrackSelectionParameters
import androidx.media3.common.Tracks
import androidx.media3.common.text.Cue
import androidx.media3.common.text.CueGroup
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.RendererConfiguration
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.MediaSource.MediaPeriodId
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.source.TrackGroupArray
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import androidx.media3.extractor.text.CuesWithTiming
import com.notdxbi.dxbi.tv.DelayedText
import com.notdxbi.dxbi.tv.LateSubtitle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy

/**
 * Subtitles change, and move with − and +, while the picture and the sound go on (vera/proofs/SubtitleKeptSpec.lean). The
 * slots, the lines, the period and what stands before the renderer are the real ones; the player and Media3's renderer are
 * played here, and every seek, reload and choice of tracks they hear of is written down.
 */
class VeraTextSwitchTest {
    /** What reached the video itself */
    private val video = ArrayList<String>()
    private val picture = fake<SampleStream> { name, _ -> error(name) }
    private val sound = fake<SampleStream> { name, _ -> error(name) }
    private val captions = fake<SampleStream> { name, _ -> if (name == "readData") C.RESULT_NOTHING_READ else false }

    private inline fun <reified T> fake(crossinline answer: (String, Array<out Any?>) -> Any?): T =
        Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, m, args -> answer(m.name, args ?: emptyArray()) } as T

    private fun group(id: String, mime: String) = TrackGroup(id, Format.Builder().setId(id).setSampleMimeType(mime).build())
    private val pictureGroup = group("1", MimeTypes.VIDEO_H264)
    private val soundGroup = group("2", MimeTypes.AUDIO_AAC)
    private val english = group("3", MimeTypes.APPLICATION_MEDIA3_CUES)
    private val theirs = group("9", MimeTypes.APPLICATION_MEDIA3_CUES)

    @Suppress("UNCHECKED_CAST")
    private val inner = fake<MediaPeriod> { name, args ->
        when (name) {
            "getTrackGroups" -> TrackGroupArray(pictureGroup, soundGroup, english, theirs)
            "getBufferedPositionUs" -> 90 * S
            "seekToUs" -> args[0].also { video += "seek $it" }
            "discardBuffer" -> null
            "selectTracks" -> {
                val picked = args[0] as Array<ExoTrackSelection?>
                val streams = args[2] as Array<SampleStream?>
                val keep = args[1] as BooleanArray
                for (i in picked.indices) if (streams[i] != null && (picked[i] == null || !keep[i])) streams[i] = null
                for (i in picked.indices) if (streams[i] == null && picked[i] != null) streams[i] = listOf(picture, sound, captions)[i]
                args[4]
            }
            else -> error(name)
        }
    }

    private var delayMs = 0L
    private val slots = VeraLateSubs()
    private val tracks = VeraTextTracks(most = 10_000).apply {
        has("3")
        for (line in LINES) add("3", line.first * S, line.second * S, byteArrayOf((line.first + 60).toByte()))
    }
    private val period = VeraOwnText.Period(
        inner, tracks, files = false, onReload = { video += "reload" }, lateSubs = slots, delayUs = { delayMs * 1000 },
        isAudio = { it.trackGroup === soundGroup }, isText = { it.trackGroup !== soundGroup && it.trackGroup !== pictureGroup },
    )

    // ---- Media3's renderer: it reads once each time it draws, and what kind of lines they are is a read of its own. What it
    // has read shows from its start to its end

    private var stream: SampleStream? = null
    private var held = ArrayList<Pair<Long, String>>()
    private var shown = ""
    private var cleared = 0
    private var ended = false
    /** What each read brought */
    private val results = ArrayList<Int>()
    private var draws = 0
    private var state = Renderer.STATE_STARTED

    private fun named(data: Byte) = if (data >= 60) "own ${data - 60}" else FILES[data / 10] + " " + LINES[data % 10].first
    private fun until(name: String) = LINES.first { it.first == name.substringAfter(' ').toInt() }.second * S

    private val renderer = fake<Renderer> { name, args ->
        when (name) {
            "enable" -> { stream = args.first { it is SampleStream } as SampleStream; held.clear(); ended = false; null }
            "getState" -> state
            "getStream" -> stream
            "disable" -> { stream = null; held.clear(); shown = ""; null }
            "resetPosition" -> { assertEquals(true, args[1]); held.clear(); ended = false; shown = ""; cleared++; null }
            "render" -> {
                val now = args[0] as Long - START
                val buffer = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
                if (!ended) results += stream!!.readData(FormatHolder(), buffer, 0)
                if (buffer.isEndOfStream) ended = true
                else buffer.data?.let { held += buffer.timeUs to named(it.get(0)) }
                shown = held.filter { (start, words) -> start <= now && now < until(words) }.joinToString("+") { it.second }
                null
            }
            else -> error(name)
        }
    }
    private var lead: VeraSubtitleLead? = null
    private var led = ""
    private val out = VeraLeadOutput({ group -> led = group.cues.joinToString("+") { it.text.toString() } }, { it.run() }) { lead }
    private val text = DelayedText(renderer, clock = { 0 }, output = out) { delayMs * 1000 }

    private fun draw() {
        draws++
        text.render(START + nowUs, 0)
    }

    // ---- The player: it chooses tracks when its parameters change

    private var nowUs = 0L
    private var streams = arrayOfNulls<SampleStream>(3)
    private var before = arrayOfNulls<ExoTrackSelection>(3)

    private fun selection(group: TrackGroup) = fake<ExoTrackSelection> { name, _ ->
        when (name) {
            "getTrackGroup" -> group
            "getSelectedFormat" -> group.getFormat(0)
            else -> error(name)
        }
    }

    private var parameters = TrackSelectionParameters.Builder().build()
        set(value) {
            field = value
            val on = value.overrides.keys.firstOrNull()?.takeIf { C.TRACK_TYPE_TEXT !in value.disabledTrackTypes }
            if (before[0] != null && before[2]?.trackGroup === on) return
            val now = arrayOf(before[0] ?: selection(pictureGroup), before[1] ?: selection(soundGroup), on?.let(::selection))
            val resets = BooleanArray(3)
            val at = period.selectTracks(now, BooleanArray(3) { now[it] === before[it] }, streams, resets, nowUs)
            assertEquals("the video stays where it is", nowUs, at)
            if (before[0] != null) assertFalse("the picture or the sound starts again", resets[0] || resets[1])
            if (text.stream != null) text.disable()
            streams[2]?.let {
                text.enable(RendererConfiguration.DEFAULT, arrayOf(on!!.getFormat(0)), it, START + nowUs, false, true, START + nowUs, START, MediaPeriodId(Any()))
            }
            before = now
        }

    private val player = fake<Player> { name, args ->
        when (name) {
            "getCurrentTracks" -> Tracks((listOf(pictureGroup, soundGroup, english) + slots.groups).map { group ->
                Tracks.Group(group, false, intArrayOf(C.FORMAT_HANDLED), booleanArrayOf(before.any { it?.trackGroup === group }))
            })
            "getTrackSelectionParameters" -> parameters
            "setTrackSelectionParameters" -> { parameters = args[0] as TrackSelectionParameters; null }
            else -> error("the video hears of it: $name")
        }
    }

    // ---- The files, which come when the test says so

    private val initial = LateSubtitle("https://s.example/a.srt", "eng", "English", start = true)
    private val late = LateSubtitle("https://s.example/b.srt", "fre", "French")
    private val third = LateSubtitle("https://s.example/c.srt", "ger", "German")
    private val reads = ArrayList<String>()
    private val coming = ArrayDeque<Runnable>()
    private var broken = 0
    private var failures = 0
    private val switch = VeraTextSwitch(
        player, slots,
        read = {
            reads += it.url.substringAfterLast('/')
            if (broken-- > 0) null else FILE
        },
        background = { coming += it }, main = { it.run() }, drawNow = { if (text.stream != null) draw() }, waitMs = 0, failed = { failures++ },
    )

    /** As [VeraTextSwitch] does with a file it has read, whose words can't be packed outside Android */
    private fun ready(sub: LateSubtitle, file: Int) {
        slots.activate(sub, LINES.mapIndexed { i, (from, to) -> VeraSubtitleFile.EncodedCue(from * S, to * S, byteArrayOf((file * 10 + i).toByte())) })
    }

    private fun play(at: Long) {
        nowUs = at * S
        parameters = parameters
        video.clear()
    }

    private fun choose(group: TrackGroup) {
        parameters = parameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false).setOverrideForType(TrackSelectionOverride(group, 0)).build()
    }

    private fun off() {
        parameters = parameters.buildUpon().clearOverridesOfType(C.TRACK_TYPE_TEXT).setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()
    }

    @Test
    fun `files there from the start and those that came later change places without a seek`() {
        ready(late, 1)
        ready(initial, 0)
        play(at = 21)
        // the one to start with
        switch.show(initial)
        draw()
        assertEquals("a 20", shown)
        switch.show(late)
        draw()
        assertEquals("the line being said, at once", "b 20", shown)
        assertEquals(late, slots.subtitleIn(before[2]!!.trackGroup.id))
        // the video's own, off, and the first file again
        choose(english)
        draw()
        assertEquals("own 20", shown)
        off()
        assertEquals("", shown)
        switch.show(initial)
        draw()
        assertEquals("a 20", shown)
        assertEquals("both were still there", emptyList<String>(), reads)
        assertEquals("nothing the video had to do anything for", emptyList<String>(), video)
        assertSame(picture, streams[0])
        assertSame(sound, streams[1])
    }

    @Test
    fun `turned on while the video is stopped, the line being said shows in the one drawing there is`() {
        state = Renderer.STATE_ENABLED
        play(at = 21)
        ready(initial, 0)
        switch.show(initial)
        assertEquals("a 20", shown)
        assertEquals("nobody else drew", 1, draws)
        assertEquals("what comes first is no line", listOf(C.RESULT_FORMAT_READ, C.RESULT_BUFFER_READ), results.take(2))
        // the video's own, which the player turns on: one drawing as well
        choose(english)
        draw()
        assertEquals("own 20", shown)
        // two at once, the first of which began long ago
        slots.activate(late, listOf(
            VeraSubtitleFile.EncodedCue(0, 24 * S, byteArrayOf(12)), VeraSubtitleFile.EncodedCue(18 * S, 33 * S, byteArrayOf(13)),
        ))
        draws = 0
        switch.show(late)
        assertEquals("b 20+b 30", shown)
        assertEquals(1, draws)
    }

    @Test
    fun `what was made for one file never shows over a later one in its slot`() {
        fun gets(): String { led = ""; out.onCues(CueGroup(listOf(Cue.Builder().setText("its own").build()), 0)); return led }
        val words = VeraSubtitleFile(listOf(CuesWithTiming(listOf(Cue.Builder().setText("led").build()), 0, 60 * S)), replaces = false)
        play(at = 21)
        ready(initial, 0)
        switch.show(initial)
        val slot = before[2]!!.trackGroup.id
        // (what Auto-sync leaves when it's turned off, and nobody takes away in this test)
        val id = VeraSubtitles.lateId(initial)
        lead = VeraSubtitleLead(id, id, words, 1.0, 0.0)
        draw()
        assertEquals("led", led)
        assertEquals("", gets())
        for ((sub, file) in listOf(late to 1, third to 2)) {
            ready(sub, file)
            switch.show(sub)
            led = ""
            draw()
            assertEquals("", led)
            assertEquals("its own", gets())
            assertEquals("${FILES[file]} 20", shown)
        }
        assertEquals("the third is where the first was", slot, before[2]!!.trackGroup.id)
        // the first again, in the other slot now: it's for that one
        ready(initial, 0)
        switch.show(initial)
        assertFalse(slot == before[2]!!.trackGroup.id)
        draw()
        assertEquals("led", led)
    }

    // ---- The menu: the controller and what stands between it and the player are the real ones, on the phone and a TV alike

    private val adapter = ExoTrackPlayerAdapter(
        player, onAttachLateSubtitle = { sub, _ -> switch.show(sub) }, onUserSubtitleActionCallback = { switch.cancel() }, standbyFormat = slots::formatFor,
    )
    private val menu = PlayerTrackController(
        adapter,
        prefs = object : TrackPrefsPort {
            override fun read() = TrackPrefs()
            override fun saveAudio(lang: String?) = Unit
            override fun saveSubtitles(value: String?) = Unit
        },
        clock = object : TrackClock { override fun elapsedMs() = 0L },
        scheduler = object : TrackScheduler {
            override fun scheduleOnce(delayMs: Long, action: () -> Unit) = Unit
            override fun cancel() = Unit
        },
    )
    private fun inMenu(sub: LateSubtitle) = menu.subtitleChoices().single { it.id == VeraSubtitles.lateId(sub) }

    @Test
    fun `picking what already shows, or off once more, drops a file still on its way`() {
        play(at = 21)
        ready(initial, 0)
        switch.show(initial)
        menu.onLateSubtitlesUpdated(listOf(initial, late))
        // a slow one, and back
        menu.pickSubtitle(inMenu(late))
        assertEquals(1, coming.size)
        menu.pickSubtitle(inMenu(initial))
        coming.removeFirst().run()
        assertEquals(initial, slots.subtitleIn(slots.activeSlotId))
        draw()
        assertEquals("a 20", shown)
        // off, a slow one, and off again
        menu.disableSubtitles()
        menu.pickSubtitle(inMenu(late))
        menu.disableSubtitles()
        coming.removeFirst().run()
        assertNull(before[2])
        assertEquals("nor read any more", emptyList<String>(), reads)
        assertEquals(0, failures)
    }

    @Test
    fun `a menu that is behind picks the file it names, never what a slot has by now`() {
        play(at = 21)
        ready(initial, 0)
        switch.show(initial)
        menu.onLateSubtitlesUpdated(listOf(initial, late))
        val old = inMenu(initial)
        assertFalse(old.isLate)
        ready(late, 1)
        switch.show(late)
        val now = before[2]
        // the slot it was in is hidden, and the other one has something else
        for (place in listOf(old.groupIndex, inMenu(late).groupIndex)) {
            adapter.selectSubtitle(old.copy(groupIndex = place))
            adapter.selectSubtitle(old.copy(groupIndex = place, id = "gone"))
        }
        adapter.selectSubtitle(old.copy(id = null))
        assertSame(now, before[2])
        // (a track of the video itself still goes by its place)
        adapter.selectSubtitle(old.copy(groupIndex = 2, id = "gone"))
        assertSame(english, before[2]!!.trackGroup)
        switch.show(late)
        menu.pickSubtitle(old)
        draw()
        assertEquals("a 20", shown)
        assertEquals(initial, slots.subtitleIn(slots.activeSlotId))
    }

    @Test
    fun `a video's own subtitles move without a seek`() {
        choose(english)
        moves("own")
    }

    @Test
    fun `an addon's subtitles move without a seek`() {
        ready(initial, 0)
        switch.show(initial)
        moves("a")
    }

    private fun moves(whose: String) {
        nowUs = 21 * S
        for (i in 0..5) draw() // (reading on: the lines before are long gone)
        assertEquals("$whose 20", shown)
        val same = streams.toList()
        video.clear()
        state = Renderer.STATE_ENABLED // (stopped: it draws because it's told to)

        fun press(byMs: Long, expected: String) {
            delayMs += byMs
            switch.shifted()
            assertEquals("${delayMs / 1000.0} s later", expected, shown)
        }
        press(+8_000, "$whose 10")
        press(+10_000, "$whose 0")
        press(-18_000, "$whose 20")
        press(-10_000, "$whose 30")
        press(-2_500, "")
        press(+2_500, "$whose 30")
        assertEquals("nothing the video had to do anything for", emptyList<String>(), video)
        assertEquals("nor another stream to read", same, streams.toList())
        assertFalse(text.needsSeek)
    }

    @Test
    fun `two lines at once both come back with the video stopped`() {
        // (the first lasts from the beginning to 24 s, the other from 18 to 33 s)
        slots.activate(initial, listOf(
            VeraSubtitleFile.EncodedCue(0, 24 * S, byteArrayOf(2)), VeraSubtitleFile.EncodedCue(18 * S, 33 * S, byteArrayOf(3)),
        ))
        delayMs = 10_000
        play(at = 21)
        switch.show(initial)
        draw()
        assertEquals("a 20", shown)
        state = Renderer.STATE_ENABLED
        delayMs = 0
        switch.shifted()
        assertEquals("in the one drawing there is", "a 20+a 30", shown)
    }

    @Test
    fun `the same delay again starts nothing over`() {
        choose(english)
        draw()
        val before = cleared
        switch.shifted()
        draw()
        assertEquals(before, cleared)
        delayMs = 500
        repeat(3) { draw() }
        assertEquals("once for one change", before + 1, cleared)
    }

    @Test
    fun `later subtitles still show the right line when turned on, and after a jump`() {
        delayMs = 8_000
        ready(initial, 0)
        play(at = 21)
        switch.show(initial)
        draw()
        assertEquals("13 s in the file", "a 10", shown)
        choose(english)
        draw()
        assertEquals("own 10", shown)
        assertEquals("already where they should be", 0, cleared)
        for (on in listOf(english, null)) {
            on?.let(::choose) ?: switch.show(initial)
            // (a jump the player asks for: the period first, then the renderer)
            nowUs = 40 * S
            period.seekToUs(nowUs)
            stream!!.skipData(nowUs)
            text.resetPosition(START + nowUs, true)
            draw()
            assertEquals(if (on != null) "own 30" else "a 30", shown)
            nowUs = 21 * S
            period.seekToUs(nowUs)
        }
    }

    @Test
    fun `lines that a later timing still needs are kept`() {
        choose(english)
        delayMs = 70_000
        // (more than a minute on, where they'd be dropped without it)
        nowUs = 71 * S
        period.discardBuffer(nowUs, false)
        switch.shifted()
        assertEquals("own 0", shown)
    }

    @Test
    fun `subtitles of Media3's own wait for a seek, and none is needed with them off`() {
        assertFalse(text.needsSeek)
        choose(theirs)
        assertTrue(text.needsSeek)
        val before = cleared
        delayMs = 500
        switch.shifted()
        assertEquals("nothing to read again here", before, cleared)
        off()
        assertFalse(text.needsSeek)
    }

    @Test
    fun `while another file shows the timing waits for its own turn`() {
        choose(english)
        nowUs = 21 * S
        draw()
        val file = VeraSubtitleFile(listOf(CuesWithTiming(listOf(Cue.Builder().setText("led").build()), 0, 60 * S)), replaces = false)
        lead = VeraSubtitleLead("3", "x", file, 1.0, 0.0)
        val before = cleared
        delayMs = 8_000
        switch.shifted()
        assertEquals("led", led)
        assertEquals(before, cleared)
        lead = null
        draw()
        assertEquals("own 10", shown)
    }

    @Test
    fun `a line that lasts the whole video doesn't hold up the others`() {
        val cues = listOf(VeraSubtitleFile.EncodedCue(0, 1000 * S, byteArrayOf(0))) +
            List(500) { VeraSubtitleFile.EncodedCue(it * S, (it + 1) * S, byteArrayOf(1)) }
        val stream = VeraOwnText.Period.LateStream("x", Format.Builder().build(), cues, 400 * S, 0)
        val buffer = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
        fun next(): Long { buffer.clear(); assertEquals(C.RESULT_BUFFER_READ, stream.readData(FormatHolder(), buffer, 0)); return buffer.timeUs / S }
        assertEquals(C.RESULT_FORMAT_READ, stream.readData(FormatHolder(), buffer, 0))
        // (the picture on screen can be a quarter of a second older)
        assertEquals(listOf(0L, 399L, 400L, 401L), List(4) { next() })
        stream.move(100 * S, 5)
        assertEquals(5L, stream.delayUs)
        assertEquals(listOf(0L, 99L, 100L), List(3) { next() })
    }

    @Test
    fun `only the last file asked for is turned on`() {
        switch.show(initial)
        switch.show(late)
        coming.removeFirst().run()
        assertNull("not the first", slots.activeSlotId)
        assertEquals("nor read any more", emptyList<String>(), reads)
        coming.removeFirst().run()
        assertEquals(late, slots.subtitleIn(slots.activeSlotId))
        assertEquals(slots.activeSlotId, before[2]!!.trackGroup.id)
    }

    @Test
    fun `a replay that ends while a file is on its way leaves captions off`() {
        var active = true
        off()
        switch.show(late) { active }
        active = false
        coming.removeFirst().run()
        assertTrue(C.TRACK_TYPE_TEXT in parameters.disabledTrackTypes)
        assertEquals(0, failures)
        assertTrue(parameters.overrides.isEmpty())
    }

    @Test
    fun `a replay file that fails leaves captions off silently`() {
        off()
        broken = 2
        switch.show(late) { true }
        coming.removeFirst().run()
        assertTrue(C.TRACK_TYPE_TEXT in parameters.disabledTrackTypes)
        assertEquals(0, failures)
    }

    @Test
    fun `a replay's file that comes too late is there for the next jump, and is asked for once at a time`() {
        var jump = 1
        off()
        switch.show(late) { jump == 1 }
        // (over, and another jump back while it is still on its way)
        jump = 2
        switch.show(late) { jump == 2 }
        assertEquals("one is on its way already", 1, coming.size)
        coming.removeFirst().run()
        assertFalse("by the second jump's own place", C.TRACK_TYPE_TEXT in parameters.disabledTrackTypes)
        assertEquals(late, slots.subtitleIn(slots.activeSlotId))

        off()
        switch.show(third) { jump == 2 }
        jump = 3
        coming.removeFirst().run()
        assertTrue(C.TRACK_TYPE_TEXT in parameters.disabledTrackTypes)
        switch.show(third) { jump == 3 }
        assertTrue("nothing to wait for", coming.isEmpty())
        assertEquals("each read once", listOf("b.srt", "c.srt"), reads)
        assertEquals(third, slots.subtitleIn(slots.activeSlotId))
    }

    @Test
    fun `the viewer's own pick of the file a replay waits for says when it fails`() {
        off()
        switch.show(late) { true }
        assertFalse(switch.loading)
        switch.show(late)
        assertTrue(switch.loading)
        broken = 9
        coming.removeFirst().run()
        assertEquals(0, failures)
        coming.removeFirst().run()
        assertEquals(1, failures)
        assertTrue(C.TRACK_TYPE_TEXT in parameters.disabledTrackTypes)
    }

    @Test
    fun `what the player was told meanwhile stays`() {
        // (a file of its own each: one that was read shows at once the next time)
        for ((file, other) in listOf(initial to { off() }, late to { choose(english) }, third to { switch.cancel() })) {
            switch.show(file)
            other()
            coming.removeFirst().run()
            assertNull(slots.activeSlotId)
        }
        // (other sound has nothing to do with it)
        switch.show(LateSubtitle("https://s.example/d.srt", "ita", "Italian"))
        parameters = parameters.buildUpon().setPreferredAudioLanguage("fr").build()
        coming.removeFirst().run()
        assertNotNull(slots.activeSlotId)
        assertEquals(0, failures)
    }

    /** `a_tap_isnt_lost`, `the_last_tap_counts` */
    @Test
    fun `one the viewer tapped shows once it's there, whatever turned on by itself meanwhile`() {
        switch.show(late, byViewer = true)
        choose(english)
        coming.removeFirst().run()
        assertEquals(late, slots.subtitleIn(slots.activeSlotId))
        // they turned them off since, or picked another one
        switch.show(third, byViewer = true)
        switch.cancel()
        coming.removeFirst().run()
        assertEquals(late, slots.subtitleIn(slots.activeSlotId))
    }

    /** `the_tapped_one`, `else_the_other` */
    @Test
    fun `a file that turns on by itself doesn't end the one the viewer tapped`() {
        switch.show(late, byViewer = true)
        switch.show(third)
        while (coming.isNotEmpty()) coming.removeFirst().run()
        assertEquals(late, slots.subtitleIn(slots.activeSlotId))
        // the tapped one can't be had: then the other
        val gone = LateSubtitle("https://s.example/gone.srt", "ita", "Italian")
        val before = failures
        broken = 2
        switch.show(gone, byViewer = true)
        switch.show(third)
        while (coming.isNotEmpty()) coming.removeFirst().run()
        assertEquals(before + 1, failures)
        assertEquals(third, slots.subtitleIn(slots.activeSlotId))
        // and off is off
        switch.show(LateSubtitle("https://s.example/d.srt", "spa", "Spanish"), byViewer = true)
        switch.show(late)
        switch.cancel()
        while (coming.isNotEmpty()) coming.removeFirst().run()
        assertEquals(third, slots.subtitleIn(slots.activeSlotId))
    }

    @Test
    fun `a file that fails once is tried again, and one that can't be had changes nothing`() {
        broken = 1
        switch.show(initial)
        coming.removeFirst().run()
        assertEquals(initial, slots.subtitleIn(slots.activeSlotId))
        val on = before[2]
        broken = 2
        switch.show(late)
        coming.removeFirst().run()
        assertEquals(listOf("a.srt", "a.srt", "b.srt", "b.srt"), reads)
        assertEquals(1, failures)
        assertSame(on, before[2])
    }

    @Test
    fun `a slot says which file it has, also while the player goes to the other one`() {
        ready(initial, 0)
        val first = slots.activeSlotId!!
        assertEquals("what kind of file it is: signs are looked for in some", MimeTypes.APPLICATION_SUBRIP, slots.formatFor(first)!!.codecs)
        slots.activate(LateSubtitle("https://s.example/c.ass", "eng", "Signs"), emptyList())
        assertEquals(MimeTypes.TEXT_SSA, slots.formatFor(slots.activeSlotId!!)!!.codecs)
        assertEquals(initial, slots.subtitleIn(first))
        assertNull("the menu has it once", slots.formatFor(first))
        assertNull("a track of the video", slots.subtitleIn("3"))
    }

    private companion object {
        const val S = 1_000_000L
        /** Where the video begins on the renderer's clock, as Media3 has it */
        const val START = 1_000_000_000_000L
        val LINES = listOf(0 to 4, 10 to 14, 20 to 24, 30 to 33)
        val FILES = listOf("a", "b", "c")
        val FILE = VeraSubtitleFile(emptyList(), replaces = false)
    }
}
