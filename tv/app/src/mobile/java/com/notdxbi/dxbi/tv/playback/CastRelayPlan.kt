package com.notdxbi.dxbi.tv.playback

import java.net.Inet4Address
import java.util.Locale
import kotlin.math.ceil

/**
 * How a video is served to a cast device in parts (HLS), its picture as it is and its sound as AAC
 * (`CastRelaySpec.lean`): each part begins at one of the picture's keyframes ([cuts], microseconds), and what goes in a
 * part depends only on its time, so a seek and playing on give the same parts.
 */
class CastRelayPlan(val cuts: LongArray, val durationUs: Long) {
    init { require(cuts.isNotEmpty() && durationUs > cuts.last()) }

    val parts get() = cuts.size

    /** The part a time is in */
    fun part(timeUs: Long): Int {
        val found = cuts.binarySearch(timeUs)
        return (if (found >= 0) found else -found - 2).coerceAtLeast(0)
    }

    /** The part a keyframe begins or is in: an index can be a rounding away from the picture it points at */
    fun partOfKeyframe(timeUs: Long): Int = part(timeUs + INDEX_SLACK_US)

    /** The first [FRAME_SAMPLES]-sample frame of sound in a part. One past the last part: the video's end. */
    fun firstFrame(rate: Int, part: Int): Long {
        if (part <= 0) return 0
        val cut = if (part < cuts.size) cuts[part] else durationUs
        val frameTimesRate = FRAME_SAMPLES * 1_000_000L
        return (cut * rate + frameTimesRate - 1) / frameTimesRate
    }

    private fun lengthUs(part: Int) = (if (part + 1 < cuts.size) cuts[part + 1] else durationUs) - if (part == 0) 0 else cuts[part]

    fun playlist(): String = buildString {
        append("#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-PLAYLIST-TYPE:VOD\n#EXT-X-INDEPENDENT-SEGMENTS\n")
        append("#EXT-X-TARGETDURATION:").append(ceil(cuts.indices.maxOf(::lengthUs) / 1e6).toInt()).append('\n')
        append("#EXT-X-MAP:URI=\"").append(INIT).append("\"\n")
        for (part in cuts.indices) {
            append(String.format(Locale.US, "#EXTINF:%.6f,\n", lengthUs(part) / 1e6)).append(part).append(PART).append('\n')
        }
        append("#EXT-X-ENDLIST\n")
    }

