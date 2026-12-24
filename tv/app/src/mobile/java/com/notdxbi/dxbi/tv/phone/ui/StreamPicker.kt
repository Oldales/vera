package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.snap
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import kotlinx.coroutines.launch
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import com.notdxbi.dxbi.tv.PlayTarget
import com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata
import com.notdxbi.dxbi.tv.phone.StreamChoices
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.ui.cast.castHeading
import com.notdxbi.dxbi.tv.phone.ui.cast.castRing
import com.notdxbi.dxbi.tv.phone.ui.cast.castStyle
import com.notdxbi.dxbi.tv.phone.ui.cast.castTap
import com.notdxbi.dxbi.tv.phone.ui.cast.rememberCastTouch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

private val StreamCardShape = RoundedCornerShape(VeraRadius.Control)
private val StreamTagShape = RoundedCornerShape(VeraRadius.Micro)

/** The TV a stream list is for. [onPhone]: the viewer wants this one on the phone all the same; [onSwitch] changes that. */
class StreamPickerTv(val name: String, val onPhone: Boolean, val onSwitch: () -> Unit)

/**
 * The streams for one film or episode, the way dx.bi's stream list shows them: dx.bi's pick at the
 * top (Just press Play's choice: what you chose last time, else the best that's ready), then every
 * stream with its quality, HDR, source, codec, languages, size and seeds, to filter and sort.
 */
