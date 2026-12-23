package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraPoster
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPoster
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.phone.text
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import org.json.JSONObject
import java.text.DateFormat
import java.util.Date

/** What Your stats can show: still asking, Watch stats switched off, the page not answering, or the stats */
private sealed interface StatsState {
    data object Loading : StatsState
    data object Off : StatsState
    data object Failed : StatsState
    data class Ready(val s: JSONObject) : StatsState
}

/** Your stats: how long this profile has watched, what and when (dx.bi's Watch stats, every device's added up) */
@Composable
fun StatsScreen(stremio: Stremio, onBack: () -> Unit, onOpen: (Title) -> Unit) {
    var state by remember { mutableStateOf<StatsState>(StatsState.Loading) }
    // Vera: asked again whenever the screen comes back (from a title opened here, or the app back to the front),
    // so time another device shared meanwhile shows up
    var reload by remember { mutableIntStateOf(0) }
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle) {
        val watcher = androidx.lifecycle.LifecycleEventObserver { _, event ->
            if (event == androidx.lifecycle.Lifecycle.Event.ON_RESUME) reload++
        }
        lifecycle.addObserver(watcher)
        onDispose { lifecycle.removeObserver(watcher) }
    }
    LaunchedEffect(reload) {
        if (reload == 0) return@LaunchedEffect
        val res = stremio.stats()
        state = when {
            // (the page didn't answer: a slow start or a timeout. Stats already showing stay)
            res == null -> if (state is StatsState.Ready) state else StatsState.Failed
            res.optBoolean("off") -> StatsState.Off
            else -> StatsState.Ready(res)
        }
    }
    val viewer by stremio.viewer.collectAsState()
    Column(Modifier.fillMaxSize().then(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing)) {
        ScreenTitle("Your stats", onBack)
        when (val st = state) {
            is StatsState.Ready -> StatsList(st.s, viewer?.name, onOpen)
            StatsState.Off -> Text("Watch stats are off. Turn them on in Vera settings to count how long you watch.", color = Dx.Muted, modifier = Modifier.padding(Gutter))
            StatsState.Failed -> Column(Modifier.padding(Gutter)) {
                Text("Your stats didn't load. Vera may still be starting.", color = Dx.Muted)
                TextButton(
                    onClick = { state = StatsState.Loading; reload++ },
                    modifier = Modifier.veraPress(0.95f),
                    contentPadding = PaddingValues(horizontal = 0.dp, vertical = VeraSpace.sm),
                ) { Text("Try again", color = Dx.Text, fontWeight = FontWeight.SemiBold) }
            }
            StatsState.Loading -> Box(Modifier.fillMaxWidth().padding(40.dp), contentAlignment = Alignment.Center) { CircularProgressIndicator(color = Dx.Accent) }
        }
    }
}

