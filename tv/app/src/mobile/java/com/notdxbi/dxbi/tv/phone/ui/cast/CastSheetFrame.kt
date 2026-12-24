package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.LocalOverscrollConfiguration
import androidx.compose.foundation.background
import androidx.compose.foundation.gestures.Orientation
import androidx.compose.foundation.gestures.detectTapGestures
import androidx.compose.foundation.gestures.draggable
import androidx.compose.foundation.gestures.rememberDraggableState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.asPaddingValues
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.nestedscroll.nestedScroll
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.dismiss
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.isTraversalGroup
import androidx.compose.ui.semantics.paneTitle
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.traversalIndex
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.max
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSheetHandle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraPulledSheet
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress

private val SHEET_SHAPE = RoundedCornerShape(topStart = VeraRadius.Sheet, topEnd = VeraRadius.Sheet)
private val SHEET_SCRIM = VeraTokens.Scrim.copy(alpha = .60f)

/**
 * A sheet over the page behind it, that a finger can pull down and throw away: the player's settings sheet's own mechanics
 * ([rememberVeraPulledSheet]), in the size the cast design draws. [title]: what TalkBack calls it.
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun CastSheetFrame(open: Boolean, title: String, onClose: () -> Unit, tall: Float = .76f, content: @Composable ColumnScope.() -> Unit) {
    val sheet = rememberVeraPulledSheet(open, onClose)
    if (!open && !sheet.here) return
    // (before the content's own: the last one asks first)
    BackHandler(open) { onClose() }
    BoxWithConstraints(Modifier.fillMaxSize()) {
        Box(
            Modifier.fillMaxSize().drawBehind { drawRect(SHEET_SCRIM, alpha = 1f - sheet.out) }
                .then(if (open) Modifier.pointerInput(Unit) { detectTapGestures { onClose() } } else Modifier),
        )
        val onSide = maxWidth > maxHeight
        val bottom = max(WindowInsets.safeDrawing.asPaddingValues().calculateBottomPadding(), if (onSide) VeraSpace.lg else VeraSpace.xxl)
        Column(
            Modifier.align(Alignment.BottomCenter).widthIn(max = if (onSide) 480.dp else 560.dp).fillMaxWidth()
                .heightIn(max = maxHeight * if (onSide && maxHeight < 560.dp) .88f else tall)
                .onSizeChanged { sheet.height = it.height }
                .nestedScroll(sheet.list)
                .graphicsLayer { translationY = sheet.out * size.height }
                .draggable(rememberDraggableState { sheet.drag(it) }, Orientation.Vertical, enabled = open, onDragStopped = { sheet.letGo(it) })
                .clip(SHEET_SHAPE).background(Dx.Surface)
                .pointerInput(Unit) { detectTapGestures { } }
                .semantics { paneTitle = title; isTraversalGroup = true; traversalIndex = -1f }
                .padding(bottom = bottom),
        ) {
            VeraSheetHandle(Modifier.semantics { dismiss { onClose(); true } })
            // (Android's stretch would take the pull at the list's top: the sheet moves instead)
            CompositionLocalProvider(LocalOverscrollConfiguration provides null) { content() }
        }
    }
}

/** The head of a page one step into a sheet: a tap anywhere on it goes back */
@Composable
internal fun CastSubHead(title: String, onBack: () -> Unit) {
    val touch = rememberCastTouch()
    Row(
        Modifier.fillMaxWidth().heightIn(min = VeraSize.touch).castTap(touch, null, scale = 1f, does = "go back", onClick = onBack)
            .castRing(touch, within = true).drawBehind {
                drawRect(touch.mix(androidx.compose.ui.graphics.Color.Transparent, VeraTokens.Surface1))
                val line = 1.dp.toPx()
                drawRect(VeraTokens.Hairline, androidx.compose.ui.geometry.Offset(0f, size.height - line), androidx.compose.ui.geometry.Size(size.width, line))
            }.padding(horizontal = VeraSpace.gutter),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
    ) {
        val ink = touch.mix(VeraTokens.TextPrimary, VeraTokens.TextSecondary)
        Icon(VeraUiIcons.ArrowBack, null, Modifier.size(VeraSize.icon), tint = ink)
        Text(title, Modifier.semantics { heading() }, color = ink, style = castStyle(16f, FontWeight.Bold))
    }
}

/** One of several to pick: a tick beside the picked one */
@Composable
internal fun CastPickRow(name: String, picked: Boolean, detail: String = "", note: String = "", best: Boolean = false, enabled: Boolean = true, onPick: () -> Unit) {
    val touch = rememberCastTouch()
    val view = LocalView.current
    val tick by rememberCastFade(picked)
    Row(
        Modifier.fillMaxWidth().heightIn(min = VeraSize.touch)
            .selectable(picked, enabled = enabled, role = Role.RadioButton, interactionSource = touch.source, indication = null) {
                VeraHaptics.tick(view)
                onPick()
            }
            .castRing(touch, VeraRadius.Control, within = true)
            .drawBehind { drawRect(VeraTokens.Surface2, alpha = touch.pressed.value) }
            .padding(start = VeraSpace.lg, end = VeraSpace.gutter, top = VeraSpace.sm, bottom = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
    ) {
        Icon(VeraUiIcons.Check, null, Modifier.size(VeraSize.icon).padding(1.dp).graphicsLayer { alpha = tick }, tint = VeraTokens.BrandAmber)
        Column(Modifier.weight(1f)) {
            Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                Text(
                    name, Modifier.alignByBaseline().weight(1f, fill = false), color = VeraTokens.TextPrimary,
                    style = castStyle(14.5f, if (picked) FontWeight.SemiBold else FontWeight.Normal, line = 1.3f), maxLines = 2, overflow = TextOverflow.Ellipsis,
                )
                if (best) Text("Best match", Modifier.alignByBaseline(), color = VeraTokens.BrandAmber, style = castStyle(11f, FontWeight.SemiBold), maxLines = 1)
            }
            if (detail.isNotEmpty()) Text(detail, Modifier.padding(top = 1.dp), color = VeraTokens.TextSecondary, style = castStyle(12.5f, line = 1.35f))
            if (note.isNotEmpty()) Text(note, Modifier.padding(top = 1.dp), color = VeraTokens.TextTertiary, style = castStyle(12f, line = 1.35f))
        }
    }
}