@Composable
fun StreamPicker(
    choices: StreamChoices?,
    title: String?,
    subtitle: String?,
    onPlay: (StreamOption) -> Unit,
    modifier: Modifier = Modifier,
    bottom: Dp = 24.dp,
    /** The ⋮ menu: another app, a Chromecast, or a download */
    onPlayIn: (StreamOption, PlayTarget) -> Unit = { s, _ -> onPlay(s) },
    /** a tap downloads the stream rather than playing it ("Choose the source myself") */
    downloading: Boolean = false,
    /** Movie online-release status badge when the film isn't out digitally yet */
    releaseBadge: VeraTitleMetadata.ReleaseBadge? = null,
    /** The ⋮'s "Wrong video": hides that file name (Stremio.veraWrongVideo); true once it's saved */
    onWrongVideo: (suspend (StreamOption) -> Boolean)? = null,
    /** A TV is connected: the one that suits it best comes first, and each stream says how it plays there */
    tv: StreamPickerTv? = null,
    /** The quality it opens in, one of [StreamOption.quality]: the one tapped for the TV. The list can still show the others. */
    startQuality: String? = null,
) {
    val casting = tv != null && !tv.onPhone && !downloading
    var quality by rememberSaveable(startQuality) { mutableStateOf(startQuality) }
    var provider by rememberSaveable { mutableStateOf<String?>(null) }
    var sort by rememberSaveable { mutableStateOf(StreamSort.Match) }
    var instantOnly by rememberSaveable { mutableStateOf(false) }
    val context = androidx.compose.ui.platform.LocalContext.current
    val scope = rememberCoroutineScope()
    val all = choices?.items.orEmpty()
    val wrongVideo: ((StreamOption) -> Unit)? = onWrongVideo?.let { save ->
        { s: StreamOption ->
            scope.launch {
                if (save(s)) {
                    VeraNotice.say(context, "Hidden. Undo in Settings → Streams → Hide streams with")
                } else VeraNotice.say(context, "Couldn't hide this file. Check Hide streams with for space.")
            }
            Unit
        }
    }
    // (for the TV: Vera's pick, in the quality the list shows)
    val best = if (casting) choices?.castBest { quality == null || it.quality == quality } else null
    val first = best.takeIf { sort == StreamSort.Match }
    val shown = remember(all, casting, quality, provider, sort, instantOnly, first) {
        if (casting) all.forTv(sort, quality, first) else all.sortedAs(sort, quality, provider, instantOnly)
    }
    val shownKeys = remember(shown) { veraUniqueKeys(shown) { "stream:${it.index}" } }
    val searching = choices == null || !choices.settled

    LazyColumn(modifier, contentPadding = PaddingValues(bottom = bottom)) {
        if (casting) item(key = "tv head") {
            CastPickerHead(title, subtitle, all.qualities(), quality, { quality = it }, sort) { sort = it }
        }
        else if (title != null) item {
            Column(Modifier.padding(horizontal = Gutter, vertical = VeraSpace.xs)) {
                Text(title, style = MaterialTheme.typography.titleLarge, color = Dx.Text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                subtitle?.let { Text(it, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis) }
            }
        }
        if (releaseBadge != null) item(key = "releaseNotice") {
            val amber = releaseBadge.tone == VeraTitleMetadata.BadgeTone.AMBER
            val bg = if (amber) VeraTokens.StatusWarnSurface else Dx.Raised
            val stroke = if (amber) VeraTokens.StatusWarn.copy(alpha = 0.36f) else VeraTokens.BorderSubtle
            val ink = if (amber) VeraTokens.StatusWarn else Dx.Text
            Box(
                Modifier
                    .padding(horizontal = Gutter, vertical = VeraSpace.sm)
                    .fillMaxWidth()
                    .clip(StreamCardShape)
                    .background(bg)
                    .border(1.dp, stroke, StreamCardShape)
                    .padding(horizontal = VeraSpace.md, vertical = VeraSpace.md),
            ) {
                Text(releaseBadge.detail, color = ink, style = MaterialTheme.typography.bodySmall)
            }
        }
        if (tv != null && !downloading) item(key = "tv") { CastPickerLine(tv) }
        // dx.bi's pick: one tap (for a TV it's the first of the list)
        if (!casting) choices?.picked?.let { best ->
            item(key = "pick") {
                val view = LocalView.current
                // (the theme's text colour as the card, ink chosen for it)
                val ink = VeraTokens.onColour(Dx.Text)
                Row(
                    Modifier.padding(Gutter, VeraSpace.md).fillMaxWidth().veraPress(0.97f).clip(RoundedCornerShape(VeraRadius.Control)).background(Dx.Text).clickable {
                        VeraHaptics.press(view)
                        onPlay(best)
                    }.padding(VeraSpace.lg),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(if (downloading) VeraUiIcons.Download else VeraUiIcons.Play, contentDescription = null, tint = ink, modifier = Modifier.size(30.dp))
                    Spacer(Modifier.width(VeraSpace.md))
                    Column(Modifier.weight(1f)) {
                        Text(if (downloading) "Download the best stream" else if (choices.sameAsLastTime) "Play · same as last time" else "Play the best stream", color = ink, style = MaterialTheme.typography.labelLarge)
                        Text(
                            listOf(best.label, best.provider, best.sizeText).filter { !it.isNullOrBlank() }.joinToString(" · "),
                            color = ink.copy(alpha = 0.65f),
                            style = MaterialTheme.typography.bodySmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                        if (best.filename.isNotBlank()) Text(best.filename, color = ink.copy(alpha = 0.55f), style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    }
                    if (best.instant) Icon(VeraUiIcons.Bolt, contentDescription = "Instant", tint = VeraTokens.StatusOkBadge)
                }
            }
        }
        // filters, only for what this list has
        if ((all.size > 1 || quality != null) && !casting) item(key = "filters") {
            val qualities = all.qualities()
            val providers = all.providers()
            // (no vertical padding: each chip's 48 dp touch box already leaves 7 dp above and below the pill)
            LazyRow(contentPadding = PaddingValues(horizontal = Gutter), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                item { Menu(sort.label, StreamSort.entries.map { it to it.label }) { sort = it } }
                if (qualities.size > 1 || quality != null) item { Menu(quality ?: "Any quality", listOf<Pair<String?, String>>(null to "Any quality") + qualities.map { it to it }) { quality = it } }
                if (providers.size > 1) item { Menu(provider ?: "Any source", listOf<Pair<String?, String>>(null to "Any source") + providers.map { it to it }) { provider = it } }
                if (all.any { it.instant } && all.any { !it.instant }) item {
                    Chip(if (instantOnly) "Instant only ✓" else "Instant only", selected = instantOnly) { instantOnly = !instantOnly }
                }
            }
        }
        itemsIndexed(shown, key = { i, _ -> shownKeys[i] }) { _, s -> StreamRow(s, picked = s.index == (if (casting) best?.index else choices?.pick), casting = casting, onPlayIn = { target -> onPlayIn(s, target) }, onWrong = wrongVideo?.takeIf { s.canHideFile }?.let { w -> { w(s) } }) { onPlay(s) } }
        if (searching) item {
            Row(Modifier.fillMaxWidth().padding(VeraSpace.xl), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                VeraCinemaArc(color = Dx.Accent, size = 18.dp, strokeWidth = 1.8.dp)
                Spacer(Modifier.width(VeraSpace.md))
                Text(if (all.isEmpty()) "Finding streams…" else "More addons answering…", color = Dx.Muted)
            }
        } else if (all.isEmpty()) item {
            if (releaseBadge == null) {
                Text("No streams found. Your addons may not have this one yet.", color = Dx.Muted, modifier = Modifier.padding(Gutter))
            }
        } else if (shown.isEmpty()) item {
            Text("Nothing matches those filters.", color = Dx.Muted, modifier = Modifier.padding(Gutter))
        }
    }
}

/** The list's head while a TV is connected: what it is for, and its two filters beside that */
@Composable
private fun CastPickerHead(title: String?, under: String?, qualities: List<String>, quality: String?, onQuality: (String?) -> Unit, sort: StreamSort, onSort: (StreamSort) -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(start = VeraSpace.gutter, end = VeraSpace.gutter, bottom = VeraSpace.xs),
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.md), verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title.orEmpty(), Modifier.semantics { heading() }, color = VeraTokens.TextPrimary, style = castHeading(18f), maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (!under.isNullOrBlank()) Text(under, Modifier.padding(top = 2.dp), color = VeraTokens.TextSecondary, style = castStyle(12.5f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
            // (a quality it was opened in can have nothing yet)
            if (qualities.size > 1 || quality != null) Menu(quality ?: "Quality", listOf<Pair<String?, String>>(null to "Any quality") + qualities.map { it to it }, small = true, onPick = onQuality)
            Menu(if (sort == StreamSort.Match) "Best" else sort.label, StreamSort.entries.map { it to it.label }, small = true, onPick = onSort)
        }
    }
}

/** Where a tap plays, and the way to the other */
@Composable
private fun CastPickerLine(tv: StreamPickerTv) {
    Row(
        Modifier.fillMaxWidth().padding(start = VeraSpace.gutter, end = VeraSpace.gutter, bottom = 6.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
    ) {
        val ink = if (tv.onPhone) VeraTokens.TextSecondary else VeraTokens.BrandAmber
        Icon(if (tv.onPhone) VeraUiIcons.Phone else VeraUiIcons.Casting, null, Modifier.size(18.dp), tint = ink)
        Text(
            if (tv.onPhone) "Playing on this phone" else "Casting to ${tv.name}", Modifier.weight(1f), color = ink, style = castStyle(13f, FontWeight.Medium),
            maxLines = 1, overflow = TextOverflow.Ellipsis,
        )
        val touch = rememberCastTouch()
        Box(
            Modifier.heightIn(min = VeraSize.touch).castTap(touch, null, onClick = tv.onSwitch).castRing(touch, VeraRadius.Control, insetY = 6.dp).padding(horizontal = VeraSpace.xs),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                if (tv.onPhone) "Play on TV" else "Play on phone", color = touch.mix(VeraTokens.Ivory, VeraTokens.TextSecondary),
                style = castStyle(13f, FontWeight.SemiBold).copy(textDecoration = TextDecoration.Underline), maxLines = 1,
            )
        }
    }
}

// (48 dp to touch, 34 dp to see: animated fluid pill with press scale and haptic tick)
@Composable
private fun Chip(label: String, selected: Boolean, onClick: () -> Unit) {
    val view = LocalView.current
    val calm = VeraCalm.current()
    val colorSpec = if (calm) snap<Color>() else VeraMotion.liquidColorSpec
    val bgState = animateColorAsState(if (selected) Dx.Text else Dx.Raised, colorSpec, label = "streamChipBg")
    val ink by animateColorAsState(if (selected) VeraTokens.onColour(Dx.Text) else Dx.Text, colorSpec, label = "streamChipInk")
    val touch = remember { MutableInteractionSource() }
    Box(
        Modifier.height(48.dp).clickable(interactionSource = touch, indication = null) {
            VeraHaptics.tick(view)
            onClick()
        },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.height(34.dp).veraPress(0.94f).clip(CircleShape).drawBehind { drawRect(bgState.value) }
                .indication(touch, androidx.compose.material3.ripple()).padding(horizontal = VeraSpace.lg),
            contentAlignment = Alignment.Center,
        ) { Text(label, color = ink, style = MaterialTheme.typography.labelMedium) }
    }
}

@Composable
private fun <T> Menu(label: String, options: List<Pair<T, String>>, small: Boolean = false, onPick: (T) -> Unit) {
    val view = LocalView.current
    var open by remember { mutableStateOf(false) }
    val touch = remember { MutableInteractionSource() }
    Box(
        Modifier.height(48.dp).clickable(interactionSource = touch, indication = null) {
            VeraHaptics.tick(view)
            open = true
        },
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier.height(34.dp).veraPress(0.94f).clip(CircleShape).background(Dx.Raised)
                .indication(touch, androidx.compose.material3.ripple()).padding(start = if (small) VeraSpace.md else VeraSpace.lg, end = VeraSpace.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(label, color = Dx.Text, style = if (small) castStyle(12.5f, FontWeight.SemiBold) else MaterialTheme.typography.labelMedium, maxLines = 1)
            Icon(VeraUiIcons.ChevronDown, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(18.dp))
        }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            options.forEach { (value, text) -> DropdownMenuItem(text = { Text(text) }, onClick = { VeraHaptics.tick(view); open = false; onPick(value) }) }
        }
    }
}