@Composable
private fun StatsList(s: JSONObject, viewerName: String?, onOpen: (Title) -> Unit) {
    val year = remember(s) { s.optString("year") }
    val sinceText = remember(s, viewerName) {
        val since = DateFormat.getDateInstance(DateFormat.LONG).format(Date(s.optLong("since")))
        val who = viewerName?.takeIf { it.isNotBlank() }?.let { "$it · " }.orEmpty()
        "$who${hours(s.optDouble("total"))} in total · since $since"
    }
    val tileRows = remember(s) {
        s.optJSONArray("tiles").objects().map { it.optString("label") to hours(it.optDouble("sec")) }.chunked(2)
    }
    val streak = remember(s) { s.optJSONObject("streak").let { (it?.optInt("current") ?: 0) to (it?.optInt("best") ?: 0) } }
    val daysSummary = remember(s) {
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
        val busiestLine = busiest?.let { "Most: ${hours(it.optDouble("sec"))} on ${dayName(it)}" }
        val watchedOn = days.count { it >= 60 }
        val said = "Last 30 days: watched on ${plural(watchedOn, "day")}" +
            (busiest?.let { ", most on ${dayName(it)}, ${hours(it.optDouble("sec"))}" } ?: "")
        StatsDaysSummary(days, peak, busiestLine, said, dayName(dayList.firstOrNull()), dayName(dayList.lastOrNull()))
    }
    val top = remember(s) { s.optJSONArray("top").objects() }
    val genres = remember(s) { s.optJSONArray("genres").objects() }
    val genreTotal = remember(genres) { genres.sumOf { it.optDouble("sec") }.coerceAtLeast(1.0) }
    val largeText = LocalDensity.current.fontScale >= 1.3f
    LazyColumn(contentPadding = PaddingValues(Gutter, VeraSpace.xs, Gutter, VeraSpace.xxxl), verticalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
        item {
            Text(sinceText, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium)
        }
        item {
            Column(verticalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                tileRows.forEach { pair ->
                    Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                        pair.forEach { (label, value) -> Tile(label, value, Modifier.weight(1f)) }
                        if (pair.size == 1) Spacer(Modifier.weight(1f))
                    }
                }
                StreakTile(streak.first, streak.second)
            }
        }
        item { Heading("Last 30 days") }
        item {
            Column(Modifier.fillMaxWidth().semantics(mergeDescendants = true) { contentDescription = daysSummary.said }) {
            if (daysSummary.busiestLine != null)
                Text(daysSummary.busiestLine, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(bottom = VeraSpace.sm))
            Row(Modifier.fillMaxWidth().height(120.dp), horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs), verticalAlignment = Alignment.Bottom) {
                daysSummary.days.forEach { sec ->
                    Box(
                        Modifier.weight(1f).fillMaxHeight((if (sec >= 60) sec / daysSummary.peak else 0.0).toFloat().coerceAtLeast(0.03f)).clip(RoundedCornerShape(VeraRadius.Micro))
                            .background(if (sec >= 60) Dx.Accent else Dx.Raised),
                    )
                }
            }
            Row(Modifier.fillMaxWidth().padding(top = VeraSpace.sm)) {
                Text(daysSummary.firstLabel, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                Spacer(Modifier.weight(1f))
                Text(daysSummary.lastLabel, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
            }
            }
        }
        item { Heading("Most watched in $year") }
        if (top.isEmpty()) item { Text("Nothing yet this year. Start watching and it shows up here.", color = Dx.Muted) }
        top.forEachIndexed { i, t ->
            item {
                // Vera: a title opens its page (More Info)
                val id = t.optString("id")
                val type = t.optString("type")
                val open = id.isNotEmpty() && type.isNotEmpty()
                val title = Title(id = id, type = type, name = t.optString("name"), poster = t.text("poster"))
                val page = rememberVeraPoster(title.takeIf { open }, VeraRadius.Small)
                Row(
                    Modifier.fillMaxWidth()
                        .then(if (open) Modifier.veraPress(0.98f, enabled = true) else Modifier)
                        .clip(RoundedCornerShape(VeraRadius.Poster))
                        .then(if (open) Modifier.clickable(onClickLabel = "Open") { if (page != null) page.open { onOpen(title) } else onOpen(title) } else Modifier),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Text("${i + 1}", color = Dx.Text, style = MaterialTheme.typography.titleLarge, modifier = Modifier.width(30.dp))
                    Art(t.text("poster"), t.optString("name"), Modifier.width(44.dp).height(66.dp).veraPoster(page), RoundedCornerShape(VeraRadius.Small))
                    Spacer(Modifier.width(VeraSpace.md))
                    Column {
                        Text(t.optString("name"), color = Dx.Text, style = MaterialTheme.typography.titleSmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        Text("${typeName(type)} · ${hours(t.optDouble("sec"))}", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
        }
        item { Heading("Top genres in $year") }
        if (genres.isEmpty()) item { Text("Genres appear once you've watched a few titles.", color = Dx.Muted) }
        genres.forEach { g ->
            item {
                val share = (g.optDouble("sec") / genreTotal).toFloat()
                val pct = "${Math.round(share * 100)}%"
                val bar = @Composable { m: Modifier ->
                    Box(m.height(6.dp).clip(RoundedCornerShape(VeraRadius.Micro)).background(Dx.Raised)) {
                        Box(Modifier.fillMaxWidth(share).fillMaxHeight().background(Dx.Accent))
                    }
                }
                // Vera: with large system text the name and share go above the bar (side by side cut the name and
                // wrapped the %)
                if (largeText) Column(verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(g.optString("name"), color = Dx.Text, modifier = Modifier.weight(1f).padding(end = VeraSpace.md))
                        Text(pct, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, softWrap = false)
                    }
                    bar(Modifier.fillMaxWidth())
                } else Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(g.optString("name"), color = Dx.Text, modifier = Modifier.width(110.dp).padding(end = VeraSpace.md), maxLines = 1, overflow = TextOverflow.Ellipsis)
                    bar(Modifier.weight(1f))
                    Text(pct, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, softWrap = false, modifier = Modifier.widthIn(min = 44.dp).padding(start = VeraSpace.sm))
                }
            }
        }
        item { Heading("Habits") }
        item {
            val hour = if (s.isNull("hour")) null else s.optInt("hour")
            Fact("Favourite time", hour?.let { "%02d:00–%02d:00".format(it, (it + 1) % 24) } ?: "–")
            Fact("Busiest day", s.text("day") ?: "–")
            // Vera: titles these stats counted in that year (Stremio's own record, read here before, showed 0 for
            // most profiles and counted watched titles, not the Library)
            val watched = s.optJSONObject("watched")
            if (watched != null) Fact("Watched in $year", "${plural(watched.optInt("movies"), "film")} · ${plural(watched.optInt("series"), "series", "series")}")
        }
        item {
            Text(
                "Only time spent actually playing counts. With Vera sync on, each of your devices sends its counts to Vera's sync server, so these totals include all of them.",
                color = Dx.Faint, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.md),
            )
        }
    }
}

private data class StatsDaysSummary(
    val days: List<Double>,
    val peak: Double,
    val busiestLine: String?,
    val said: String,
    val firstLabel: String,
    val lastLabel: String,
)

@Composable
private fun Tile(label: String, value: String, modifier: Modifier) {
    Column(modifier.clip(RoundedCornerShape(VeraRadius.Sheet)).background(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.card()).padding(VeraSpace.lg)) {
        Text(label, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
        // (wraps rather than cut off with large system text)
        Text(value, color = Dx.Text, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, maxLines = 2)
    }
}

/** Vera: the streak across the whole row, the best one at its end (one line cut "best" off with large text) */
@Composable
private fun StreakTile(current: Int, best: Int) {
    Row(
        Modifier.fillMaxWidth().clip(RoundedCornerShape(VeraRadius.Sheet)).background(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.card()).padding(VeraSpace.lg)
            .semantics(mergeDescendants = true) { contentDescription = "Streak: ${plural(current, "day")}, best ${plural(best, "day")}" },
        verticalAlignment = Alignment.Top,
    ) {
        Column(Modifier.weight(1f)) {
            Text("Streak", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
            Text(plural(current, "day"), color = Dx.Text, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold)
        }
        Column(horizontalAlignment = Alignment.End, modifier = Modifier.padding(start = VeraSpace.md)) {
            Text("Best", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
            Text(plural(best, "day"), color = Dx.Text, style = MaterialTheme.typography.titleLarge, fontWeight = FontWeight.Bold, textAlign = TextAlign.End)
        }
    }
}

@Composable
private fun Heading(text: String) =
    Text(text, color = Dx.Text, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(top = VeraSpace.lg))

@Composable
private fun Fact(label: String, value: String) {
    Row(Modifier.fillMaxWidth().padding(vertical = VeraSpace.xs)) {
        Text(label, color = Dx.Muted, modifier = Modifier.weight(1f).padding(end = VeraSpace.md))
        Text(value, color = Dx.Text, fontWeight = FontWeight.SemiBold, textAlign = TextAlign.End)
    }
}

private fun plural(n: Int, one: String, many: String = one + "s") = "$n ${if (n == 1) one else many}"

/** What a title is, from Stremio's type: anything that isn't a series used to read "Film" */
private fun typeName(type: String) = when (type) {
    "series" -> "Series"
    "movie" -> "Film"
    "tv", "channel" -> "TV"
    "anime" -> "Anime"
    else -> type.replaceFirstChar { it.uppercase() }.ifEmpty { "Title" }
}

private fun hours(sec: Double): String {
    val s = Math.round(sec).toInt()
    if (s < 60) return if (s > 0) "<1m" else "0m"
    val h = s / 3600
    val m = s % 3600 / 60
    return if (h > 0) "${h}h %02dm".format(m) else "${m}m"
}
