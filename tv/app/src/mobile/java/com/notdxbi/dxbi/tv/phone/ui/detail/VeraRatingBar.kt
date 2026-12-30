package com.notdxbi.dxbi.tv.phone.ui.detail

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.zIndex
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import kotlinx.coroutines.delay
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

// Dev Search gallery. The same controls and timer without playback or account writes.
@Composable
internal fun RatingGallery() {
    var id by remember { mutableIntStateOf(0) }
    var combined by remember { mutableStateOf(VeraLook.combinedRating.value) }
    var restartAccent by remember { mutableStateOf(VeraLook.restartAccent.value) }
    var series by remember { mutableStateOf(true) }
    var watched by remember(id) { mutableStateOf(false) }
    var more by remember(id) { mutableStateOf(false) }
    val visit = remember(id) {
        RatingVisit { kind, done -> done(Rating(Thumb.entries.find { it.signal == kind }, 0)) }
    }
    LaunchedEffect(visit) { visit.read() }
    RatingEffects(visit)
    Column(Modifier.fillMaxWidth().padding(vertical = Gutter)) {
        VeraDetailPlayActionRow(
            pad = PaddingValues(0.dp),
            topPad = 0.dp,
            rating = visit,
            effectivePlayLabel = if (series) "Continue · S2 E4" else if (watched) "Watch again" else "Play",
            ready = true,
            playBusy = false,
            isResuming = series,
            effectiveResumeProgress = if (series) 0.42f else 0f,
            playLabelAlpha = 1f,
            onPlay = {},
            onRestart = {},
            combined = combined,
            restartAccent = restartAccent,
        )
        Column(Modifier.fillMaxWidth().padding(horizontal = Gutter)) {
            Row(Modifier.fillMaxWidth().padding(top = VeraSpace.lg), horizontalArrangement = Arrangement.SpaceEvenly) {
                WatchedAction(watched, true) {
                    watched = it
                    visit.markWatched(it)
                }
                VeraCircleAction(VeraUiIcons.MoreVert, "More", false, true) { more = !more }
            }
            if (more) RatingEditor(visit, inline = true)
            Text("Cast, Extras & More", Modifier.padding(top = VeraSpace.xxl), color = Dx.Text, fontWeight = FontWeight.Bold)
            RatingEditor(visit)
            Row {
                TextButton(modifier = Modifier.veraPress(0.95f), onClick = { id++ }) { Text("Replay") }
                TextButton(modifier = Modifier.veraPress(0.95f), onClick = { combined = !combined; id++ }) { Text(if (combined) "Separate" else "Combined") }
                TextButton(modifier = Modifier.veraPress(0.95f), onClick = { restartAccent = !restartAccent }) { Text(if (restartAccent) "Restart: Dark" else "Restart: Accent") }
                TextButton(modifier = Modifier.veraPress(0.95f), onClick = { series = !series; id++ }) { Text(if (series) "Film" else "Series") }
            }
        }
    }
}

@Composable
internal fun rememberRatingVisit(
    stremio: Stremio, title: Title, who: String?, finished: Boolean, list: LazyListState,
): RatingVisit? {
    val visit = remember(who, title.type, title.id) { veraRatingVisit(stremio, who, title) } ?: return null
    LaunchedEffect(visit) { visit.read() }
    val visible by remember(list) { derivedStateOf { list.layoutInfo.visibleItemsInfo.any { it.key == "play" } } }
    LaunchedEffect(visit, finished, visible, visit.saved, list.isScrollInProgress) {
        if (list.isScrollInProgress || (!visible && visit.showing)) visit.close()
        else if (visible && finished && visit.saved?.choice == null) {
            delay(350)
            visit.offer(finished)
        }
    }
    DisposableEffect(visit) { onDispose { visit.close() } }
    return visit
}

@Composable
internal fun RatingEffects(visit: RatingVisit) {
    val calm = VeraCalm.current()
    LaunchedEffect(visit, visit.pending, visit.busy, visit.saved != null) {
        if (visit.pending && !visit.busy && visit.saved != null) {
            // Let the check lift and any existing offer retract before the thumbs slide out again.
            if (!calm) delay(250)
            visit.reveal()
        }
    }
    LaunchedEffect(visit, visit.confirming, visit.busy) {
        if (visit.confirming != null && !visit.busy) {
            delay(2500)
            visit.close()
        }
    }
    LaunchedEffect(visit, visit.closing) {
        if (visit.closing) {
            delay(400)
            visit.finishClose()
        }
    }
}

