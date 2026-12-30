package com.notdxbi.dxbi.tv.playback

import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.TrackGroup
import androidx.media3.decoder.DecoderInputBuffer
import androidx.media3.exoplayer.FormatHolder
import androidx.media3.exoplayer.source.MediaPeriod
import androidx.media3.exoplayer.source.SampleStream
import androidx.media3.exoplayer.source.TrackGroupArray
import androidx.media3.exoplayer.trackselection.ExoTrackSelection
import com.notdxbi.dxbi.tv.LateSubtitle
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import java.lang.reflect.Proxy

/** Verifies reload-free standby slot switching in [BorrowSource] alongside [VeraOwnText]. */
class BorrowSourceStandbyTest {
    private val calls = ArrayList<String>()
    private val theirs = fake<SampleStream> { name, _ -> error(name) }

    private val videoFormat = Format.Builder().setId("1").setSampleMimeType(MimeTypes.VIDEO_H264).build()
    private val ownAudioFormat = Format.Builder().setId("2").setSampleMimeType(MimeTypes.AUDIO_AAC).setLanguage("en").build()
    private val innerGroups = TrackGroupArray(TrackGroup("1", videoFormat), TrackGroup("2", ownAudioFormat))

    @Suppress("UNCHECKED_CAST")
    private val inner = fake<MediaPeriod> { name, args ->
        when (name) {
            "getTrackGroups" -> innerGroups
            "getBufferedPositionUs" -> 90_000_000L
            "readDiscontinuity" -> C.TIME_UNSET
            "seekToUs" -> args[0]
            "selectTracks" -> {
                val picked = args[0] as Array<ExoTrackSelection?>
                val streams = args[2] as Array<SampleStream?>
                val keep = args[1] as BooleanArray
                for (i in picked.indices) if (streams[i] != null && (picked[i] == null || !keep[i])) streams[i] = null
                for (i in picked.indices) if (streams[i] == null && picked[i] != null) streams[i] = theirs
                calls += "select " + picked.joinToString("") { it?.selectedFormat?.id ?: "-" }
                args[4]
            }
            else -> error(name)
        }
    }

    private inline fun <reified T> fake(crossinline answer: (String, Array<out Any?>) -> Any?): T =
        Proxy.newProxyInstance(T::class.java.classLoader, arrayOf(T::class.java)) { _, m, args -> answer(m.name, args ?: emptyArray()) } as T

    private fun selection(group: TrackGroup): ExoTrackSelection =
        fake { name, _ ->
            when (name) {
                "getTrackGroup" -> group
                "getSelectedFormat" -> group.getFormat(0)
                else -> error(name)
            }
        }

    private fun borrowTrack(lang: String, mime: String): BorrowTrack {
        val fmt = Format.Builder().setSampleMimeType(mime).setLanguage(lang).build()
        val reader = object : BorrowReader {
            override var ended = true
            override fun seek(timeUs: Long) { ended = false }
            override fun read(aheadMs: Long): List<BorrowSample>? {
                if (ended) return null
                ended = true
                return listOf(BorrowSample(5_000_000L, byteArrayOf(1)), BorrowSample(8_000_000L, byteArrayOf(2)))
            }
        }
        return BorrowTrack(reader, fmt, null, null) { throw it }.also { it.start() }
    }

