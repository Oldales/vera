package com.notdxbi.dxbi.tv.playback

import android.util.Log
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.util.UnstableApi
import com.notdxbi.dxbi.tv.BuildConfigVersion
import com.notdxbi.dxbi.tv.LateSubtitle
import com.notdxbi.dxbi.tv.PlayerHost
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
import java.io.ByteArrayOutputStream
import java.io.IOException
import java.util.Locale
import java.util.TreeMap
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicLong
import java.util.zip.DataFormatException
import java.util.zip.Inflater
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject

/**
 * Pure rules and safety bounds for subtitles borrowed from another MKV copy
 * (`vera/proofs/BorrowSubtitleSpec.lean`).
 */
object BorrowSubtitleRules {
    const val SCHEME = "borrow-sub://"
    const val MAX_NEW_COPIES = 2
    const val MOST_BLOCK = 1 shl 20          // 1 MiB (compressed or inflated)
    const val MOST_SUB_FILE = 10 shl 20      // 10 MiB reconstructed text file
    const val MOST_CUE_ENTRIES = 20_000
    const val MOST_SUB_TRACKS = 64
    const val MOST_ATTACHMENTS = 512
    const val MOST_CODEC_PRIVATE = 256 shl 10
    const val MOST_PART = 16 shl 20
    const val MOST_ATTACHMENTS_SCAN = 128L shl 20
    const val EAGER_FONTS_BYTES = 4L shl 20
    const val CLUSTER_MAGIC = 0x1F43B675L
    const val WINDOW = 512

    private val SUPPORTED_CODECS = mapOf(
        "S_TEXT/UTF8" to MimeTypes.APPLICATION_SUBRIP,
        "S_TEXT/ASS" to MimeTypes.TEXT_SSA,
        "S_TEXT/SSA" to MimeTypes.TEXT_SSA,
        "S_TEXT/WEBVTT" to MimeTypes.TEXT_VTT,
    )

    fun maxFontBytes(maxMemory: Long = Runtime.getRuntime().maxMemory()): Long =
        minOf(32L shl 20, maxMemory / 8)

    fun maxTotalFontBytes(maxMemory: Long = Runtime.getRuntime().maxMemory()): Long =
        minOf(96L shl 20, maxMemory / 4)

    fun isSupportedCodec(codecId: String): Boolean = codecId in SUPPORTED_CODECS

    fun mimeOf(codecId: String): String? = SUPPORTED_CODECS[codecId]

    fun isAssCodec(codecId: String): Boolean = codecId == "S_TEXT/ASS" || codecId == "S_TEXT/SSA"

    fun isBorrowedUrl(url: String?): Boolean = url != null && url.startsWith(SCHEME)

    fun urlFor(copyKey: String, trackNumber: Long): String = "$SCHEME$copyKey/$trackNumber"

    fun parseUrl(url: String): Pair<String, Long>? {
        if (!isBorrowedUrl(url)) return null
        val rest = url.removePrefix(SCHEME)
        val slash = rest.lastIndexOf('/')
        if (slash <= 0 || slash >= rest.lastIndex) return null
        val key = rest.substring(0, slash)
        val track = rest.substring(slash + 1).toLongOrNull()?.takeIf { it > 0L } ?: return null
        return key to track
    }

    /** Menu rank within a language (lower wins). Same-length borrowed copy ranks ahead of addon;
     *  different-length borrowed copy ranks below addon. */
    fun menuRank(source: Int, sameLength: Boolean): Int = when (source) {
        VeraSubtitles.IN_FILE -> 0
        VeraSubtitles.WITH_STREAM -> 2
        VeraSubtitles.FROM_OTHER_COPY -> if (sameLength) 3 else 6
        VeraSubtitles.FROM_ADDON -> 4
        else -> source * 2
    }

    /** Never sends a request while the film buffers, audio borrows/primes, or reserve would be touched. */
    fun maySendRequest(buffering: Boolean, audioGetting: Boolean, left: Long): Boolean =
        !buffering && !audioGetting && left >= BorrowPace.RESERVE + BorrowPace.ONE

    /** Reused B2-opened copies do not count against the 2-new-copy cap. */
    fun mayProbeCopy(alreadyOpened: Boolean, newOpenedSoFar: Int, menuOpened: Boolean): Boolean =
        menuOpened && (alreadyOpened || newOpenedSoFar < MAX_NEW_COPIES)

    /** Collects normalized font family names referenced by `[V4+ Styles]` and `\fn` tags in an ASS script. */
    fun referencedFontFamilies(assText: String): Set<String> {
        val out = LinkedHashSet<String>()
        var inStyles = false
        var fontCol = -1
        for (rawLine in assText.lineSequence()) {
            val line = rawLine.trim()
            if (line.startsWith('[') && line.endsWith(']')) {
                inStyles = line.equals("[V4+ Styles]", ignoreCase = true) || line.equals("[V4 Styles]", ignoreCase = true)
                fontCol = -1
                continue
            }
            if (inStyles && line.startsWith("Format:", ignoreCase = true)) {
                val cols = line.substringAfter(':').split(',').map { it.trim().lowercase(Locale.ROOT) }
                fontCol = cols.indexOf("fontname")
                continue
            }
            if (inStyles && fontCol >= 0 && line.startsWith("Style:", ignoreCase = true)) {
                val cols = line.substringAfter(':').split(',')
                cols.getOrNull(fontCol)?.trim()?.let { normalizeFontKey(it) }?.takeIf { it.isNotEmpty() }?.let(out::add)
            }
        }
        for (m in FN_TAG.findAll(assText)) {
            normalizeFontKey(m.groupValues[1]).takeIf { it.isNotEmpty() }?.let(out::add)
        }
        return out
    }

    fun normalizeFontKey(name: String): String {
        val base = name.substringAfterLast('/').substringAfterLast('\\')
            .substringBeforeLast('.')
            .trim()
            .trimStart('@')
            .lowercase(Locale.ROOT)
        return base.filter { it.isLetterOrDigit() }
    }

    /** Picks which font attachments to fetch for [assText], staying inside per-font and total byte caps. */
    fun selectFonts(
        attachments: List<BorrowSubtitleAttachment>,
        assText: String,
        maxFontBytes: Long = maxFontBytes(),
        maxTotalBytes: Long = maxTotalFontBytes(),
    ): List<BorrowSubtitleAttachment> {
        val valid = attachments.filter { it.size in 1..maxFontBytes }
        if (valid.isEmpty()) return emptyList()
        val total = valid.sumOf { it.size }
        val pool = if (total <= EAGER_FONTS_BYTES) {
            valid
        } else {
            val wanted = referencedFontFamilies(assText)
            if (wanted.isEmpty()) return emptyList()
            valid.filter { att ->
                val key = normalizeFontKey(att.name)
                key.isNotEmpty() && wanted.any { w -> key.contains(w) || w.contains(key) }
            }
        }
        val picked = ArrayList<BorrowSubtitleAttachment>(pool.size)
        var used = 0L
        for (att in pool) {
            if (used + att.size > maxTotalBytes) continue
            picked += att
            used += att.size
        }
        return picked
    }

