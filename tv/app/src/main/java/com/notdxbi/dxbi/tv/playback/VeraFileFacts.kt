package com.notdxbi.dxbi.tv.playback

import android.content.Context
import android.util.Log
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import java.io.File
import java.security.SecureRandom
import java.util.Locale
import java.util.concurrent.Executors
import javax.crypto.Mac
import javax.crypto.spec.SecretKeySpec
import org.json.JSONArray
import org.json.JSONObject

/**
 * Private, device-only cache of technical file facts learned from files actually played or opened
 * (zero extra HTTP requests). Stored in `noBackupFilesDir/vera-file-facts.json`, excluded from
 * backups, sync, logs, and crash reports. Keys are HMAC-SHA256 digests under a random per-device
 * salt that is regenerated on sign-out, account switch, or "Delete my data".
 *
 * Only stores duration, audio track specs, Dolby Vision profile, byte size, range capability,
 * optional measured req/s*100, and a UTC-day-rounded timestamp. Never stores titles, URLs, hosts,
 * filenames, viewer IDs, adult flags, or time of day. Titles not proven `"clean"` by the 18+
 * verdict are never recorded (`FileFactsSpec.lean`).
 */
object VeraFileFacts {
    private const val TAG = "VeraFileFacts"
    const val FILE_NAME = "vera-file-facts.json"
    const val MAX_ENTRIES = 500
    const val MAX_DISK_BYTES = 128 * 1024
    const val TTL_SEC = 30L * 86_400L
    const val MAX_AUDIO_TRACKS = 16

    const val RANGE_UNKNOWN = 0
    const val RANGE_MULTIPART = 1
    const val RANGE_SINGLE = 2

    data class Fact(
        val durationMs: Long,
        val audio: List<String>,
        val dvProfile: Int,
        val sizeBytes: Long,
        val rangeMode: Int,
        val reqPerSecX100: Int = 0,
        val dayEpochSec: Long,
    )

    private val lock = Any()
    private val writer = Executors.newSingleThreadExecutor { r ->
        Thread(r, "vera-file-facts").apply { isDaemon = true }
    }
    private val HEX = Regex("^[0-9a-f]{40}$")
    private val OS_HASH = Regex("^[0-9a-f]{16}$")
    private val SAFE_AUDIO = Regex("^[a-z0-9]{1,8}:[0-9]{1,2}:[a-z0-9]{1,8}$")
    private val DV_PROFILE = Regex("^(?:dv(?:he|h1|av|a1|c1)|dav1)\\.(\\d{2})", RegexOption.IGNORE_CASE)

    private var file: File? = null
    private var loaded = false
    private var salt: ByteArray? = null
    private var generation = 0L
    private val entries = LinkedHashMap<String, Fact>(64, 0.75f, true)

    private fun fileOf(context: Context): File = File(context.applicationContext.noBackupFilesDir, FILE_NAME)

    /** UTC day-rounded epoch seconds so no time-of-day is stored. */
    fun dayRoundSec(nowMs: Long = System.currentTimeMillis()): Long =
        ((nowMs / 1000L).coerceAtLeast(0L) / 86_400L) * 86_400L

    /** Verdict-based guard: only a proven `"clean"` title with no adult flags may ever be recorded. */
    fun mayRecord(veraAdult: String?, veraAdultAllowed: Boolean, veraAdultTitle: String?): Boolean =
        veraAdult == "clean" && !veraAdultAllowed && veraAdultTitle.isNullOrEmpty()

    fun mayRecord(stream: JSONObject): Boolean =
        mayRecord(
            stream.optString("veraAdult").ifEmpty { null },
            stream.opt("veraAdultAllowed") == true,
            stream.optString("veraAdultTitle").ifEmpty { null },
        )

    /** Canonical identity string from torrent hash + file index + size, or null if unavailable. [service]: of its copy at one server. */
    fun idForTorrent(infoHash: String?, fileIdx: Int, sizeBytes: Long, service: String = ""): String? {
        val h = infoHash?.trim()?.lowercase(Locale.ROOT).orEmpty()
        if (!HEX.matches(h) || fileIdx < 0 || sizeBytes <= 0L) return null
        return "ih:$h:$fileIdx:$sizeBytes" + if (service.isEmpty()) "" else "@$service"
    }

