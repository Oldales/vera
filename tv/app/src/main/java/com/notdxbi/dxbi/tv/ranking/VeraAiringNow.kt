package com.notdxbi.dxbi.tv.ranking

import org.json.JSONObject

/**
 * An "airing now" row leaves out what isn't out yet. MyAnimeList's list turns to the new season on its first day, when
 * most of it hasn't started. Specified in `vera/proofs/AiringNowSpec.lean`.
 */
object VeraAiringNow {
    private val AIRING = Regex("\\bairing\\b")
    private val LATER = Regex("upcoming|\\bsoon\\b|\\bnext\\b|\\bnot\\b")
    internal val NOT_OUT = setOf("not yet aired", "upcoming", "not yet released", "unreleased", "tba")
    private val OUT = setOf("continuing", "currently airing", "ended", "finished airing", "released", "returning series")
    private val DAY = Regex("^\\d{4}-\\d{2}-\\d{2}")

    fun isRow(id: String, name: String?): Boolean {
        val words = "$id ${name.orEmpty()}".lowercase().replace('_', ' ')
        return AIRING.containsMatchIn(words) && !LATER.containsMatchIn(words)
    }

    /** What the card says counts first: its date can be a stand-in (1 January for "some time in 2027"). [today]: yyyy-mm-dd */
    fun isOut(meta: JSONObject, today: String): Boolean {
        val said = (if (meta.isNull("status")) "" else meta.optString("status")).trim().lowercase()
        if (said in NOT_OUT) return false
        if (said in OUT) return true
        val day = DAY.find(if (meta.isNull("released")) "" else meta.optString("released"))?.value ?: return true
        return day <= today
    }
}
