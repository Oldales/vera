package com.notdxbi.dxbi.tv.lab

import com.notdxbi.dxbi.tv.lab.LabData.Companion.list
import org.json.JSONArray
import org.json.JSONObject

/**
 * Your stats and History, made up (tools/android-lab-stats.mjs): the file's `stats`. What's deleted, hidden or rated stays so
 * until the app is closed. In a fixture `state` ("off", "full", "loading") goes on every answer, `empty` leaves nothing
 * to show, `silent` never answers, and `slow` takes that many ms over a change and then refuses it (`refuses`) or not.
 */
class LabStats {
    private val deleted = mutableSetOf<String>()
    private val hidden = LinkedHashMap<String, JSONObject>()
    private val shown = mutableSetOf<String>()
    private val ratings = HashMap<String, String>()
    private var allGone = false
    private var importGone = false

    /** null: not one of these */
    fun answer(data: LabData, method: String, args: JSONObject): Any? {
        val stats = data.stats ?: return null
        if (method !in METHODS) return null
        if (stats.optBoolean("silent")) return JSONObject.NULL
        val gone = allGone || stats.optBoolean("empty")
        return when (method) {
            "phone.statsV3" -> state(stats, if (gone) nothing() else JSONObject(page(stats, args.optString("year")).toString()).also { weekFrom(it, args.optInt("weekStart")) })
            "phone.statsHistory" -> state(stats, history(stats.optJSONObject("history") ?: JSONObject(), args.optString("before").toIntOrNull() ?: 0, gone))
            "phone.statsDecadeTitles" -> stats.optJSONObject("decade")
            "phone.statsStory" -> stats.optJSONObject("story")
            else -> {
                Thread.sleep(stats.optLong("slow"))
                if (stats.optBoolean("refuses")) return JSONObject().put("ok", false).put("reason", "storage")
                edit(method, args)
                JSONObject().put("ok", true)
            }
        }
    }

    private fun page(stats: JSONObject, year: String): JSONObject {
        val pages = stats.optJSONObject("pages") ?: JSONObject()
        return pages.optJSONObject(year) ?: pages.getJSONObject(pages.getJSONObject("all").getJSONArray("years").getInt(0).toString())
    }

    /** The file's weeks begin on Monday */
    private fun weekFrom(page: JSONObject, first: Int) {
        val habits = page.optJSONObject("habits") ?: return
        val days = habits.optJSONArray("weekdays") ?: return
        habits.put("weekdays", JSONArray((0 until 7).map { days.optLong((it + first + 6) % 7) }))
    }

    private fun nothing() = JSONObject("""{"v":3,"year":2026,"years":[2026],"since":"","totals":{"seconds":0,"films":0,"episodes":0,"streak":0,"longestStreak":0}}""")

    private fun state(stats: JSONObject, answer: JSONObject) = answer.apply { stats.optString("state").takeIf { it.isNotEmpty() }?.let { put(it, true) } }

    private fun history(all: JSONObject, from: Int, gone: Boolean): JSONObject {
        val hides = (all.list("hidden").associateBy { it.optString("id") } + hidden) - shown
        val days = JSONObject(all.optJSONObject("days")?.toString() ?: "{}")
        val rows = if (gone) emptyList() else all.list("rows").mapNotNull { row ->
            val lines = row.list("lines").filter { it.optString("id") !in deleted && row.optString("id") !in hides }
            val left = lines.sumOf { it.optLong("seconds") }
            val day = row.optString("day")
            days.put(day, days.optLong(day) - row.optLong("seconds") + left)
            if (lines.isEmpty()) null
            else JSONObject(row.toString()).put("lines", JSONArray(lines)).put("seconds", left).apply { ratings[row.optString("id")]?.let { put("rating", it) } }
        }
        val shownRows = rows.drop(from).take(ROWS)
        val answer = JSONObject().put("rows", JSONArray(shownRows)).put("next", if (rows.size > from + ROWS) "${from + ROWS}" else "")
            .put("days", JSONObject().also { of -> shownRows.map { it.optString("day") }.distinct().forEach { of.put(it, days.optLong(it)) } })
        if (from > 0) return answer
        return answer.put("watches", rows.sumOf { it.list("lines").size }).put("since", if (gone) "" else all.optString("since"))
            .put("imported", if (gone || importGone) JSONArray() else all.optJSONArray("imported")).put("hidden", JSONArray(hides.values))
    }

    private fun edit(method: String, args: JSONObject) {
        val id = args.optString("id")
        when (method) {
            "phone.statsDeleteLine" -> args.optJSONArray("ids")?.let { ids -> for (i in 0 until ids.length()) deleted += ids.optString(i) }
            "phone.statsSetOpinion" -> ratings[id] = args.optString("kind").takeUnless { it.startsWith("clear") }.orEmpty()
            "phone.statsHide" -> if (args.optBoolean("hidden")) {
                hidden[id] = JSONObject().put("id", id).put("type", args.optString("type")).put("name", args.optString("name")).put("poster", "${LabData.SITE}/drawn/poster/${android.net.Uri.encode(args.optString("name"))}.png")
                shown -= id
            } else shown += id
            "phone.statsDeleteAll" -> allGone = true
            "phone.statsRemoveImport" -> importGone = true
        }
    }

    private companion object {
        const val ROWS = 40
        val METHODS = setOf(
            "phone.statsV3", "phone.statsHistory", "phone.statsStory", "phone.statsDecadeTitles", "phone.statsDeleteLine", "phone.statsSetOpinion", "phone.statsHide",
            "phone.statsDeleteAll", "phone.statsRemoveImport",
        )
    }
}