    /** Canonical identity string from OpenSubtitles hash + size, or null if unavailable. */
    fun idForOsHash(osHash: String?, sizeBytes: Long): String? {
        val h = osHash?.trim()?.lowercase(Locale.ROOT).orEmpty()
        if (!OS_HASH.matches(h) || sizeBytes <= 0L) return null
        return "os:$h:$sizeBytes"
    }

    /** Parse Dolby Vision profile number from a codec string (0 if absent). */
    fun dvProfileOf(codecs: String?): Int {
        if (codecs.isNullOrBlank()) return 0
        val m = DV_PROFILE.find(codecs.trim()) ?: return 0
        return m.groupValues[1].toIntOrNull() ?: 0
    }

    /** Short technical codec name for local audio summaries. */
    fun shortCodec(mime: String?): String = when (mime) {
        MimeTypes.AUDIO_AC3 -> "ac3"
        MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC -> "eac3"
        MimeTypes.AUDIO_AAC -> "aac"
        MimeTypes.AUDIO_OPUS -> "opus"
        MimeTypes.AUDIO_VORBIS -> "vorbis"
        MimeTypes.AUDIO_FLAC -> "flac"
        MimeTypes.AUDIO_ALAC -> "alac"
        MimeTypes.AUDIO_DTS -> "dts"
        MimeTypes.AUDIO_DTS_HD -> "dtshd"
        MimeTypes.AUDIO_TRUEHD -> "truehd"
        MimeTypes.AUDIO_MPEG, MimeTypes.AUDIO_MPEG_L1, MimeTypes.AUDIO_MPEG_L2 -> "mp3"
        MimeTypes.AUDIO_AC4 -> "ac4"
        else -> "oth"
    }

    /** Format playable audio tracks as `spoken3:channels:shortCodec` (max [MAX_AUDIO_TRACKS]). */
    fun audioSummaryOf(formats: List<Format>): List<String> =
        formats.asSequence()
            .map { f ->
                val lang = VeraSubtitleStart.spoken(f.language).ifEmpty { "und" }.take(8).lowercase(Locale.ROOT)
                    .filter { it in 'a'..'z' || it in '0'..'9' }.ifEmpty { "und" }
                val ch = f.channelCount.coerceIn(0, 32)
                "$lang:$ch:${shortCodec(f.sampleMimeType)}"
            }
            .filter { SAFE_AUDIO.matches(it) }
            .distinct()
            .take(MAX_AUDIO_TRACKS)
            .toList()

    /** Taken when a playback begins: what it learns is only kept while nothing was wiped since. Reads no file. */
    fun captureGeneration(): Long = synchronized(lock) { generation }

    /** Lookup fact by canonical id and expected size. Drops and returns null on size mismatch or expiry. */
    fun get(context: Context, canonicalId: String, sizeBytes: Long, nowMs: Long = System.currentTimeMillis()): Fact? =
        get(fileOf(context), canonicalId, sizeBytes, nowMs)

    fun get(target: File, canonicalId: String, sizeBytes: Long, nowMs: Long = System.currentTimeMillis()): Fact? {
        if (canonicalId.isEmpty() || sizeBytes <= 0L) return null
        val today = dayRoundSec(nowMs)
        return synchronized(lock) {
            bindLocked(target)
            val key = hmacKeyLocked(canonicalId)
            val fact = entries[key] ?: return@synchronized null
            if (fact.dayEpochSec + TTL_SEC < today || fact.sizeBytes != sizeBytes) {
                entries.remove(key)
                persistLocked(target)
                return@synchronized null
            }
            fact
        }
    }

    /** Record a fact synchronously (for tests or background callers). Respects [capturedGen] and [mayRecord]. */
    fun put(
        target: File,
        canonicalId: String,
        fact: Fact,
        veraAdult: String?,
        veraAdultAllowed: Boolean,
        veraAdultTitle: String?,
        capturedGen: Long? = null,
        nowMs: Long = System.currentTimeMillis(),
    ): Boolean {
        if (canonicalId.isEmpty() || fact.sizeBytes <= 0L) return false
        if (!mayRecord(veraAdult, veraAdultAllowed, veraAdultTitle)) return false
        val today = dayRoundSec(nowMs)
        val cleanAudio = fact.audio.asSequence().filter { SAFE_AUDIO.matches(it) }.distinct().take(MAX_AUDIO_TRACKS).toList()
        val stored = fact.copy(
            durationMs = fact.durationMs.coerceAtLeast(0L),
            audio = cleanAudio,
            dvProfile = fact.dvProfile.coerceIn(0, 99),
            rangeMode = fact.rangeMode.coerceIn(RANGE_UNKNOWN, RANGE_SINGLE),
            reqPerSecX100 = fact.reqPerSecX100.coerceIn(0, 100_000),
            dayEpochSec = today,
        )
        return synchronized(lock) {
            if (capturedGen != null && capturedGen != generation) return@synchronized false
            bindLocked(target)
            if (capturedGen != null && capturedGen != generation) return@synchronized false
            pruneExpiredLocked(today)
            val key = hmacKeyLocked(canonicalId)
            entries[key] = stored
            trimToLimitsLocked()
            persistLocked(target)
            true
        }
    }