    private val FN_TAG = Regex("""\\fn([^\\}\r\n]+)""", RegexOption.IGNORE_CASE)
}

/** One indexed cue pointing to an exact subtitle block inside an MKV cluster. */
data class BorrowSubtitleCue(
    val timeUs: Long,
    val clusterPos: Long,
    val relPos: Long,
    val durationUs: Long, // -1 when CueDuration absent (must read BlockDuration from BlockGroup)
)

/** One indexed text subtitle track inside an MKV copy. */
data class BorrowSubtitleTrack(
    val number: Long,
    val codecId: String,
    val mime: String,
    val lang: String,
    val label: String,
    val forced: Boolean,
    val isDefault: Boolean,
    val codecPrivate: ByteArray,
    val compAlgo: Long?,        // null (raw), 0L (zlib), or 3L (header stripping)
    val compSettings: ByteArray?,
    val cues: List<BorrowSubtitleCue>,
)

/** Metadata for one font attachment inside an MKV `Attachments` element. */
data class BorrowSubtitleAttachment(
    val name: String,
    val mime: String,
    val dataOffset: Long,
    val size: Long,
)

/** Everything needed to fetch text subtitles and fonts from an MKV without re-reading its header. */
class BorrowSubtitleIndex(
    val durationMs: Long,
    val fileSize: Long,
    val scale: Long,
    val tracks: List<BorrowSubtitleTrack>,
    val attachmentsAt: Long,
    val attachmentsSize: Long,
)

/** Reconstructed subtitle bytes plus any fetched ASS fonts (already validated against caps). */
class BorrowSubtitleResult(
    val bytes: ByteArray,
    val mime: String,
    val fonts: List<Pair<String, ByteArray>>,
)

/**
 * Pure MKV subtitle index, attachment walker, block fetcher, zlib/header-strip decoder, and
 * SRT/ASS/WebVTT reconstructor over [BorrowBytes]. Never walks clusters when `Cues` are missing.
 */
object BorrowSubtitleMkv {
    private const val SEGMENT = 0x18538067L
    private const val SEEK_HEAD = 0x114D9B74L
    private const val INFO = 0x1549A966L
    private const val TRACKS = 0x1654AE6BL
    private const val CUES = 0x1C53BB6BL
    private const val ATTACHMENTS = 0x1941A469L
    private const val CLUSTER = 0x1F43B675L
    private const val ATTACHED_FILE = 0x61A7L
    private const val FILE_NAME = 0x466EL
    private const val FILE_MIME = 0x4660L
    private const val FILE_DATA = 0x465CL
    private const val VOID = 0xECL
    private const val BLOCK_GROUP = 0xA0L
    private const val BLOCK = 0xA1L
    private const val SIMPLE_BLOCK = 0xA3L
    private const val BLOCK_DURATION = 0x9BL
    private const val UNKNOWN = -1L

    private class Part(val id: Long, val from: Int, val to: Int)

    private fun id(b: ByteArray, at: Int): Pair<Long, Int>? {
        if (at < 0 || at >= b.size) return null
        val first = b[at].toInt() and 0xFF
        if (first == 0) throw BorrowRefused("a block is broken")
        val n = Integer.numberOfLeadingZeros(first shl 24) + 1
        if (n > 4) throw BorrowRefused("a block is broken")
        return if (at + n > b.size) null else uint(b, at, n) to n
    }

    private fun size(b: ByteArray, at: Int): Pair<Long, Int>? {
        if (at < 0 || at >= b.size) return null
        val first = b[at].toInt() and 0xFF
        if (first == 0) throw BorrowRefused("a block is broken")
        val n = Integer.numberOfLeadingZeros(first shl 24) + 1
        if (n > 8) throw BorrowRefused("a block is broken")
        if (at + n > b.size) return null
        val mask = if (n == 8) (1L shl 56) - 1 else (1L shl (7 * n)) - 1
        val v = uint(b, at, n) and mask
        return (if (v == mask) UNKNOWN else v) to n
    }

    private fun uint(b: ByteArray, at: Int, length: Int): Long {
        if (length < 0 || length > 8 || at < 0 || at + length > b.size) throw BorrowRefused("a number is broken")
        var v = 0L
        for (i in at until at + length) v = (v shl 8) or (b[i].toLong() and 0xFF)
        return v
    }

    private fun parts(b: ByteArray, from: Int, to: Int): List<Part> {
        val out = ArrayList<Part>()
        var at = from
        while (at < to) {
            val id = id(b, at) ?: break
            val size = size(b, at + id.second) ?: break
            val start = at + id.second + size.second
            val end = if (size.first == UNKNOWN) to.toLong() else {
                if (size.first > (to - start).toLong()) throw BorrowRefused("a part is broken")
                start + size.first
            }
            out += Part(id.first, start, end.toInt())
            at = end.toInt()
        }
        return out
    }

    /** Safe `a * scale / 1000` guarding against overflow on untrusted files. */
    private fun scaledUs(value: Long, scale: Long): Long {
        if (value < 0L || scale <= 0L) throw BorrowRefused("a time is broken")
        if (value > Long.MAX_VALUE / scale) throw BorrowRefused("a time is broken")
        return (value * scale) / 1000L
    }

    /** Safe `a + b` guarding against negative/overflow offsets. */
    private fun safeAdd(a: Long, b: Long): Long {
        if (a < 0L || b < 0L || a > Long.MAX_VALUE - b) throw BorrowRefused("an offset is broken")
        return a + b
    }

