package com.notdxbi.dxbi.tv.phone.ui.shared

import com.notdxbi.dxbi.tv.phone.Continue
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import org.json.JSONArray
import org.json.JSONObject

/*
 * What a held title's menu does, for the phone and the TV: asked of the plugin for the viewer who held it. Each says
 * whether it was done; none does anything once somebody else is watching.
 */

/** What the viewer has of a title */
data class VeraTitleMarks(val watched: Boolean, val inList: Boolean)

/** A title as the plugin's hold-menu calls take it (veraSearchWatched, veraSearchList) */
fun veraHoldItem(t: Title): JSONObject =
    JSONObject().put("id", t.id).put("type", t.type).put("name", t.name).put("poster", t.poster).put("background", t.background)
        .putOpt("veraOpenVideoId", t.veraOpenVideoId)

/**
 * Whether a held card offers Mark as watched. A season card (Search's merged split series, labelled "Season 7", which
 * opens on [openVideoId]) stands for the whole parent show: marking it would mark every season watched, so it offers
 * My List (the parent) and Not interested only.
 */
internal fun veraHoldShowsWatched(openVideoId: String?): Boolean = openVideoId.isNullOrEmpty()

/** A row's titles without the ones just marked Not interested ("type:id"), until the row comes again without them */
fun List<Title>.veraShown(gone: Collection<String>): List<Title> = if (gone.isEmpty()) this else filter { (it.type + ":" + it.id) !in gone }

/** Null while the viewer's library is still coming: no guess at what's saved. */
suspend fun Stremio.veraTitleMarks(who: String?, t: Title): VeraTitleMarks? {
    val answer = veraCallForViewer(who, "phone.veraSearchMarks", JSONArray().put(t.id)) as? JSONObject
    if (answer?.optBoolean("loading") == true) return null
    val marks = answer?.optJSONObject("marks")?.optJSONObject(t.id) ?: throw IllegalStateException("no marks")
    return VeraTitleMarks(marks.optBoolean("watched"), marks.optBoolean("inList"))
}

/** False: only the title's own page can mark it. [undo]: takes back what this just did. */
suspend fun Stremio.veraMarkWatched(who: String?, t: Title, to: Boolean, undo: Boolean = false): Boolean {
    val item = veraHoldItem(t)
    val done = if (undo) veraCall("phone.veraSearchWatched", item, to, who, true) else veraCall("phone.veraSearchWatched", item, to, who)
    return (done as? JSONObject)?.optBoolean("direct") == true
}

suspend fun Stremio.veraKeepInList(who: String?, t: Title, to: Boolean): Boolean =
    (veraCallForViewer(who, "phone.veraSearchList", veraHoldItem(t), to) as? JSONObject)?.optBoolean("ok") == true

/** Not interested, or shown again. */
suspend fun Stremio.veraHideTitle(who: String?, t: Title, to: Boolean): Boolean =
    (veraCallForViewer(who, "phone.veraHide", t.type, t.id, t.name, t.poster, to) as? JSONObject)?.let { it.optBoolean("hidden", !to) == to } == true

/** (dx.bi's own dismiss acts on whichever profile is on when it runs: the plugin's checks the profile that held the
 * card before each change, Vera's and Stremio's, search.js dismiss) */
suspend fun Stremio.veraRemoveContinue(who: String?, id: String): Boolean =
    (veraCallForViewer(who, "phone.veraContinueDismiss", id, who) as? JSONObject)?.optBoolean("ok") == true

private val Episode = Regex("([0-9]+):([0-9]+)")

/** Season and episode of what a Continue Watching card goes on with */
fun Continue.veraEpisode(): Pair<Int, Int>? {
    val prefix = "${title.id}:"
    val at = videoId?.takeIf { title.type == "series" && it.startsWith(prefix) }?.let { Episode.matchEntire(it.removePrefix(prefix)) } ?: return null
    return at.groupValues[1].toIntOrNull()?.let { season -> at.groupValues[2].toIntOrNull()?.let { season to it } }
}
