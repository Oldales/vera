package com.notdxbi.dxbi.tv.tvui.stats

import androidx.compose.runtime.key
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicText
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import com.notdxbi.dxbi.tv.phone.net.veraNet
import com.notdxbi.dxbi.tv.phone.text
import com.notdxbi.dxbi.tv.phone.ui.StatsBars
import com.notdxbi.dxbi.tv.phone.ui.StatsClock
import com.notdxbi.dxbi.tv.phone.ui.StatsDropped
import com.notdxbi.dxbi.tv.phone.ui.StatsGenre
import com.notdxbi.dxbi.tv.phone.ui.StatsPage
import com.notdxbi.dxbi.tv.phone.ui.StatsPerson
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus
import com.notdxbi.dxbi.tv.phone.ui.search.veraGridOf
import com.notdxbi.dxbi.tv.phone.ui.search.veraPersonGrid
import com.notdxbi.dxbi.tv.phone.ui.stats.StatsModel
import com.notdxbi.dxbi.tv.phone.ui.statsTypeName
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvShell
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvColumnScope
import com.notdxbi.dxbi.tv.tvui.focus.TvGroup
import com.notdxbi.dxbi.tv.tvui.focus.TvItem
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvRow
import com.notdxbi.dxbi.tv.tvui.focus.TvRowOf
import com.notdxbi.dxbi.tv.tvui.focus.TvScreen
import com.notdxbi.dxbi.tv.tvui.focus.TvTarget
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvHeading
import com.notdxbi.dxbi.tv.tvui.parts.TvHeld
import com.notdxbi.dxbi.tv.tvui.parts.TvPicture
import com.notdxbi.dxbi.tv.tvui.parts.TvPoster
import com.notdxbi.dxbi.tv.tvui.parts.TvSection
import com.notdxbi.dxbi.tv.tvui.parts.TvWideCard
import com.notdxbi.dxbi.tv.tvui.parts.tvColour
import com.notdxbi.dxbi.tv.tvui.parts.tvFill
import com.notdxbi.dxbi.tv.tvui.parts.tvRing
import com.notdxbi.dxbi.tv.tvui.parts.tvScale
import com.notdxbi.dxbi.tv.tvui.parts.tvScaled
import com.notdxbi.dxbi.tv.tvui.parts.tvWide
import com.notdxbi.dxbi.tv.tvui.px
import org.json.JSONArray
import org.json.JSONObject