    /**
     * Parses indexed text subtitle tracks and their cue offsets from already-fetched MKV header parts.
     * Zero network requests. Returns null when the file has no usable indexed text subtitles or unknown length.
     */
    fun index(
        segmentBody: Long,
        firstCluster: Long,
        fileSize: Long,
        scale: Long,
        tracks: ByteArray,
        cues: ByteArray,
        durationMs: Long,
        attachmentsAt: Long,
        attachmentsSize: Long,
    ): BorrowSubtitleIndex? {
        if (durationMs <= 0L || scale <= 0L || fileSize <= 0L || segmentBody < 0L || firstCluster < 0L) return null
        val trackDefs = LinkedHashMap<Long, TrackDraft>()
        for (entry in parts(tracks, 0, tracks.size)) {
            if (entry.id != 0xAEL) continue
            if (trackDefs.size >= BorrowSubtitleRules.MOST_SUB_TRACKS) break
            val say = parts(tracks, entry.from, entry.to)
            fun number(id: Long) = say.firstOrNull { it.id == id }?.let { uint(tracks, it.from, it.to - it.from) }
            val type = number(0x83L) ?: continue
            if (type != 0x11L) continue // subtitle tracks only
            val trackNo = number(0xD7L)?.takeIf { it > 0L } ?: continue
            val codecId = say.firstOrNull { it.id == 0x86L }
                ?.let { String(tracks, it.from, it.to - it.from, Charsets.ISO_8859_1) }.orEmpty()
            val mime = BorrowSubtitleRules.mimeOf(codecId) ?: continue
            val privPart = say.firstOrNull { it.id == 0x63A2L }
            val codecPrivate = if (privPart == null) ByteArray(0) else {
                val len = privPart.to - privPart.from
                if (len !in 0..BorrowSubtitleRules.MOST_CODEC_PRIVATE) continue
                tracks.copyOfRange(privPart.from, privPart.to)
            }
            val coding = say.firstOrNull { it.id == 0x6D80L }
            val (compAlgo, compSettings) = if (coding == null) {
                null to null
            } else {
                parseEncoding(tracks, coding) ?: continue
            }
            val langIetf = say.firstOrNull { it.id == 0x22B59DL }
                ?.let { String(tracks, it.from, it.to - it.from, Charsets.UTF_8).trim() }.orEmpty()
            val langLegacy = say.firstOrNull { it.id == 0x22B59CL }
                ?.let { String(tracks, it.from, it.to - it.from, Charsets.ISO_8859_1).trim() }.orEmpty()
            val lang = langIetf.ifEmpty { langLegacy }.ifEmpty { "und" }
            val name = say.firstOrNull { it.id == 0x536EL }
                ?.let { String(tracks, it.from, it.to - it.from, Charsets.UTF_8).trim() }.orEmpty()
            val label = name.ifEmpty { lang.takeIf { it != "und" }.orEmpty() }
            val forced = number(0x55AAL) == 1L
            val isDefault = number(0x88L) == 1L
            trackDefs[trackNo] = TrackDraft(trackNo, codecId, mime, lang, label, forced, isDefault, codecPrivate, compAlgo, compSettings)
        }
        if (trackDefs.isEmpty()) return null

        val cuesByTrack = HashMap<Long, ArrayList<BorrowSubtitleCue>>()
        for (cue in parts(cues, 0, cues.size)) {
            if (cue.id != 0xBBL) continue
            val say = parts(cues, cue.from, cue.to)
            val rawTime = say.firstOrNull { it.id == 0xB3L }?.let { uint(cues, it.from, it.to - it.from) } ?: continue
            val timeUs = try { scaledUs(rawTime, scale) } catch (_: BorrowRefused) { continue }
            for (posPart in say) {
                if (posPart.id != 0xB7L) continue
                val fields = parts(cues, posPart.from, posPart.to)
                val trackNo = fields.firstOrNull { it.id == 0xF7L }?.let { uint(cues, it.from, it.to - it.from) } ?: continue
                if (trackNo !in trackDefs) continue
                val relCluster = fields.firstOrNull { it.id == 0xF1L }?.let { uint(cues, it.from, it.to - it.from) } ?: continue
                // CueRelativePosition (0xF0) is mandatory; refuse unindexed tracks cleanly (never walk clusters).
                val relPos = fields.firstOrNull { it.id == 0xF0L }?.let { uint(cues, it.from, it.to - it.from) } ?: continue
                val clusterAbs = try { safeAdd(segmentBody, relCluster) } catch (_: BorrowRefused) { continue }
                if (clusterAbs < firstCluster || clusterAbs >= fileSize) continue
                val rawDur = fields.firstOrNull { it.id == 0xB2L }?.let { uint(cues, it.from, it.to - it.from) }
                val durUs = if (rawDur == null) -1L else try { scaledUs(rawDur, scale) } catch (_: BorrowRefused) { -1L }
                val list = cuesByTrack.getOrPut(trackNo) { ArrayList() }
                if (list.size < BorrowSubtitleRules.MOST_CUE_ENTRIES) {
                    list += BorrowSubtitleCue(timeUs, clusterAbs, relPos, durUs)
                }
            }
        }

        val indexed = trackDefs.values.mapNotNull { d ->
            val list = cuesByTrack[d.number]?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
            BorrowSubtitleTrack(
                number = d.number,
                codecId = d.codecId,
                mime = d.mime,
                lang = d.lang,
                label = d.label,
                forced = d.forced,
                isDefault = d.isDefault,
                codecPrivate = d.codecPrivate,
                compAlgo = d.compAlgo,
                compSettings = d.compSettings,
                cues = list,
            )
        }
        if (indexed.isEmpty()) return null
        return BorrowSubtitleIndex(
            durationMs = durationMs,
            fileSize = fileSize,
            scale = scale,
            tracks = indexed,
            attachmentsAt = attachmentsAt,
            attachmentsSize = attachmentsSize,
        )
    }

    /** Opens an MKV over [bytes] purely to build its [BorrowSubtitleIndex]. Refuses MP4 and non-multipart hosts. */
    fun openIndex(bytes: BorrowBytes): BorrowSubtitleIndex? {
        val head = bytes.read(0, BorrowFile.HEAD)
        if (head.size <= 12) throw BorrowRefused("not an MKV")
        if (!(head[0] == 0x1A.toByte() && head[1] == 0x45.toByte() && head[2] == 0xDF.toByte())) {
            throw BorrowRefused("not an MKV")
        }
        // Confirm multi-range support before offering tracks from this host.
        if (bytes.size > 4112L) {
            if (bytes.read(listOf(BorrowPiece(0, 16), BorrowPiece(4096, 16))).size != 2) {
                throw BorrowRefused("single-range host")
            }
        }
        val look = BorrowLook(bytes, head)
        val top = id(head, 0)?.let { i -> size(head, i.second)?.let { i.second + it.second + it.first } }
            ?.takeIf { it in 1..4096 }?.toInt() ?: throw BorrowRefused("no header")
        val seg = id(head, top)?.takeIf { it.first == SEGMENT } ?: throw BorrowRefused("no segment")
        val segSize = size(head, top + seg.second) ?: throw BorrowRefused("no segment")
        val body = top + seg.second + segSize.second.toLong()

        var info: ByteArray? = null
        var tracks: ByteArray? = null
        var cues: ByteArray? = null
        var cuesAt = -1L
        var attachmentsAt = -1L
        var attachmentsSize = 0L
        var place = body
        var firstCluster = -1L

        fun whole(at: Long, headLen: Int, len: Long): ByteArray {
            if (len < 0 || len > BorrowSubtitleRules.MOST_PART) throw BorrowRefused("its index is too large")
            return look.at(at + headLen, len.toInt())
        }

        while (firstCluster < 0) {
            look.step("no picture")
            val h = look.at(place, 12)
            val elId = id(h, 0) ?: throw BorrowRefused("a part is broken")
            val elSize = size(h, elId.second) ?: throw BorrowRefused("a part is broken")
            val elHead = elId.second + elSize.second
            if (elId.first == CLUSTER) {
                firstCluster = place
                break
            }
            if (elSize.first == UNKNOWN) throw BorrowRefused("a part without a length")
            when (elId.first) {
                INFO -> info = whole(place, elHead, elSize.first)
                TRACKS -> tracks = whole(place, elHead, elSize.first)
                CUES -> cues = whole(place, elHead, elSize.first)
                ATTACHMENTS -> {
                    attachmentsAt = place
                    attachmentsSize = elSize.first
                }
                SEEK_HEAD -> whole(place, elHead, elSize.first).let { b ->
                    for (seek in parts(b, 0, b.size)) if (seek.id == 0x4DBBL) {
                        val say = parts(b, seek.from, seek.to)
                        val what = say.firstOrNull { it.id == 0x53ABL } ?: continue
                        val where = say.firstOrNull { it.id == 0x53ACL } ?: continue
                        val targetId = uint(b, what.from, what.to - what.from)
                        val targetOff = safeAdd(body, uint(b, where.from, where.to - where.from))
                        if (targetId == CUES) cuesAt = targetOff
                        else if (targetId == ATTACHMENTS && attachmentsAt < 0L) attachmentsAt = targetOff
                    }
                }
            }
            place = safeAdd(place, elHead + elSize.first)
        }
        if (info == null || tracks == null) throw BorrowRefused("no tracks")
        if (cues == null) {
            if (cuesAt < 0L) throw BorrowRefused("no index")
            val h = look.at(cuesAt, 12)
            val elId = id(h, 0)?.takeIf { it.first == CUES } ?: throw BorrowRefused("no index")
            val elSize = size(h, elId.second)?.takeIf { it.first != UNKNOWN } ?: throw BorrowRefused("no index")
            cues = whole(cuesAt, elId.second + elSize.second, elSize.first)
        }
        val facts = parts(info, 0, info.size)
        val scale = facts.firstOrNull { it.id == 0x2AD7B1L }?.let { uint(info, it.from, it.to - it.from) } ?: 1_000_000L
        val duration = facts.firstOrNull { it.id == 0x4489L }?.let { float(info, it) } ?: throw BorrowRefused("unknown length")
        if (!duration.isFinite() || duration <= 0.0 || scale <= 0L) throw BorrowRefused("unknown length")
        val durationMs = (duration * scale / 1_000_000.0).toLong()
        return index(
            segmentBody = body,
            firstCluster = firstCluster,
            fileSize = bytes.size,
            scale = scale,
            tracks = tracks,
            cues = cues,
            durationMs = durationMs,
            attachmentsAt = attachmentsAt,
            attachmentsSize = attachmentsSize,
        )
    }

