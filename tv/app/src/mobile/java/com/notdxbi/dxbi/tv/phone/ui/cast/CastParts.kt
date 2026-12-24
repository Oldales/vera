package com.notdxbi.dxbi.tv.phone.ui.cast

import android.os.SystemClock
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.defaultMinSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.composed
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.LineHeightStyle
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.notdxbi.dxbi.tv.phone.ui.VeraHeading
import com.notdxbi.dxbi.tv.phone.ui.VeraUi
import com.notdxbi.dxbi.tv.phone.ui.shared.CalmFade
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.playback.CastUiState
import kotlinx.coroutines.delay

/** The two clocks the screen reads: the one [CastUiState.positionAt] counts by, and the one on the wall */
@Stable
internal open class CastClock {
    open fun nowMs(): Long = SystemClock.elapsedRealtime()
    open fun wallMs(): Long = System.currentTimeMillis()
}

internal val LocalCastClock = staticCompositionLocalOf { CastClock() }

/** Where the video is, moved on once a second of it while it plays and the app is on screen */
@Composable
internal fun rememberCastPosition(s: CastUiState): State<Long> {
    val clock = LocalCastClock.current
    val place = remember { mutableLongStateOf(s.positionAt(clock.nowMs())) }
    val owner = LocalLifecycleOwner.current
    LaunchedEffect(s.positionMs, s.positionAtMs, s.playback, s.speed, s.durationMs, s.connection, s.standsStill, clock) {
        owner.lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                val now = s.positionAt(clock.nowMs())
                place.longValue = now
                if (s.playback != CastUiState.Playback.PLAYING) break
                delay(((1_000 - now % 1_000) / s.speed.coerceAtLeast(.1)).toLong().coerceAtLeast(50) + 5)
            }
        }
    }
    return place
}

/**
 * 1 while [shown], 0 while not, and the way between. With Remove animations on a tween would end in its first frame, so
 * there the frames are counted (as VeraCalmFade.kt does).
 */
@Composable
internal fun rememberCastFade(shown: Boolean, ms: Int = VeraMotion.Dur.Ui): State<Float> {
    val calm = VeraCalm.current()
    val value = remember { mutableFloatStateOf(if (shown) 1f else 0f) }
    LaunchedEffect(shown) {
        val from = value.floatValue
        val to = if (shown) 1f else 0f
        if (from == to) return@LaunchedEffect
        if (calm) calmly { value.floatValue = from + (to - from) * it }
        else animate(from, to, animationSpec = tween(ms, easing = VeraMotion.Standard)) { v, _ -> value.floatValue = v }
    }
    return value
}

/** [step] with 0..1 over [VeraMotion.Dur.Calm], a frame at a time, whatever the animation scale is */
internal suspend fun calmly(step: (Float) -> Unit) {
    var last = withFrameNanos { it }
    var clock = 0f
    while (CalmFade.left(clock) > 0f) withFrameNanos { time ->
        clock = CalmFade.after(clock, (time - last) / 1_000_000f)
        last = time
        step(1f - CalmFade.left(clock))
    }
}

/** The first and last lines are as high as those between them, as the design counts them: Compose would cut them to the letters */
private val WholeLines = LineHeightStyle(LineHeightStyle.Alignment.Center, LineHeightStyle.Trim.None)

/** The body face at a size of its own (the type scale's line heights are for running text) */
internal fun castStyle(size: Float, weight: FontWeight = FontWeight.Normal, line: Float = 0f, digits: Boolean = false) = TextStyle(
    fontFamily = VeraUi, fontWeight = weight, fontSize = size.sp,
    lineHeight = if (line > 0f) line.em else TextUnit.Unspecified, lineHeightStyle = WholeLines,
    fontFeatureSettings = if (digits) "tnum" else null,
)

internal fun castHeading(size: Float, weight: FontWeight = FontWeight.Bold, line: Float = 1.25f, tight: Float = 0f) = TextStyle(
    fontFamily = VeraHeading, fontWeight = weight, fontSize = size.sp, lineHeight = line.em, letterSpacing = tight.em, lineHeightStyle = WholeLines,
)

/** A control's touch: how far it is pressed, which its fill and its ink follow together, and whether a keyboard is on it */
@Stable
internal class CastTouch(val source: MutableInteractionSource, val pressed: State<Float>, val focused: State<Boolean>) {
    fun mix(rest: Color, down: Color): Color = lerp(rest, down, pressed.value)
}

@Composable
internal fun rememberCastTouch(): CastTouch {
    val source = remember { MutableInteractionSource() }
    val down = source.collectIsPressedAsState()
    val pressed = animateFloatAsState(if (down.value) 1f else 0f, tween(VeraMotion.Dur.Press, easing = VeraMotion.Standard), label = "pressed")
    val focused = source.collectIsFocusedAsState()
    return remember(source, pressed, focused) { CastTouch(source, pressed, focused) }
}

/** A tap on the whole of it. [label]: null when the words inside say what it is. */
internal fun Modifier.castTap(
    touch: CastTouch, label: String?, enabled: Boolean = true, scale: Float = .96f, role: Role? = Role.Button, does: String? = null, onClick: () -> Unit,
): Modifier = composed {
    val view = LocalView.current
    veraPress(scale, enabled)
        .clickable(interactionSource = touch.source, indication = null, enabled = enabled, role = role, onClickLabel = does) {
            VeraHaptics.tick(view)
            onClick()
        }
        .then(if (label != null) Modifier.semantics { contentDescription = label } else Modifier)
}

