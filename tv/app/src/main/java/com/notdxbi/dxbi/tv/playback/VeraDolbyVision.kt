package com.notdxbi.dxbi.tv.playback

import android.annotation.SuppressLint
import android.content.Context
import android.hardware.display.DisplayManager
import android.media.MediaCodecInfo.CodecProfileLevel
import android.os.Build
import android.util.Log
import android.view.Display
import androidx.annotation.OptIn
import androidx.annotation.RequiresApi
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import androidx.media3.container.NalUnitUtil
import androidx.media3.exoplayer.mediacodec.MediaCodecInfo
import androidx.media3.exoplayer.mediacodec.MediaCodecUtil
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorOutput
import androidx.media3.extractor.ForwardingExtractor
import androidx.media3.extractor.ForwardingExtractorOutput
import androidx.media3.extractor.ForwardingTrackOutput
import androidx.media3.extractor.TrackOutput

/**
 * Vera: Dolby Vision's Profile 7, that of UHD Blu-rays, on a device that can't show it. Under it is an ordinary HDR10
 * picture, which any HEVC decoder plays: what Dolby Vision adds is in NAL units of kinds (62, 63) that such a decoder skips.
 * Media3 1.9 doesn't do this (it does for Profile 8), and hands the video to a decoder for another profile if there is one.
 * Media3 fixed that after 1.9 (androidx/media#3486): this can go with a newer Media3. The rules are `PickerSpec.lean`'s Section 10.
 */
@OptIn(UnstableApi::class)
internal object VeraDolbyVision {
    private const val TAG = "VeraDolbyVision"

    /** Marks a format whose picture is the one under Profile 7 */
    private val PLAIN_PICTURE = Any()

    /** The Dolby Vision profiles this device decodes, as `CodecProfileLevel` numbers them. Null: it doesn't tell. */
    fun profiles(): Set<Int>? = decoders(MimeTypes.VIDEO_DOLBY_VISION)?.let { all -> told(all.map { d -> d.profileLevels.map { it.profile } }) }

    /** [decoders]: the profiles of each Dolby Vision decoder. Some have one that names none. */
    fun told(decoders: List<List<Int>>): Set<Int>? = decoders.flatten().toSet().takeIf { it.isNotEmpty() || decoders.isEmpty() }

    /** What the picker is told ([Bridge][com.notdxbi.dxbi.tv.Bridge]'s `veraDecoders`): nothing when the device doesn't tell */
    @SuppressLint("InlinedApi") // (Profile 8's number, which is only compared: the name came with Android 8.1)
    fun report(profiles: Set<Int>?): Map<String, Boolean> = if (profiles == null) emptyMap() else mapOf(
        "dv5" to (CodecProfileLevel.DolbyVisionProfileDvheStn in profiles),
        "dv7" to (CodecProfileLevel.DolbyVisionProfileDvheDtb in profiles),
        "dv8" to (CodecProfileLevel.DolbyVisionProfileDvheSt in profiles),
    )

    /**
     * Whether a Profile 7 video is left to this device's Dolby Vision decoder. [plain]: the picture under it. A decoder for it isn't
     * enough: on a display without Dolby Vision the plain picture is the right one, as Media3 has it for Profile 8.
     */
    fun shows7(context: Context, plain: Format): Boolean = leftAsDv(
        decodes = profiles()?.let { CodecProfileLevel.DolbyVisionProfileDvheDtb in it },
        // (Media3 doesn't ask the display before Android 8 either)
        display = { if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) displayShows(context) else null },
        hevc = { decoders(MimeTypes.VIDEO_H265).orEmpty().any { it.isFormatSupported(context, plain) } },
    ).also { Log.i(TAG, "Profile 7 plays as ${if (it) "Dolby Vision" else "HDR10, ${plain.codecs}"}") }

    /** [decodes], [display]: null when the device doesn't tell. What isn't known changes nothing (`p7_decoder_kept`). */
    fun leftAsDv(decodes: Boolean?, display: () -> Boolean?, hevc: () -> Boolean): Boolean = when (decodes) {
        null -> true
        false -> false
        true -> display() != false || !hevc()
    }

    @RequiresApi(Build.VERSION_CODES.O)
    private fun displayShows(context: Context): Boolean? {
        val display = context.getSystemService(DisplayManager::class.java)?.getDisplay(Display.DEFAULT_DISPLAY) ?: return null
        @Suppress("DEPRECATION") // (what Media3 goes by)
        val types = display.hdrCapabilities?.supportedHdrTypes
        // (an HDR display that doesn't say which kinds)
        if (display.isHdr && types == null) return null
        return display.isHdr && Display.HdrCapabilities.HDR_TYPE_DOLBY_VISION in types!!
    }

    /** Those Media3 picks from. Null: Android couldn't say. */
    private fun decoders(mime: String): List<MediaCodecInfo>? = try {
        MediaCodecUtil.getDecoderInfos(mime, false, false)
    } catch (e: MediaCodecUtil.DecoderQueryException) {
        Log.w(TAG, "the decoders for $mime can't be listed", e)
        null
    }

    /**
     * [format] as the HDR10 picture under it, for a Profile 7 video that [shows7] says no to. Anything else comes back as it is:
     * Media3 plays the other profiles, or can't. Decoders are still chosen by the picture's own profile and level.
     */
    fun orPlain(format: Format, shows7: (plain: Format) -> Boolean): Format {
        if (format.sampleMimeType != MimeTypes.VIDEO_DOLBY_VISION) return format
        if (format.codecs?.startsWith("dvhe.07") != true && format.codecs?.startsWith("dvh1.07") != true) return format
        val color = format.colorInfo
        // (one without an ordinary picture under it: Media3's own test for that)
        if (color?.colorRange == C.COLOR_RANGE_FULL && (color.colorTransfer == C.COLOR_TRANSFER_ST2084 || color.colorTransfer == Format.NO_VALUE)) return format
        val codecs = NalUnitUtil.getH265BaseLayerCodecsString(format.initializationData) ?: return format
        val plain = format.buildUpon().setSampleMimeType(MimeTypes.VIDEO_H265).setCodecs(codecs).setCustomData(PLAIN_PICTURE).build()
        return if (shows7(plain)) format else plain
    }

    fun isPlainPicture(format: Format): Boolean = format.customData === PLAIN_PICTURE
}

/** Vera: a file's reader that hands over a Profile 7 video as the HDR10 picture under it, where [shows7] says no */
@OptIn(UnstableApi::class)
internal class VeraDolbyVisionTap(reader: Extractor, private val shows7: (plain: Format) -> Boolean) : ForwardingExtractor(reader) {
    override fun init(output: ExtractorOutput) = super.init(object : ForwardingExtractorOutput(output) {
        /** The file has its ordinary picture as a track of its own, before this one: this one is only what Dolby Vision adds to it */
        private var apart = false

        override fun track(id: Int, type: Int): TrackOutput = super.track(id, type).let {
            if (type != C.TRACK_TYPE_VIDEO) it else object : ForwardingTrackOutput(it) {
                override fun format(format: Format) {
                    if (format.sampleMimeType == MimeTypes.VIDEO_H265) apart = true
                    super.format(if (apart) format else VeraDolbyVision.orPlain(format, shows7))
                }
            }
        }
    })
}
