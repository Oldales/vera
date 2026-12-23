package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.MutableLongState
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import kotlin.math.abs
import kotlin.math.hypot

/** Where Lumi and the star are on the screen right now, in px. The stage writes it while it draws. */
internal class LumiHit {
    var x = 0f
    var top = 0f
    var rx = 1f
    var ry = 1f
    /** One artwork unit. */
    var unit = 1f
    var starX = 0f
    var starY = 0f
    /** 0 while there is no star on the tuft or thrown from it. */
    var starR = 0f
    /** A tap above Lumi, between here and its head and this far to the side, plays the entrance again. */
    var replayTop = 0f
    var replayReach = 0f

    fun onStar(p: Offset) = starR > 0f && hypot(p.x - starX, p.y - starY) <= starR

    fun onBody(p: Offset): Boolean {
        val dx = (p.x - x) / (rx * 1.06f)
        val dy = (p.y - (top + ry * 0.62f)) / (ry * 0.85f)
        return p.y >= top - ry * 0.06f && dx * dx + dy * dy <= 1.05f
    }

    fun replays(p: Offset) = p.y < top && p.y > replayTop && abs(p.x - x) <= replayReach

    fun across(p: Offset) = ((p.x - x) / rx.coerceAtLeast(1f)).coerceIn(-1f, 1f)
}

/**
 * Touching Lumi, the same on the three loading screens. The finger squashes the body as it lands, a tap brings a mood,
 * a still hold pets, a pull stretches. A tap on the star throws it. The eyes follow the finger, and the space above
 * Lumi plays the entrance again. Still in Calm: the stages leave this out.
 */
internal fun Modifier.lumiTouch(physics: LumiStagePhysics, hit: LumiHit, consumeDrag: Boolean): Modifier =
    pointerInput(physics, consumeDrag) {
        val slop = viewConfiguration.touchSlop
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            val from = down.position
            val onStar = hit.onStar(from)
            val onBody = !onStar && hit.onBody(from)
            // Just missing a star in the air is no wish to start over, whoever threw it.
            val replays = !onStar && !onBody && !physics.star.thrown && physics.mayReplay && hit.replays(from)
            var moved = false
            var lifted = false
            var woke = false
            var heldMs = 0L

            fun look(p: Offset) {
                if (onStar) return // the eyes are on the star
                physics.pointerActive = true
                physics.pointerX = ((p.x - hit.x) / (size.width * 0.46f).coerceAtLeast(1f)).coerceIn(-1f, 1f)
                physics.pointerY = ((p.y - (hit.top + hit.ry * 0.45f)) / (size.height * 0.42f).coerceAtLeast(1f)).coerceIn(-1f, 0.7f)
            }

            try {
                look(from)
                when {
                    // The star flies as it is touched, not as the finger lifts: a throw leaves nothing behind to undo.
                    onStar -> physics.tapStar(from.x - hit.starX)
                    onBody -> physics.pressBody(hit.across(from))
                    else -> woke = physics.wake()
                }
                while (true) {
                    val event = awaitPointerEvent()
                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                    if (!change.pressed) {
                        // A touch the system takes away (the Home gesture) also ends in an up, already consumed.
                        lifted = !change.isConsumed
                        heldMs = change.uptimeMillis - down.uptimeMillis
                        break
                    }
                    val p = change.position
                    if (hypot(p.x - from.x, p.y - from.y) > slop) moved = true
                    if (consumeDrag) change.consume()
                    look(p)
                    if (onBody) {
                        val unit = hit.unit.coerceAtLeast(0.01f)
                        physics.dragBody(hit.across(p), (p.x - from.x) / unit, (p.y - from.y) / unit, moved)
                    }
                }
            } finally {
                // Also when the screen changes hands under the finger.
                physics.pointerActive = false
                if (onBody) physics.releaseBody(lifted, heldMs)
            }
            // Resting a finger there to watch the eyes follow is not a tap either.
            if (replays && lifted && !moved && !woke && heldMs < LumiStagePhysics.PET_HOLD_S * 1000f) physics.replayIntro()
        }
    }

/** Drives the shared physics from the screen's own frames, and passes its vibrations on. */
@Composable
internal fun LumiStageFrames(physics: LumiStagePhysics, calm: Boolean, frameTick: MutableLongState) {
    val view = LocalView.current
    LaunchedEffect(calm, physics) {
        if (calm) {
            physics.resetToCalm()
            frameTick.longValue = frameTick.longValue + 1L
            return@LaunchedEffect
        }
        while (true) {
            withFrameNanos { nowNs ->
                if (physics.advanceTo(nowNs)) frameTick.longValue = nowNs
                when (physics.takeBuzz()) {
                    LumiBuzz.None -> Unit
                    LumiBuzz.Press -> VeraHaptics.press(view)
                    LumiBuzz.Tick -> VeraHaptics.tick(view)
                    LumiBuzz.Hold -> VeraHaptics.hold(view)
                }
            }
        }
    }
}