    /** Record a fact on a background thread, unless [clearAll] ran since [gen] ([captureGeneration]). */
    fun putAsync(
        context: Context,
        stream: JSONObject,
        canonicalId: String,
        fact: Fact,
        gen: Long,
    ) {
        if (!mayRecord(stream) || canonicalId.isEmpty() || fact.sizeBytes <= 0L) return
        val target = fileOf(context)
        val veraAdult = stream.optString("veraAdult").ifEmpty { null }
        val allowedFlag = stream.opt("veraAdultAllowed") == true
        val adultTitle = stream.optString("veraAdultTitle").ifEmpty { null }
        writer.execute { put(target, canonicalId, fact, veraAdult, allowedFlag, adultTitle, gen) }
    }

    /** After what [putAsync] was asked to write before: the 18+ check said no to this file later */
    fun removeAsync(context: Context, canonicalId: String) {
        val target = fileOf(context)
        writer.execute { remove(target, canonicalId) }
    }

    /** Drop a specific wrong fact from disk and memory. */
    fun remove(context: Context, canonicalId: String) = remove(fileOf(context), canonicalId)

    fun remove(target: File, canonicalId: String) {
        if (canonicalId.isEmpty()) return
        synchronized(lock) {
            bindLocked(target)
            val key = hmacKeyLocked(canonicalId)
            if (entries.remove(key) != null) persistLocked(target)
        }
    }

    /** Clear all cached facts immediately, bump generation to invalidate in-flight writes, and delete the file. */
    fun clearAll(context: Context) = clearAll(fileOf(context))

    fun clearAll(target: File) {
        synchronized(lock) {
            file = target
            loaded = true
            generation++
            entries.clear()
            salt = null
            for (f in listOf(File(target.parentFile, "$FILE_NAME.tmp"), target)) wipe(f)
        }
    }

    /** One that can't be deleted is emptied at least */
    private fun wipe(f: File) {
        if (f.delete() || !f.exists()) return
        try { f.writeText("") } catch (e: java.io.IOException) { Log.w(TAG, "not wiped: ${e.javaClass.simpleName}") }
    }

    internal fun entryCount(target: File): Int = synchronized(lock) {
        bindLocked(target)
        entries.size
    }

    private fun bindLocked(target: File) {
        if (file?.absolutePath != target.absolutePath) {
            file = target
            loaded = false
            entries.clear()
            salt = null
        }
        if (!loaded) loadLocked(target)
    }

    private fun loadLocked(target: File) {
        loaded = true
        entries.clear()
        salt = null
        if (!target.exists()) {
            salt = newSalt()
            return
        }
        try {
            if (target.length() > MAX_DISK_BYTES * 2) throw IllegalArgumentException("too large")
            val text = target.readText(Charsets.UTF_8)
            val root = JSONObject(text)
            if (root.optInt("v", 0) != 1) throw IllegalArgumentException("bad version")
            val saltHex = root.optString("s")
            val parsedSalt = hexToBytes(saltHex) ?: throw IllegalArgumentException("bad salt")
            if (parsedSalt.size != 16) throw IllegalArgumentException("bad salt length")
            val obj = root.optJSONObject("e") ?: throw IllegalArgumentException("bad entries")
            val today = dayRoundSec()
            val it = obj.keys()
            while (it.hasNext()) {
                val k = it.next()
                if (k.length != 32 || !k.all { ch -> ch in '0'..'9' || ch in 'a'..'f' }) continue
                val o = obj.optJSONObject(k) ?: continue
                val sz = o.optLong("sz", 0L)
                val t = o.optLong("t", 0L)
                if (sz <= 0L || t <= 0L || t > today + 86_400L || t + TTL_SEC < today) continue
                val audioArr = o.optJSONArray("a")
                val audio = ArrayList<String>()
                if (audioArr != null) {
                    for (i in 0 until minOf(audioArr.length(), MAX_AUDIO_TRACKS)) {
                        val a = audioArr.optString(i)
                        if (SAFE_AUDIO.matches(a)) audio += a
                    }
                }
                entries[k] = Fact(
                    durationMs = o.optLong("d", 0L).coerceAtLeast(0L),
                    audio = audio,
                    dvProfile = o.optInt("dv", 0).coerceIn(0, 99),
                    sizeBytes = sz,
                    rangeMode = o.optInt("sr", RANGE_UNKNOWN).coerceIn(RANGE_UNKNOWN, RANGE_SINGLE),
                    reqPerSecX100 = o.optInt("rs", 0).coerceIn(0, 100_000),
                    dayEpochSec = (t / 86_400L) * 86_400L,
                )
            }
            salt = parsedSalt
            trimToLimitsLocked()
        } catch (e: Exception) {
            // Corrupt or incompatible file: delete and start empty.
            Log.w(TAG, "file facts start empty: ${e.javaClass.simpleName}")
            entries.clear()
            salt = newSalt()
            wipe(target)
        }
    }

