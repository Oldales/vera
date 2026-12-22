package com.notdxbi.dxbi.tv.phone

import org.json.JSONException
import org.json.JSONObject

/** One call to the page: (method, arguments, viewer) -> what it answered */
internal typealias StatsAsk = suspend (method: String, args: JSONObject, viewer: String?) -> Any?

/** [json] to the page and its answer back as text; null when it didn't answer, or [json] isn't an object */
internal suspend fun StatsAsk.text(method: String, json: String, viewer: String?): String? {
    val args = try {
        JSONObject(json)
    } catch (_: JSONException) {
        return null
    }
    return (this(method, args, viewer) as? JSONObject)?.toString()
}

/**
 * Vera: the Stats and History tabs' calls into vera/stats/api.js. The shapes are in vera/stats/contract.js, drafts until
 * the pages are designed; reading them belongs here, not in Stremio.kt. Stub: no screen calls these yet, the
 * answers are null and the edits refuse with { ok: false, reason: "off" }.
 */
internal class StatsBridge(private val ask: StatsAsk) {
    suspend fun stats(json: String, viewer: String?) = ask.text("phone.statsV3", json, viewer)
    suspend fun history(json: String, viewer: String?) = ask.text("phone.statsHistory", json, viewer)
    suspend fun actorTitles(json: String, viewer: String?) = ask.text("phone.statsActorTitles", json, viewer)
    suspend fun decadeTitles(json: String, viewer: String?) = ask.text("phone.statsDecadeTitles", json, viewer)

    // Edits: { ok, reason? }
    suspend fun deleteLine(json: String, viewer: String?) = ask.text("phone.statsDeleteLine", json, viewer)
    suspend fun setOpinion(json: String, viewer: String?) = ask.text("phone.statsSetOpinion", json, viewer)
    suspend fun hide(json: String, viewer: String?) = ask.text("phone.statsHide", json, viewer)
    suspend fun deleteAll(json: String, viewer: String?) = ask.text("phone.statsDeleteAll", json, viewer)
    suspend fun removeImport(json: String, viewer: String?) = ask.text("phone.statsRemoveImport", json, viewer)
}
