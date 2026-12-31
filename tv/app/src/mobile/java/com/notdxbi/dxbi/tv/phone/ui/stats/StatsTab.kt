package com.notdxbi.dxbi.tv.phone.ui.stats

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.IntrinsicSize
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.wrapContentSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.Art
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.StatsClock
import com.notdxbi.dxbi.tv.phone.ui.StatsFlags
import com.notdxbi.dxbi.tv.phone.ui.StatsGenre
import com.notdxbi.dxbi.tv.phone.ui.StatsPage
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.StoryWords
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.story.StoryRed

/** Where the Stats and History pages lead */
internal class StatsGoes(
    val open: (Title) -> Unit,
    val list: (StatsList) -> Unit,
    val decade: (Int) -> Unit,
    val genre: (type: String, genre: String) -> Unit,
    /** null: no TMDB key, so there's no page of a person to open */
    val person: ((name: String, photo: String?) -> Unit)?,
    val hidden: () -> Unit,
    /** The December story of a year */
    val story: (Int) -> Unit,
)

@Composable
internal fun StatsTab(model: StatsModel, list: LazyListState, clock: StatsClock, kids: Boolean, goes: StatsGoes) {
    val page = model.page
    val first = model.thisYear
    // (what this device has comes at once; only a new one waits for the server)
    if (page == null || (page.empty && page.flags.loading)) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
            // (another year on its way: the chips stay where they are)
            if (first != null && !first.flags.loading) StatsYears(first, model)
            if (model.failed) StatsFailed(model::retry) else StatsStill()
        }
        return
    }
    val chips = (first ?: page).years.size > 1 || model.history?.imported.orEmpty().isNotEmpty()
    LazyColumn(Modifier.fillMaxSize(), state = list, contentPadding = PaddingValues(bottom = VeraSpace.xxxl)) {
        item("notes") { StatsNotes(page.flags, kids, model::turnOn) }
        if (chips || !page.empty) item("years") { StatsYears(first ?: page, model) }
        // (early in January this year can still be empty, and last year's story is out)
        page.story?.let { year -> item("story") { StatsStoryCard(year, page.top.map { it.title }) { goes.story(year) } } }
        if (!page.empty) statsParts(page, clock, goes)
        else item("empty") {
            // (nothing saved here and no internet: other devices may well have something)
            if (!rememberStatsOnline(model::retry) && !chips) StatsFailed(model::retry)
            else StatsEmpty("Nothing here yet", "Watch something for at least 5 minutes and it shows up here.")
        }
    }
}

@Composable
internal fun StatsFailed(onRetry: () -> Unit) =
    StatsEmpty("Your stats didn't load", "Check your connection.\nNothing you watched is lost.", action = "Try again", onAction = onRetry)

@Composable
internal fun StatsNotes(flags: StatsFlags, kids: Boolean, onTurnOn: () -> Unit) = Column {
    if (flags.off) StatsCard(
        "Watch stats are off", "Nothing new is being counted. What you already have stays here until you delete it.",
        // (Settings is behind the parental PIN on a Kids profile)
        actions = if (kids) null else ({ StatsAction("Turn on", onClick = onTurnOn) }),
    )
    if (flags.full) StatsCard("Your sync space is full", "New watches are kept on this device but don't reach your other devices. Deleting old lines in History makes room.")
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StatsYears(page: StatsPage, model: StatsModel) {
    // (36 dp to look at, 48 to touch: the gap above is 14 to the eye)
    FlowRow(Modifier.statsSides().padding(top = VeraSpace.sm), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
        page.years.forEachIndexed { i, year ->
            val key = if (i == 0) StatsModel.NOW else "$year"
            StatsChip("$year", model.year == key) { model.choose(key) }
        }
        StatsChip("All time", model.year == StatsModel.ALL) { model.choose(StatsModel.ALL) }
    }
}

@Composable
private fun StatsChip(label: String, on: Boolean, onClick: () -> Unit) {
    val view = LocalView.current
    Box(
        Modifier.heightIn(min = VeraSize.touch).veraPress(0.95f).selectable(on, interactionSource = null, indication = null, role = Role.Tab) {
            if (!on) VeraHaptics.segment(view)
            onClick()
        },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.heightIn(min = VeraSize.chip).clip(ChipShape).background(if (on) VeraTokens.ChipSelectedBg else Dx.Raised).padding(horizontal = 14.dp, vertical = VeraSpace.xs),
            contentAlignment = Alignment.Center,
        ) { Text(label, color = if (on) VeraTokens.OnLight else VeraTokens.TextSecondary, style = StatsType.small) }
    }
}