    private fun pruneExpiredLocked(today: Long) {
        val it = entries.entries.iterator()
        while (it.hasNext()) {
            val f = it.next().value
            if (f.dayEpochSec + TTL_SEC < today) it.remove()
        }
    }

    private fun trimToLimitsLocked() {
        while (entries.size > MAX_ENTRIES) {
            val oldest = entries.entries.minByOrNull { it.value.dayEpochSec }?.key ?: entries.keys.first()
            entries.remove(oldest)
        }
        while (entries.isNotEmpty() && serializeLocked().toByteArray(Charsets.UTF_8).size > MAX_DISK_BYTES) {
            val oldest = entries.entries.minByOrNull { it.value.dayEpochSec }?.key ?: entries.keys.first()
            entries.remove(oldest)
        }
    }

    private fun serializeLocked(): String {
        val s = salt ?: newSalt().also { salt = it }
        val e = JSONObject()
        for ((k, f) in entries) {
            val arr = JSONArray()
            for (a in f.audio) arr.put(a)
            val o = JSONObject()
                .put("d", f.durationMs)
                .put("a", arr)
                .put("dv", f.dvProfile)
                .put("sz", f.sizeBytes)
                .put("sr", f.rangeMode)
                .put("t", f.dayEpochSec)
            if (f.reqPerSecX100 > 0) o.put("rs", f.reqPerSecX100)
            e.put(k, o)
        }
        return JSONObject()
            .put("v", 1)
            .put("s", bytesToHex(s))
            .put("e", e)
            .toString()
    }

    private fun persistLocked(target: File) {
        try {
            target.parentFile?.mkdirs()
            val payload = serializeLocked()
            val tmp = File(target.parentFile, "$FILE_NAME.tmp")
            tmp.writeText(payload, Charsets.UTF_8)
            if (!tmp.renameTo(target)) {
                target.writeText(payload, Charsets.UTF_8)
                tmp.delete()
            }
        } catch (e: java.io.IOException) {
            // (they only save work: playback goes on without)
            Log.w(TAG, "file facts not saved: ${e.javaClass.simpleName}")
        }
    }

    private fun hmacKeyLocked(canonicalId: String): String {
        val s = salt ?: newSalt().also { salt = it }
        val mac = Mac.getInstance("HmacSHA256")
        mac.init(SecretKeySpec(s, "HmacSHA256"))
        val digest = mac.doFinal(canonicalId.toByteArray(Charsets.UTF_8))
        return bytesToHex(digest).substring(0, 32)
    }

    private fun newSalt(): ByteArray = ByteArray(16).also { SecureRandom().nextBytes(it) }

    private fun bytesToHex(bytes: ByteArray): String = buildString(bytes.size * 2) {
        for (b in bytes) {
            val v = b.toInt() and 0xFF
            append("0123456789abcdef"[v ushr 4])
            append("0123456789abcdef"[v and 0x0F])
        }
    }

    private fun hexToBytes(hex: String): ByteArray? {
        if (hex.isEmpty() || hex.length % 2 != 0) return null
        val out = ByteArray(hex.length / 2)
        for (i in out.indices) {
            val hi = Character.digit(hex[i * 2], 16)
            val lo = Character.digit(hex[i * 2 + 1], 16)
            if (hi < 0 || lo < 0) return null
            out[i] = ((hi shl 4) or lo).toByte()
        }
        return out
    }
}
