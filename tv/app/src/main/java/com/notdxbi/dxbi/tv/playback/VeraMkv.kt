package com.notdxbi.dxbi.tv.playback

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorInput
import androidx.media3.extractor.ExtractorsFactory
import androidx.media3.extractor.mkv.EbmlProcessor
import androidx.media3.extractor.mkv.MatroskaExtractor
import androidx.media3.extractor.text.SubtitleParser

/** Vera: Media3's readers, but the one for MKV files also hands over the fonts that come with one, for its signs, and all hand
 *  their subtitle lines to [tracks], and their sound to [onSound]. Dolby Vision that [showsDv7] says no to comes as HDR10 ([VeraDolbyVision]). */
@OptIn(UnstableApi::class)
class VeraExtractors(
    private val onFont: ((name: String, data: ByteArray) -> Unit)?, private val onSound: VeraSoundListener? = null,
    private val showsDv7: (plain: Format) -> Boolean = { true },
) : ExtractorsFactory {
    /** Where the lines of the video opened next go */
    @Volatile
    internal var tracks: VeraTextTracks? = null
    /** Where the audio samples of the video opened next go */
    @Volatile
    internal var audio: VeraAudioTracks? = null
    private val usual = DefaultExtractorsFactory()
    private var parsers: SubtitleParser.Factory? = null

    override fun setSubtitleParserFactory(subtitleParserFactory: SubtitleParser.Factory): ExtractorsFactory {
        parsers = subtitleParserFactory
        usual.setSubtitleParserFactory(subtitleParserFactory)
        return this
    }

    @Deprecated("Deprecated in Media3, whose own media sources still set it")
    override fun experimentalSetTextTrackTranscodingEnabled(textTrackTranscodingEnabled: Boolean): ExtractorsFactory {
        @Suppress("DEPRECATION")
        usual.experimentalSetTextTrackTranscodingEnabled(textTrackTranscodingEnabled)
        return this
    }

    override fun experimentalSetCodecsToParseWithinGopSampleDependencies(codecsToParseWithinGopSampleDependencies: Int): ExtractorsFactory {
        usual.experimentalSetCodecsToParseWithinGopSampleDependencies(codecsToParseWithinGopSampleDependencies)
        return this
    }

    override fun createExtractors(): Array<Extractor> = ours { usual.createExtractors() }
    override fun createExtractors(uri: Uri, responseHeaders: Map<String, List<String>>): Array<Extractor> = ours { usual.createExtractors(uri, responseHeaders) }

    /** Media3's own readers, which [create] makes, with Vera's around them */
    internal fun ours(create: () -> Array<Extractor>): Array<Extractor> {
        val whole = parsers
        val tracks = tracks
        val audio = audio
        // (Media3 unpacks every picture of every track as the file loads, unless it's told it can't. VeraTextTracks does it later)
        val parsers = if (tracks == null || whole == null) whole else VeraPictures.packed(whole)
        val all = synchronized(usual) {
            if (parsers != null) usual.setSubtitleParserFactory(parsers)
            create()
        }
        return Array(all.size) {
            val reader = if (all[it] is MatroskaExtractor && parsers != null && onFont != null) VeraMkv(parsers, onFont) else all[it]
            val video = VeraDolbyVisionTap(reader, showsDv7)
            val told = if (tracks == null) video else VeraTextTap(video, tracks, whole)
            if (onSound == null && audio == null) told else VeraSoundTap(told, onSound, audio)
        }
    }
}

@OptIn(UnstableApi::class)
private class VeraMkv(parsers: SubtitleParser.Factory, private val onFont: (String, ByteArray) -> Unit) : MatroskaExtractor(parsers) {
    private var name = ""
    private var type = ""
    private var data: ByteArray? = null
    private var held = 0L

    override fun getElementType(id: Int): Int = when (id) {
        ATTACHMENTS, FILE -> EbmlProcessor.ELEMENT_TYPE_MASTER
        FILE_NAME, FILE_TYPE -> EbmlProcessor.ELEMENT_TYPE_STRING
        FILE_DATA -> EbmlProcessor.ELEMENT_TYPE_BINARY
        else -> super.getElementType(id)
    }

    override fun isLevel1Element(id: Int): Boolean = id == ATTACHMENTS || super.isLevel1Element(id)

    override fun startMasterElement(id: Int, contentPosition: Long, contentSize: Long) = when (id) {
        ATTACHMENTS -> Unit
        FILE -> clear()
        else -> super.startMasterElement(id, contentPosition, contentSize)
    }

    override fun endMasterElement(id: Int) = when (id) {
        ATTACHMENTS -> Unit
        FILE -> {
            data?.takeIf { isFont(name, type) }?.let { onFont(name, it) }
            clear()
        }
        else -> super.endMasterElement(id)
    }

    override fun stringElement(id: Int, value: String) = when (id) {
        FILE_NAME -> name = value
        FILE_TYPE -> type = value
        else -> super.stringElement(id, value)
    }

    override fun binaryElement(id: Int, contentSize: Int, input: ExtractorInput) {
        if (id != FILE_DATA) return super.binaryElement(id, contentSize, input)
        // (a cover, or a font too many: read past. The type mostly comes first)
        if (contentSize > most || held + contentSize > mostInAll || type.isNotEmpty() && !isFont(name, type)) return input.skipFully(contentSize)
        data = ByteArray(contentSize).also { input.readFully(it, 0, contentSize) }
        held += contentSize
    }

    private fun clear() {
        name = ""
        type = ""
        data = null
    }

    companion object {
        private const val ATTACHMENTS = 0x1941A469
        private const val FILE = 0x61A7
        private const val FILE_NAME = 0x466E
        private const val FILE_TYPE = 0x4660
        private const val FILE_DATA = 0x465C
        /** A Chinese or Japanese font is 10 to 20 MB */
        private const val MOST = 32 shl 20
        /** It's all in memory for a moment, next to the video's buffer */
        private val most = minOf(MOST.toLong(), Runtime.getRuntime().maxMemory() / 8)
        private const val MOST_IN_ALL = 96L shl 20
        private val mostInAll = minOf(MOST_IN_ALL, Runtime.getRuntime().maxMemory() / 4)
    }
}

/** As the Matroska rules say fonts are told apart, by type or, for files that don't know theirs, by name */
internal fun isFont(name: String, type: String): Boolean {
    val t = type.trim().lowercase()
    return t.startsWith("font/") || t in setOf(
        "application/x-truetype-font", "application/x-font-ttf", "application/x-font-otf", "application/x-font", "application/font-sfnt",
        "application/vnd.ms-opentype", "application/font-woff",
    ) || (t == "application/octet-stream" || t.isEmpty()) && name.substringAfterLast('.', "").lowercase() in setOf("ttf", "otf", "ttc", "otc")
}