/** "Your 2026": its story is out. Three posters lean out of its corner while the words leave them room */
@Composable
private fun StatsStoryCard(year: Int, titles: List<StatsTitle>, onClick: () -> Unit) {
    val (name, text) = StoryWords.card(year)
    val large = statsLargeText()
    Box(
        Modifier.statsSides().padding(top = VeraSpace.lg).fillMaxWidth().heightIn(min = 104.dp).veraPress(0.982f).clip(StoryShape).background(StoryRed)
            .clickable(role = Role.Button, onClick = onClick),
    ) {
        Column(Modifier.align(Alignment.CenterStart).then(if (large) Modifier.padding(VeraSpace.lg) else Modifier.padding(start = VeraSpace.lg).width(164.dp))) {
            Text(name, color = VeraTokens.Ivory, style = MaterialTheme.typography.titleMedium)
            Text(text, color = StoryCardInk, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.xs))
        }
        // (the one in the middle lies over the others, a little higher)
        if (!large) for (i in listOf(0, 2, 1)) titles.getOrNull(i)?.let { title ->
            Box(
                Modifier.matchParentSize().padding(end = (108 - i * 48).dp).wrapContentSize(Alignment.TopEnd, unbounded = true).offset(y = if (i == 1) 4.dp else 14.dp)
                    .graphicsLayer { rotationZ = (i - 1) * 5f }.clearAndSetSemantics {},
            ) { Art(remember(title) { title.card().poster }, "", Modifier.size(76.dp, 114.dp)) }
        }
    }
}

private val StoryShape = RoundedCornerShape(VeraRadius.Sheet)
private val StoryCardInk = Color(0xFFFBE9DF)

private val ChipShape = RoundedCornerShape(VeraRadius.Control)

private fun LazyListScope.statsParts(page: StatsPage, clock: StatsClock, goes: StatsGoes) {
    item("total") { StatsTotal(page) }
    if (page.months.isNotEmpty()) item("months") { StatsMonths(page.months) }
    else if (page.days.isNotEmpty()) item("days") { StatsDays(page) }
    if (page.top.isNotEmpty()) item("top") { StatsTopTitles(page, goes) }
    if (page.liked.isNotEmpty()) item("liked") { StatsLiked(page, goes) }
    if (page.actors.isNotEmpty() || page.directors.isNotEmpty()) item("people") { StatsPeople(page, goes) }
    if (page.genres.isNotEmpty()) item("genres") { StatsGenres(page.genres, goes) }
    if (page.decades.isNotEmpty()) item("decades") { StatsDecades(page, goes) }
    if (page.hours.any { it > 0 }) item("habits") { StatsHabits(page, clock, goes) }
    if (page.dropped.isNotEmpty()) item("dropped") { StatsDroppedTitles(page, clock, goes) }
    item("foot") {
        Text(
            StatsWords.footnote(page.since), color = Dx.Faint,
            style = MaterialTheme.typography.bodyMedium.copy(fontSize = 12.sp, lineHeight = 18.sp),
            modifier = Modifier.statsSides().padding(top = VeraSpace.section),
        )
    }
}

@Composable
private fun StatsTotal(page: StatsPage) = Column(Modifier.statsSides().padding(top = VeraSpace.lg)) {
    // (big enough already: large text leaves it as it is)
    val scale = LocalDensity.current.fontScale.coerceAtLeast(1f)
    Text(
        StatsWords.time(page.seconds), color = Dx.Text,
        style = MaterialTheme.typography.displaySmall.copy(fontSize = 46.sp / scale, lineHeight = 50.sp / scale, letterSpacing = (-0.01).em),
        modifier = Modifier.semantics { heading() },
    )
    StatsSub(StatsWords.totalLines(page).joinToString("\n"))
    Column(Modifier.padding(top = 18.dp), verticalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
        for (two in StatsWords.tiles(page).chunked(2)) Row(Modifier.height(IntrinsicSize.Max), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
            for ((number, what) in two) StatsTile(number, what, Modifier.weight(1f).fillMaxHeight())
            if (two.size == 1) Spacer(Modifier.weight(1f))
        }
    }
}