    /** Walks `AttachedFile` headers inside `Attachments` via small range reads, skipping `FileData`. */
    fun readAttachments(
        bytes: BorrowBytes,
        index: BorrowSubtitleIndex,
        stillAllowed: () -> Boolean = { true },
        beforeRequest: () -> Unit = {},
    ): List<BorrowSubtitleAttachment> {
        val at = index.attachmentsAt
        if (at < 0L || at + 5 >= index.fileSize) return emptyList()
        if (!stillAllowed()) throw BorrowStopped()
        beforeRequest()
        val head = bytes.read(at, minOf(12L, index.fileSize - at).toInt())
        val elId = id(head, 0)?.takeIf { it.first == ATTACHMENTS } ?: return emptyList()
        val elSize = size(head, elId.second) ?: return emptyList()
        val start = safeAdd(at, (elId.second + elSize.second).toLong())
        val rawLen = if (elSize.first == UNKNOWN) index.attachmentsSize else elSize.first
        if (rawLen <= 0L) return emptyList()
        val end = minOf(safeAdd(start, minOf(rawLen, BorrowSubtitleRules.MOST_ATTACHMENTS_SCAN)), index.fileSize)
        val out = ArrayList<BorrowSubtitleAttachment>()
        var pos = start
        var steps = 0
        while (pos < end && out.size < BorrowSubtitleRules.MOST_ATTACHMENTS && ++steps <= BorrowSubtitleRules.MOST_ATTACHMENTS * 4) {
            if (!stillAllowed()) throw BorrowStopped()
            beforeRequest()
            val h = bytes.read(pos, minOf(12L, end - pos).toInt())
            val cId = id(h, 0) ?: break
            val cSize = size(h, cId.second) ?: break
            if (cSize.first == UNKNOWN) break
            val cHead = (cId.second + cSize.second).toLong()
            val cEnd = safeAdd(pos, cHead + cSize.first)
            if (cEnd > end) break
            if (cId.first == ATTACHED_FILE) {
                parseAttachedFile(bytes, pos + cHead, cEnd, stillAllowed, beforeRequest)?.let(out::add)
            } else if (cId.first != VOID) {
                break
            }
            pos = cEnd
        }
        return out
    }

    private fun parseAttachedFile(
        bytes: BorrowBytes,
        start: Long,
        end: Long,
        stillAllowed: () -> Boolean,
        beforeRequest: () -> Unit,
    ): BorrowSubtitleAttachment? {
        var name = ""
        var mime = ""
        var dataOffset = -1L
        var dataSize = 0L
        var pos = start
        var fields = 0
        while (pos < end && ++fields <= 64) {
            if (!stillAllowed()) throw BorrowStopped()
            beforeRequest()
            val h = bytes.read(pos, minOf(12L, end - pos).toInt())
            val fId = id(h, 0) ?: break
            val fSize = size(h, fId.second) ?: break
            if (fSize.first == UNKNOWN) break
            val fHead = (fId.second + fSize.second).toLong()
            val payloadStart = safeAdd(pos, fHead)
            val payloadEnd = safeAdd(payloadStart, fSize.first)
            if (payloadEnd > end) break
            when (fId.first) {
                FILE_NAME -> if (fSize.first in 1..1024L) {
                    beforeRequest()
                    name = String(bytes.read(payloadStart, fSize.first.toInt()), Charsets.UTF_8).trim()
                }
                FILE_MIME -> if (fSize.first in 1..256L) {
                    beforeRequest()
                    mime = String(bytes.read(payloadStart, fSize.first.toInt()), Charsets.UTF_8).trim()
                }
                FILE_DATA -> {
                    dataOffset = payloadStart
                    dataSize = fSize.first
                }
            }
            pos = payloadEnd
        }
        if (dataOffset < 0L || dataSize <= 0L || !isFont(name, mime)) return null
        if (dataSize > BorrowSubtitleRules.maxFontBytes()) return null
        return BorrowSubtitleAttachment(name, mime, dataOffset, dataSize)
    }