@Composable
private fun StreamRow(s: StreamOption, picked: Boolean, casting: Boolean, onPlayIn: (PlayTarget) -> Unit, onWrong: (() -> Unit)? = null, onPlay: () -> Unit) {
    val view = LocalView.current
    var menu by remember { mutableStateOf(false) }
    val phoneOnly = casting && !s.forTv
    Box(
        Modifier.padding(horizontal = Gutter, vertical = VeraSpace.xs).fillMaxWidth().graphicsLayer { alpha = if (phoneOnly) .62f else 1f }.veraPress(0.98f).clip(StreamCardShape).background(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.card())
            .border(1.dp, if (picked) Dx.Accent else VeraTokens.Hairline, StreamCardShape)
            .clickable {
                VeraHaptics.press(view)
                onPlay()
            },
    ) {
        Column(Modifier.padding(VeraSpace.md)) {
            // (while a TV is connected the words are as small as the cast design draws them, so its extra line fits)
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(if (casting) 5.dp else VeraSpace.sm)) {
                Tag(s.quality, strong = true, small = casting)
                if (s.dv) Tag("DOLBY VISION", small = casting) else if (s.hdr) Tag("HDR", small = casting)
                if (s.source.isNotEmpty() && s.source != "Other") Tag(s.source.uppercase(), colour = if (s.source == "CAM") VeraTokens.DestructiveBadge else null, small = casting)
                if (s.codec.isNotEmpty()) Tag(s.codec, small = casting)
                if (s.clip) Tag("CLIP", colour = VeraTokens.DestructiveBadge, small = casting) // (REV 146: too short or small to be the film)
                if (s.veraPrefer) Tag("PREFERRED", colour = Dx.Accent, small = casting) // (Vera: Settings → Streams)
                Spacer(Modifier.weight(1f))
                when {
                    s.instant -> Tag("INSTANT", colour = VeraTokens.StatusOkBadge, small = casting)
                    s.pending -> Tag("NOT CACHED", colour = VeraTokens.StatusWarnBadge, small = casting)
                    s.torrent -> Tag("TORRENT", small = casting)
                }
                // (the ⋮'s place: it's drawn over the card's corner below, so its touch can be 48 dp)
                Spacer(Modifier.width(26.dp).height(if (casting) 16.dp else 22.dp))
            }
            Spacer(Modifier.height(if (casting) 6.dp else VeraSpace.sm))
            val type = MaterialTheme.typography
            val small = castStyle(11.5f)
            if (s.filename.isNotBlank()) Text(s.filename, color = Dx.Text, style = if (casting) castStyle(12.5f, FontWeight.Medium, line = 1.3f) else type.bodyMedium, maxLines = 3, overflow = TextOverflow.Ellipsis)
            Text(
                listOf(s.provider, s.site).filter { it.isNotBlank() }.distinct().joinToString(" · "),
                Modifier.padding(top = if (casting) 3.dp else 0.dp),
                color = if (s.filename.isNotBlank()) Dx.Muted else Dx.Text,
                style = if (s.filename.isBlank()) type.titleSmall else if (casting) castStyle(12f) else type.labelMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val facts = s.facts()
            val under = if (casting) Modifier.padding(top = 2.dp) else Modifier
            if (facts.isNotEmpty()) Text(facts.joinToString(" · "), under, color = Dx.Muted, style = if (casting) small else type.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (casting) s.onTv()?.let { Text(it, under, color = Dx.Faint, style = small) }
            if (s.lesser) Text("Upscaled, high frame rate or 3D: may not look as good as it says", under, color = Dx.Faint, style = if (casting) small else type.bodySmall)
        }
        // The ⋮: 48 dp to touch in the card's top corner, 22 dp to see where it was (the card's 12 dp padding
        // plus the spacer above put the icon within a dp of its old place)
        Box(Modifier.align(Alignment.TopEnd)) {
            Box(
                Modifier.size(48.dp).veraPress(0.95f).clip(CircleShape).clickable { menu = true },
                contentAlignment = Alignment.Center,
            ) {
                Icon(VeraUiIcons.MoreVert, contentDescription = "More ways to play", tint = Dx.Muted, modifier = Modifier.size(22.dp))
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text("Play with external player") }, onClick = { menu = false; onPlayIn(PlayTarget.External) })
                // (a torrent plays from the phone itself: a TV can't reach it)
                if (s.forTv && !casting) DropdownMenuItem(text = { Text("Cast to a TV") }, onClick = { menu = false; onPlayIn(PlayTarget.Cast) })
                DropdownMenuItem(text = { Text("Download") }, onClick = { menu = false; onPlayIn(PlayTarget.Download) })
                // (a copy that isn't what its name says, such as porn under a film's name: hidden by file name,
                // undone in Settings → Streams → Hide streams with)
                if (onWrong != null) DropdownMenuItem(
                    text = {
                        Column {
                            Text("Wrong video")
                            Text("Hide files with this name", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                        }
                    },
                    onClick = { menu = false; onWrong() },
                )
            }
        }
    }
}

