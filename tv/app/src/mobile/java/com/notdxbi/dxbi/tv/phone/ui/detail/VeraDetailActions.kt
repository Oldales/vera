package com.notdxbi.dxbi.tv.phone.ui.detail

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearOutSlowInEasing
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.spring
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.indication
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import kotlinx.coroutines.launch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

@Composable
internal fun VeraDetailPlayActionRow(
    pad: PaddingValues,
    topPad: Dp = 8.dp,
    rating: RatingVisit?,
    effectivePlayLabel: String,
    ready: Boolean,
    playBusy: Boolean,
    isResuming: Boolean,
    effectiveResumeProgress: Float,
    playLabelAlpha: Float,
    onPlay: () -> Unit,
    onRestart: () -> Unit,
    combined: Boolean = VeraLook.combinedRating.value,
    restartAccent: Boolean = VeraLook.restartAccent.value,
    /** "Coming Jan 9": it isn't out, and that takes Play's place */
    coming: String? = null,
) {
    Row(
        Modifier.padding(pad).padding(start = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, end = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, top = topPad),
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (coming != null) {
            ComingPill(coming, Modifier.weight(1f))
            return@Row
        }
        RatedPlayButton(rating, Modifier.weight(1f), effectivePlayLabel, ready, playBusy,
            isResuming, effectiveResumeProgress, playLabelAlpha, onPlay, combined = combined)
        if (isResuming) {
            val restartFill = if (restartAccent) Dx.Accent else VeraTokens.Surface3
            val restartInk = if (restartAccent) VeraTokens.OnAccent else Color.White
            val restartBorder = if (restartAccent) Color.Transparent else VeraTokens.Divider
            val restartTouch = remember { MutableInteractionSource() }
            Box(
                Modifier
                    .size(48.dp)
                    .veraPress(0.94f, enabled = ready)
                    .clickable(interactionSource = restartTouch, indication = null, enabled = ready, onClick = onRestart),
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    Modifier
                        .size(38.dp)
                        .clip(CircleShape)
                        .background(restartFill)
                        .border(1.dp, restartBorder, CircleShape)
                        .indication(restartTouch, androidx.compose.material3.ripple(color = restartInk)),
                    contentAlignment = Alignment.Center,
                ) {
                    Icon(VeraUiIcons.Replay, contentDescription = "Restart from beginning", tint = restartInk, modifier = Modifier.size(19.dp))
                }
            }
        }
    }
}

@Composable
internal fun VeraDetailCircleActionsRow(
    pad: PaddingValues,
    topPad: Dp = VeraSpace.detailActionsTop,
    inList: Boolean,
    coreReady: Boolean,
    download: VeraFilmDownload,
    ready: Boolean,
    showDownload: Boolean,
    onToggleList: () -> Unit,
    onStreams: () -> Unit,
    onMore: () -> Unit,
    // (a long press on My List: Add to category, owner 2026-12-18)
    onListHold: (() -> Unit)? = null,
) {
    // Main quest D7: four equal slots (My List, Download, Streams, More) with one-line labels; Watched lives at the
    // top of More. Only very large text (DetailActions.SCROLL_FONT_SCALE) turns the row into a sideways strip.
    val largeText = LocalDensity.current.fontScale > DetailActions.SCROLL_FONT_SCALE
    Row(
        Modifier
            .fillMaxWidth()
            .padding(pad)
            .then(if (largeText) Modifier.horizontalScroll(rememberScrollState()).padding(start = VeraSpace.lg, end = VeraSpace.lg, top = topPad) else Modifier.padding(start = VeraSpace.md, end = VeraSpace.md, top = topPad)),
        horizontalArrangement = if (largeText) Arrangement.spacedBy(VeraSpace.lg) else Arrangement.Start,
        verticalAlignment = Alignment.Top,
    ) {
        val slot = if (largeText) Modifier else Modifier.weight(1f)
        for (action in DetailActions.row) when (action) {
            DetailAction.MyList -> VeraCircleAction(
                icon = if (inList) VeraUiIcons.BookmarkOn else VeraUiIcons.BookmarkOff,
                label = if (inList) "In My List" else "My List",
                active = inList,
                enabled = coreReady,
                modifier = slot,
                onLongClick = onListHold,
                longLabel = "Add to category".takeIf { onListHold != null },
                onClick = onToggleList,
            )
            DetailAction.Download -> VeraCircleDownloadAction(download = download, enabled = ready && showDownload, modifier = slot)
            DetailAction.Streams -> VeraCircleAction(
                icon = VeraUiIcons.Streams,
                label = "Streams",
                active = false,
                enabled = ready,
                modifier = slot,
                onClick = onStreams,
            )
            DetailAction.More -> VeraCircleAction(
                icon = VeraUiIcons.MoreVert,
                label = "More",
                active = false,
                enabled = true,
                modifier = slot,
                onClick = onMore,
            )
        }
    }
}

