package com.notdxbi.dxbi.tv.playback

import android.content.Context
import android.os.Handler
import android.util.Pair
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.TrackGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.Renderer
import androidx.media3.exoplayer.RendererCapabilities
import androidx.media3.exoplayer.audio.AudioRendererEventListener
import androidx.media3.exoplayer.audio.AudioSink
import androidx.media3.exoplayer.audio.DecoderAudioRenderer
import androidx.media3.exoplayer.audio.MediaCodecAudioRenderer
import androidx.media3.exoplayer.mediacodec.MediaCodecAdapter
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector
import androidx.media3.exoplayer.trackselection.DefaultTrackSelector
import androidx.media3.exoplayer.trackselection.ExoTrackSelection

/**
 * Vera: pre-registered standby track slots for reload-free borrowed audio (`BorrowSource`) and
 * the subtitle files next to a video (`VeraLateSubs`), plus [VeraTrackSelector] which guarantees
 * automatic selection never picks a standby slot (only explicit `TrackSelectionOverride` does;
 * proved in `vera/proofs/AudioKeptSpec.lean`).
 */
@OptIn(UnstableApi::class)
object VeraStandbySlots {
    /** Track ids exposed by Borrow Audio and its paired subtitle track. */
    const val BORROWED_AUDIO_ID = "vera:borrowed"
    const val BORROWED_SUBTITLE_ID = "vera:borrowed:sub"

    const val PREFIX = "vera:slot:"
    const val TEXT_PREFIX = "vera:slot:text:"
    const val BORROW_PREFIX = "vera:slot:borrow:"
    const val BORROW_FF_PREFIX = "vera:slot:borrow:ff:"
    const val BORROW_MC_PREFIX = "vera:slot:borrow:mc:"
    const val BORROW_TEXT_PREFIX = "vera:slot:btext:"

    val TEXT_IDS = listOf("${TEXT_PREFIX}0", "${TEXT_PREFIX}1")
    val BORROW_FF_IDS = listOf("${BORROW_FF_PREFIX}0", "${BORROW_FF_PREFIX}1")
    val BORROW_MC_IDS = listOf("${BORROW_MC_PREFIX}0", "${BORROW_MC_PREFIX}1")
    val BORROW_TEXT_IDS = listOf("${BORROW_TEXT_PREFIX}0", "${BORROW_TEXT_PREFIX}1")

    fun isStandbyId(id: String?): Boolean = id != null && id.startsWith(PREFIX)
    fun isTextSlot(id: String?): Boolean = id != null && id.startsWith(TEXT_PREFIX)
    fun isBorrowSlot(id: String?): Boolean = id != null && id.startsWith(BORROW_PREFIX)
    fun isBorrowFfSlot(id: String?): Boolean = id != null && id.startsWith(BORROW_FF_PREFIX)
    fun isBorrowTextSlot(id: String?): Boolean = id != null && id.startsWith(BORROW_TEXT_PREFIX)

    /**
     * `MediaCodecAudioRenderer` checks `audioSink.supportsFormat` (HDMI passthrough on TV) before consulting
     * `MediaCodecSelector`, so FFmpeg standby slots must be rejected at the renderer level (`BorrowAudioSpec.lean`).
     */
    fun allowsMediaCodec(formatId: String?): Boolean = !isBorrowFfSlot(formatId)

    /**
     * Returns `FORMAT_UNSUPPORTED_TYPE` for `BORROW_FF_IDS` before `MediaCodecAudioRenderer` can inspect
     * `audioSink.supportsFormat`; leaves all other tracks (including TV passthrough) untouched.
     */
    internal fun mediaCodecSupport(formatId: String?, base: () -> Int): Int =
        if (!allowsMediaCodec(formatId)) RendererCapabilities.create(C.FORMAT_UNSUPPORTED_TYPE) else base()

    /** Alternates between the two slots in [pair] so every activation yields a distinct TrackGroup. */
    fun nextSlot(currentId: String?, pair: List<String>): String =
        if (currentId == pair[0]) pair[1] else pair[0]

    fun textSlotGroups(): List<TrackGroup> = cueSlotGroups(TEXT_IDS)

    fun borrowTextSlotGroups(): List<TrackGroup> = cueSlotGroups(BORROW_TEXT_IDS)

    private fun cueSlotGroups(ids: List<String>): List<TrackGroup> = ids.map { id ->
        TrackGroup(
            id,
            Format.Builder()
                .setId(id)
                .setSampleMimeType(MimeTypes.APPLICATION_MEDIA3_CUES)
                .setSelectionFlags(0)
                .setRoleFlags(C.ROLE_FLAG_ALTERNATE)
                .build(),
        )
    }

    /**
     * Two FFmpeg-routed slots (`AUDIO_E_AC3`, blocked from phone MediaCodec in `PlayerActivity.Renderers`)
     * for AAC/MP3/AC3/E-AC3/DTS/FLAC/ALAC, plus two MediaCodec-routed slots (`AUDIO_AAC`) for Opus/Vorbis.
     */
    fun borrowSlotGroups(includeFfmpeg: Boolean): List<TrackGroup> {
        val out = ArrayList<TrackGroup>(4)
        if (includeFfmpeg) {
            for (id in BORROW_FF_IDS) {
                out += TrackGroup(
                    id,
                    Format.Builder()
                        .setId(id)
                        .setSampleMimeType(MimeTypes.AUDIO_E_AC3)
                        .setChannelCount(2)
                        .setSampleRate(48_000)
                        .setSelectionFlags(0)
                        .setRoleFlags(C.ROLE_FLAG_ALTERNATE)
                        .build(),
                )
            }
        }
        for (id in BORROW_MC_IDS) {
            out += TrackGroup(
                id,
                Format.Builder()
                    .setId(id)
                    .setSampleMimeType(MimeTypes.AUDIO_AAC)
                    .setChannelCount(2)
                    .setSampleRate(48_000)
                    .setSelectionFlags(0)
                    .setRoleFlags(C.ROLE_FLAG_ALTERNATE)
                    .build(),
            )
        }
        return out
    }