    /**
     * Fetches every indexed cue block of [track], resolves variable cluster header lengths (5..12 B),
     * inflates zlib / restores stripped headers with hard caps, reconstructs SRT/ASS/WebVTT text,
     * and (for ASS/SSA) fetches referenced fonts and invokes [onFonts] before returning.
     */
    fun fetchTrack(
        bytes: BorrowBytes,
        index: BorrowSubtitleIndex,
        track: BorrowSubtitleTrack,
        stillAllowed: () -> Boolean = { true },
        beforeRequest: () -> Unit = {},
        onFonts: ((List<Pair<String, ByteArray>>) -> Unit)? = null,
    ): BorrowSubtitleResult {
        if (track.cues.isEmpty()) throw BorrowRefused("subtitle track is not indexed")
        if (index.durationMs <= 0L) throw BorrowRefused("unknown length")
        if (!stillAllowed()) throw BorrowStopped()

        val fileSize = index.fileSize
        // 1. Batch-read 12 bytes at each unique CueClusterPosition to get exact cluster header length (5..12 B).
        val uniqueClusters = track.cues.mapTo(sortedSetOf()) { it.clusterPos }.toList()
        val clusterPieces = uniqueClusters.map { pos ->
            if (pos < 0L || pos + 5 > fileSize) throw BorrowRefused("cluster offset out of bounds")
            BorrowPiece(pos, minOf(12L, fileSize - pos).toInt())
        }
        beforeRequest()
        val clusterHeads = bytes.read(clusterPieces)
        if (clusterHeads.size != clusterPieces.size) throw BorrowRefused("cluster headers incomplete")
        val clusterHeadLen = HashMap<Long, Int>(uniqueClusters.size)
        for (i in uniqueClusters.indices) {
            val h = clusterHeads[i]
            val cid = id(h, 0) ?: throw BorrowRefused("cluster header broken")
            if (cid.first != BorrowSubtitleRules.CLUSTER_MAGIC) throw BorrowRefused("cluster magic mismatch")
            val sz = size(h, cid.second) ?: throw BorrowRefused("cluster size broken")
            val headLen = cid.second + sz.second
            if (headLen !in 5..12 || headLen > h.size) throw BorrowRefused("cluster header broken")
            clusterHeadLen[uniqueClusters[i]] = headLen
        }

        // 2. Compute exact block offsets and fetch W=512 window per block (sorted, non-overlapping).
        val positioned = track.cues.map { cue ->
            val hLen = clusterHeadLen[cue.clusterPos] ?: throw BorrowRefused("missing cluster header")
            val blockPos = safeAdd(safeAdd(cue.clusterPos, hLen.toLong()), cue.relPos)
            if (blockPos >= fileSize) throw BorrowRefused("block offset out of bounds")
            cue to blockPos
        }.sortedBy { it.second }

        val uniqueBlockPositions = positioned.mapTo(sortedSetOf()) { it.second }.toList()
        val pass1Pieces = uniqueBlockPositions.map { pos ->
            BorrowPiece(pos, minOf(BorrowSubtitleRules.WINDOW.toLong(), fileSize - pos).toInt())
        }
        if (!stillAllowed()) throw BorrowStopped()
        beforeRequest()
        val pass1Data = bytes.read(pass1Pieces)
        if (pass1Data.size != pass1Pieces.size) throw BorrowRefused("subtitle blocks incomplete")

        val blockBytes = HashMap<Long, ByteArray>(uniqueBlockPositions.size)
        val needMore = ArrayList<Triple<Long, Int, Long>>() // (blockPos, alreadyHave, totalNeeded)
        for (i in uniqueBlockPositions.indices) {
            val pos = uniqueBlockPositions[i]
            val buf = pass1Data[i]
            val elId = id(buf, 0) ?: throw BorrowRefused("subtitle block broken")
            if (elId.first != BLOCK_GROUP && elId.first != SIMPLE_BLOCK) throw BorrowRefused("unexpected block id")
            val elSize = size(buf, elId.second) ?: throw BorrowRefused("subtitle block broken")
            if (elSize.first == UNKNOWN || elSize.first < 0L) throw BorrowRefused("subtitle block has no length")
            val total = elId.second + elSize.second + elSize.first
            if (total > BorrowSubtitleRules.MOST_BLOCK) throw BorrowRefused("subtitle block too large")
            if (safeAdd(pos, total) > fileSize) throw BorrowRefused("subtitle block out of bounds")
            if (total > buf.size) {
                needMore += Triple(pos, buf.size, total)
                blockBytes[pos] = buf
            } else {
                blockBytes[pos] = if (total.toInt() == buf.size) buf else buf.copyOf(total.toInt())
            }
        }

        // 3. Second pass for any blocks exceeding W=512.
        if (needMore.isNotEmpty()) {
            if (!stillAllowed()) throw BorrowStopped()
            val tailPieces = needMore.map { (pos, have, total) ->
                BorrowPiece(safeAdd(pos, have.toLong()), (total - have).toInt())
            }
            beforeRequest()
            val tails = bytes.read(tailPieces)
            if (tails.size != tailPieces.size) throw BorrowRefused("subtitle block tails incomplete")
            for (i in needMore.indices) {
                val (pos, have, total) = needMore[i]
                val first = blockBytes.getValue(pos)
                val tail = tails[i]
                if (first.size != have || have + tail.size != total.toInt()) throw BorrowRefused("subtitle block tail broken")
                blockBytes[pos] = first + tail
            }
        }

        // 4. Parse blocks into timed lines in presentation order.
        val lines = ArrayList<TimedLine>(positioned.size)
        for ((cue, pos) in positioned) {
            val raw = blockBytes[pos] ?: continue
            val line = parseSubtitleBlock(raw, track, cue, index.scale) ?: continue
            lines += line
        }
        lines.sortBy { it.startUs }

        // 5. Reconstruct whole-file text within MOST_SUB_FILE (10 MiB).
        val assembled = when (track.codecId) {
            "S_TEXT/UTF8" -> buildSrt(lines)
            "S_TEXT/WEBVTT" -> buildVtt(lines)
            "S_TEXT/ASS", "S_TEXT/SSA" -> buildAss(track.codecPrivate, lines)
            else -> throw BorrowRefused("unsupported subtitle codec")
        }
        val textBytes = assembled.toByteArray(Charsets.UTF_8)
        if (textBytes.size > BorrowSubtitleRules.MOST_SUB_FILE) throw BorrowRefused("subtitle file too large")

        // 6. For ASS/SSA, fetch fonts and post them BEFORE returning so libass registers them before activation.
        val fonts = ArrayList<Pair<String, ByteArray>>()
        if (BorrowSubtitleRules.isAssCodec(track.codecId) && onFonts != null && index.attachmentsAt >= 0L) {
            if (!stillAllowed()) throw BorrowStopped()
            val attachments = try {
                readAttachments(bytes, index, stillAllowed, beforeRequest)
            } catch (e: BorrowStopped) {
                throw e
            } catch (e: Exception) {
                Log.w(TAG, "font headers unreadable: ${BorrowLog.words(e)}")
                emptyList()
            }
            val selected = BorrowSubtitleRules.selectFonts(attachments, assembled)
            if (selected.isNotEmpty()) {
                if (!stillAllowed()) throw BorrowStopped()
                val fontPieces = selected.map { BorrowPiece(it.dataOffset, it.size.toInt()) }
                beforeRequest()
                val fontData = try {
                    bytes.read(fontPieces)
                } catch (e: BorrowStopped) {
                    throw e
                } catch (e: Exception) {
                    Log.w(TAG, "fonts unreadable: ${BorrowLog.words(e)}")
                    emptyList()
                }
                if (fontData.size == selected.size) {
                    for (i in selected.indices) fonts += selected[i].name to fontData[i]
                }
            }
            if (!stillAllowed()) throw BorrowStopped()
            if (fonts.isNotEmpty()) onFonts(fonts)
        }

        return BorrowSubtitleResult(textBytes, track.mime, fonts)
    }