/** A round action's ground: light when it's on (in the watchlist, saved...), with its icon's colour turning alongside */
@Composable
private fun Modifier.veraCircleGround(on: Boolean): Modifier {
    val ground by animateColorAsState(
        if (on) VeraTokens.LightSurface else VeraTokens.Surface3,
        if (VeraCalm.current()) snap() else VeraMotion.liquidColorSpec, label = "action ground",
    )
    return drawBehind { drawRect(ground) }.border(1.dp, VeraTokens.Divider, CircleShape)
}

// The tap drives the nod, even when the watched or library state arrives much later. [onLongClick] (My List's Add to
// category) answers a long press, with its [longLabel] for TalkBack's actions.
@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun VeraCircleButton(
    active: Boolean,
    enabled: Boolean,
    onClick: () -> Unit,
    onLongClick: (() -> Unit)? = null,
    longLabel: String? = null,
    content: @Composable () -> Unit,
) {
    val calm = VeraCalm.current()
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val accent = remember { Animatable(0f) }
    Box(
        Modifier.size(48.dp)
            .veraPress(0.93f, enabled = enabled)
            .graphicsLayer {
                scaleX = if (calm) 1f else 1f + .04f * accent.value
                scaleY = scaleX
            }
            .clip(CircleShape)
            .veraCircleGround(active)
            .combinedClickable(
                enabled = enabled,
                role = Role.Button,
                onLongClickLabel = longLabel,
                onLongClick = onLongClick?.let { long -> { VeraHaptics.hold(view); long() } },
            ) {
                VeraHaptics.tick(view)
                if (!calm) scope.launch {
                    accent.snapTo(0f)
                    accent.animateTo(1f, tween(VeraMotion.Dur.Press, easing = VeraMotion.EaseOut))
                    accent.animateTo(0f, VeraMotion.fluid())
                }
                onClick()
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.graphicsLayer {
            val lift = if (calm) 0f else accent.value
            scaleX = 1f + .12f * lift
            scaleY = scaleX
            rotationZ = -12f * lift
            translationY = -1.5.dp.toPx() * lift
        }) { content() }
    }
}

@Composable
internal fun WatchedAction(watched: Boolean, enabled: Boolean, modifier: Modifier = Modifier.width(68.dp), onChange: (Boolean) -> Unit) {
    VeraCircleAction(
        icon = if (watched) VeraUiIcons.Check else VeraUiIcons.CheckCircle,
        label = if (watched) "Watched" else "Mark watched",
        active = watched,
        enabled = enabled,
        modifier = modifier,
    ) { onChange(!watched) }
}

@Composable
internal fun VeraCircleAction(
    icon: ImageVector,
    label: String,
    active: Boolean,
    enabled: Boolean,
    modifier: Modifier = Modifier.width(68.dp),
    onLongClick: (() -> Unit)? = null,
    longLabel: String? = null,
    onClick: () -> Unit,
) {
    Column(
        modifier,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        VeraCircleButton(active, enabled, onClick, onLongClick, longLabel) {
            val tint by animateColorAsState(
                when {
                    active -> VeraTokens.OnLight
                    enabled -> Color.White
                    else -> VeraTokens.TextTertiary
                },
                if (VeraCalm.current()) snap() else VeraMotion.liquidColorSpec, label = "action icon",
            )
            Icon(icon, contentDescription = label, tint = tint, modifier = Modifier.size(21.dp))
        }
        Spacer(Modifier.height(VeraSpace.sm))
        // (one line, never wrapped: the row is VeraSize.actionRow tall whatever the labels say; main quest D7)
        Text(
            label,
            color = if (enabled) VeraTokens.TextSecondary else Dx.Faint,
            style = MaterialTheme.typography.bodySmall,
            textAlign = TextAlign.Center,
            overflow = TextOverflow.Ellipsis,
            maxLines = 1,
            softWrap = false,
        )
    }
}