@Composable
private fun StatsTile(number: String, what: String, modifier: Modifier) = Column(
    modifier.clip(TileShape).background(VeraLook.card()).semantics(mergeDescendants = true) {}.padding(horizontal = VeraSpace.lg, vertical = 14.dp),
) {
    Text(number, color = Dx.Text, style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.SemiBold))
    Text(what, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
}

private val TileShape = RoundedCornerShape(14.dp)

@Composable
private fun StatsMonths(months: List<Long>) = StatsSection("Month by month") {
    val names = StatsWords.monthNames()
    val said = "Hours watched per month: " + months.mapIndexedNotNull { i, s -> if (s > 0) "${names[i]} ${StatsWords.rounded(s)}" else null }.joinToString(", ")
    StatsBarChart(months, names.map { it.take(1) }, 100.dp, said, Modifier.padding(top = 14.dp), everyValue = false)
}

@Composable
private fun StatsDays(page: StatsPage) = StatsSection("Last 30 days") {
    // (goes by the day itself: tomorrow the same bar is another one)
    var day by rememberSaveable { mutableStateOf<String?>(null) }
    val picked = page.days.indexOfFirst { it.day == day }.takeIf { it >= 0 }
    val (strong, rest) = StatsWords.chartLine(page.days, picked)
    StatsSub(
        buildAnnotatedString {
            withStyle(SpanStyle(color = VeraTokens.TextSecondary, fontWeight = FontWeight.SemiBold)) { append(strong) }
            append(rest)
        },
        Modifier.semantics { liveRegion = LiveRegionMode.Polite },
    )
    // (a first year has nothing beside it, so there's nothing to tell apart)
    if (page.days.any { it.before > 0 }) StatsLegend()
    StatsDaysChart(page.days, picked, { day = it?.let { i -> page.days[i].day } }, Modifier.padding(top = 14.dp))
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StatsLegend() = FlowRow(Modifier.padding(top = VeraSpace.md), horizontalArrangement = Arrangement.spacedBy(VeraSpace.lg)) {
    StatsLegendWord("This year", Dx.Accent)
    StatsLegendWord("Last year", StatsBefore)
}

@Composable
private fun StatsLegendWord(name: String, color: Color) = Row(verticalAlignment = Alignment.CenterVertically) {
    Box(Modifier.size(10.dp).clip(RoundedCornerShape(2.dp)).background(color))
    Text(name, color = VeraTokens.TextSecondary, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(start = 6.dp))
}

@Composable
private fun StatsTopTitles(page: StatsPage, goes: StatsGoes) =
    StatsSection("Top titles", if (page.top.size > TOP) "See all ${page.top.size}" else null, { goes.list(StatsList.TOP) }) {
        Column(Modifier.padding(top = VeraSpace.sm)) {
            page.top.take(TOP).forEachIndexed { i, t -> StatsTitleRow(t.title, t.title.name, StatsWords.top(t), number = i + 1, onOpen = goes.open) }
        }
    }

private const val TOP = 5
private const val LIKED = 8

@Composable
private fun StatsLiked(page: StatsPage, goes: StatsGoes) = Column {
    StatsSection("You liked", if (page.liked.size > LIKED) "See all ${page.liked.size}" else null, { goes.list(StatsList.LIKED) })
    StatsPosters(page.liked.take(LIKED), goes.open)
}

/** Posters in a row, to the screen's edges */
@Composable
internal fun StatsPosters(titles: List<StatsTitle>, onOpen: (Title) -> Unit) = LazyRow(
    Modifier.padding(top = VeraSpace.md), contentPadding = PaddingValues(horizontal = LocalStatsSide.current),
    horizontalArrangement = Arrangement.spacedBy(10.dp),
) { items(titles, key = { it.id }) { StatsPoster(it, Modifier.width(100.dp), onOpen = onOpen) } }

@Composable
private fun StatsGenres(genres: List<StatsGenre>, goes: StatsGoes) = StatsSection("Genres") {
    val most = genres.maxOf { it.seconds }.coerceAtLeast(1)
    Column(Modifier.padding(top = VeraSpace.sm)) {
        for (genre in genres) {
            val type = genre.browseType
            val name = genre.browseGenre
            StatsGenreRow(genre, genre.seconds.toFloat() / most, if (type != null && name != null) ({ goes.genre(type, name) }) else null)
        }
    }
}

@Composable
private fun StatsGenreRow(genre: StatsGenre, part: Float, onClick: (() -> Unit)?) {
    val large = statsLargeText()
    Column(
        Modifier.fillMaxWidth()
            .then(if (onClick == null) Modifier.semantics(mergeDescendants = true) {} else Modifier.veraPress(0.982f).clickable(onClickLabel = "Browse ${genre.name}", role = Role.Button, onClick = onClick))
            .heightIn(min = VeraSize.touch).padding(vertical = if (large) VeraSpace.sm else 0.dp),
        verticalArrangement = Arrangement.Center,
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            Text(
                genre.name, color = Dx.Text, style = MaterialTheme.typography.labelLarge.copy(fontSize = 14.sp, lineHeight = 20.sp), maxLines = if (large) 2 else 1,
                modifier = if (large) Modifier.weight(1f) else Modifier.width(86.dp),
            )
            if (!large) StatsBarLine(part, Modifier.weight(1f))
            Text(StatsWords.rounded(genre.seconds), color = Dx.Muted, style = StatsType.sub, textAlign = TextAlign.End, maxLines = 1, modifier = if (large) Modifier else Modifier.width(52.dp))
            Box(Modifier.size(16.dp)) { if (onClick != null) StatsChevron(16.dp) }
        }
        // (its name over it, so both can be as long as they are)
        if (large) StatsBarLine(part, Modifier.fillMaxWidth().padding(top = 6.dp))
    }
}