/** A row that does something, or goes a page further ([onward]) */
@Composable
internal fun CastNavRow(icon: ImageVector, label: String, value: String = "", onward: Boolean = false, onClick: () -> Unit) {
    val touch = rememberCastTouch()
    Row(
        Modifier.fillMaxWidth().heightIn(min = 50.dp).castTap(touch, null, scale = 1f, onClick = onClick)
            .castRing(touch, VeraRadius.Control, within = true)
            .drawBehind { drawRect(VeraTokens.Surface2, alpha = touch.pressed.value) }
            .padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Icon(icon, null, Modifier.size(VeraSize.icon), tint = touch.mix(VeraTokens.TextSecondary, VeraTokens.Ivory))
        Text(label, Modifier.weight(1f), color = touch.mix(VeraTokens.TextPrimary, VeraTokens.Ivory), style = castStyle(14.5f, FontWeight.Medium))
        if (value.isNotEmpty()) Text(value, color = VeraTokens.TextSecondary, style = castStyle(13f, digits = true), maxLines = 1)
        if (onward) Icon(VeraUiIcons.ChevronRight, null, Modifier.size(VeraSize.iconSmall), tint = VeraTokens.TextTertiary)
    }
}

@Composable
internal fun CastListHeading(words: String) {
    Text(
        words.uppercase(), Modifier.padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = VeraSpace.md, bottom = VeraSpace.xs).semantics { heading() },
        color = VeraTokens.TextTertiary, style = castStyle(11f, FontWeight.Bold).copy(letterSpacing = .08.em),
    )
}

/** Something to know about the whole list */
@Composable
internal fun CastNote(words: String) {
    Row(
        Modifier.padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = 10.dp, bottom = VeraSpace.md), horizontalArrangement = Arrangement.spacedBy(10.dp),
    ) {
        Icon(VeraUiIcons.Info, null, Modifier.padding(top = 1.dp).size(18.dp), tint = VeraTokens.TextTertiary)
        Text(words, color = VeraTokens.TextSecondary, style = castStyle(13f, line = 1.42f))
    }
}

@Composable
internal fun CastFootnote(words: String) {
    Text(words, Modifier.padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = VeraSpace.sm, bottom = 6.dp), color = VeraTokens.TextTertiary, style = castStyle(12f))
}

/** A setting on one line: its name, and what sets it at the end */
@Composable
internal fun CastSettingRow(label: String, over: Dp = VeraSpace.xs, content: @Composable RowScope.() -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = 52.dp).padding(horizontal = VeraSpace.gutter, vertical = over),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
    ) {
        Text(label, Modifier.widthIn(min = 62.dp), color = VeraTokens.TextPrimary, style = castStyle(14f, FontWeight.Medium), maxLines = 1)
        Row(Modifier.weight(1f), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically, content = content)
    }
}

/** A few sizes in one track, the picked one on ivory */
@Composable
internal fun <T> CastChoiceTrack(options: List<Pair<T, String>>, picked: T?, label: (String) -> String, onPick: (T) -> Unit) {
    val view = LocalView.current
    Row(Modifier.widthIn(max = 232.dp).fillMaxWidth().height(VeraSize.touch).drawBehind {
        // (the track is 40 dp, inside the touch of its options)
        val inset = 4.dp.toPx()
        drawRoundRect(
            VeraTokens.Surface2, androidx.compose.ui.geometry.Offset(0f, inset), androidx.compose.ui.geometry.Size(size.width, size.height - 2 * inset),
            androidx.compose.ui.geometry.CornerRadius(size.height / 2),
        )
    }.padding(horizontal = 2.dp)) {
        options.forEach { (value, words) ->
            val on = value == picked
            val touch = rememberCastTouch()
            val fill by rememberCastFade(on)
            Box(
                Modifier.weight(1f).height(VeraSize.touch).veraPress()
                    .selectable(on, role = Role.RadioButton, interactionSource = touch.source, indication = null) {
                        VeraHaptics.segment(view)
                        onPick(value)
                    }
                    .semantics(mergeDescendants = true) { }
                    .castRing(touch, insetY = 6.dp)
                    .drawBehind {
                        val x = 1.dp.toPx()
                        val y = 6.dp.toPx()
                        val h = size.height - 2 * y
                        drawRoundRect(
                            VeraTokens.Ivory, androidx.compose.ui.geometry.Offset(x, y), androidx.compose.ui.geometry.Size(size.width - 2 * x, h),
                            androidx.compose.ui.geometry.CornerRadius(h / 2), alpha = fill,
                        )
                    },
                Alignment.Center,
            ) {
                Text(
                    words, Modifier.semantics { this[androidx.compose.ui.semantics.SemanticsProperties.ContentDescription] = listOf(label(words)) },
                    color = androidx.compose.ui.graphics.lerp(VeraTokens.TextSecondary, VeraTokens.OnLight, fill), style = castStyle(13f, FontWeight.SemiBold), maxLines = 1,
                )
            }
        }
    }
}
