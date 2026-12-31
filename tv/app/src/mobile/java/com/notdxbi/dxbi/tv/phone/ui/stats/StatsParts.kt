package com.notdxbi.dxbi.tv.phone.ui.stats

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.text.format.DateFormat
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredHeight
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineBreak
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.diagnostics.VeraLab
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.Art
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.StatsClock
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraPoster
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraPoster
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPoster
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import java.util.Calendar
import java.util.Locale

// What the Stats and History pages are made of. The sizes are the approved mockup's (round 2, 412 dp wide).

/** The margin left and right: the gutter, and more on a wide screen, where the page keeps to the middle */
internal val LocalStatsSide = compositionLocalOf { VeraSpace.gutter }
internal fun statsSide(width: Dp): Dp = maxOf(VeraSpace.gutter, (width - STATS_WIDTH) / 2)
private val STATS_WIDTH = 600.dp

@Composable
internal fun Modifier.statsSides(): Modifier = padding(horizontal = LocalStatsSide.current)

/** From here on names take two lines, and what doesn't fit beside them goes */
@Composable
internal fun statsLargeText(): Boolean = LocalDensity.current.fontScale >= 1.3f

internal object StatsType {
    /** 13/18: every line under a name */
    val sub: TextStyle @Composable get() = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Medium, lineHeight = 18.sp)
    /** 13/18, strong */
    val small: TextStyle @Composable get() = MaterialTheme.typography.labelMedium.copy(lineHeight = 18.sp)
    /** 15/20, a menu's and a button's */
    val action: TextStyle @Composable get() = MaterialTheme.typography.labelLarge.copy(lineHeight = 20.sp)
}

/** Today, the device's own way to write a time, and its clock */
@Composable
internal fun rememberStatsClock(): StatsClock {
    val context = LocalContext.current
    val now = Calendar.getInstance().apply { timeInMillis = VeraLab.now() }
    val today = "%04d-%02d-%02d".format(Locale.ROOT, now.get(Calendar.YEAR), now.get(Calendar.MONTH) + 1, now.get(Calendar.DAY_OF_MONTH))
    val hours24 = DateFormat.is24HourFormat(context)
    return remember(today, hours24) {
        val calendar = Calendar.getInstance()
        StatsClock(today, hours24) { ms ->
            calendar.timeInMillis = ms
            calendar.get(Calendar.HOUR_OF_DAY) * 60 + calendar.get(Calendar.MINUTE)
        }
    }
}

internal fun statsOnline(context: Context): Boolean = runCatching {
    val network = context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
    network.getNetworkCapabilities(network.activeNetwork)?.hasCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
}.getOrDefault(true)

/** A part of the page: its name, "See all 29", and what's under it */
@Composable
internal fun StatsSection(name: String, all: String? = null, onAll: () -> Unit = {}, line: (@Composable () -> Unit)? = null) {
    Column(Modifier.statsSides().padding(top = VeraSpace.xxxl)) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.SpaceBetween) {
            Text(name, color = Dx.Text, style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f).semantics { heading() })
            if (all != null) StatsAll(all, onAll)
        }
        line?.invoke()
    }
}

/** (its touch area reaches past the heading's line, which stays as low as the ones without it) */
@Composable
private fun StatsAll(label: String, onClick: () -> Unit) {
    Box(Modifier.height(if (statsLargeText()) VeraSize.touch else 22.dp), contentAlignment = Alignment.CenterEnd) {
        Row(
            Modifier.requiredHeight(VeraSize.touch).veraPress(0.95f).clickable(role = Role.Button, onClick = onClick).padding(start = VeraSpace.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(label, color = Dx.Muted, style = StatsType.small, maxLines = 1)
            Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(16.dp))
        }
    }
}

/** The quiet line under a heading */
@Composable
internal fun StatsSub(text: AnnotatedString, modifier: Modifier = Modifier) =
    Text(text, color = Dx.Muted, style = StatsType.sub, modifier = modifier.padding(top = 3.dp))

@Composable
internal fun StatsSub(text: String, modifier: Modifier = Modifier) = StatsSub(AnnotatedString(text), modifier)