    @Test
    fun `activating first and second borrowed languages alternates standby slots with zero reload`() {
        val dummyFactory = fake<androidx.media3.exoplayer.source.MediaSource.Factory> { name, _ -> error(name) }
        val source = BorrowSource(dummyFactory, hasFfmpeg = true)
        val period = BorrowSource.Period(inner, source.standbyGroups, source::activeFor, source.textStandbyGroups, source::activeTextFor)

        // Period exposes 2 FFmpeg + 2 MediaCodec audio slots + 2 borrowed text standby slots upfront
        assertEquals(innerGroups.length + 6, period.trackGroups.length)

        val french = borrowTrack("fr", MimeTypes.AUDIO_E_AC3)
        val spanish = borrowTrack("es", MimeTypes.AUDIO_AAC)
        val opus = borrowTrack("de", MimeTypes.AUDIO_OPUS)
        try {
            val slotFr = source.activate(french, useFfmpeg = true)
            assertEquals(VeraStandbySlots.BORROW_FF_IDS[0], slotFr.id)
            assertEquals("fr", source.formatFor(slotFr.id)?.language)
            assertNull(source.formatFor(VeraStandbySlots.BORROW_FF_IDS[1]))

            val streams = arrayOfNulls<SampleStream>(2)
            val resets = BooleanArray(2)
            period.selectTracks(
                arrayOf(selection(innerGroups[0]), selection(slotFr)),
                booleanArrayOf(false, false),
                streams,
                resets,
                5_000_000L,
            )
            assertEquals("inner never receives borrow slot", listOf("select 1-"), calls)
            assertSame(theirs, streams[0])
            assertTrue(streams[1] is BorrowTrack.Stream)

            // Verify real Format (E-AC3, fr, id=vera:borrowed) is delivered to decoder
            val holder = FormatHolder()
            val buf = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
            assertEquals(C.RESULT_FORMAT_READ, streams[1]!!.readData(holder, buf, 0))
            assertEquals(BorrowTrack.ID, holder.format?.id)
            assertEquals("fr", holder.format?.language)
            assertEquals(MimeTypes.AUDIO_E_AC3, holder.format?.sampleMimeType)

            // Switching to Spanish alternates to ff:1 (distinct TrackGroup -> selectTracks without reload!)
            val slotEs = source.activate(spanish, useFfmpeg = true)
            assertNotEquals(slotFr.id, slotEs.id)
            assertEquals(VeraStandbySlots.BORROW_FF_IDS[1], slotEs.id)
            // Old slot stays readable for an in-flight selection until the old track is closed (no brief silent gap)
            assertSame(french, source.activeFor(slotFr.id))
            assertNull("old slot stays hidden from menus once new slot is active", source.formatFor(slotFr.id))
            calls.clear()
            period.selectTracks(
                arrayOf(selection(innerGroups[0]), selection(slotEs)),
                booleanArrayOf(true, false),
                streams,
                BooleanArray(2),
                5_000_000L,
            )
            assertEquals(listOf("select 1-"), calls)
            assertEquals(C.RESULT_FORMAT_READ, streams[1]!!.readData(holder, buf, 0))
            assertEquals("es", holder.format?.language)

            // Opus routes to MediaCodec standby slot (mc:0)
            val slotOpus = source.activate(opus, useFfmpeg = false)
            assertEquals(VeraStandbySlots.BORROW_MC_IDS[0], slotOpus.id)

            // Switching back to video's own audio leaves BorrowSource cleanly
            calls.clear()
            period.selectTracks(
                arrayOf(selection(innerGroups[0]), selection(innerGroups[1])),
                booleanArrayOf(true, false),
                streams,
                BooleanArray(2),
                5_000_000L,
            )
            assertEquals(listOf("select 12"), calls)
            assertSame(theirs, streams[1])
        } finally {
            french.close()
            spanish.close()
            opus.close()
        }
    }

