package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.CastFfmpegDecoder
import com.notdxbi.dxbi.tv.CastRelay
import kotlin.math.max

/**
 * The sound of a video that plays on a TV, for the phone to find the voices in ([SyncEar]). The TV tells nothing of what it plays,
 * so the phone reads the [file] a second time, one piece after the other or from wherever it's asked to. One thread; [close] from any.
 */
@OptIn(UnstableApi::class)
class CastEars(private val file: CastRelayFile, speech: SyncSpeech, private val heard: (number: Int, levels: ByteArray) -> Unit) {
    private var decoder: CastFfmpegDecoder? = null
    /** The last piece that was told, and the one that comes next without a jump */
    private var told = NONE
    private var next = NONE
    private var reachedUs = 0L

    /** The one it hears, a [CastAudio.id] */
    var sound: String? = null
        private set

    /** How many there are in the video */
    var pieces = 0
        private set

    private val ear = SyncEar(speech) { number, levels ->
        told = number
        heard(number, levels)
    }
    private val samples = object : CastRelaySamples {
        override fun picture(timeUs: Long, key: Boolean, bytes: ByteArray) = Unit
        override fun sound(timeUs: Long, bytes: ByteArray) {
            reachedUs = timeUs
            decoder!!.put(timeUs, bytes)
            listen()
        }
    }

    private fun listen() { while (true) ear.put(decoder!!.take() ?: return) }

    /** [playing]: the sound the TV plays, a [CastAudio.id]. False: it can't be heard, and won't be the next time either. */
    fun open(playing: String?, languages: List<String>): Boolean {
        if (!file.open()) return false
        val all = CastRelay.soundsOf(file)
        val on = CastRelayPlan.heard(all.map { it.second }, playing, languages)
        val track = all.firstOrNull { it.second === on }?.first ?: return false
        sound = on!!.id
        val format = track.format!!
        if (format.drmInitData != null || !CastFfmpegDecoder.plays(format.sampleMimeType) || !file.listen(track)) return false
        decoder = CastFfmpegDecoder(format)
        pieces = ((file.durationUs + PIECE_US - 1) / PIECE_US).toInt()
        return pieces > 0
    }

    /** Hears this piece of the video. False: there is nothing to hear there. */
    fun hear(number: Int): Boolean {
        if (number != next) {
            ear.jump()
            decoder!!.reset()
            // (what it hears first says little, and a piece is only told from its start)
            file.seek(max(0, number * PIECE_US - LEAD_US))
            reachedUs = 0
        }
        next = NONE
        told = NONE
        while (told < number && reachedUs < (number + 1) * PIECE_US + PAST_US) {
            if (!file.read(samples)) {
                decoder!!.finish()
                listen()
                return told >= number
            }
        }
        next = number + 1
        return told >= number
    }

    /** Whoever listens stops where it is */
    fun close() = file.close()

    /** After [close], by the thread that listened */
    fun release() {
        file.release()
        decoder?.release()
        decoder = null
    }

    companion object {
        private const val PIECE_US = SyncEar.PIECE_S * 1_000_000L
        private const val LEAD_US = 2_000_000L
        /** This far past a piece it isn't told any more: the sound has a hole there */
        private const val PAST_US = 3_000_000L
        private const val NONE = -1

        fun of(url: String, agent: String, guard: VeraMediaGuard, speech: SyncSpeech, heard: (Int, ByteArray) -> Unit) = CastEars(CastRelay.fileOf(url, agent, guard), speech, heard)
    }
}
