package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.objects
import org.json.JSONObject

/** What Your stats can show: still asking, Watch stats switched off, the page not answering, or the stats */
internal sealed interface StatsState {
    data object Loading : StatsState
    data object Off : StatsState
    data object Failed : StatsState
    data class Ready(val s: JSONObject) : StatsState
}

/** The last 30 days: each day's seconds, the busiest one, and what TalkBack says */
internal data class StatsDaysSummary(
    val days: List<Double>,
    val peak: Double,
    val busiestLine: String?,
    val said: String,
    val firstLabel: String,
    val lastLabel: String,
)

internal fun statsPlural(n: Int, one: String, many: String = one + "s") = "$n ${if (n == 1) one else many}"

/** What a title is, from Stremio's type: anything that isn't a series used to read "Film" */
internal fun statsTypeName(type: String) = when (type) {
    "series" -> "Series"
    "movie" -> "Film"
    "tv", "channel" -> "TV"
    "anime" -> "Anime"
    else -> type.replaceFirstChar { it.uppercase() }.ifEmpty { "Title" }
}

internal fun statsHours(sec: Double): String {
    val s = Math.round(sec).toInt()
    if (s < 60) return if (s > 0) "<1m" else "0m"
    val h = s / 3600
    val m = s % 3600 / 60
    return if (h > 0) "${h}h %02dm".format(m) else "${m}m"
}

internal fun statsDays(s: JSONObject): StatsDaysSummary {
    val dayList = s.optJSONArray("days").objects()
    val days = dayList.map { it.optDouble("sec") }
    val peak = (days.maxOrNull() ?: 0.0).coerceAtLeast(1.0)
    // Vera: the dates at both ends and the busiest day's time; TalkBack reads it all as one line
    val shortDate = java.text.SimpleDateFormat("MMM d", java.util.Locale.getDefault())
    val dayKey = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.ROOT)
    val todayKey = dayKey.format(java.util.Date())
    fun dayName(o: JSONObject?): String {
        val key = o?.optString("day").orEmpty()
        if (key == todayKey) return "Today"
        return runCatching { shortDate.format(dayKey.parse(key)!!) }.getOrDefault("")
    }
    val busiest = dayList.maxByOrNull { it.optDouble("sec") }?.takeIf { it.optDouble("sec") > 0 }
    val busiestLine = busiest?.let { "Most: ${statsHours(it.optDouble("sec"))} on ${dayName(it)}" }
    val watchedOn = days.count { it >= 60 }
    val said = "Last 30 days: watched on ${statsPlural(watchedOn, "day")}" +
        (busiest?.let { ", most on ${dayName(it)}, ${statsHours(it.optDouble("sec"))}" } ?: "")
    return StatsDaysSummary(days, peak, busiestLine, said, dayName(dayList.firstOrNull()), dayName(dayList.lastOrNull()))
}
