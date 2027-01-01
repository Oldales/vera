package com.notdxbi.dxbi.tv.playback

import java.io.IOException
import java.util.Locale

/**
 * The addon sent a small clip that says why there's no video ("downloading", "limit reached"), instead of the video.
 * Told as a failed load, so the page goes on as for any stream that fails: never as a video that played to its end.
 */
internal class VeraStandIn(val why: Why) : IOException("a notice clip instead of the video") {
    /**
     * [words] follow "That stream didn't play: " in a toast, which shows two lines: 32 letters at most. No status numbers
     * or "not found" in them: the page reads those as a link that's gone for good
     */
    enum class Why(val words: String) {
        DOWNLOADING("your debrid hasn't got it yet"),
        LIMIT("your debrid is at its limit"),
        ACCOUNT("your debrid refused your account"),
        BLOCKED("your debrid may not play it"),
        UNKNOWN("its addon only sent a notice"),
    }

    /** The rules, without anything of Android or the player in them (StandInSpec.lean, VeraStandInTest) */
    companion object {
        private const val MIB = 1_048_576L
        private const val LONGEST_CLIP_MS = 180_000L
        private const val SHORTEST_TITLE_SEC = 600L

        // (route-health.js' own patterns)
        private val HLS = Regex("^\\s*#EXTM3U")
        private val DASH = Regex("<(?:[\\w-]+:)?MPD[\\s>]")

        /**
         * The link check's rule (verdict in route-health.js). [total]: the server's, 0 or less when it doesn't say; [listed]: the
         * addon's. [start]: the file's first words, only asked for when it's that small (a playlist may come without its type)
         */
        fun bySize(total: Long, listed: Long, titled: Boolean, contentType: String?, start: () -> String): Boolean {
            if (total <= 0L || !(titled || listed > 0L) || smallAndReal(contentType)) return false
            if (total >= if (listed > 0L) minOf(20L * MIB, listed / 2) else 2L * MIB) return false
            val head = start()
            return !HLS.containsMatchIn(head) && !DASH.containsMatchIn(head)
        }

        /** Only for a file whose size isn't known. [runtimeSec]: the title's own, 0 when it isn't known */
        fun byLength(sizeKnown: Boolean, durationMs: Long, runtimeSec: Long): Boolean =
            !sizeKnown && durationMs in 1L..LONGEST_CLIP_MS && runtimeSec >= SHORTEST_TITLE_SEC && durationMs * 4 <= runtimeSec * 1000

        private fun smallAndReal(contentType: String?): Boolean {
            val type = contentType.orEmpty().lowercase(Locale.US)
            return type.startsWith("audio/") || type.startsWith("text/") ||
                listOf("mpegurl", "dash+xml", "ms-sstr", "json", "application/xml").any { it in type }
        }

        /** What the clip says, by the name of the file the link led to. Many addons serve it under the link's own: UNKNOWN */
        fun whyOf(path: String?): Why {
            val name = path.orEmpty().substringBefore('?').substringAfterLast('/').lowercase(Locale.US)
            if (!name.endsWith(".mp4")) return Why.UNKNOWN
            fun has(vararg words: String) = words.any { it in name }
            val status = name.removeSuffix(".mp4")
            return when {
                has("downloading", "not_cached", "not_downloaded") -> Why.DOWNLOADING
                status == "429" || has("limit", "too_many", "queue_full") -> Why.LIMIT
                status == "451" || has("legal_reasons", "infring") -> Why.BLOCKED
                status == "401" || status == "403" || has("payment_required", "premium", "failed_access", "blocked_access", "invalid_token", "invalid_credentials") -> Why.ACCOUNT
                else -> Why.UNKNOWN
            }
        }

        /** The clip [error] is about, if it is */
        fun of(error: Throwable?): VeraStandIn? =
            generateSequence(error) { e -> e.cause?.takeIf { it !== e } }.take(10).firstNotNullOfOrNull { it as? VeraStandIn }
    }
}

/**
 * One playback's answers to its own link. Each is looked at, not only the first: after a lost connection the link may have only
 * a clip left. [listedBytes], [runtimeSec]: 0 when not known.
 */
internal class VeraStandInAnswers(private val listedBytes: Long, private val titled: Boolean, private val runtimeSec: Long) {
    // (the newest answer said how big the file is)
    @Volatile private var sizeTold = false

    /** True when the answer is a notice clip. [total]: the whole file's size, 0 or less when the server doesn't say */
    fun clip(total: Long, contentType: String?, start: () -> String): Boolean {
        if (VeraStandIn.bySize(total, listedBytes, titled, contentType, start)) return true
        sizeTold = total > 0L
        return false
    }

    fun clipByLength(durationMs: Long): Boolean = VeraStandIn.byLength(sizeTold, durationMs, runtimeSec)
}
