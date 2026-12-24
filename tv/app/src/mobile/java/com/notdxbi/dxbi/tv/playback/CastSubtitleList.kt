package com.notdxbi.dxbi.tv.playback

import java.util.Locale
import org.json.JSONArray
import org.json.JSONObject

/** The subtitles there are to choose for a video on the TV */
object CastSubtitleList {
    /** Those the page handed over, and what came later ([add]) */
    fun of(stream: JSONObject): List<CastSubtitle> =
        stream.optJSONArray("subtitles")?.let { list -> (0 until list.length()).mapNotNull(list::optJSONObject) }.orEmpty()
            .map { subtitle(it.optString("url"), it.optString("lang"), it.optString("label"), VeraSubtitles.lateSource(it.optString("source", "addon"))) }
            .filter { it.url.isNotEmpty() }.distinctBy { it.url }

    /** Those of [more] that [stream] doesn't have yet go into it: what is made of it later has them too. The answer is only them. */
    fun add(stream: JSONObject, more: JSONArray?): List<JSONObject> {
        val all = stream.optJSONArray("subtitles") ?: JSONArray().also { stream.put("subtitles", it) }
        val have = (0 until all.length()).mapNotNull(all::optJSONObject).mapTo(HashSet()) { it.optString("url").trim() }
        return more?.let { list -> (0 until list.length()).mapNotNull(list::optJSONObject) }.orEmpty()
            .filter { it.optString("url").isNotBlank() && have.add(it.optString("url").trim()) }
            .onEach(all::put)
    }

    private fun subtitle(url: String, lang: String?, label: String?, source: Int): CastSubtitle {
        val language = lang?.trim()?.ifEmpty { null }
        val kind = KINDS.firstOrNull { url.substringBefore('?').substringBefore('#').trim().endsWith(".$it", ignoreCase = true) }
        return CastSubtitle(
            url.trim(), label?.trim()?.ifEmpty { null } ?: language ?: "Subtitles", language, source,
            // (the page doesn't say which addon)
            detail = if (kind == null) "" else "${VeraSubtitles.SOURCE_NAMES[source]} · ${kind.uppercase(Locale.ROOT)}",
        )
    }

    private val KINDS = listOf("srt", "ass", "ssa", "vtt", "ttml", "sub")
}
