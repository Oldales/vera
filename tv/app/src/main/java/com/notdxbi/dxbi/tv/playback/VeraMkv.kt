package com.notdxbi.dxbi.tv.playback

import android.net.Uri
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.util.UnstableApi
import androidx.media3.extractor.DefaultExtractorsFactory
import androidx.media3.extractor.Extractor
import androidx.media3.extractor.ExtractorInput
import androidx.media3.extractor.ExtractorsFactory
import androidx.media3.extractor.mkv.EbmlProcessor
import androidx.media3.extractor.mkv.MatroskaExtractor
import androidx.media3.extractor.text.SubtitleParser
import java.util.Locale
import java.util.concurrent.atomic.AtomicInteger

/** Vera: Media3's readers, but the one for MKV files also hands over the fonts that come with one, for its signs, and all hand
 *  their subtitle lines to [tracks], and their sound to [onSound]. Dolby Vision that [showsDv7] says no to comes as HDR10 ([VeraDolbyVision]).
 *  [onFrameTime]: how long the pictures of an MKV's video track last (ns), which Media3 reads and tells nobody */
@OptIn(UnstableApi::class)
class VeraExtractors(
    private val onFont: ((name: String, data: ByteArray) -> Unit)?, private val onSound: VeraSoundListener? = null,
    private val onChapters: ((List<VeraChapter>) -> Unit)? = null,
    private val onFrameTime: ((track: Int, ns: Long) -> Unit)? = null,
    private val showsDv7: (plain: Format) -> Boolean = { true },
) : ExtractorsFactory {
    /** Where the lines of the video opened next go */
    @Volatile
    internal var tracks: VeraTextTracks? = null
    /** Where the audio samples of the video opened next go */
    @Volatile
    internal var audio: VeraAudioTracks? = null
    private val chapterGen = AtomicInteger(0)
    private val usual = DefaultExtractorsFactory()
    private var parsers: SubtitleParser.Factory? = null

    /** Drops any chapter emissions still in flight from before a reload. */
    internal fun resetChapters() {
        chapterGen.incrementAndGet()
    }

    internal fun chaptersEmitter(): ((List<VeraChapter>) -> Unit)? {
        val cb = onChapters ?: return null
        val gen = chapterGen.get()
        return { found -> if (chapterGen.get() == gen) cb(found) }
    }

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
        val emitChapters = chaptersEmitter()
        // (Media3 unpacks every picture of every track as the file loads, unless it's told it can't. VeraTextTracks does it later)
        val parsers = if (tracks == null || whole == null) whole else VeraPictures.packed(whole)
        val all = synchronized(usual) {
            if (parsers != null) usual.setSubtitleParserFactory(parsers)
            create()
        }
        return Array(all.size) {
            val reader = if (all[it] is MatroskaExtractor && parsers != null && (onFont != null || emitChapters != null || onFrameTime != null)) VeraMkv(parsers, onFont, emitChapters, onFrameTime) else all[it]
            val video = VeraDolbyVisionTap(reader, showsDv7)
            val told = if (tracks == null) video else VeraTextTap(video, tracks, whole)
            if (onSound == null && audio == null) told else VeraSoundTap(told, onSound, audio)
        }
    }
}

@OptIn(UnstableApi::class)
internal class VeraMkv(
    parsers: SubtitleParser.Factory,
    private val onFont: ((String, ByteArray) -> Unit)?,
    private val onChapters: ((List<VeraChapter>) -> Unit)?,
    private val onFrameTime: ((track: Int, ns: Long) -> Unit)? = null,
) : MatroskaExtractor(parsers) {
    private var name = ""
    private var type = ""
    private var data: ByteArray? = null
    private var held = 0L

    // (only the chapters before the video itself are read: those after it would take a request of their own)
    private var seenCluster = false
    private var chaptersRead = false

    // (the track being read)
    private var track = 0
    private var kind = C.TRACK_TYPE_UNKNOWN
    private var frameNs = 0L

    override fun getElementType(id: Int): Int = when {
        // (who wants no fonts has Media3 pass over all of them at once)
        onFont != null && (id == ATTACHMENTS || id == FILE) -> EbmlProcessor.ELEMENT_TYPE_MASTER
        onFont != null && (id == FILE_NAME || id == FILE_TYPE) -> EbmlProcessor.ELEMENT_TYPE_STRING
        onFont != null && id == FILE_DATA -> EbmlProcessor.ELEMENT_TYPE_BINARY
        // (in one piece, for VeraChapters.read: read by Media3 one by one, a damaged one would end the video)
        onChapters != null && id == CHAPTERS -> EbmlProcessor.ELEMENT_TYPE_BINARY
        else -> super.getElementType(id)
    }

    override fun isLevel1Element(id: Int): Boolean = id == ATTACHMENTS || id == CHAPTERS || super.isLevel1Element(id)

    override fun startMasterElement(id: Int, contentPosition: Long, contentSize: Long) {
        when (id) {
            ATTACHMENTS -> Unit
            FILE -> clear()
            else -> {
                if (id == CLUSTER) seenCluster = true
                if (id == TRACK_ENTRY) {
                    track = 0
                    kind = C.TRACK_TYPE_UNKNOWN
                    frameNs = 0L
                }
                super.startMasterElement(id, contentPosition, contentSize)
            }
        }
    }

    override fun endMasterElement(id: Int) {
        when (id) {
            ATTACHMENTS -> Unit
            FILE -> {
                data?.takeIf { isFont(name, type) }?.let { onFont?.invoke(name, it) }
                clear()
            }
            else -> {
                if (id == TRACK_ENTRY && kind == C.TRACK_TYPE_VIDEO && frameNs > 0) onFrameTime?.invoke(track, frameNs)
                super.endMasterElement(id)
            }
        }
    }

    // (they come in any order: told once the track is over)
    override fun integerElement(id: Int, value: Long) {
        when (id) {
            TRACK_NUMBER -> track = value.toInt()
            TRACK_KIND -> kind = if (value == 1L) C.TRACK_TYPE_VIDEO else C.TRACK_TYPE_UNKNOWN
            FRAME_TIME -> frameNs = value
        }
        super.integerElement(id, value)
    }

    override fun stringElement(id: Int, value: String) {
        when (id) {
            FILE_NAME -> name = value
            FILE_TYPE -> type = value
            else -> super.stringElement(id, value)
        }
    }

    override fun binaryElement(id: Int, contentSize: Int, input: ExtractorInput) {
        if (id == CHAPTERS) {
            if (seenCluster || chaptersRead || contentSize !in 0..MOST_CHAPTERS) return input.skipFully(contentSize)
            val part = ByteArray(contentSize).also { input.readFully(it, 0, contentSize) }
            chaptersRead = true
            VeraChapters.read(part, Locale.getDefault().language).takeIf { it.isNotEmpty() }?.let { onChapters?.invoke(it) }
            return
        }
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
        private const val CLUSTER = 0x1F43B675
        private const val TRACK_ENTRY = 0xAE
        private const val TRACK_NUMBER = 0xD7
        private const val TRACK_KIND = 0x83
        /** Matroska's DefaultDuration */
        private const val FRAME_TIME = 0x23E383
        private const val ATTACHMENTS = 0x1941A469
        private const val FILE = 0x61A7
        private const val FILE_NAME = 0x466E
        private const val FILE_TYPE = 0x4660
        private const val FILE_DATA = 0x465C
        private const val CHAPTERS = 0x1043A770
        /** Hundreds of chapters in ten languages are under 1 MB */
        private const val MOST_CHAPTERS = 4 shl 20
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