@Composable
private fun StatsDecades(page: StatsPage, goes: StatsGoes) = StatsSection("Films by decade") {
    StatsSub("Tap one for its best films you haven't seen")
    StatsBarChart(
        page.decades.map { it.films.toLong() }, page.decades.map { "${it.decade}s" }, 84.dp, "", Modifier.padding(top = 14.dp),
        everyValue = true, value = { "$it" }, onBar = { goes.decade(page.decades[it].decade) },
    )
}

@Composable
private fun StatsHabits(page: StatsPage, clock: StatsClock, goes: StatsGoes) = StatsSection("Habits") {
    StatsSub(StatsWords.habits(page, clock.hours24))
    val most = page.hours.indices.maxBy { page.hours[it] }
    StatsBarChart(
        page.hours, List(24) { if (it % 6 == 0) StatsWords.hour(it, clock.hours24) else "" }, 72.dp,
        "Hours watched by time of day. Most around ${StatsWords.hour(most, clock.hours24)}, ${StatsWords.rounded(page.hours[most])}", Modifier.padding(top = 14.dp),
    )
    val names = StatsWords.weekdayNames(page.weekStart)
    StatsBarChart(
        page.weekdays, names, 72.dp, "Hours watched by day of the week: " + page.weekdays.mapIndexed { i, s -> "${names[i]} ${StatsWords.rounded(s)}" }.joinToString(", "),
        Modifier.padding(top = 14.dp),
    )
    Column(Modifier.padding(top = VeraSpace.lg)) {
        page.binge?.let { page.title(it.id) }?.let { StatsTitleRow(it, "Biggest binge", *StatsWords.binge(page, clock.today).toTypedArray(), onOpen = goes.open) }
        page.again.firstNotNullOfOrNull(page::title)?.let { StatsTitleRow(it, "Watched again", StatsWords.again(page), onOpen = goes.open) }
    }
}

@Composable
private fun StatsDroppedTitles(page: StatsPage, clock: StatsClock, goes: StatsGoes) = StatsSection("Dropped") {
    Column(Modifier.padding(top = VeraSpace.sm)) {
        for (t in page.dropped) StatsTitleRow(t.title, t.title.name, StatsWords.dropped(page, t, clock.today), onOpen = goes.open)
    }
}