    companion object {
        const val FRAME_SAMPLES = 1024
        const val MASTER = "cast.m3u8"
        const val LIST = "video.m3u8"
        const val INIT = "init.mp4"
        const val PART = ".m4s"
        private const val INDEX_SLACK_US = 2_000L

        /** What the TV is told first, so it needn't read a part to know the picture's and the sound's kinds */
        fun master(codecs: String, width: Int, height: Int, bitsPerSecond: Long): String =
            "#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-INDEPENDENT-SEGMENTS\n" +
                "#EXT-X-STREAM-INF:BANDWIDTH=${bitsPerSecond.coerceAtLeast(1)},CODECS=\"$codecs\",RESOLUTION=${width}x$height\n$LIST\n"

        /** The cuts among [keyframes] (in order) at least [gapUs] apart */
        fun cuts(keyframes: LongArray, gapUs: Long): LongArray {
            if (keyframes.isEmpty()) return keyframes
            val out = ArrayList<Long>(keyframes.size)
            for (key in keyframes) if (out.isEmpty() || out.last() + gapUs <= key) out += key
            return out.toLongArray()
        }

        /** Shorter parts for a bigger picture: a TV keeps whole ones in memory, and starts once it has the first */
        fun gapUs(bytes: Long, durationUs: Long): Long {
            if (bytes <= 0 || durationUs <= 0) return GAP_MAX_US
            return (PART_BYTES.toDouble() / bytes * durationUs).toLong().coerceIn(GAP_MIN_US, GAP_MAX_US)
        }

        private const val PART_BYTES = 12_000_000L
        private const val GAP_MIN_US = 2_000_000L
        private const val GAP_MAX_US = 6_000_000L

        /** Null when the index is no use: missing, or with less than one keyframe in [LONGEST_US] on average */
        fun of(keyframes: LongArray, durationUs: Long, bytes: Long): CastRelayPlan? {
            val inside = keyframes.filter { it in 0 until durationUs }.distinct().sorted().toLongArray()
            if (inside.isEmpty() || durationUs / inside.size > LONGEST_US) return null
            return CastRelayPlan(cuts(inside, gapUs(bytes, durationUs)), durationUs)
        }

        private const val LONGEST_US = 20_000_000L

        /** A sound track of the file: [kind] as [CastSound.ofTrack] says, [detail] as the phone's player shows it ("5.1 · Dolby Digital") */
        data class Track(val id: String, val language: String?, val label: String?, val main: Boolean, val kind: String, val detail: String = "")

        /** What the viewer chooses from */
        fun sounds(tracks: List<Track>): List<CastAudio> = tracks.mapIndexed { i, t ->
            CastAudio(t.id, PlayerTrackController.trackName(t.language, t.label, "Track ${i + 1}"), t.detail, t.language, chosen = false)
        }

        /** The track the viewer hears: the player's ([playing]), or by [languages] as the player picks one: of several in a language the file's main one */
        fun heard(tracks: List<Track>, playing: String?, languages: List<String>): Track? {
            tracks.firstOrNull { playing != null && it.id == playing }?.let { return it }
            val candidates = tracks.filterNot { PlayerTrackController.isCommentaryLabel(it.label) }.ifEmpty { tracks }
            fun main(of: List<Track>) = of.firstOrNull { it.main } ?: of.firstOrNull()
            for (language in languages) main(candidates.filter { VeraSubtitles.sameLanguage(it.language, language) })?.let { return it }
            return main(candidates)
        }

        /**
         * The track a TV plays by itself. Google's receiver (Chromium's ffmpeg_demuxer.cc) goes by the file's main one in an MP4 only,
         * and starts an MKV's first. (media3's MP4 reader doesn't tell which is the main one yet: there it's the first too.)
         */
        fun tvs(tracks: List<Track>, container: String?): Track? =
            (if (container == "video/mp4") tracks.firstOrNull { it.main } else null) ?: tracks.firstOrNull()

        /**
         * Whether the file is opened first: its only sound isn't known to play on every TV, or ([asksLanguage]) the viewer has
         * languages for it, and only the stream's name was read, which doesn't tell what the TV would start with.
         */
        fun look(said: String, asksLanguage: Boolean): Boolean = said != CastSound.PLAIN || asksLanguage

        /** Whether the phone sends the sound: the TV may stay silent for it, or would play another one of the file */
        fun convert(heard: Track?, tvs: Track?): Boolean =
            CastSound.risky(heard?.kind) || CastSound.risky(tvs?.kind) || heard != null && heard.id != tvs?.id

        private val WIFI_PREFIXES = listOf("wlan", "swlan", "eth", "ap")
        private val VPN_PREFIXES = listOf("tun", "tap", "wg", "tailscale", "ppp", "utun", "ipsec")

        /** Whether a network interface may serve a cast on the local LAN (never loopback, VPN or Tailscale). */
        fun usableInterface(name: String?, isUp: Boolean, isLoopback: Boolean, isPointToPoint: Boolean): Boolean {
            if (!isUp || isLoopback || isPointToPoint) return false
            val lower = name.orEmpty().lowercase(Locale.ROOT)
            return VPN_PREFIXES.none { lower.startsWith(it) }
        }

        /** Wi-Fi/Ethernet interfaces rank ahead of cellular interfaces when the TV's address is unknown. */
        fun interfacePriority(name: String?): Int {
            val lower = name.orEmpty().lowercase(Locale.ROOT)
            return if (WIFI_PREFIXES.any { lower.startsWith(it) }) 0 else 1
        }

        /** This phone's address on the TV's network: the one most like the TV's own */
        fun address(mine: List<Pair<Inet4Address, Int>>, tv: Inet4Address?): Inet4Address? {
            fun bits(a: Inet4Address) = a.address.fold(0) { all, b -> (all shl 8) or (b.toInt() and 0xff) }
            if (tv != null) mine.firstOrNull { (a, prefix) ->
                prefix in 1..32 && (bits(a) xor bits(tv)) ushr (32 - prefix) == 0
            }?.let { return it.first }
            return mine.firstOrNull { it.first.isSiteLocalAddress }?.first
        }
    }
}