/** A year's parts, each one press of Down from the one above. [open]: a bar's name, and the day or month it's of */
internal fun TvColumnScope.statsParts(
    shell: TvShell,
    model: StatsModel,
    page: StatsPage,
    clock: StatsClock,
    tabs: TvGroup,
    header: @Composable () -> Unit,
    open: (bar: String, day: String) -> Unit,
) {
    val host = shell.host
    fun hold(title: StatsTitle): (TvHeld) -> Unit = { host.open(TvStatsMenu(it, host.place(it.id), model, title, statsTypeName(title.type))) }

    val bars = if (page.months.isNotEmpty()) page.months.mapIndexed { i, s -> Bar("${page.year}-${"${i + 1}".padStart(2, '0')}", s, 0L) }
    else page.days.map { Bar(it.day, it.seconds, it.before) }
    val start = if (page.months.isNotEmpty()) null else tvChartStart(page.days)
    val chart = TvGroup("bars", TvAxis.X, bars.mapIndexedNotNull { i, b -> if (b.seconds > 0) TvItem("b-${b.day}", first = i == start) else null }, remembers = true)
    val off = page.flags.off
    val note = TvGroup("note", TvAxis.X, if (off) listOf(TvItem("st-on")) else emptyList())
    part("top", tabs, note, chart) {
        Column {
            header()
            if (off) TvStatsNote("Watch stats are off", "Nothing new is being counted. What you already have stays here until you delete it.") {
                TvButton("st-on", "Turn on", model::turnOn, small = true)
            }
            if (page.flags.full) TvStatsNote("Your sync space is full", "New watches are kept on this TV but don't reach your other devices. Removing old rows in History makes room.", null)
            Row(Modifier.padding(start = 72.px, end = 72.px, bottom = 34.px).height(452.px), horizontalArrangement = Arrangement.spacedBy(96.px)) {
                Totals(page, Modifier.width(620.px))
                Chart(page, bars, chart, clock, open)
            }
        }
    }
    val top = TvRowOf("tt", page.top.take(10).withIndex().toList()) { it.value.title.id }
    if (top.items.isNotEmpty()) part("tt", top.group) {
        TvSection("Top titles") {
            TvRow(top, gap = 24.px, start = 72.px, end = 72.px, state = rowOf(page)) { _, (i, t), id ->
                TvPoster(id, t.title.card(), { shell.openTitle(t.title.card()) }, hold(t.title), line = tvTop(t), number = i + 1, kept = true)
            }
        }
    }
    val liked = TvRowOf("lk", page.liked.take(12)) { it.id }
    if (liked.items.isNotEmpty()) part("lk", liked.group) {
        TvSection("You liked") {
            TvRow(liked, gap = 24.px, start = 72.px, end = 72.px, state = rowOf(page)) { _, t, id ->
                TvPoster(id, t.card(), { shell.openTitle(t.card()) }, hold(t), line = statsTypeName(t.type), kept = true)
            }
        }
    }
    val people = TvRowOf("pe", page.actors.map { it to "Actor" } + page.directors.map { it to "Director" }) { "${it.second}-${it.first.name}" }
    if (people.items.isNotEmpty()) part("pe", people.group) {
        TvSection("People") { TvRow(people, gap = 24.px, start = 72.px, end = 72.px, state = rowOf(page)) { _, (person, job), id -> Face(shell, id, person, job) } }
    }
    genresAndDecades(shell, page)
    habits(shell, page, clock, ::hold)
    val dropped = TvRowOf("dr", page.dropped) { it.title.id }
    if (dropped.items.isNotEmpty()) part("dr", dropped.group) {
        TvSection("Dropped") {
            TvRow(dropped, gap = 24.px, start = 72.px, end = 72.px, state = rowOf(page)) { _, t: StatsDropped, id -> Wide(shell, id, t.title, StatsWords.name(t.title), StatsWords.dropped(page, t, clock.today), hold(t.title)) }
        }
    }
    plain("foot") { TvText(StatsWords.footnote(page.since), TvType.ui(20), TvColour.Text3, Modifier.padding(start = 72.px, end = 72.px, top = 14.px)) }
}

/** Another year's row starts at its first: a list left to itself stays at the poster it showed, wherever that is now */
@Composable
private fun rowOf(page: StatsPage): LazyListState = key(page.year) { rememberLazyListState() }

// ---------------------------------------------------------------- the top: the numbers and the chart

@Composable
private fun Totals(page: StatsPage, modifier: Modifier) = Column(modifier) {
    val total = StatsWords.time(page.seconds)
    // ("1,204h 12m" at the design's size would run into the chart)
    TvText(total, TvType.heading(if (total.length > 8) 104 else 124, -.035f).copy(lineHeight = TvType.ui(1, line = 1.0).lineHeight), maxLines = 1)
    TvText(StatsWords.totalLines(page).joinToString("\n"), TvType.ui(23), TvColour.Text2, Modifier.padding(top = 14.px, bottom = 36.px))
    Column(verticalArrangement = Arrangement.spacedBy(26.px)) {
        for (two in StatsWords.tiles(page).chunked(2)) Row(horizontalArrangement = Arrangement.spacedBy(40.px)) {
            for ((number, what) in two) Column(Modifier.width(290.px)) {
                TvText(number, TvType.heading(44), maxLines = 1)
                TvText(what.replaceFirstChar { it.lowercase() }, TvType.ui(21), TvColour.Text2, Modifier.padding(top = 4.px), maxLines = 1)
            }
        }
    }
}

/** A day of the last 30 or a month of a finished year, and the same day a year before */
private class Bar(val day: String, val seconds: Long, val before: Long)

