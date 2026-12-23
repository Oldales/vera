package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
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
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.PlayTarget
import com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata
import com.notdxbi.dxbi.tv.phone.StreamChoices
import com.notdxbi.dxbi.tv.phone.StreamOption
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

private enum class Sort(val label: String) { Match("Best match"), Best("Best quality"), Seeds("Most seeds"), Largest("Largest first"), Smallest("Smallest first"), Addon("Addon order") }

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
    /** A TV is connected: each stream says when its sound may not play there */
    casting: Boolean = false,
) {
    var quality by rememberSaveable { mutableStateOf<String?>(null) }
    var provider by rememberSaveable { mutableStateOf<String?>(null) }
    var sort by rememberSaveable { mutableStateOf(Sort.Match) }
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
    val shown = remember(all, quality, provider, sort, instantOnly) {
        val kept = all.filter { (quality == null || it.quality == quality) && (provider == null || it.provider == provider) && (!instantOnly || it.instant) }
        when (sort) {
            // (Vera: canonical Best match order already places eligible preferred streams first; fallback for legacy lists without veraRank)
            Sort.Match -> if (kept.any { it.veraRank != 0.0 }) kept.sortedByDescending { it.veraRank } else kept.sortedWith(StreamOption.BEST).let { list ->
                val first = list.filter { it.veraPrefer }
                if (first.isNotEmpty() && (first.any { it.instant } || list.none { it.instant })) first + list.filterNot { it.veraPrefer } else list
            }
            Sort.Best -> kept.sortedWith(StreamOption.BEST)
            Sort.Seeds -> kept.sortedByDescending { it.seeds }
            Sort.Largest -> kept.sortedByDescending { it.size }
            Sort.Smallest -> kept.sortedBy { if (it.size > 0) it.size else Double.MAX_VALUE }
            Sort.Addon -> kept
        }
    }
    val shownKeys = remember(shown) { veraUniqueKeys(shown) { "stream:${it.index}" } }
    val searching = choices == null || !choices.settled

    LazyColumn(modifier, contentPadding = PaddingValues(bottom = bottom)) {
        if (title != null) item {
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
        // dx.bi's pick: one tap
        choices?.picked?.let { best ->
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
        if (all.size > 1) item(key = "filters") {
            val qualities = all.map { it.quality }.distinct().sortedByDescending { q -> all.first { it.quality == q }.res }
            val providers = all.map { it.provider }.filter { it.isNotBlank() }.distinct()
            // (no vertical padding: each chip's 48 dp touch box already leaves 7 dp above and below the pill)
            LazyRow(contentPadding = PaddingValues(horizontal = Gutter), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                item { Menu(sort.label, Sort.entries.map { it to it.label }) { sort = it } }
                if (qualities.size > 1) item { Menu(quality ?: "Any quality", listOf<Pair<String?, String>>(null to "Any quality") + qualities.map { it to it }) { quality = it } }
                if (providers.size > 1) item { Menu(provider ?: "Any source", listOf<Pair<String?, String>>(null to "Any source") + providers.map { it to it }) { provider = it } }
                if (all.any { it.instant } && all.any { !it.instant }) item {
                    Chip(if (instantOnly) "Instant only ✓" else "Instant only", selected = instantOnly) { instantOnly = !instantOnly }
                }
            }
        }
        itemsIndexed(shown, key = { i, _ -> shownKeys[i] }) { _, s -> StreamRow(s, picked = s.index == choices?.pick, casting = casting && !s.torrent, onPlayIn = { target -> onPlayIn(s, target) }, onWrong = wrongVideo?.takeIf { s.canHideFile }?.let { w -> { w(s) } }) { onPlay(s) } }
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
private fun <T> Menu(label: String, options: List<Pair<T, String>>, onPick: (T) -> Unit) {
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
                .indication(touch, androidx.compose.material3.ripple()).padding(start = VeraSpace.lg, end = VeraSpace.sm),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(label, color = Dx.Text, style = MaterialTheme.typography.labelMedium)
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
    Box(
        Modifier.padding(horizontal = Gutter, vertical = VeraSpace.xs).fillMaxWidth().veraPress(0.98f).clip(StreamCardShape).background(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.card())
            .border(1.dp, if (picked) Dx.Accent else VeraTokens.Hairline, StreamCardShape)
            .clickable {
                VeraHaptics.press(view)
                onPlay()
            },
    ) {
        Column(Modifier.padding(VeraSpace.md)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                Tag(s.quality, strong = true)
                if (s.dv) Tag("DOLBY VISION") else if (s.hdr) Tag("HDR")
                if (s.source.isNotEmpty() && s.source != "Other") Tag(s.source.uppercase(), colour = if (s.source == "CAM") VeraTokens.DestructiveBadge else null)
                if (s.codec.isNotEmpty()) Tag(s.codec)
                if (s.clip) Tag("CLIP", colour = VeraTokens.DestructiveBadge) // (REV 146: too short or small to be the film)
                if (s.veraPrefer) Tag("PREFERRED", colour = Dx.Accent) // (Vera: Settings → Streams)
                Spacer(Modifier.weight(1f))
                when {
                    s.instant -> Tag("INSTANT", colour = VeraTokens.StatusOkBadge)
                    s.pending -> Tag("NOT CACHED", colour = VeraTokens.StatusWarnBadge)
                    s.torrent -> Tag("TORRENT")
                }
                // (the ⋮'s place: it's drawn over the card's corner below, so its touch can be 48 dp)
                Spacer(Modifier.width(26.dp).height(22.dp))
            }
            Spacer(Modifier.height(VeraSpace.sm))
            if (s.filename.isNotBlank()) Text(s.filename, color = Dx.Text, style = MaterialTheme.typography.bodyMedium, maxLines = 3, overflow = TextOverflow.Ellipsis)
            Text(
                listOf(s.provider, s.site).filter { it.isNotBlank() }.distinct().joinToString(" · "),
                color = if (s.filename.isNotBlank()) Dx.Muted else Dx.Text,
                style = if (s.filename.isNotBlank()) MaterialTheme.typography.labelMedium else MaterialTheme.typography.titleSmall,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
            val facts = listOfNotNull(
                s.sizeText,
                s.seeds.takeIf { it >= 0 }?.let { "$it seeds" },
                s.langs.filterNot { it.startsWith("Not listed") }.takeIf { it.isNotEmpty() }?.joinToString(", "),
                s.addon.takeIf { it.isNotBlank() && it != s.provider },
            )
            if (facts.isNotEmpty()) Text(facts.joinToString(" · "), color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (casting) com.notdxbi.dxbi.tv.playback.CastSound.note(s.sound)?.let { Text(it, color = Dx.Faint, style = MaterialTheme.typography.bodySmall) }
            if (s.lesser) Text("Upscaled, high frame rate or 3D: may not look as good as it says", color = Dx.Faint, style = MaterialTheme.typography.bodySmall)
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
                if (!s.torrent) DropdownMenuItem(text = { Text("Cast to a TV") }, onClick = { menu = false; onPlayIn(PlayTarget.Cast) })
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

@Composable
private fun Tag(text: String, strong: Boolean = false, colour: Color? = null) {
    Text(
        text,
        color = when {
            colour != null -> VeraTokens.onColour(colour)
            strong -> VeraTokens.onColour(Dx.Text)
            else -> Dx.Text
        },
        style = MaterialTheme.typography.labelSmall,
        fontWeight = FontWeight.Black,
        modifier = Modifier.clip(StreamTagShape).background(colour ?: if (strong) Dx.Text else VeraTokens.Surface3).padding(horizontal = VeraSpace.sm, vertical = VeraSpace.hair),
    )
}