// The Play hit area ends at the left edge of the first thumb. Restart stays outside this row.
@Composable
internal fun RatingActions(visit: RatingVisit?, modifier: Modifier, combined: Boolean, play: @Composable RowScope.() -> Unit) {
    val calm = VeraCalm.current()
    val open = visit?.showing == true
    val chosen = visit?.confirming
    val merging = chosen != null && !combined
    val width by animateDpAsState(
        when { !open -> 0.dp; merging -> 50.dp; else -> 100.dp },
        if (calm) snap() else tween(VeraMotion.Dur.Ui, delayMillis = if (merging) 90 else 0),
        label = "Space for rating",
    )
    val pillAccent = Dx.Accent
    val pillInk = VeraTokens.OnAccent
    val pill = if (combined) modifier.drawBehind {
        val h = 38.dp.toPx()
        drawRoundRect(pillAccent, androidx.compose.ui.geometry.Offset(0f, (size.height - h) / 2),
            androidx.compose.ui.geometry.Size(size.width, h), androidx.compose.ui.geometry.CornerRadius(h / 2))
    } else modifier
    Box(pill) {
        Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
            play()
            if (visit != null && (open || width > 0.dp)) {
                Box(Modifier.width(width).height(48.dp), contentAlignment = Alignment.CenterEnd) {
                    if (combined) {
                        Spacer(Modifier.align(Alignment.CenterStart).size(1.dp, 20.dp).background(pillInk.copy(.17f)))
                    }
                    for (thumb in Thumb.entries) {
                        val selected = chosen == thumb
                        val active = open && (chosen == null || selected)
                        val offset by animateDpAsState(
                            if (chosen == null && thumb == Thumb.Up) (-50).dp else 0.dp,
                            if (calm) snap() else tween(if (selected) VeraMotion.Dur.Ui else VeraMotion.Dur.Exit, delayMillis = if (selected) 90 else 0),
                            label = "Merge thumbs",
                        )
                        val appear = remember { Animatable(0f) }
                        LaunchedEffect(active, calm) {
                            if (calm) {
                                appear.snapTo(if (active) 1f else 0f)
                            } else {
                                if (active) delay(if (thumb == Thumb.Down) 115 else 65)
                                appear.animateTo(if (active) 1f else 0f, tween(if (active) VeraMotion.Dur.Ui else VeraMotion.Dur.Exit, easing = if (active) VeraMotion.Decelerate else VeraMotion.Accelerate))
                            }
                        }
                        if (active || appear.value > 0f) {
                            ThumbButton(thumb, visit.saved?.choice == thumb, active && !visit.busy && (selected || width >= 96.dp),
                                Modifier.zIndex(if (selected) 1f else 0f).offset(x = offset).requiredSize(48.dp).graphicsLayer {
                                    alpha = appear.value
                                    if (!calm) {
                                        scaleX = .55f + .45f * alpha
                                        if (!open) translationX = -24.dp.toPx() * (1f - alpha)
                                        scaleY = scaleX
                                    }
                                }, combined = combined, fromPlay = true) { visit.choose(thumb, true) }
                        }
                    }
                    if (chosen != null && combined) {
                        Text("Undo", color = pillInk, style = MaterialTheme.typography.bodySmall, maxLines = 1,
                            modifier = Modifier.offset(x = (-50).dp)
                                .width(48.dp).veraPress(0.95f, enabled = !visit.busy).clickable(enabled = !visit.busy, role = Role.Button) {
                                    visit.choose(chosen, true)
                                }.padding(vertical = VeraSpace.lg),
                            textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                    }
                }
            }
        }
        // Keep late Undo taps off Play, including with reduced motion or slow system animations.
        if (visit != null && !open && (visit.closing || width > 0.dp)) {
            Spacer(Modifier.align(Alignment.CenterEnd).size(100.dp, 48.dp).pointerInput(visit) {
                detectTapGestures { /* Absorb the tap without changing the saved choice. */ }
            })
        } else if (merging && chosen == Thumb.Up) {
            var moving by remember(visit) { mutableStateOf(true) }
            LaunchedEffect(visit) { delay(400); moving = false }
            if (moving) {
                Spacer(Modifier.align(Alignment.CenterEnd).size(100.dp, 48.dp).pointerInput(visit) {
                    detectTapGestures { visit.choose(Thumb.Up, true) }
                })
            }
        }
    }
}