@Composable
private fun Chart(page: StatsPage, bars: List<Bar>, group: TvGroup, clock: StatsClock, open: (String, String) -> Unit) = Column(Modifier.fillMaxWidth()) {
    val host = LocalTvShell.current.host
    val months = page.months.isNotEmpty()
    // (the line over the chart says what the ring is on)
    val at by remember(host, bars) { derivedStateOf { host.nav.current.shown?.let { ring -> bars.indexOfFirst { "b-${it.day}" == ring } }?.takeIf { it >= 0 } } }
    TvHeading(if (months) "Month by month" else "Last 30 days", modifier = Modifier.padding(bottom = 6.px))
    val (strong, rest) = if (months) tvMonthsLine(page.months, at) else tvChartLine(page.days, at, clock.today)
    Said(strong, rest)
    val before = bars.any { it.before > 0 }
    Row(Modifier.height(46.px).padding(bottom = 18.px), horizontalArrangement = Arrangement.spacedBy(26.px)) {
        if (before) {
            Legend("This year", TvColour.Amber)
            Legend("Last year", Before)
        }
    }
    val most = if (months) (bars.maxOfOrNull { it.seconds } ?: 0L).coerceAtLeast(1L) else StatsBars.hours(page.days).last() * 3600L
    TvCluster("bars", TvAxis.X, remembers = true) {
        Row(Modifier.fillMaxWidth().height(272.px).drawBehind { drawRect(TvColour.Line, Offset(0f, size.height - 2.px.toPx()), Size(size.width, 2.px.toPx())) }.padding(bottom = 2.px)) {
            bars.forEachIndexed { i, bar ->
                val name = "b-${bar.day}"
                if (bar.seconds == 0L) Box(Modifier.weight(1f).fillMaxHeight().drawBehind { bar(bar, most, months, before, on = false) })
                else TvTarget(
                    name, { open(name, bar.day) }, Modifier.weight(1f).fillMaxHeight(), first = group.items.any { it.id == name && it.first },
                    label = (if (months) tvMonthsLine(page.months, i) else tvChartLine(page.days, i, clock.today)).let { it.first + it.second },
                ) { touch -> Box(Modifier.fillMaxSize().drawBehind { bar(bar, most, months, before, touch.on.value) }) }
            }
        }
    }
    if (months) Row(Modifier.fillMaxWidth().padding(top = 16.px)) {
        for (name in StatsWords.monthNames()) TvText(name.take(3), TvType.ui(20), TvColour.Text3, Modifier.weight(1f), align = TextAlign.Center, maxLines = 1)
    } else Row(Modifier.fillMaxWidth().padding(top = 16.px), Arrangement.SpaceBetween) {
        for (i in listOf(0, bars.size / 3, bars.size * 2 / 3)) TvText(StatsWords.tickDate(bars[i].day), TvType.ui(20), TvColour.Text3, maxLines = 1)
        TvText("Today", TvType.ui(20), TvColour.Text3, maxLines = 1)
    }
}

private fun DrawScope.bar(bar: Bar, most: Long, months: Boolean, before: Boolean, on: Boolean) {
    if (on) {
        top(Offset.Zero, size, 10.px.toPx(), Lit)
        drawRoundRect(TvColour.Ivory, Offset(0f, size.height + 4.px.toPx()), Size(size.width, 6.px.toPx()), CornerRadius(3.px.toPx()))
    }
    val wide = minOf((if (months) 44.px else if (before) 13.px else 18.px).toPx(), size.width - 4.px.toPx())
    val was = if (before) 9.px.toPx() else 0f
    val gap = if (before) 3.px.toPx() else 0f
    val left = (size.width - wide - was - gap) / 2
    fun one(x: Float, width: Float, seconds: Long, colour: Color) {
        if (seconds <= 0) return
        // (a few minutes are still a bar)
        val high = (size.height * seconds / most).coerceAtLeast(4.px.toPx())
        top(Offset(x, size.height - high), Size(width, high), 4.px.toPx(), colour)
    }
    one(left, wide, bar.seconds, if (on) TvColour.Ivory else TvColour.Amber)
    one(left + wide + gap, was, bar.before, Before)
}

/** A box with its upper corners round */
private fun DrawScope.top(at: Offset, size: Size, round: Float, colour: Color) {
    val corner = CornerRadius(minOf(round, size.width / 2, size.height))
    drawPath(Path().apply { addRoundRect(RoundRect(Rect(at, size), topLeft = corner, topRight = corner)) }, colour)
}

/** A line whose first words are strong */
@Composable
private fun Said(strong: String, rest: String) {
    val style = TvType.ui(23)
    BasicText(
        buildAnnotatedString {
            withStyle(SpanStyle(color = TvColour.Text, fontWeight = FontWeight.SemiBold)) { append(strong) }
            append(rest)
        },
        Modifier.height(45.px).padding(bottom = 12.px), style = style.copy(color = TvColour.Text2), maxLines = 1, overflow = TextOverflow.Ellipsis,
    )
}

@Composable
private fun Legend(name: String, colour: Color) = Row(Modifier.fillMaxHeight(), Arrangement.spacedBy(10.px), Alignment.CenterVertically) {
    Box(Modifier.size(14.px).background(colour, RoundedCornerShape(4.px)))
    TvText(name, TvType.ui(20), TvColour.Text2, maxLines = 1)
}