    @Test
    fun `standby late subtitles alternate slots and serve cues without video reload`() {
        val lateSubs = VeraLateSubs()
        val period = VeraOwnText.Period(
            inner = inner,
            tracks = VeraTextTracks(most = 1024),
            files = false,
            onReload = { calls += "reload" },
            lateSubs = lateSubs,
            isAudio = { MimeTypes.isAudio(it.selectedFormat.sampleMimeType) },
            isText = { it.selectedFormat.sampleMimeType == MimeTypes.APPLICATION_MEDIA3_CUES },
        )
        assertEquals(innerGroups.length + 2, period.trackGroups.length)

        val s = 1_000_000L
        val cue1 = listOf(VeraSubtitleFile.EncodedCue(4 * s, 9 * s, byteArrayOf(7)))
        val sub1 = LateSubtitle("https://subs.example/en.srt", "eng", "English", "addon")
        val group1 = lateSubs.activate(sub1, cue1)
        assertEquals(VeraStandbySlots.TEXT_IDS[0], group1.id)
        assertEquals(VeraSubtitles.lateId(sub1), lateSubs.formatFor(group1.id)?.id)
        assertEquals("en", lateSubs.formatFor(group1.id)?.language)
        assertNull("inactive standby slot stays hidden", lateSubs.formatFor(VeraStandbySlots.TEXT_IDS[1]))

        val streams = arrayOfNulls<SampleStream>(3)
        period.selectTracks(
            arrayOf(selection(innerGroups[0]), selection(innerGroups[1]), selection(group1)),
            booleanArrayOf(false, false, false),
            streams,
            BooleanArray(3),
            6 * s,
        )
        assertEquals(listOf("select 12-"), calls)
        val holder = FormatHolder()
        val buf = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
        assertEquals(C.RESULT_FORMAT_READ, streams[2]!!.readData(holder, buf, 0))
        assertEquals(C.RESULT_BUFFER_READ, streams[2]!!.readData(holder, buf, 0))
        assertEquals(4 * s, buf.timeUs)

        // Switching to a second late subtitle alternates to slot 1 with zero reload
        val cue2 = listOf(VeraSubtitleFile.EncodedCue(5 * s, 11 * s, byteArrayOf(9)))
        val sub2 = LateSubtitle("https://subs.example/fr.srt", "fre", "French", "addon")
        val group2 = lateSubs.activate(sub2, cue2)
        assertNotEquals(group1.id, group2.id)
        calls.clear()
        period.selectTracks(
            arrayOf(selection(innerGroups[0]), selection(innerGroups[1]), selection(group2)),
            booleanArrayOf(true, true, false),
            streams,
            BooleanArray(3),
            6 * s,
        )
        assertEquals(listOf("select 12-"), calls)
        assertEquals(C.RESULT_FORMAT_READ, streams[2]!!.readData(holder, buf, 0))
        assertEquals(C.RESULT_BUFFER_READ, streams[2]!!.readData(holder, buf, 0))
        assertEquals(5 * s, buf.timeUs)
    }

    @Test
    fun `standby borrowed subtitle slots alternate, serve cues, and clear when returning to own audio`() {
        val dummyFactory = fake<androidx.media3.exoplayer.source.MediaSource.Factory> { name, _ -> error(name) }
        var delayUs = 0L
        val source = BorrowSource(dummyFactory, hasFfmpeg = true, delayUs = { delayUs })
        val period = BorrowSource.Period(inner, source.standbyGroups, source::activeFor, source.textStandbyGroups, source::activeTextFor, delayUs = { delayUs })
        val jvmParsers = object : androidx.media3.extractor.text.SubtitleParser.Factory {
            override fun supportsFormat(format: Format) = BorrowSpokenText.supports(format.sampleMimeType)
            override fun getCueReplacementBehavior(format: Format) = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
            override fun create(format: Format) = object : androidx.media3.extractor.text.SubtitleParser {
                override fun getCueReplacementBehavior() = Format.CUE_REPLACEMENT_BEHAVIOR_MERGE
                override fun parse(
                    data: ByteArray, offset: Int, length: Int,
                    outputOptions: androidx.media3.extractor.text.SubtitleParser.OutputOptions,
                    output: androidx.media3.common.util.Consumer<androidx.media3.extractor.text.CuesWithTiming>,
                ) {
                    val cue = androidx.media3.common.text.Cue.Builder().setText(String(data, offset, length)).build()
                    output.accept(androidx.media3.extractor.text.CuesWithTiming(listOf(cue), C.TIME_UNSET, C.TIME_UNSET))
                }
            }
        }
        val encode: (List<androidx.media3.common.text.Cue>, Long) -> ByteArray = { list, _ ->
            list.firstOrNull()?.text?.toString().orEmpty().toByteArray()
        }

        // Inactive borrowed text slots are hidden from menus
        assertNull(source.formatFor(VeraStandbySlots.BORROW_TEXT_IDS[0]))
        assertNull(source.formatFor(VeraStandbySlots.BORROW_TEXT_IDS[1]))

        val frSub = BorrowSpokenText(
            Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_SUBRIP).setLanguage("fr").setLabel("French [CC]").setRoleFlags(C.ROLE_FLAG_CAPTION).build(),
            jvmParsers,
            encode,
        )
        frSub.add(BorrowSubSample(4_000_000L, 4_000_000L, "Bonjour le doublage".toByteArray()))
        val slot0 = source.activateSubtitle(frSub)!!
        assertEquals(VeraStandbySlots.BORROW_TEXT_IDS[0], slot0.id)
        assertEquals(VeraStandbySlots.BORROWED_SUBTITLE_ID, source.formatFor(slot0.id)?.id)
        assertEquals("fr", source.formatFor(slot0.id)?.language)
        assertNull(source.formatFor(VeraStandbySlots.BORROW_TEXT_IDS[1]))

