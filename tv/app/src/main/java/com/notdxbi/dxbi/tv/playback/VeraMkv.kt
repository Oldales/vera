package com.notdxbi.dxbi.tv.playback

import android.net.Uri
import androidx.annotation.OptIn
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
 *  their subtitle lines to [tracks], and their sound to [onSound] */
@OptIn(UnstableApi::class)
class VeraExtractors(
    private val onFont: ((name: String, data: ByteArray) -> Unit)?, private val onSound: VeraSoundListener? = null,
    private val onChapters: ((List<VeraChapter>) -> Unit)? = null,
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

    private fun ours(create: () -> Array<Extractor>): Array<Extractor> {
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
            val reader = if (all[it] is MatroskaExtractor && parsers != null && (onFont != null || emitChapters != null)) VeraMkv(parsers, onFont, emitChapters) else all[it]
            val told = if (tracks == null) reader else VeraTextTap(reader, tracks, whole)
            if (onSound == null && audio == null) told else VeraSoundTap(told, onSound, audio)
        }
    }
}

@OptIn(UnstableApi::class)
internal class VeraMkv(
    parsers: SubtitleParser.Factory,
    private val onFont: ((String, ByteArray) -> Unit)?,
    private val onChapters: ((List<VeraChapter>) -> Unit)?,
) : MatroskaExtractor(parsers) {
    private var name = ""
    private var type = ""
    private var data: ByteArray? = null
    private var held = 0L

    // Chapter parsing state (only read before the first Cluster; never triggers extra seeks).
    private var seenCluster = false
    private var inChapters = false
    private var chaptersEmitted = false
    private var inEdition = false
    private var editionDefault = false
    private var editionHidden = false
    private var editionOrdered = false
    private val editionAtoms = ArrayList<VeraChapters.RawChapter>()
    private val editions = ArrayList<VeraChapters.RawEdition>()
    private var atomDepth = 0
    private var atomStartMs = -1L
    private var atomEndMs = -1L
    private var atomHidden = false
    private var atomEnabled = true
    private var atomHasSegmentUid = false
    private val atomDisplays = ArrayList<Pair<String, String>>()
    private var inDisplay = false
    private var chapString = ""
    private var chapLang = ""
    private var chapLangBcp47 = ""

    override fun getElementType(id: Int): Int = when (id) {
        ATTACHMENTS, FILE,
        CHAPTERS, EDITION_ENTRY, CHAPTER_ATOM, CHAPTER_DISPLAY -> EbmlProcessor.ELEMENT_TYPE_MASTER
        EDITION_FLAG_DEFAULT, EDITION_FLAG_HIDDEN, EDITION_FLAG_ORDERED,
        CHAPTER_TIME_START, CHAPTER_TIME_END, CHAPTER_FLAG_HIDDEN, CHAPTER_FLAG_ENABLED -> EbmlProcessor.ELEMENT_TYPE_UNSIGNED_INT
        FILE_NAME, FILE_TYPE,
        CHAP_STRING, CHAP_LANG, CHAP_LANG_BCP47 -> EbmlProcessor.ELEMENT_TYPE_STRING
        FILE_DATA, CHAPTER_SEGMENT_UID -> EbmlProcessor.ELEMENT_TYPE_BINARY
        else -> super.getElementType(id)
    }

    override fun isLevel1Element(id: Int): Boolean =
        id == ATTACHMENTS || id == CHAPTERS || super.isLevel1Element(id)

    override fun startMasterElement(id: Int, contentPosition: Long, contentSize: Long) {
        when (id) {
            ATTACHMENTS -> Unit
            FILE -> clear()
            CLUSTER -> {
                seenCluster = true
                super.startMasterElement(id, contentPosition, contentSize)
            }
            CHAPTERS -> {
                if (onChapters != null && !seenCluster && !chaptersEmitted) {
                    inChapters = true
                    editions.clear()
                    inEdition = false
                    atomDepth = 0
                    inDisplay = false
                }
            }
            EDITION_ENTRY -> if (inChapters && editions.size < MAX_EDITIONS) {
                inEdition = true
                editionDefault = false
                editionHidden = false
                editionOrdered = false
                editionAtoms.clear()
            }
            CHAPTER_ATOM -> if (inEdition) {
                atomDepth++
                if (atomDepth == 1) clearAtom()
            }
            CHAPTER_DISPLAY -> if (inEdition && atomDepth == 1 && atomDisplays.size < MAX_DISPLAYS) {
                inDisplay = true
                chapString = ""
                chapLang = ""
                chapLangBcp47 = ""
            }
            else -> super.startMasterElement(id, contentPosition, contentSize)
        }
    }

    override fun endMasterElement(id: Int) {
        when (id) {
            ATTACHMENTS -> Unit
            FILE -> {
                val cb = onFont
                if (cb != null) data?.takeIf { isFont(name, type) }?.let { cb(name, it) }
                clear()
            }
            CHAPTERS -> if (inChapters) {
                inChapters = false
                inEdition = false
                atomDepth = 0
                inDisplay = false
                chaptersEmitted = true
                val picked = VeraChapters.pickEdition(editions)
                editions.clear()
                if (picked.isNotEmpty()) onChapters?.invoke(picked)
            }
            EDITION_ENTRY -> if (inEdition) {
                editions += VeraChapters.RawEdition(editionDefault, editionHidden, editionOrdered, editionAtoms.toList())
                editionAtoms.clear()
                inEdition = false
                atomDepth = 0
                inDisplay = false
            }
            CHAPTER_ATOM -> if (inEdition && atomDepth > 0) {
                if (atomDepth == 1) {
                    if (!atomHasSegmentUid && atomStartMs >= 0L && editionAtoms.size < MAX_ATOMS) {
                        val title = VeraChapters.pickDisplay(atomDisplays, Locale.getDefault().language)
                        editionAtoms += VeraChapters.RawChapter(atomStartMs, atomEndMs, atomHidden, atomEnabled, title)
                    }
                    clearAtom()
                }
                atomDepth--
            }
            CHAPTER_DISPLAY -> if (inDisplay) {
                val raw = chapString
                if (raw.isNotEmpty()) {
                    val lang = chapLangBcp47.ifEmpty { chapLang.ifEmpty { "eng" } }
                    atomDisplays += lang to raw
                }
                inDisplay = false
            }
            else -> super.endMasterElement(id)
        }
    }

    override fun integerElement(id: Int, value: Long) {
        when (id) {
            EDITION_FLAG_DEFAULT -> if (inEdition && atomDepth == 0) editionDefault = value != 0L
            EDITION_FLAG_HIDDEN -> if (inEdition && atomDepth == 0) editionHidden = value != 0L
            EDITION_FLAG_ORDERED -> if (inEdition && atomDepth == 0) editionOrdered = value != 0L
            CHAPTER_TIME_START -> if (inEdition && atomDepth == 1) atomStartMs = if (value >= 0L) value / 1_000_000L else -1L
            CHAPTER_TIME_END -> if (inEdition && atomDepth == 1) atomEndMs = if (value >= 0L) value / 1_000_000L else -1L
            CHAPTER_FLAG_HIDDEN -> if (inEdition && atomDepth == 1) atomHidden = value != 0L
            CHAPTER_FLAG_ENABLED -> if (inEdition && atomDepth == 1) atomEnabled = value != 0L
            else -> super.integerElement(id, value)
        }
    }

    override fun stringElement(id: Int, value: String) {
        when (id) {
            FILE_NAME -> name = value
            FILE_TYPE -> type = value
            CHAP_STRING -> if (inDisplay) chapString = if (value.length > MAX_RAW_STRING) value.substring(0, MAX_RAW_STRING) else value
            CHAP_LANG -> if (inDisplay) chapLang = value.take(16)
            CHAP_LANG_BCP47 -> if (inDisplay) chapLangBcp47 = value.take(32)
            else -> super.stringElement(id, value)
        }
    }

    override fun binaryElement(id: Int, contentSize: Int, input: ExtractorInput) {
        if (id == CHAPTER_SEGMENT_UID) {
            if (inEdition && atomDepth == 1) atomHasSegmentUid = true
            return input.skipFully(contentSize)
        }
        if (id != FILE_DATA) return super.binaryElement(id, contentSize, input)
        // Without a font consumer (Android 7 / no libass), skip attachment bytes without holding them in memory.
        if (onFont == null) return input.skipFully(contentSize)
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

    private fun clearAtom() {
        atomStartMs = -1L
        atomEndMs = -1L
        atomHidden = false
        atomEnabled = true
        atomHasSegmentUid = false
        atomDisplays.clear()
        inDisplay = false
    }

    companion object {
        private const val CLUSTER = 0x1F43B675
        private const val ATTACHMENTS = 0x1941A469
        private const val FILE = 0x61A7
        private const val FILE_NAME = 0x466E
        private const val FILE_TYPE = 0x4660
        private const val FILE_DATA = 0x465C
        private const val CHAPTERS = 0x1043A770
        private const val EDITION_ENTRY = 0x45B9
        private const val EDITION_FLAG_HIDDEN = 0x45BD
        private const val EDITION_FLAG_DEFAULT = 0x45DB
        private const val EDITION_FLAG_ORDERED = 0x45DD
        private const val CHAPTER_ATOM = 0xB6
        private const val CHAPTER_TIME_START = 0x91
        private const val CHAPTER_TIME_END = 0x92
        private const val CHAPTER_FLAG_HIDDEN = 0x98
        private const val CHAPTER_FLAG_ENABLED = 0x4598
        private const val CHAPTER_SEGMENT_UID = 0x6E67
        private const val CHAPTER_DISPLAY = 0x80
        private const val CHAP_STRING = 0x85
        private const val CHAP_LANG = 0x437C
        private const val CHAP_LANG_BCP47 = 0x437D
        private const val MAX_EDITIONS = 32
        private const val MAX_ATOMS = 500
        private const val MAX_DISPLAYS = 32
        private const val MAX_RAW_STRING = 256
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