    private class TimedLine(val startUs: Long, val endUs: Long, val text: String)

    private fun parseSubtitleBlock(raw: ByteArray, track: BorrowSubtitleTrack, cue: BorrowSubtitleCue, scale: Long): TimedLine? {
        val outerId = id(raw, 0) ?: throw BorrowRefused("subtitle block broken")
        val outerSize = size(raw, outerId.second) ?: throw BorrowRefused("subtitle block broken")
        val head = outerId.second + outerSize.second
        val end = head + outerSize.first.toInt()
        if (outerSize.first < 0L || end > raw.size) throw BorrowRefused("subtitle block broken")

        var blockFrom = -1
        var blockTo = -1
        var blockDurUs = -1L

        when (outerId.first) {
            SIMPLE_BLOCK -> {
                blockFrom = head
                blockTo = end
            }
            BLOCK_GROUP -> {
                for (child in parts(raw, head, end)) {
                    when (child.id) {
                        BLOCK -> { blockFrom = child.from; blockTo = child.to }
                        BLOCK_DURATION -> blockDurUs = scaledUs(uint(raw, child.from, child.to - child.from), scale)
                    }
                }
            }
            else -> throw BorrowRefused("unexpected block id")
        }
        if (blockFrom < 0 || blockTo <= blockFrom) return null

        val durUs = when {
            blockDurUs > 0L -> blockDurUs
            cue.durationUs > 0L -> cue.durationUs
            else -> return null // No BlockDuration and no CueDuration: drop cue cleanly.
        }

        val trackNo = size(raw, blockFrom) ?: throw BorrowRefused("subtitle track number broken")
        if (trackNo.first != track.number) return null
        val afterNum = blockFrom + trackNo.second
        if (afterNum + 3 > blockTo) throw BorrowRefused("subtitle block header too short")
        val flags = raw[afterNum + 2].toInt() and 0xFF
        if ((flags shr 1) and 3 != 0) throw BorrowRefused("laced subtitle block unsupported")
        val payload = raw.copyOfRange(afterNum + 3, blockTo)

        val decoded = when (track.compAlgo) {
            null -> payload
            3L -> {
                val prefix = track.compSettings ?: ByteArray(0)
                if (prefix.size.toLong() + payload.size > BorrowSubtitleRules.MOST_BLOCK) {
                    throw BorrowRefused("subtitle block too large")
                }
                prefix + payload
            }
            0L -> inflateBounded(payload, BorrowSubtitleRules.MOST_BLOCK)
            else -> throw BorrowRefused("unsupported subtitle compression")
        }

        var len = decoded.size
        while (len > 0 && decoded[len - 1] == 0.toByte()) len--
        val text = String(decoded, 0, len, Charsets.UTF_8)
        if (text.isEmpty()) return null
        return TimedLine(cue.timeUs, safeAdd(cue.timeUs, durUs), text)
    }

    /** Zlib inflate capped strictly at [maxBytes] to defeat zip bombs. */
    internal fun inflateBounded(data: ByteArray, maxBytes: Int): ByteArray {
        val inflater = Inflater(false)
        val out = ByteArrayOutputStream(minOf(data.size * 4 + 32, maxBytes))
        val buf = ByteArray(4096)
        try {
            inflater.setInput(data)
            while (!inflater.finished()) {
                val remaining = maxBytes - out.size()
                if (remaining <= 0) throw BorrowRefused("compressed block too large")
                val want = minOf(buf.size, remaining)
                val n = try {
                    inflater.inflate(buf, 0, want)
                } catch (e: DataFormatException) {
                    throw BorrowRefused("compressed block damaged")
                }
                if (n > 0) {
                    out.write(buf, 0, n)
                } else {
                    if (inflater.needsInput() || inflater.needsDictionary()) break
                }
            }
            // If inflater still has more uncompressed output past maxBytes, reject as bomb.
            if (!inflater.finished() && out.size() >= maxBytes) {
                val probe = ByteArray(1)
                val extra = try { inflater.inflate(probe, 0, 1) } catch (_: DataFormatException) { 0 }
                if (extra > 0) throw BorrowRefused("compressed block too large")
            }
            return out.toByteArray()
        } finally {
            inflater.end()
        }
    }

    private fun parseEncoding(b: ByteArray, coding: Part): Pair<Long?, ByteArray?>? {
        val one = parts(b, coding.from, coding.to).singleOrNull { it.id == 0x6240L } ?: return null
        val children = parts(b, one.from, one.to)
        // Refuse encrypted tracks (ContentEncType == 1).
        val encType = children.firstOrNull { it.id == 0x5033L }?.let { uint(b, it.from, it.to - it.from) } ?: 0L
        if (encType != 0L) return null
        val pack = children.firstOrNull { it.id == 0x5034L } ?: return null
        val say = parts(b, pack.from, pack.to)
        val algo = say.firstOrNull { it.id == 0x4254L }?.let { uint(b, it.from, it.to - it.from) } ?: 0L
        return when (algo) {
            0L -> 0L to null // zlib
            3L -> 3L to (say.firstOrNull { it.id == 0x4255L }?.let { b.copyOfRange(it.from, it.to) } ?: ByteArray(0))
            else -> null
        }
    }

    private fun float(b: ByteArray, p: Part): Double =
        if (p.to - p.from == 4) java.lang.Float.intBitsToFloat(uint(b, p.from, 4).toInt()).toDouble()
        else java.lang.Double.longBitsToDouble(uint(b, p.from, 8))

    private fun buildSrt(lines: List<TimedLine>): String = buildString {
        var idx = 1
        for (line in lines) {
            append(idx++).append('\n')
            append(fmtSrt(line.startUs)).append(" --> ").append(fmtSrt(line.endUs)).append('\n')
            append(line.text.trimEnd('\r', '\n')).append("\n\n")
            if (length > BorrowSubtitleRules.MOST_SUB_FILE) throw BorrowRefused("subtitle file too large")
        }
    }

    private fun buildVtt(lines: List<TimedLine>): String = buildString {
        append("WEBVTT\n\n")
        for (line in lines) {
            append(fmtVtt(line.startUs)).append(" --> ").append(fmtVtt(line.endUs)).append('\n')
            append(line.text.trimEnd('\r', '\n')).append("\n\n")
            if (length > BorrowSubtitleRules.MOST_SUB_FILE) throw BorrowRefused("subtitle file too large")
        }
    }

    private fun buildAss(codecPrivate: ByteArray, lines: List<TimedLine>): String = buildString {
        val rawHead = String(codecPrivate, Charsets.UTF_8).trimEnd('\u0000', '\r', '\n')
        val head = VeraSignStage.withColumns(rawHead)
        append(head).append('\n')
        for (line in lines) {
            val payload = line.text.trimEnd('\r', '\n')
            // MKV ASS block format: ReadOrder,Layer,Style,Name,MarginL,MarginR,MarginV,Effect,Text
            val firstComma = payload.indexOf(',')
            if (firstComma < 0) continue
            val afterOrder = payload.substring(firstComma + 1)
            val secondComma = afterOrder.indexOf(',')
            if (secondComma < 0) continue
            val layer = afterOrder.substring(0, secondComma)
            val rest = afterOrder.substring(secondComma + 1)
            append("Dialogue: ").append(layer).append(',')
                .append(fmtAss(line.startUs)).append(',')
                .append(fmtAss(line.endUs)).append(',')
                .append(rest).append('\n')
            if (length > BorrowSubtitleRules.MOST_SUB_FILE) throw BorrowRefused("subtitle file too large")
        }
    }