@Composable
internal fun StatsChevron(size: Dp = VeraSize.iconSmall) = Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = Dx.Faint, modifier = Modifier.size(size))

private val ThumbShape = RoundedCornerShape(7.dp)

/** A title's small poster in a row. [flies]: its page grows out of it */
@Composable
internal fun StatsThumb(title: StatsTitle, flies: VeraPoster? = null) =
    // (its name is beside it: none on the picture, and TalkBack says it once)
    Art(remember(title) { title.card().poster }, "", Modifier.size(44.dp, 66.dp).veraPoster(flies), ThumbShape)

/** What a row's words are: a name in the heading's letters, and the lines under it */
@Composable
internal fun RowScope.StatsRowWords(name: String, vararg lines: String, big: Boolean = false) {
    Column(Modifier.weight(1f)) {
        Text(
            name, color = Dx.Text, style = if (big) MaterialTheme.typography.titleMedium else MaterialTheme.typography.titleSmall,
            maxLines = if (statsLargeText()) 2 else 1, overflow = TextOverflow.Ellipsis,
        )
        for (line in lines) Text(line, color = Dx.Muted, style = StatsType.sub)
    }
}

/** A row with a poster: 82 dp, all of it a button when there's somewhere to go */
@Composable
internal fun StatsRowFrame(onClick: (() -> Unit)?, modifier: Modifier = Modifier, label: String? = null, content: @Composable RowScope.() -> Unit) {
    Row(
        modifier.fillMaxWidth()
            .then(if (onClick == null) Modifier.semantics(mergeDescendants = true) {} else Modifier.veraPress(0.982f).clickable(onClickLabel = label, role = Role.Button, onClick = onClick))
            .padding(vertical = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(14.dp),
        content = content,
    )
}

/** A title that opens its page: "1", its poster, its name and what there is to say about it */
@Composable
internal fun StatsTitleRow(title: StatsTitle, name: String, vararg lines: String, number: Int? = null, onOpen: (Title) -> Unit) {
    val card = remember(title) { title.card() }
    val flies = rememberVeraPoster(card, 7.dp)
    StatsRowFrame({ flies?.open { onOpen(card) } ?: onOpen(card) }) {
        if (number != null) Text("$number", color = Dx.Faint, style = StatsType.small, textAlign = TextAlign.Center, modifier = Modifier.widthIn(min = 14.dp))
        StatsThumb(title, flies)
        StatsRowWords(name, *lines)
    }
}

/** A poster of its own that opens its page */
@Composable
internal fun StatsPoster(title: StatsTitle, modifier: Modifier, round: Dp = 9.dp, onOpen: (Title) -> Unit) {
    val card = remember(title) { title.card() }
    val flies = rememberVeraPoster(card, round)
    val shape = remember(round) { RoundedCornerShape(round) }
    Art(
        card.poster, StatsWords.name(title),
        modifier.aspectRatio(2 / 3f).veraPress(0.96f).veraPoster(flies).clip(shape)
            .clickable(role = Role.Button) { flies?.open { onOpen(card) } ?: onOpen(card) },
        shape,
    )
}

/** Back, in a header's first 48 dp */
@Composable
internal fun StatsBack(onBack: () -> Unit) = IconButton(modifier = Modifier.veraPress(0.92f), onClick = onBack) {
    Icon(VeraUiIcons.ArrowBack, contentDescription = "Back", tint = Dx.Text)
}

/** Past the grid's own margins, to the screen's edges */
internal fun Modifier.statsEdges(side: Dp): Modifier = layout { measurable, constraints ->
    val out = side.roundToPx()
    val placed = measurable.measure(constraints.copy(minWidth = 0, maxWidth = constraints.maxWidth + 2 * out))
    layout(constraints.maxWidth, placed.height) { placed.place(-out, 0) }
}

@Composable
internal fun StatsStillPoster() = Box(Modifier.fillMaxWidth().aspectRatio(2 / 3f).clip(RoundedCornerShape(VeraRadius.Control)).background(VeraTokens.Placeholder))

/** Something to know first: Watch stats is off, no room on the server, the titles from before Vera */
@Composable
internal fun StatsCard(name: String, text: String, modifier: Modifier = Modifier, actions: (@Composable RowScope.() -> Unit)? = null) {
    Column(
        modifier.statsSides().padding(top = VeraSpace.lg).fillMaxWidth().clip(CardShape).background(VeraLook.card())
            .padding(horizontal = VeraSpace.lg).padding(top = 14.dp, bottom = if (actions == null) 14.dp else VeraSpace.sm),
    ) {
        Text(name, color = Dx.Text, style = MaterialTheme.typography.titleSmall, modifier = Modifier.semantics { heading() })
        Text(text, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium.copy(fontSize = 13.sp, lineHeight = 19.sp), modifier = Modifier.padding(top = VeraSpace.xs))
        if (actions != null) Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.xl), content = actions)
    }
}

