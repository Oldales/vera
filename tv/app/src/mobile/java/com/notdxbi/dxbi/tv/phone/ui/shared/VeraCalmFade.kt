package com.notdxbi.dxbi.tv.phone.ui.shared

import android.os.Build
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithContent
import androidx.compose.ui.graphics.GraphicsContext
import androidx.compose.ui.graphics.layer.GraphicsLayer
import androidx.compose.ui.graphics.layer.drawLayer
import androidx.compose.ui.platform.LocalGraphicsContext
import androidx.navigation.NavController
import androidx.navigation.NavHostController
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlin.math.min

/*
 * With Android's Remove animations on, one whole screen fades into the next over VeraMotion.Dur.Calm and nothing moves
 * (DESIGN.md §7). A tween can't do that: at an animation scale of 0 Compose ends every one of them at once. So what the
 * screen being left drew is kept, and fades out over the new one a frame at a time (CalmFadeSpec.lean).
 *
 * What is kept is the drawing itself, not a bitmap of it: one of those held the tap up for 20 ms and more, however small.
 * It holds for as long as nothing between [VeraCalmFade.calmFade] and the screens lives on from one to the next in a
 * layer of its own, since such a layer already draws the new screen: an AnimatedContent there needs a SizeTransform
 * that doesn't clip.
 */

/** The rules of the fade, apart from the screen */
internal object CalmFade {
    /** The fade's clock after a frame [ms] after the last one: a frame that took long doesn't make it jump */
    fun after(clock: Float, ms: Float): Float = clock + min(LONGEST_FRAME, ms)

    /** How much of the old screen still shows */
    fun left(clock: Float): Float = (1f - clock / VeraMotion.Dur.Calm).coerceIn(0f, 1f)

    /**
     * Whether going from the screen [from] to [to] fades. A title page that flies has a fade of its own ([grows]: it is
     * about to; [flying]: one is on its way), and the same screen asked for again isn't another one. With the phone on its
     * side the tabs' rail can come or go ([refits]): the old screen is laid out anew before it's gone, so it would move.
     */
    fun fades(from: String?, to: String?, grows: Boolean, flying: Boolean, refits: Boolean): Boolean =
        from != null && to != null && from != to && !grows && !flying && !refits

    /** How much of the tab bar shows: it comes and goes with its screen, from as much as there [was] of it */
    fun bar(was: Float, has: Boolean, left: Float): Float = if (has) 1f - (1f - was) * left else was * left

    private const val LONGEST_FRAME = 32f
}

internal class VeraCalmFade(private val scope: CoroutineScope, private val graphics: GraphicsContext) {
    /** Only under reduced motion. Before Android 10 a screen's drawing can go along with it, so there it's a plain cut. */
    var on by mutableStateOf(false)
    /** What the screens draw, as last drawn */
    private var now: GraphicsLayer? = null
    /** What the screen being left had drawn */
    private var old by mutableStateOf<GraphicsLayer?>(null)
    private var left by mutableFloatStateOf(0f)
    /** [old] is what is on the display now: no frame was drawn since */
    private var fresh = false
    private var fade: Job? = null

    /** The screen now has the tab bar */
    var hasBar = false
    /** How much of it showed as the screen before was left */
    private var barWas = 0f

    /** The bar of the screen being left stays until that one is gone */
    val keepsBar get() = old != null && barWas > 0f

    /** How much of the bar shows ([has]: the screen now has it). With motion on it slides instead, in full. */
    fun bar(has: Boolean): Float = when {
        !on -> 1f
        old == null -> if (has) 1f else 0f
        else -> CalmFade.bar(barWas, has, left)
    }

    /** Another screen is about to show: the one on the display fades out over it */
    fun leave() {
        // (two steps in one go, as Profile and then Settings: only the first leaves what was seen)
        val drawn = now
        if (!on || fresh || drawn == null) return
        fade?.cancel()
        barWas = bar(hasBar)
        // (one still fading is in [drawn] too, just as far gone as it was)
        old?.let(graphics::releaseGraphicsLayer)
        now = null
        old = drawn
        left = 1f
        fresh = true
        fade = scope.launch {
            // (the new screen is composed in this frame, under the old one)
            var last = withFrameNanos { it }
            fresh = false
            var clock = 0f
            while (left > 0f) withFrameNanos { time ->
                clock = CalmFade.after(clock, (time - last) / 1_000_000f)
                last = time
                left = CalmFade.left(clock)
            }
            cut()
        }
    }

    /** Nothing of the old screen is left */
    fun cut() {
        fade?.cancel()
        fresh = false
        old?.let(graphics::releaseGraphicsLayer)
        old = null
    }

    fun close() {
        cut()
        now?.let(graphics::releaseGraphicsLayer)
        now = null
    }

    /** Around the screens and their ground. The old one is only drawn: no touch and no screen reader meets it. */
    fun Modifier.calmFade(): Modifier = drawWithContent {
        if (!on) {
            now?.let(graphics::releaseGraphicsLayer)
            now = null
            drawContent()
            return@drawWithContent
        }
        val layer = now ?: graphics.createGraphicsLayer().also { now = it }
        layer.record {
            this@drawWithContent.drawContent()
            old?.let {
                it.alpha = left
                drawLayer(it)
            }
        }
        drawLayer(layer)
    }
}

/** For screens that take each other's place without the NavHost (Settings' sections): [VeraCalmFade.leave] before each */
@Composable
internal fun rememberVeraCalmFade(): VeraCalmFade {
    val scope = rememberCoroutineScope()
    val graphics = LocalGraphicsContext.current
    val fade = remember(scope, graphics) { VeraCalmFade(scope, graphics) }
    val calm = VeraCalm.current()
    SideEffect { fade.on = calm && Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q }
    DisposableEffect(fade) { onDispose { fade.close() } }
    return fade
}

/** One for the screens of [nav], told of every change of them; [rail]: whether a route has the tabs' rail beside it */
@Composable
internal fun rememberVeraCalmFade(nav: NavHostController, motion: VeraTitleMotion, rail: (String?) -> Boolean): VeraCalmFade {
    val fade = rememberVeraCalmFade()
    val railNow by rememberUpdatedState(rail)
    DisposableEffect(nav, fade) {
        var from = nav.currentBackStackEntry?.id
        var fromRoute = nav.currentBackStackEntry?.destination?.route
        val watch = NavController.OnDestinationChangedListener { _, to, args ->
            val id = nav.currentBackStackEntry?.id
            // (a page that plays at once doesn't grow out of its poster)
            val grows = to.route?.startsWith("title/") == true && args?.getBoolean("play") != true && motion.grows(VeraPosters.tapped)
            val refits = railNow(fromRoute) != railNow(to.route)
            if (refits) fade.cut()
            if (CalmFade.fades(from, id, grows, motion.flying != null, refits)) fade.leave()
            from = id
            fromRoute = to.route
        }
        nav.addOnDestinationChangedListener(watch)
        onDispose { nav.removeOnDestinationChangedListener(watch) }
    }
    return fade
}
