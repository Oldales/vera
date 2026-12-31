package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import kotlinx.coroutines.launch

/**
 * The menu under a ⋮ (a Home row's, History's): under what it's composed in, its right edge [end] from the screen's (above
 * it when there's no room below). [content]'s `close` takes it off the screen first and then does what was picked.
 */
@Composable
internal fun VeraPopMenu(
    onClose: () -> Unit,
    width: Dp = VeraSize.rowMenu,
    end: Dp = VeraSpace.gutter,
    round: Dp = VeraRadius.Sheet,
    fill: Color = VeraTokens.MenuSurface,
    rim: Color = VeraTokens.Hairline,
    content: @Composable ColumnScope.(close: (then: () -> Unit) -> Unit) -> Unit,
) {
    val calm = VeraCalm.current()
    val scope = rememberCoroutineScope()
    val shown = remember { Animatable(0f) }
    var leaving by remember { mutableStateOf(false) }
    val gutter = with(LocalDensity.current) { end.roundToPx() }
    var below by remember { mutableStateOf(true) }
    fun close(then: () -> Unit = {}) {
        if (leaving) return
        leaving = true
        scope.launch {
            shown.animateTo(0f, tween(if (calm) VeraMotion.Dur.Calm else VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate))
            onClose()
            then()
        }
    }
    LaunchedEffect(Unit) {
        shown.animateTo(1f, tween(if (calm) VeraMotion.Dur.Calm else VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut))
    }
    Popup(
        popupPositionProvider = object : PopupPositionProvider {
            override fun calculatePosition(anchorBounds: IntRect, windowSize: IntSize, layoutDirection: LayoutDirection, popupContentSize: IntSize): IntOffset {
                val x = (windowSize.width - gutter - popupContentSize.width).coerceAtLeast(0)
                val fits = anchorBounds.bottom + popupContentSize.height <= windowSize.height
                below = fits
                val y = if (fits) anchorBounds.bottom else (anchorBounds.top - popupContentSize.height).coerceAtLeast(0)
                return IntOffset(x, y)
            }
        },
        onDismissRequest = { close() },
        properties = PopupProperties(focusable = true),
    ) {
        val shape = RoundedCornerShape(round)
        Column(
            Modifier
                .width(width)
                .graphicsLayer {
                    val t = shown.value
                    alpha = t
                    if (!calm) {
                        val s = .96f + .04f * t
                        scaleX = s; scaleY = s
                        transformOrigin = TransformOrigin(1f, if (below) 0f else 1f)
                    }
                }
                .shadow(VeraSize.menuLift, shape)
                .clip(shape)
                .background(fill)
                .border(VeraSpace.nudge, rim, shape),
        ) { content(::close) }
    }
}