/** A TV can be handed it */

/** What the list says about it while a TV is connected; null: nothing is known about its sound */
private fun StreamOption.onTv(): String? = when {
    torrent -> "Phone only · TV can't play torrents"
    !castable -> "Phone only · TV can't open this link"
    sound == com.notdxbi.dxbi.tv.playback.CastSound.PLAIN -> "Plays directly on TV"
    else -> com.notdxbi.dxbi.tv.playback.CastSound.note(sound)
}

@Composable
private fun Tag(text: String, strong: Boolean = false, colour: Color? = null, small: Boolean = false) {
    Text(
        text,
        color = when {
            colour != null -> VeraTokens.onColour(colour)
            strong -> VeraTokens.onColour(Dx.Text)
            else -> Dx.Text
        },
        style = if (small) castStyle(10f, FontWeight.ExtraBold).copy(letterSpacing = .02.em) else MaterialTheme.typography.labelSmall,
        fontWeight = if (small) FontWeight.ExtraBold else FontWeight.Black,
        maxLines = if (small) 1 else Int.MAX_VALUE,
        modifier = Modifier.clip(StreamTagShape).background(colour ?: if (strong) Dx.Text else VeraTokens.Surface3)
            .padding(horizontal = if (small) 6.dp else VeraSpace.sm, vertical = VeraSpace.hair),
    )
}