@Composable
private fun ThumbButton(thumb: Thumb, selected: Boolean, enabled: Boolean, modifier: Modifier, combined: Boolean = false, fromPlay: Boolean = false, onTap: () -> Unit) {
    val view = LocalView.current
    val calm = VeraCalm.current()
    val accentCol = Dx.Accent
    val onAccent = VeraTokens.OnAccent
    val fill by animateColorAsState(when {
        combined -> if (selected) onAccent else Color.Transparent
        fromPlay -> accentCol
        selected -> accentCol
        else -> VeraTokens.Surface3
    }, if (calm) snap() else tween(VeraMotion.Dur.Exit, easing = VeraMotion.Standard), label = "Thumb fill")
    val ink by animateColorAsState(when {
        combined -> if (selected) accentCol else onAccent
        fromPlay -> onAccent
        selected -> onAccent
        else -> Color.White
    }, if (calm) snap() else tween(VeraMotion.Dur.Exit, easing = VeraMotion.Standard), label = "Thumb ink")
    val accent = remember { Animatable(0f) }
    LaunchedEffect(selected, calm) {
        accent.snapTo(0f)
        if (selected && !calm) {
            accent.animateTo(1f, tween(VeraMotion.Dur.Press, easing = VeraMotion.EaseOut))
            accent.animateTo(0f, VeraMotion.fluid())
        }
    }
    Box(modifier.veraPress(.89f, enabled = enabled).clip(CircleShape).clickable(enabled = enabled, role = Role.Button) {
        VeraHaptics.tick(view)
        onTap()
    }, contentAlignment = Alignment.Center) {
        Box(Modifier.size(if (combined) 30.dp else 38.dp).graphicsLayer { scaleX = 1f + .045f * accent.value; scaleY = scaleX }.background(fill, CircleShape).border(1.dp, if (combined || fromPlay) Color.Transparent else VeraTokens.Divider, CircleShape),
            contentAlignment = Alignment.Center) {
            Icon(if (selected && fromPlay && !combined) VeraUiIcons.ThumbUpOn else VeraUiIcons.ThumbUp,
                if (selected) "Undo ${thumb.label}" else thumb.label,
                Modifier.size(20.dp).graphicsLayer { scaleX = 1f + .15f * accent.value
                    scaleY = scaleX
                    rotationZ = (if (thumb == Thumb.Up) 0f else 180f) - 16f * accent.value
                    translationY = (if (thumb == Thumb.Up) -2 else 2).dp.toPx() * accent.value }, tint = ink)
        }
    }
}

@Composable
internal fun RatingEditor(visit: RatingVisit, modifier: Modifier = Modifier, inline: Boolean = false) {
    val data = visit.saved
    if (!visit.editorVisible) return
    var edit by remember(visit) { mutableStateOf(false) }
    Row(modifier.fillMaxWidth().heightIn(min = 48.dp), verticalAlignment = Alignment.CenterVertically) {
        val choice = data?.choice
        Text(when {
            visit.failed -> "Couldn’t load or save rating"
            inline -> "Your rating"
            choice == null -> "How was it?"
            else -> "You said “${choice.label}”"
        }, Modifier.weight(1f), color = Dx.Text, style = MaterialTheme.typography.bodyMedium)
        if ((inline || edit) && !visit.failed) {
            for (thumb in Thumb.entries) {
                ThumbButton(thumb, choice == thumb, !visit.busy, Modifier.size(48.dp)) {
                    visit.choose(thumb, false)
                    edit = false
                }
            }
        } else {
            Text(when { visit.failed -> "Reload"; choice != null -> "Change"; else -> "Rate" },
                Modifier.veraPress(0.95f, enabled = !visit.busy).clickable(enabled = !visit.busy, role = Role.Button) {
                    if (visit.failed) visit.read() else edit = true
                }.padding(horizontal = VeraSpace.sm, vertical = VeraSpace.lg), color = Dx.Text, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold)
        }
    }
}