/** Its fill, round at the ends unless [radius] says otherwise, [insetY] smaller than the touch above and below */
internal fun Modifier.castFill(touch: CastTouch?, rest: Color, down: Color, radius: Dp = Dp.Infinity, insetY: Dp = 0.dp): Modifier = drawBehind {
    val h = size.height - 2 * insetY.toPx()
    val r = if (radius == Dp.Infinity) h / 2 else radius.toPx()
    drawRoundRect(touch?.mix(rest, down) ?: rest, Offset(0f, insetY.toPx()), Size(size.width, h), CornerRadius(minOf(r, size.width / 2)))
}

/** The ring of what the keyboard is on: 2 dp of ivory, 2 dp off its edge ([within]: just inside, for a row) */
internal fun Modifier.castRing(touch: CastTouch, radius: Dp = Dp.Infinity, insetY: Dp = 0.dp, within: Boolean = false): Modifier = drawWithContent {
    drawContent()
    if (!touch.focused.value) return@drawWithContent
    val w = VeraSize.ring.toPx()
    val out = if (within) -w / 2 else w * 1.5f
    val top = insetY.toPx()
    val h = size.height - 2 * top
    val r = (if (radius == Dp.Infinity) h / 2 else radius.toPx()) + out
    drawRoundRect(
        VeraTokens.Ivory, Offset(-out, top - out), Size(size.width + 2 * out, h + 2 * out), CornerRadius(minOf(r, size.width / 2 + out)), style = Stroke(w),
    )
}

/** A 48 dp touch that takes only [tall] in the row it's in: the line around it keeps its height */
internal fun Modifier.castTall(tall: Dp): Modifier = layout { measurable, constraints ->
    val p = measurable.measure(constraints.copy(minHeight = 0, maxHeight = Constraints.Infinity))
    val h = minOf(tall.roundToPx(), p.height)
    layout(p.width, h) { p.place(0, (h - p.height) / 2) }
}

/** A pressed ivory button, and the ink on it */
internal val CastIvoryDown = Color(0xFFDCD9D2)
internal val CastInkDown = Color(0xFF1F1F24)

/** The one main thing to do: ivory, 42 dp of it inside a 48 dp touch */
@Composable
internal fun CastPrimaryPill(label: String, icon: ImageVector?, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val touch = rememberCastTouch()
    val inset = 3.dp
    Row(
        modifier.fillMaxWidth().heightIn(min = VeraSize.touch).castTap(touch, null, scale = .97f, onClick = onClick)
            .castRing(touch, insetY = inset).castFill(touch, VeraTokens.Ivory, CastIvoryDown, insetY = inset)
            .padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm, Alignment.CenterHorizontally),
    ) {
        val ink = touch.mix(VeraTokens.OnLight, CastInkDown)
        if (icon != null) Icon(icon, null, Modifier.size(18.dp), tint = ink)
        Text(label, color = ink, style = castStyle(14f, FontWeight.Bold), maxLines = 2, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
    }
}

/** A quieter one, as wide as its words */
@Composable
internal fun CastTonalPill(label: String, modifier: Modifier = Modifier, icon: ImageVector? = null, side: Dp = 22.dp, onClick: () -> Unit) {
    val touch = rememberCastTouch()
    Row(
        modifier.defaultMinSize(minWidth = 120.dp).heightIn(min = VeraSize.touch).castTap(touch, null, onClick = onClick)
            .castRing(touch).castFill(touch, VeraTokens.Surface3, VeraTokens.FillStrong)
            .padding(horizontal = side, vertical = VeraSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm, Alignment.CenterHorizontally),
    ) {
        val ink = touch.mix(VeraTokens.TextPrimary, VeraTokens.TextSecondary)
        if (icon != null) Icon(icon, null, Modifier.size(20.dp), tint = ink)
        Text(label, color = ink, style = castStyle(14f, FontWeight.SemiBold), maxLines = 1)
    }
}

/** Words to tap, underlined as nothing else shows they are a button */
@Composable
internal fun CastTextButton(words: String, modifier: Modifier = Modifier, label: String? = null, side: Dp = 10.dp, onClick: () -> Unit) {
    val touch = rememberCastTouch()
    Box(
        modifier.heightIn(min = VeraSize.touch).widthIn(min = VeraSize.touch).castTap(touch, label, scale = 1f, onClick = onClick)
            .castRing(touch, within = true).castFill(touch, Color.Transparent, VeraTokens.Surface1).padding(horizontal = side),
        Alignment.Center,
    ) {
        Text(
            words, color = touch.mix(VeraTokens.Ivory, VeraTokens.TextSecondary),
            style = castStyle(13f, FontWeight.SemiBold).copy(textDecoration = TextDecoration.Underline), maxLines = 1,
        )
    }
}

/** An icon with a 48 dp touch and, when it has one, a circle of [circle] behind it */
@Composable
internal fun CastIconButton(
    icon: ImageVector, label: String, modifier: Modifier = Modifier,
    tint: Color = VeraTokens.TextPrimary, tintDown: Color = VeraTokens.TextPrimary,
    circle: Dp = VeraSize.touch, rest: Color = Color.Transparent, down: Color = VeraTokens.Surface2,
    size: Dp = VeraSize.icon, enabled: Boolean = true, scale: Float = .92f, onClick: () -> Unit,
) {
    val touch = rememberCastTouch()
    Box(modifier.size(VeraSize.touch).castTap(touch, label, enabled, scale, onClick = onClick), Alignment.Center) {
        Box(Modifier.size(circle).castRing(touch).castFill(touch, rest, down), Alignment.Center) {
            Icon(icon, null, Modifier.size(size), tint = touch.mix(tint, tintDown))
        }
    }
}

/** A line between the parts of a sheet */
@Composable
internal fun CastDivider() {
    Box(Modifier.fillMaxWidth().padding(horizontal = VeraSpace.gutter, vertical = 6.dp).height(1.dp).drawBehind { drawRect(VeraTokens.Hairline) })
}