@Composable
private fun VeraCircleDownloadAction(download: VeraFilmDownload, enabled: Boolean, modifier: Modifier = Modifier.width(68.dp)) {
    val context = LocalContext.current
    var menu by remember { mutableStateOf(false) }
    val item = download.item
    val canTap = enabled && download.busy == null
    val label = when {
        download.busy != null -> "Starting…"
        item == null -> "Download"
        item.done -> "Saved"
        item.failed -> "Failed"
        item.paused -> "Paused"
        else -> "${item.percent.toInt()}%"
    }
    Column(modifier, horizontalAlignment = Alignment.CenterHorizontally) {
        Box {
            VeraCircleButton(
                active = item?.done == true,
                enabled = canTap,
                onClick = { if (item == null) download.start() else menu = true },
            ) {
                val tint by animateColorAsState(
                    when {
                        item?.done == true -> VeraTokens.OnLight
                        item?.failed == true -> VeraTokens.Destructive
                        item == null && !enabled -> VeraTokens.TextTertiary
                        else -> VeraTokens.TextPrimary
                    },
                    if (VeraCalm.current()) snap() else VeraMotion.liquidColorSpec, label = "download icon",
                )
                when {
                    download.busy != null -> CircularProgressIndicator(color = Color.White, strokeWidth = 2.dp, modifier = Modifier.size(20.dp))
                    item == null -> Icon(VeraUiIcons.Download, contentDescription = "Download", tint = tint, modifier = Modifier.size(21.dp))
                    item.done -> Icon(VeraUiIcons.Check, contentDescription = "Downloaded", tint = tint, modifier = Modifier.size(21.dp))
                    item.failed -> Icon(VeraUiIcons.Download, contentDescription = "Download failed", tint = tint, modifier = Modifier.size(21.dp))
                    item.paused -> Icon(VeraUiIcons.Pause, contentDescription = "Download paused", tint = tint, modifier = Modifier.size(20.dp))
                    else -> CircularProgressIndicator(
                        progress = { (item.percent / 100f).coerceIn(0.05f, 1f) },
                        color = Dx.Accent,
                        trackColor = VeraTokens.FillStrong,
                        strokeWidth = 2.5.dp,
                        modifier = Modifier.size(24.dp),
                    )
                }
            }
            if (item != null) {
                DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                    if (item.done) DropdownMenuItem(text = { Text("Play downloaded") }, onClick = { menu = false; VeraSaved.play(context, item) })
                    if (item.failed) DropdownMenuItem(text = { Text("Try again") }, onClick = { menu = false; com.notdxbi.dxbi.tv.Downloads.retry(context, item) })
                    if (!item.done && !item.failed) DropdownMenuItem(text = { Text(if (item.paused) "Resume download" else "Pause download") }, onClick = {
                        menu = false
                        if (item.paused) com.notdxbi.dxbi.tv.Downloads.resume(context, item) else com.notdxbi.dxbi.tv.Downloads.pause(context, item)
                    })
                    DropdownMenuItem(text = { Text(if (item.done) "Delete download" else "Cancel download") }, onClick = { menu = false; com.notdxbi.dxbi.tv.Downloads.remove(context, item) })
                }
            }
        }
        Spacer(Modifier.height(VeraSpace.sm))
        Text(
            label,
            color = if (enabled) VeraTokens.TextSecondary else Dx.Faint,
            style = MaterialTheme.typography.bodySmall,
            textAlign = TextAlign.Center,
            overflow = TextOverflow.Ellipsis,
            maxLines = 1,
            softWrap = false,
        )
    }
}

@Composable
internal fun VeraDetailSheetRow(
    icon: ImageVector,
    label: String,
    accentTint: Boolean = false,
    destructive: Boolean = false,
    showTopDivider: Boolean = false,
    enabled: Boolean = true,
    onClick: () -> Unit,
) {
    if (showTopDivider) HorizontalDivider(color = VeraTokens.Hairline)
    val tint = when {
        !enabled -> Dx.Faint
        destructive -> VeraTokens.Destructive
        accentTint -> Dx.Accent
        else -> Dx.Muted
    }
    val textCol = when {
        !enabled -> Dx.Faint
        destructive -> VeraTokens.Destructive
        else -> Dx.Text
    }
    Row(
        Modifier.fillMaxWidth().heightIn(min = 50.dp).veraPress(0.982f, enabled = enabled).clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(vertical = VeraSpace.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = tint, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(VeraSpace.lg))
        Text(label, color = textCol, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, modifier = Modifier.weight(1f))
    }
}

@Composable
internal fun VeraTabLoading() {
    Box(Modifier.fillMaxWidth().padding(VeraSpace.section), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(color = Dx.Accent, strokeWidth = 2.5.dp, modifier = Modifier.size(26.dp))
    }
}

@Composable
internal fun VeraTabNote(text: String) {
    Text(text, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = Gutter, vertical = VeraSpace.lg))
}

@Composable
internal fun VeraPlayCircle(size: Int, modifier: Modifier) {
    Box(modifier.size(size.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.58f)), contentAlignment = Alignment.Center) {
        Icon(VeraUiIcons.Play, contentDescription = null, tint = Color.White, modifier = Modifier.size((size * 0.58f).dp))
    }
}

@Composable
internal fun VeraSection(text: String) {
    Text(text, color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(start = Gutter, end = Gutter, top = VeraSpace.xl, bottom = VeraSpace.md).semantics { heading() })
}