// ---------------------------------------------------------------- people

/** Photos found while Vera runs: the diary only has names (as the phone's StatsPeople) */
private val Photos = mutableStateMapOf<String, String>()

@Composable
private fun Face(shell: TvShell, id: String, person: StatsPerson, job: String) {
    val context = LocalContext.current
    val keyed = remember(context) { veraNet(context).tmdb.keyed }
    val photo = Photos[person.name]
    if (keyed && photo == null) LaunchedEffect(person.name) { shell.stremio.veraPersonInfo(null, person.name)?.text("photo")?.let { Photos[person.name] = it } }
    val (what, time) = tvPerson(person, job)
    TvTarget(
        id, {
            // (without a key there's no page of a person to open)
            if (keyed) shell.discover("person/${person.name}", veraPersonGrid(null, person.name, null, photo))
            else shell.say("Add your TMDB key in Vera on your phone to see who this is")
        },
        label = "${person.name}, $what, $time", align = Alignment.TopStart,
    ) { touch ->
        Column(Modifier.tvScaled(tvScale(touch)).width(264.px)) {
            Box(Modifier.size(176.px).tvRing(touch.on).clip(CircleShape).background(TvColour.Raised), contentAlignment = Alignment.Center) {
                TvText(StatsWords.initials(person.name), TvType.heading(52), TvColour.Text2)
                // (a face is near the top of its photo)
                TvPicture(photo, align = BiasAlignment(0f, -.6f))
            }
            TvText(person.name, TvType.ui(22, FontWeight.SemiBold), Modifier.padding(top = 14.px), maxLines = 1)
            TvText(what, TvType.ui(20), TvColour.Text2, maxLines = 1)
            TvText(time, TvType.ui(20), TvColour.Text2, maxLines = 1)
        }
    }
}

// ---------------------------------------------------------------- the four charts of columns

/** One column: [value] over it, [name] under it. [press]: null, there's nothing it opens */
private class Pillar(val id: String, val name: String, val value: String, val much: Long, val press: (() -> Unit)?)

private fun TvColumnScope.genresAndDecades(shell: TvShell, page: StatsPage) {
    if (page.genres.isEmpty() && page.decades.isEmpty()) return
    val genres = page.genres.map { Pillar("ge-${it.name}", it.name, StatsWords.rounded(it.seconds), it.seconds, shell.genre(it)) }
    val decades = page.decades.map { d -> Pillar("de-${d.decade}", "${d.decade}s", "${d.films}", d.films.toLong()) { shell.discover("decade/${d.decade}", decadeGrid(d.decade)) } }
    val stops = (genres + decades).filter { it.press != null }
    val group = TvGroup("gd", TvAxis.X, stops.map { TvItem(it.id) }, remembers = true)
    part("gd", group) {
        TvCluster("gd", TvAxis.X, remembers = true) {
            Halves {
                if (genres.isNotEmpty()) Half("Genres", "OK opens it in Discover") { Pillars(genres) }
                if (decades.isNotEmpty()) Half("Films by decade", "OK shows its best films you haven't seen") { Pillars(decades) }
            }
        }
    }
}

private fun TvColumnScope.habits(shell: TvShell, page: StatsPage, clock: StatsClock, hold: (StatsTitle) -> (TvHeld) -> Unit) {
    val binge = tvBinge(page, clock.today)?.let { page.title(page.binge!!.id)!! to it }
    val again = page.again.firstNotNullOfOrNull(page::title)?.let { it to StatsWords.again(page) }
    if (page.weekdays.none { it > 0 } && binge == null && again == null) return
    val names = StatsWords.weekdayNames(page.weekStart)
    val days = page.weekdays.mapIndexed { i, s -> Pillar("wd-$i", names[i], if (s > 0) StatsWords.rounded(s) else "", s, null) }
    val moments = listOfNotNull(binge?.let { Triple("mo-binge", "Biggest binge", it) }, again?.let { Triple("mo-again", "Watched again", it) })
    part("mo", TvGroup("mo", TvAxis.X, moments.map { TvItem(it.first) }, remembers = true)) {
        Halves {
            if (days.any { it.much > 0 }) Half("When you watch", StatsWords.habits(page, clock.hours24)) { Pillars(days) }
            if (moments.isNotEmpty()) Half("Moments", "") {
                TvCluster("mo", TvAxis.X, remembers = true) {
                    Row(horizontalArrangement = Arrangement.spacedBy(24.px)) { for ((id, name, what) in moments) Wide(shell, id, what.first, name, what.second, hold(what.first)) }
                }
            }
        }
    }
}