    private fun fmtSrt(us: Long): String {
        val totalMs = (us / 1000L).coerceAtLeast(0L)
        val ms = totalMs % 1000L
        val totalSec = totalMs / 1000L
        val s = totalSec % 60L
        val totalMin = totalSec / 60L
        val m = totalMin % 60L
        val h = totalMin / 60L
        return String.format(Locale.ROOT, "%02d:%02d:%02d,%03d", h, m, s, ms)
    }

    private fun fmtVtt(us: Long): String = fmtSrt(us).replace(',', '.')

    private fun fmtAss(us: Long): String {
        val totalCs = (us / 10_000L).coerceAtLeast(0L)
        val cs = totalCs % 100L
        val totalSec = totalCs / 100L
        val s = totalSec % 60L
        val totalMin = totalSec / 60L
        val m = totalMin % 60L
        val h = totalMin / 60L
        return String.format(Locale.ROOT, "%d:%02d:%02d.%02d", h, m, s, cs)
    }

    private class TrackDraft(
        val number: Long,
        val codecId: String,
        val mime: String,
        val lang: String,
        val label: String,
        val forced: Boolean,
        val isDefault: Boolean,
        val codecPrivate: ByteArray,
        val compAlgo: Long?,
        val compSettings: ByteArray?,
    )

    private const val TAG = "VeraBorrowSub"
}

/** Cached opened MKV header facts shared between B2 (`BorrowedAudio`) and C1 (`BorrowedSubtitles`). */
internal class BorrowedCopyIndex(
    val url: String,
    val headers: Map<String, String>,
    val key: String,
    val index: BorrowSubtitleIndex,
    val size: Long,
    val ledUrl: String?,
    val lastDispositions: List<String>,
)

/**
 * Android phone controller for C1 (subtitles and fonts borrowed from another MKV copy).
 * Lazy: nothing is probed until the viewer opens the Subtitles menu.
 * Reuses MKV headers B2 already opened, and opens at most [BorrowSubtitleRules.MAX_NEW_COPIES] new cached copies.
 */
