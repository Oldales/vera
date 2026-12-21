package com.notdxbi.dxbi.tv.phone.ui.home

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.IntRect
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.window.Popup
import androidx.compose.ui.window.PopupPositionProvider
import androidx.compose.ui.window.PopupProperties
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import kotlinx.coroutines.launch

/**
 * What a Home row's ⋮ offers (main quest phase 1, frame 8): Move up and Move down (null on the first and last
 * movable row), Hide row, and the way into Customise Home. Continue Watching and Airing have none.
 */
class VeraRowOptions(
    val name: String,
    val onUp: (() -> Unit)?,
    val onDown: (() -> Unit)?,
    val onHide: () -> Unit,
    val onEditHome: () -> Unit,
    // (main quest phase 4, D6: the menu's header says which row it acts on, "Films · Cinemeta")
    val meta: String? = null,
)

/** A Home row's meta line: what it holds and where it comes from, "Films · Cinemeta" (blank parts left out) */
fun veraRowMeta(type: String?, from: String?): String? {
    val kind = when (type) {
        "movie" -> "Films"
        "series" -> "Series"
        null, "", "all" -> null
        else -> type.replaceFirstChar { it.uppercase() }
    }
    return listOfNotNull(kind, from?.ifBlank { null }).joinToString(" · ").ifEmpty { null }
}

/** The ⋮ at a row header's right edge: a 48 dp target, a quiet 22 dp icon, a 40 dp circle while pressed; its menu under it */
@Composable
fun VeraRowMore(options: VeraRowOptions, modifier: Modifier = Modifier) {
    val view = LocalView.current
    var open by remember { mutableStateOf(false) }
    val press = remember { MutableInteractionSource() }
    val pressed by press.collectIsPressedAsState()
    Box(
        modifier
            .size(VeraSize.touch)
            .clickable(interactionSource = press, indication = null, role = Role.Button) {
                VeraHaptics.tick(view)
                open = true
            }
            .semantics { contentDescription = "Row options, ${options.name}" },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(VeraSize.pressCircle).drawBehind {
                if (pressed || open) drawCircle(VeraTokens.PressCircle)
            },
        )
        Icon(VeraUiIcons.MoreVert, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(VeraSize.icon))
        if (open) VeraRowMenu(options) { open = false }
    }
}

/** The row menu: under the ⋮, its right edge on the gutter (above it when there's no room below) */
@Composable
private fun VeraRowMenu(options: VeraRowOptions, onClose: () -> Unit) {
    val density = LocalDensity.current
    val calm = VeraCalm.current()
    val scope = rememberCoroutineScope()
    val shown = remember { Animatable(0f) }
    var leaving by remember { mutableStateOf(false) }
    val gutter = with(density) { VeraSpace.gutter.roundToPx() }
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
        val first = remember { FocusRequester() }
        val shape = RoundedCornerShape(VeraRadius.Sheet)
        Column(
            Modifier
                .width(VeraSize.rowMenu)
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
                .background(VeraTokens.MenuSurface)
                .border(VeraSpace.nudge, VeraTokens.Hairline, shape),
        ) {
            // (main quest phase 4, D6: the one menu recipe, the hold menu's header: the row's name and its meta line,
            // a divider, then the rows, with a divider only between groups)
            com.notdxbi.dxbi.tv.phone.ui.shared.VeraHoldHeader(options.name, options.meta, Modifier.semantics { heading() })
            Box(Modifier.height(VeraSpace.sm))
            val items = buildList<Triple<ImageVector, String, () -> Unit>> {
                options.onUp?.let { add(Triple(VeraUiIcons.ArrowUp, "Move up", it)) }
                options.onDown?.let { add(Triple(VeraUiIcons.ArrowDown, "Move down", it)) }
                add(Triple(VeraUiIcons.EyeOff, "Hide row", options.onHide))
            }
            items.forEachIndexed { i, (icon, label, act) ->
                RowMenuItem(icon, label, if (i == 0) Modifier.focusRequester(first) else Modifier) { close(act) }
            }
            Box(Modifier.fillMaxWidth().padding(vertical = VeraSpace.xs).height(VeraSpace.nudge).background(VeraTokens.Hairline))
            RowMenuItem(VeraUiIcons.Tune, "Edit Home", Modifier) { close(options.onEditHome) }
            Box(Modifier.height(VeraSpace.sm))
        }
        // (focus starts on the first item, for a keyboard or switch access)
        LaunchedEffect(Unit) { runCatching { first.requestFocus() } }
    }
}

@Composable
private fun RowMenuItem(icon: ImageVector, label: String, modifier: Modifier, onClick: () -> Unit) {
    val view = LocalView.current
    Row(
        modifier
            .fillMaxWidth()
            .height(VeraSize.touch)
            .clickable(role = Role.Button) {
                VeraHaptics.tick(view)
                onClick()
            }
            .padding(horizontal = VeraSpace.lg),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
    ) {
        Icon(icon, contentDescription = null, tint = VeraTokens.TextSecondary, modifier = Modifier.size(VeraSize.iconSmall))
        Text(label, style = MaterialTheme.typography.bodyMedium, color = VeraTokens.TextPrimary)
    }
}