@Composable
internal fun VeraCastMember(p: VeraPerson, onClick: () -> Unit) {
    Column(
        // (wider with large text, so a name breaks between words, not inside one; UX audit #14)
        Modifier.width(74.dp * LocalDensity.current.fontScale.coerceAtLeast(1f)).veraPress(0.95f).clip(RoundedCornerShape(VeraRadius.Poster)).clickable(onClick = onClick),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(
            Modifier.size(64.dp).clip(CircleShape).background(VeraTokens.Surface2),
            contentAlignment = Alignment.Center,
        ) {
            val initials = p.name.split(" ").filter { it.isNotBlank() }.let { w ->
                (w.firstOrNull()?.take(1) ?: "") + (if (w.size > 1) w.last().take(1) else "")
            }.uppercase()
            Text(initials, color = Dx.Muted, fontWeight = FontWeight.SemiBold)
            if (p.photo != null) AsyncImage(model = p.photo, contentDescription = p.name, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
        }
        Spacer(Modifier.height(VeraSpace.sm))
        Text(p.name, color = Dx.Text, style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
        p.character?.let {
            Text(it, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Normal, textAlign = TextAlign.Center, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** Where Play would be, for a title that isn't out: its size, in a quiet colour, and nothing to tap */
@Composable
private fun ComingPill(words: String, modifier: Modifier) {
    Box(modifier.height(48.dp), contentAlignment = Alignment.Center) {
        Box(
            Modifier.fillMaxWidth().heightIn(min = 38.dp).clip(CircleShape).background(VeraTokens.Surface3)
                .border(1.dp, VeraTokens.Divider, CircleShape)
                .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
            contentAlignment = Alignment.Center,
        ) {
            Text(
                words,
                color = VeraTokens.TextSecondary,
                style = MaterialTheme.typography.labelLarge,
                fontWeight = FontWeight.Bold,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
    }
}

@Composable
internal fun RatedPlayButton(
    rating: RatingVisit?, modifier: Modifier, effectivePlayLabel: String, ready: Boolean,
    playBusy: Boolean, isResuming: Boolean, effectiveResumeProgress: Float, playLabelAlpha: Float,
    onPlay: () -> Unit, combined: Boolean = VeraLook.combinedRating.value,
) {
    RatingActions(rating, modifier, combined) {
        val playTouch = remember { MutableInteractionSource() }
        Box(
            Modifier
                .weight(1f)
                .height(48.dp)
                .veraPress(0.97f, enabled = ready)
                .clickable(interactionSource = playTouch, indication = null, enabled = ready, role = Role.Button, onClick = onPlay)
                // (one button, read once by its full label: not a group of an icon, a ring and words)
                .semantics { contentDescription = effectivePlayLabel },
            contentAlignment = Alignment.Center,
        ) {
            Row(
                Modifier.fillMaxWidth().heightIn(min = 38.dp).clearAndSetSemantics {}.clip(CircleShape).background(Dx.Accent)
                    .indication(playTouch, androidx.compose.material3.ripple(color = VeraTokens.OnAccent))
                    .padding(horizontal = if (rating?.showing == true) VeraSpace.sm else VeraSpace.lg, vertical = VeraSpace.sm),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.Center,
            ) {
                Row(Modifier.graphicsLayer { alpha = playLabelAlpha }, verticalAlignment = Alignment.CenterVertically) {
                    val curtainOpen = VeraStarting.text.collectAsState().value != null
                    if (playBusy && !curtainOpen) {
                        VeraCinemaArc(
                            color = VeraTokens.OnAccent,
                            trackColor = VeraTokens.OnAccent.copy(alpha = 0.22f),
                            strokeWidth = 2.dp,
                            size = 16.dp,
                        )
                        Spacer(Modifier.width(VeraSpace.sm))
                    } else if (isResuming && effectiveResumeProgress > 0.01f) {
                        CircularProgressIndicator(
                            progress = { effectiveResumeProgress.coerceIn(0.05f, 0.98f) },
                            color = VeraTokens.OnAccent,
                            trackColor = VeraTokens.OnAccent.copy(alpha = 0.22f),
                            strokeWidth = 2.2.dp,
                            modifier = Modifier.size(16.dp),
                        )
                        Spacer(Modifier.width(VeraSpace.sm))
                    } else {
                        Icon(VeraUiIcons.Play, contentDescription = null, tint = VeraTokens.OnAccent, modifier = Modifier.size(22.dp))
                        Spacer(Modifier.width(VeraSpace.sm))
                    }
                    Text(
                        if (rating?.showing == true && isResuming) effectivePlayLabel.substringBefore(" · ") else effectivePlayLabel,
                        color = VeraTokens.OnAccent,
                        style = MaterialTheme.typography.labelLarge,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
    }
}