private val CardShape = RoundedCornerShape(VeraRadius.Sheet)

/** A word to tap: 48 dp high */
@Composable
internal fun StatsAction(label: String, quiet: Boolean = false, enabled: Boolean = true, onClick: () -> Unit) {
    Box(
        Modifier.heightIn(min = VeraSize.touch).veraPress(0.95f, enabled = enabled).clickable(enabled = enabled, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.CenterStart,
    ) { Text(label, color = if (quiet) Dx.Muted else Dx.Text, style = StatsType.small) }
}

/** A page with nothing on it: why, and what to do about it */
@Composable
internal fun StatsEmpty(name: String, text: String, modifier: Modifier = Modifier, action: String? = null, onAction: () -> Unit = {}) {
    Column(modifier.fillMaxWidth().padding(horizontal = 44.dp).padding(top = 120.dp, bottom = VeraSpace.xxl), horizontalAlignment = Alignment.CenterHorizontally) {
        Text(name, color = Dx.Text, style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center, modifier = Modifier.semantics { heading() })
        Text(
            text, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium.copy(lineBreak = LineBreak.Heading), textAlign = TextAlign.Center,
            modifier = Modifier.padding(top = VeraSpace.sm).widthIn(max = 280.dp),
        )
        if (action != null) Box(
            Modifier.padding(top = 14.dp).widthIn(max = 324.dp).fillMaxWidth().heightIn(min = VeraSize.touch).veraPress(0.982f)
                .clip(RoundedCornerShape(VeraRadius.Control)).background(Dx.Raised).clickable(role = Role.Button, onClick = onAction)
                .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
            contentAlignment = Alignment.Center,
        ) { Text(action, color = Dx.Text, style = StatsType.action) }
    }
}

/** The page's shapes while there's nothing of it yet: they hold still */
@Composable
internal fun StatsStill(history: Boolean = false) {
    @Composable
    fun shape(width: Dp, height: Dp, top: Dp, round: Dp = VeraRadius.Poster) =
        Box(Modifier.padding(top = top).size(width, height).clip(RoundedCornerShape(round)).background(VeraTokens.Placeholder))

    @Composable
    fun row() = Row(Modifier.padding(top = VeraSpace.lg), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        shape(44.dp, 66.dp, 0.dp, 7.dp)
        shape(190.dp, 16.dp, 0.dp)
    }
    Column(Modifier.fillMaxWidth().statsSides().semantics { contentDescription = "Loading" }) {
        if (history) {
            repeat(3) {
                shape(120.dp, 18.dp, VeraSpace.xxl)
                repeat(2) { row() }
            }
            return@Column
        }
        shape(220.dp, 46.dp, 72.dp)
        shape(250.dp, 16.dp, 10.dp)
        repeat(2) { i ->
            Row(Modifier.padding(top = if (i == 0) 18.dp else VeraSpace.sm), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                repeat(2) { Box(Modifier.weight(1f).height(71.dp).clip(RoundedCornerShape(14.dp)).background(VeraTokens.Placeholder)) }
            }
        }
        shape(120.dp, 20.dp, 36.dp)
        Box(Modifier.padding(top = 18.dp).fillMaxWidth().height(150.dp).clip(RoundedCornerShape(VeraRadius.Poster)).background(VeraTokens.Placeholder))
        shape(96.dp, 20.dp, 36.dp)
        repeat(2) { row() }
    }
}