@Composable
private fun Halves(content: @Composable RowScope.() -> Unit) =
    Row(Modifier.padding(start = 72.px, end = 72.px, top = 8.px, bottom = 34.px), horizontalArrangement = Arrangement.spacedBy(96.px), content = content)

@Composable
private fun Half(name: String, sub: String, content: @Composable () -> Unit) = Column(Modifier.width(HALF.px)) {
    TvHeading(name, modifier = Modifier.padding(bottom = 6.px))
    TvText(sub, TvType.ui(23), TvColour.Text2, Modifier.height(45.px).padding(bottom = 12.px), maxLines = 1)
    content()
}

@Composable
private fun Pillars(all: List<Pillar>) {
    val most = all.maxOf { it.much }.coerceAtLeast(1)
    val hi = all.indexOfFirst { it.much == most }
    val wide = ((HALF + 24 - 10 * (all.size - 1)) / all.size).coerceAtMost(170)
    Row(Modifier.offset(x = (-12).px), horizontalArrangement = Arrangement.spacedBy(10.px)) {
        all.forEachIndexed { i, one ->
            val size = Modifier.size(wide.px, 258.px)
            val said = listOf(one.name, one.value).filter { it.isNotEmpty() }.joinToString(", ")
            if (one.press == null) Column(size.semantics(mergeDescendants = true) { contentDescription = said }.padding(horizontal = 8.px, vertical = 14.px), Arrangement.Bottom, Alignment.CenterHorizontally) {
                PillarParts(one, most, strong = i == hi, on = false)
            }
            else TvTarget(one.id, one.press, size, label = said) { touch ->
                val back = tvColour(if (touch.on.value) TvColour.Raised else TvColour.Raised.copy(alpha = 0f))
                Column(
                    Modifier.fillMaxSize().tvFill(back, 14.px).tvRing(touch.on, corner = 14.px, gap = (-2).px / 1f).padding(horizontal = 8.px, vertical = 14.px),
                    Arrangement.Bottom, Alignment.CenterHorizontally,
                ) { PillarParts(one, most, strong = i == hi || touch.on.value, on = touch.on.value) }
            }
        }
    }
}

@Composable
private fun PillarParts(one: Pillar, most: Long, strong: Boolean, on: Boolean) {
    val ink = if (on) TvColour.Text else TvColour.Text2
    TvText(one.value, TvType.ui(21, FontWeight.Medium), ink, Modifier.padding(bottom = 8.px), maxLines = 1)
    if (one.much > 0) Box(
        Modifier.widthIn(max = 60.px).fillMaxWidth().height((150f * one.much / most).coerceAtLeast(4f).toInt().px)
            .drawBehind { top(Offset.Zero, size, 6.px.toPx(), if (strong) TvColour.Amber else Faint) },
    )
    TvText(one.name, TvType.ui(21), ink, Modifier.padding(top = 12.px), maxLines = 1)
}

/** A title with its wide picture, and why it's here */
@Composable
private fun Wide(shell: TvShell, id: String, title: StatsTitle, name: String, line: String, hold: (TvHeld) -> Unit) {
    val card = title.card()
    TvWideCard(id, tvWide(card), name, line, { shell.openTitle(card) }, hold, title = card, icon = null, blank = StatsWords.name(title), width = 404.px, height = 227.px)
}

// ---------------------------------------------------------------- where they lead

private fun TvShell.discover(arg: String, grid: JSONObject) {
    VeraSearchFocus.open.value = grid
    host.update(host.nav.go(TvRoute(TvScreen.DISCOVER, arg)))
}

private fun TvShell.genre(genre: StatsGenre): (() -> Unit)? {
    val type = genre.browseType ?: return null
    val name = genre.browseGenre ?: return null
    return { discover("genre/$type/$name", veraGridOf(type).put("genres", JSONObject().put(name, 1))) }
}

/** A decade's films, the best first, without the ones that were seen. (Everything before 1930 is one choice there.) */
private fun decadeGrid(decade: Int): JSONObject =
    veraGridOf("movie").put("sort", "rated").put("decades", JSONArray().put(if (decade < 1930) 1900 else decade))

private const val HALF = 840
private val Before = Color(0xFF77777F)
private val Lit = Color(0x24FFFFFF)
private val Faint = lerp(TvColour.Ground, TvColour.Amber, .5f)