    /**
     * Masks standby track groups out of [rendererFormatSupports] for automatic selection without
     * mutating the caller's array. Explicit `TrackSelectionOverride`s apply afterwards in
     * `DefaultTrackSelector.selectTracks` and remain unaffected.
     */
    internal fun maskStandby(
        mappedTrackInfo: MappingTrackSelectorInfo,
        rendererFormatSupports: Array<Array<IntArray>>,
    ): Array<Array<IntArray>> {
        var copied: Array<Array<IntArray>>? = null
        val unsupported = RendererCapabilities.create(C.FORMAT_UNSUPPORTED_TYPE)
        for (r in 0 until mappedTrackInfo.rendererCount) {
            val groups = mappedTrackInfo.groupIds(r)
            var rendererCopied: Array<IntArray>? = null
            for (g in groups.indices) {
                if (!isStandbyId(groups[g])) continue
                val outer = copied ?: rendererFormatSupports.copyOf().also { copied = it }
                val rArr = rendererCopied ?: outer[r].copyOf().also {
                    outer[r] = it
                    rendererCopied = it
                }
                rArr[g] = IntArray(rArr[g].size) { unsupported }
            }
        }
        return copied ?: rendererFormatSupports
    }

    internal interface MappingTrackSelectorInfo {
        val rendererCount: Int
        fun groupIds(rendererIndex: Int): List<String?>
    }
}

/**
 * Where Media3 puts the audio renderers it makes: its [MediaCodecAudioRenderer] is replaced by [ours] at once, before it makes the
 * next one. Each renderer tells the sound output as it's made that it wants to hear from it, and the last one is heard, so one made
 * after the others would take that from FFmpeg's.
 */
@OptIn(UnstableApi::class)
internal class VeraAudioRenderers(private val ours: () -> Renderer) : ArrayList<Renderer>() {
    override fun add(element: Renderer): Boolean = super.add(if (element is MediaCodecAudioRenderer) ours() else element)

    /** (where Media3 puts FFmpeg's) */
    override fun add(index: Int, element: Renderer) {
        if (element is DecoderAudioRenderer<*>) VeraFfmpeg.ready
        super.add(index, if (element is DecoderAudioRenderer<*>) VeraShapedRenderer(element) else element)
    }
}

/**
 * [MediaCodecAudioRenderer] that never claims [VeraStandbySlots.BORROW_FF_IDS], ensuring borrowed audio
 * always binds to `FfmpegAudioRenderer` even on TVs whose HDMI sink advertises Dolby/DTS passthrough.
 * The TV's own tracks delegate straight to `super.supportsFormat`.
 */
@OptIn(UnstableApi::class)
internal open class VeraMediaCodecAudioRenderer(
    context: Context,
    codecAdapterFactory: MediaCodecAdapter.Factory,
    mediaCodecSelector: MediaCodecSelector,
    enableDecoderFallback: Boolean,
    eventHandler: Handler?,
    eventListener: AudioRendererEventListener?,
    audioSink: AudioSink,
) : MediaCodecAudioRenderer(context, codecAdapterFactory, mediaCodecSelector, enableDecoderFallback, eventHandler, eventListener, audioSink) {
    override fun supportsFormat(mediaCodecSelector: MediaCodecSelector, format: Format): Int =
        VeraStandbySlots.mediaCodecSupport(format.id) { super.supportsFormat(mediaCodecSelector, format) }
}

/**
 * [DefaultTrackSelector] that hides [VeraStandbySlots] from automatic audio/text selection while
 * allowing explicit `TrackSelectionOverride`s to activate them instantaneously without a reload.
 */
@OptIn(UnstableApi::class)
class VeraTrackSelector(context: Context) : DefaultTrackSelector(context) {
    private fun masked(
        mappedTrackInfo: MappedTrackInfo,
        rendererFormatSupports: Array<Array<IntArray>>,
    ): Array<Array<IntArray>> = VeraStandbySlots.maskStandby(
        object : VeraStandbySlots.MappingTrackSelectorInfo {
            override val rendererCount: Int get() = mappedTrackInfo.rendererCount
            override fun groupIds(rendererIndex: Int): List<String?> {
                val arr = mappedTrackInfo.getTrackGroups(rendererIndex)
                return List(arr.length) { i -> arr[i].id }
            }
        },
        rendererFormatSupports,
    )

    override fun selectAudioTrack(
        mappedTrackInfo: MappedTrackInfo,
        rendererFormatSupports: Array<Array<IntArray>>,
        rendererMixedMimeTypeAdaptationSupports: IntArray,
        params: Parameters,
    ): Pair<ExoTrackSelection.Definition, Int>? = super.selectAudioTrack(
        mappedTrackInfo,
        masked(mappedTrackInfo, rendererFormatSupports),
        rendererMixedMimeTypeAdaptationSupports,
        params,
    )

    override fun selectTextTrack(
        mappedTrackInfo: MappedTrackInfo,
        rendererFormatSupports: Array<Array<IntArray>>,
        params: Parameters,
        selectedAudioLanguage: String?,
    ): Pair<ExoTrackSelection.Definition, Int>? = super.selectTextTrack(
        mappedTrackInfo,
        masked(mappedTrackInfo, rendererFormatSupports),
        params,
        selectedAudioLanguage,
    )
}