        val streams = arrayOfNulls<SampleStream>(3)
        period.selectTracks(
            arrayOf(selection(innerGroups[0]), selection(innerGroups[1]), selection(slot0)),
            booleanArrayOf(false, false, false),
            streams,
            BooleanArray(3),
            5_000_000L,
        )
        assertEquals("inner never receives borrowed text slot", listOf("select 12-"), calls)
        assertTrue(streams[2] is BorrowSpokenText.Stream)

        val holder = FormatHolder()
        val buf = DecoderInputBuffer(DecoderInputBuffer.BUFFER_REPLACEMENT_MODE_NORMAL)
        assertEquals(C.RESULT_FORMAT_READ, streams[2]!!.readData(holder, buf, 0))
        assertEquals(VeraStandbySlots.BORROWED_SUBTITLE_ID, holder.format?.id)
        assertEquals(C.RESULT_BUFFER_READ, streams[2]!!.readData(holder, buf, 0))
        assertEquals(4_000_000L, buf.timeUs)

        // Switching to a spare copy in the same language alternates to btext:1 and keeps serving cues without reload
        val spareSub = BorrowSpokenText(
            Format.Builder().setSampleMimeType(MimeTypes.APPLICATION_SUBRIP).setLanguage("fr").setLabel("French").build(),
            jvmParsers,
            encode,
        )
        spareSub.add(BorrowSubSample(5_000_000L, 3_000_000L, "Bonjour de secours".toByteArray()))
        val slot1 = source.activateSubtitle(spareSub)!!
        assertEquals(VeraStandbySlots.BORROW_TEXT_IDS[1], slot1.id)
        assertNull("old borrowed text slot is hidden", source.formatFor(slot0.id))
        assertEquals("fr", source.formatFor(slot1.id)?.language)

        calls.clear()
        period.selectTracks(
            arrayOf(selection(innerGroups[0]), selection(innerGroups[1]), selection(slot1)),
            booleanArrayOf(true, true, false),
            streams,
            BooleanArray(3),
            5_000_000L,
        )
        assertEquals(listOf("select 12-"), calls)
        assertTrue(streams[2] is BorrowSpokenText.Stream)
        assertEquals(C.RESULT_FORMAT_READ, streams[2]!!.readData(holder, buf, 0))
        assertEquals(C.RESULT_BUFFER_READ, streams[2]!!.readData(holder, buf, 0))
        assertEquals(5_000_000L, buf.timeUs)

        // Clearing on pickOwn hides the slot from menus cleanly
        source.clearSubtitle()
        assertNull(source.formatFor(slot1.id))
        frSub.close()
        spareSub.close()
    }
}
