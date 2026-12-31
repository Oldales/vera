package com.notdxbi.dxbi.tv.playback

import com.notdxbi.dxbi.tv.Segment
import com.notdxbi.dxbi.tv.phone.Details
import com.notdxbi.dxbi.tv.veraMergeSkips
import com.notdxbi.dxbi.tv.veraStreamNow
import com.notdxbi.dxbi.tv.veraValidSegments
import org.json.JSONArray
import org.json.JSONObject

/** What there is around a video on the TV. All of it can still change while the video plays: the page looks it up meanwhile. */
data class CastExtras(
    private val segments: List<Segment> = emptyList(),
    /** Those of [segments] that better times replace (`veraMergeSkips`) */
    private val gapTypes: Set<String> = emptySet(),
    val next: CastNext? = null,
    val streams: List<VeraQuality> = emptyList(),
    val audio: List<CastAudio> = emptyList(),
) {
    /** The parts that can be skipped. None before the TV says how long the video is: that's what they're checked against. */
    fun skips(durationMs: Long): List<CastSkip> = veraValidSegments(segments, durationMs).map {
        CastSkip(it.type, (it.start * 1000).toLong(), if (it.end < 0) durationMs else (it.end * 1000).toLong())
    }

    /** Where the credits begin, as the phone's player tells the page (PlayerActivity's report): 0 when it isn't known */
    fun creditsAtSec(durationMs: Long): Double =
        veraValidSegments(segments, durationMs).filter { it.type == "credits" && it.start > 0.0 }.minOfOrNull { it.start } ?: 0.0

    /** What the page or the phone found out meanwhile, as the player's own commands say it (`PlayerActivity.control`) */
    fun heard(command: JSONObject): CastExtras = when (command.optString("cmd")) {
        "skips" -> {
            val fromGaps = command.optString("source") == "stremio"
            veraMergeSkips(segments, gapTypes, segmentsOf(command.optJSONArray("list")), fromGaps)
                ?.let { (merged, types) -> copy(segments = merged, gapTypes = if (fromGaps) gapTypes + types else gapTypes - types) } ?: this
        }
        "next" -> copy(next = nextOf(command.optJSONObject("next")))
        else -> this
    }

    /**
     * What the phone's player goes on with when the video comes back: the [stream] it was cast with, at [placeMs] and with the
     * subtitles ([choice]) as the TV had them. [load]: the number of its last load, for the next one on a TV to be above it.
     */
    fun forPhone(stream: JSONObject, placeMs: Long, choice: CastChoice, load: Int): JSONObject =
        // (the player looks for the times that better ones replace itself)
        veraStreamNow(stream, emptyList(), stream.optJSONObject("next"), segments.filter { it.type !in gapTypes })
            .put("startMs", placeMs).put("veraCastLoad", load)
            .put("veraHandoffSubtitlesOff", choice.subtitle == null)
            .put("veraHandoffSubtitleUrl", choice.file.orEmpty())
            .put("veraHandoffSubtitleDelayMs", choice.timing.lateAt(placeMs))
            .apply { listOf("veraTarget", "veraCastAuto").forEach(::remove) }

    /** The TV plays [sound] of them, or is about to */
    fun playing(sound: String?) = copy(audio = audio.map { it.copy(chosen = it.id == sound) })

    /** What the title page knows of the next episode and the page doesn't hand over: its length and what happens in it */
    fun told(page: Details?): CastExtras {
        val known = next ?: return this
        val video = page?.videos?.firstOrNull { listOfNotNull(it.season?.let { s -> "S$s" }, it.episode?.let { e -> "E$e" }).joinToString(" · ") == known.episode }
            ?: return this
        return copy(next = known.copy(facts = page.title?.runtime.orEmpty(), about = video.overview.orEmpty()))
    }

    companion object {
        /** What the page handed over with the video */
        fun of(stream: JSONObject) = CastExtras(
            segments = segmentsOf(stream.optJSONArray("skips")),
            next = nextOf(stream.optJSONObject("next")),
            streams = VeraQualities.parse(tvRows(stream)).filter { it.castable || it.current },
        )

        /** "veraTvQualities": the Quality rows by what a TV shows. The phone's own, "qualities", when the page sent none */
        private fun tvRows(stream: JSONObject) = stream.optJSONArray("veraTvQualities")?.let { JSONObject().put("qualities", it) } ?: stream

        private fun segmentsOf(list: JSONArray?): List<Segment> =
            list?.let { a -> (0 until a.length()).mapNotNull(a::optJSONObject) }.orEmpty()
                .filter { it.optString("type") in setOf("intro", "recap", "credits") }
                .map { Segment(it.optString("type"), it.optDouble("start", 0.0), if (it.isNull("end")) -1.0 else it.optDouble("end", -1.0)) }

        private val EPISODE = Regex("^((?:S\\d+ · )?E\\d+)(?: · (.*))?$", RegexOption.DOT_MATCHES_ALL)

        /** The page gives the episode and its name in one: "S1 · E4 · The Fourth" (payload.js's nextTitle) */
        private fun nextOf(next: JSONObject?): CastNext? {
            if (next == null) return null
            val said = next.optString("title").trim()
            val art = next.optString("thumbnail").takeIf { it.startsWith("http") }
            val found = EPISODE.find(said) ?: return CastNext(said.ifEmpty { "Next episode" }, "", art)
            return CastNext(found.groupValues[2].ifEmpty { "Next episode" }, found.groupValues[1], art)
        }
    }
}
