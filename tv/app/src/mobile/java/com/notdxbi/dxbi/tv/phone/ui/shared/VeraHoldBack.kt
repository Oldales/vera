package com.notdxbi.dxbi.tv.phone.ui.shared

import android.content.Context
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.size
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.platform.ViewConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.veraHoldBackMs
import com.notdxbi.dxbi.tv.phone.veraHoldBackRing
import com.notdxbi.dxbi.tv.phone.veraHoldBackTip
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext

/*
 * Back held on a title page: out of every title opened from another one, to the screen the first was opened from
 * (HoldBackSpec.lean; the rules are in VeraNav.kt, the steps in VeraTitleMotion.leaveAll).
 */

/** Back held on a title page: [go]es to the start; [routes]: the back stack up to it; [tip]: it may say so */
internal class VeraHoldBack(val routes: List<String?>, val tip: Boolean, val go: () -> Unit)

/** What holding Back does on this title page; null on the first one, where it does no more than a tap */
internal val LocalVeraHoldBack = staticCompositionLocalOf<VeraHoldBack?> { null }

/** A title page's Back button: a 48 dp target like an IconButton's, that can also be held */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun VeraBackButton(onBack: () -> Unit, content: @Composable BoxScope.() -> Unit) {
    val hold = LocalVeraHoldBack.current
    val context = LocalContext.current
    val view = LocalView.current
    val all = hold?.let {
        {
            VeraHoldBackSeen.mark(context)
            it.go()
        }
    }
    val touch = remember { MutableInteractionSource() }
    val pressed by touch.collectIsPressedAsState()
    val base = LocalViewConfiguration.current
    val config = remember(base) {
        object : ViewConfiguration by base {
            override val longPressTimeoutMillis = veraHoldBackMs(base.longPressTimeoutMillis)
        }
    }
    val ring = remember { mutableFloatStateOf(0f) }
    if (hold != null) LaunchedEffect(pressed) {
        if (pressed) {
            // (by the clock, not an animation: it tells how far the hold is, also with animations slowed or removed)
            val from = withFrameNanos { it }
            while (ring.floatValue < 1f) withFrameNanos {
                ring.floatValue = maxOf(ring.floatValue, veraHoldBackRing((it - from) / 1_000_000f, config.longPressTimeoutMillis))
            }
        } else if (ring.floatValue > 0f) {
            animate(ring.floatValue, 0f, animationSpec = tween(VeraMotion.Dur.Exit, easing = LinearEasing)) { v, _ -> ring.floatValue = v }
        }
    }
    // (said by the arrow itself: a page without one, as a kids profile's "Not for you", keeps the tip for later)
    if (hold?.tip == true) VeraHoldBackTip(hold.routes)
    CompositionLocalProvider(LocalViewConfiguration provides if (hold != null) config else base) { Box(
        Modifier
            .veraPress(0.92f)
            .size(48.dp)
            .holdRing { ring.floatValue }
            .combinedClickable(
                interactionSource = touch,
                indication = ripple(bounded = false, radius = 20.dp),
                role = Role.Button,
                onLongClickLabel = "Go back to where you started".takeIf { all != null },
                onLongClick = all?.let { { ring.floatValue = 1f; VeraHaptics.hold(view); it() } },
                onClick = onBack,
            ),
        contentAlignment = Alignment.Center,
        content = content,
    ) }
}

/** The ring that fills around the arrow while it's held, just inside its 40 dp circle; [full]: 0 (nothing) to 1 */
private fun Modifier.holdRing(full: () -> Float): Modifier = drawWithContent {
    drawContent()
    val f = full()
    if (f <= 0f) return@drawWithContent
    val line = 3.dp.toPx()
    val across = 40.dp.toPx() - line
    val at = Offset((size.width - across) / 2f, (size.height - across) / 2f)
    val box = Size(across, across)
    // (its track comes in with the first tenth, not all at once)
    drawArc(Color.White.copy(alpha = .24f * minOf(1f, f * 10f)), 0f, 360f, false, at, box, style = Stroke(line))
    drawArc(Dx.Accent, -90f, 360f * f, false, at, box, style = Stroke(line, cap = StrokeCap.Round))
}

/** Says once that Back can be held, once this page has come to rest with [routes] on the back stack */
@Composable
private fun VeraHoldBackTip(routes: List<String?>) {
    if (!veraHoldBackTip(routes, seen = false)) return
    val context = LocalContext.current
    val page = LocalLifecycleOwner.current
    LaunchedEffect(page) {
        if (!veraHoldBackTip(routes, withContext(Dispatchers.IO) { VeraHoldBackSeen.get(context) })) return@LaunchedEffect
        // (RESUMED: the page is in place, on top, and no player is over it)
        page.lifecycle.currentStateFlow.first { it.isAtLeast(Lifecycle.State.RESUMED) }
        VeraHoldBackSeen.mark(context)
        VeraNotice.say(context, "Hold the back arrow to return to where you started")
    }
}

/** Whether the tip was said, or Back held, on this device */
private object VeraHoldBackSeen {
    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences("vera-tips", Context.MODE_PRIVATE)
    fun get(context: Context) = prefs(context).getBoolean("hold-back", false)
    fun mark(context: Context) = prefs(context).edit().putBoolean("hold-back", true).apply()
}