@OptIn(UnstableApi::class)
class BorrowedSubtitles(
    private val host: PlayerHost,
    private val stream: JSONObject,
    val possible: Boolean,
    private val isBusy: () -> Boolean,
    private val videoDurationMs: () -> Long,
    private val onFound: (List<LateSubtitle>) -> Unit,
) {
    var looking by mutableStateOf(false)
        private set
    var getting by mutableStateOf<Set<String>>(emptySet())
        private set
    var failed by mutableStateOf<Set<String>>(emptySet())
        private set

    // Diagnostics (requests & bytes for last look and last tap; no URLs/tokens).
    val lookRequests = AtomicInteger(0)
    val lookBytes = AtomicLong(0L)
    val tapRequests = AtomicInteger(0)
    val tapBytes = AtomicLong(0L)

    private val scope = MainScope()
    private var lookJob: Job? = null
    private var looked = false
    @Volatile private var released = false

    private val sharedFromAudio = ConcurrentHashMap<String, BorrowedCopyIndex>()
    private val openedCopies = ConcurrentHashMap<String, BorrowedCopyIndex>()
    private val trackByUrl = ConcurrentHashMap<String, Pair<BorrowedCopyIndex, BorrowSubtitleTrack>>()
    private val loadedFiles = ConcurrentHashMap<String, VeraSubtitleFile>()
    private val failedUrls = ConcurrentHashMap.newKeySet<String>()
    private val blockedUrls = ConcurrentHashMap.newKeySet<String>()
    private val activeLinks = java.util.Collections.synchronizedSet(HashSet<BorrowLink>())

    /** Called by [BorrowedAudio] when it opens an MKV header so C1 reuses it with 0 extra requests. */
    fun rememberFromAudio(
        url: String,
        headers: Map<String, String>,
        index: BorrowSubtitleIndex,
        size: Long,
        ledUrl: String?,
        lastDispositions: List<String>,
    ) {
        if (released || !stillAllowed()) return
        sharedFromAudio[url] = BorrowedCopyIndex(url, headers, keyOf(url), index, size, ledUrl, lastDispositions)
    }

    fun isLoaded(url: String): Boolean = loadedFiles.containsKey(url)

    fun markFailed(url: String) {
        failedUrls += url
        host.activity.runOnUiThread {
            failed = failed + url
            getting = getting - url
        }
    }

    fun markShown(url: String) {
        failedUrls -= url
        host.activity.runOnUiThread {
            getting = getting - url
        }
    }

    /** Called ONLY when the viewer opens the Subtitles menu. */
    fun look() {
        if (!possible || released || looking || looked || !stillAllowed()) return
        looked = true
        looking = true
        lookJob = scope.launch(Dispatchers.IO) {
            try {
                if (isBusy()) {
                    // Don't compete with buffering or borrowed audio priming.
                    host.activity.runOnUiThread { looking = false }
                    looked = false
                    return@launch
                }
                val list = page("phone.veraSubtitleCopies") as? JSONArray ?: return@launch
                if (released || !stillAllowed()) return@launch
                val candidates = (0 until list.length()).mapNotNull { i ->
                    val o = list.optJSONObject(i) ?: return@mapNotNull null
                    val url = o.optString("url").takeIf { it.isNotEmpty() } ?: return@mapNotNull null
                    val hObj = o.optJSONObject("headers")
                    val headers = hObj?.keys()?.asSequence()?.associateWith(hObj::getString).orEmpty()
                    Triple(url, headers, o.optString("key").ifEmpty { keyOf(url) })
                }
                val videoMs = videoDurationMs()
                val offered = ArrayList<LateSubtitle>()
                val foundCopies = ArrayList<BorrowedCopyIndex>()

                // 1. Reuse any MKV headers B2 already opened (0 extra requests).
                val reusedUrls = HashSet<String>()
                for ((url, _, _) in candidates) {
                    val existing = sharedFromAudio[url] ?: openedCopies[url] ?: continue
                    if (existing.index.durationMs <= 0L) continue
                    val guard = guardFor()
                    if (!guard.permits(url) || !guard.permits(existing.ledUrl) || !existing.lastDispositions.all(guard::permitsDisposition)) {
                        blockedUrls += url
                        continue
                    }
                    reusedUrls += url
                    foundCopies += existing
                }

                // 2. Open at most MAX_NEW_COPIES copies that nobody opened yet.
                var newOpened = 0
                for ((url, headers, key) in candidates) {
                    if (url in reusedUrls || url in blockedUrls) continue
                    if (!BorrowSubtitleRules.mayProbeCopy(alreadyOpened = false, newOpenedSoFar = newOpened, menuOpened = true)) break
                    if (released || !stillAllowed() || isBusy()) break
                    val link = makeLink(url, headers) ?: continue
                    activeLinks += link
                    try {
                        val idx = BorrowSubtitleMkv.openIndex(link)
                        newOpened++
                        if (idx != null && idx.durationMs > 0L) {
                            val opened = BorrowedCopyIndex(url, headers, key, idx, link.size, link.ledUrl, link.lastDispositions)
                            openedCopies[url] = opened
                            foundCopies += opened
                        }
                    } catch (e: BorrowStopped) {
                        break
                    } catch (e: IOException) {
                        Log.i(TAG, "copy skipped: ${BorrowLog.words(e)}")
                    } catch (e: RuntimeException) {
                        Log.w(TAG, "copy skipped: ${BorrowLog.words(e)}")
                    } catch (e: OutOfMemoryError) {
                        Log.w(TAG, "copy too large for memory")
                    } finally {
                        lookRequests.addAndGet(link.requestCount)
                        lookBytes.addAndGet(link.byteCount)
                        activeLinks -= link
                        link.close()
                    }
                }

                if (released || !stillAllowed()) return@launch
                for (copy in foundCopies) {
                    val same = BorrowRules.sameLength(videoMs, copy.index.durationMs)
                    for (track in copy.index.tracks) {
                        val subUrl = BorrowSubtitleRules.urlFor(copy.key, track.number)
                        trackByUrl[subUrl] = copy to track
                        offered += LateSubtitle(
                            url = subUrl,
                            lang = track.lang,
                            label = track.label.ifEmpty { track.lang },
                            source = "copy",
                            start = false,
                            mimeType = track.mime,
                            sameLength = same,
                        )
                    }
                }
                if (offered.isNotEmpty()) {
                    host.activity.runOnUiThread {
                        if (!released && stillAllowed()) onFound(offered)
                    }
                }
            } finally {
                host.activity.runOnUiThread { looking = false }
            }
        }
    }

    /** Blocks on [VeraTextSwitch]'s background thread (or SubtitleSync's fetcher). */
    fun read(url: String, toShow: Boolean, signStage: VeraSignStage?, signLines: VeraSignLines): VeraSubtitleFile? {
        if (released || !stillAllowed()) return null
        loadedFiles[url]?.let { cached ->
            return cached
        }
        if (url in failedUrls) return null
        val (copy, track) = trackByUrl[url] ?: return null
        if (copy.url in blockedUrls) return null

        host.activity.runOnUiThread { getting = getting + url }
        val link = makeLink(copy.url, copy.headers, expects = copy.size) ?: run {
            markFailed(url)
            return null
        }
        activeLinks += link
        try {
            val result = BorrowSubtitleMkv.fetchTrack(
                bytes = link,
                index = copy.index,
                track = track,
                stillAllowed = { !released && stillAllowed() },
                beforeRequest = { waitIfBusy() },
                onFonts = if (toShow && signStage != null) { fonts ->
                    if (!released && stillAllowed()) {
                        for ((name, data) in fonts) signStage.font(name, data)
                    }
                } else null,
            )
            if (released || !stillAllowed()) return null
            val format = Format.Builder()
                .setSampleMimeType(result.mime)
                .setLanguage(track.lang.ifEmpty { null })
                .build()
            val file = VeraSubtitleFile.parse(
                result.bytes,
                format,
                VeraSubtitleClean.parserFactory(signs = true, lines = signLines.takeIf { toShow && signStage != null }),
            )
            if (released || !stillAllowed()) return null
            loadedFiles[url] = file
            markShown(url)
            return file
        } catch (e: BorrowStopped) {
            host.activity.runOnUiThread { getting = getting - url }
            return null
        } catch (e: IOException) {
            Log.i(TAG, "subtitle fetch failed: ${BorrowLog.words(e)}")
            markFailed(url)
            return null
        } catch (e: RuntimeException) {
            Log.w(TAG, "subtitle parse failed: ${BorrowLog.words(e)}")
            markFailed(url)
            return null
        } catch (e: OutOfMemoryError) {
            Log.w(TAG, "subtitle too large for memory")
            markFailed(url)
            return null
        } finally {
            tapRequests.addAndGet(link.requestCount)
            tapBytes.addAndGet(link.byteCount)
            activeLinks -= link
            link.close()
        }
    }

    fun release() {
        released = true
        lookJob?.cancel()
        lookJob = null
        scope.cancel()
        val toClose = synchronized(activeLinks) { activeLinks.toList().also { activeLinks.clear() } }
        toClose.forEach(BorrowLink::close)
        sharedFromAudio.clear()
        openedCopies.clear()
        trackByUrl.clear()
        loadedFiles.clear()
        failedUrls.clear()
        blockedUrls.clear()
    }

    private fun waitIfBusy() {
        var waited = 0L
        while (!released && isBusy() && waited < BUSY_WAIT_MS) {
            Thread.sleep(200L)
            waited += 200L
        }
        if (released || isBusy()) throw BorrowStopped()
    }

    private fun viewerMatches(): Boolean {
        val who = stream.optString("viewer")
        return who.isEmpty() || VeraSaved.stremio?.viewer?.value?.id == who
    }

    private fun stillAllowed(): Boolean = viewerMatches() && (!stream.optBoolean("veraAdultAllowed") ||
        VeraSaved.stremio?.veraAdultOn(stream.optString("viewer")) == true)

    private fun guardFor(): VeraMediaGuard = VeraMediaGuard(stream, ::stillAllowed)

    private fun makeLink(url: String, headers: Map<String, String>, expects: Long = -1L): BorrowLink? {
        val agent = "dxbi-tv/${BuildConfigVersion.name(host.activity)}"
        val place = url.toHttpUrlOrNull() ?: return null
        val http = VeraHttp.streamClientBuilder().connectTimeout(8, TimeUnit.SECONDS).readTimeout(12, TimeUnit.SECONDS)
            .addNetworkInterceptor(VeraStreamHeaderInterceptor(place, headers, agent))
        return BorrowLink(
            client = http,
            url = url,
            agent = agent,
            guard = guardFor(),
            onBlocked = { blockedUrls += url },
            expects = expects,
            reserve = BorrowPace.RESERVE,
        )
    }

    private suspend fun page(method: String): Any? {
        val what = JSONObject()
            .put("type", stream.optString("metaType"))
            .put("metaId", stream.optString("veraTitle"))
            .put("videoId", stream.optString("videoId"))
            .put("hash", stream.optString("hash"))
        val app = VeraSaved.stremio ?: return null
        val who = stream.optString("viewer")
        return if (who.isEmpty()) app.veraCall(method, what) else app.veraCallForViewer(who, method, what)
    }

    private fun keyOf(url: String): String = Integer.toHexString(url.hashCode())

    private companion object {
        const val TAG = "VeraBorrowSub"
        const val BUSY_WAIT_MS = 10_000L
    }
}
