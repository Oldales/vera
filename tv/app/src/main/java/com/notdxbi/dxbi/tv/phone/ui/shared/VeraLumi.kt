package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.animation.core.withInfiniteAnimationFrameNanos
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.Dx
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull

/** Visual mood states shared across Lumi empty, loading, error, party, and welcome slots. */
enum class LumiMood { Idle, Welcome, Empty, Loading, Error, Party, Kids }

// Connection failures use a muted dome and dim glint, even on a saved look.
// Elsewhere, a chosen star replaces the app accent until the Error mood takes over.
internal fun LumiAppearance.markBody(tint: Color, ink: Color): LumiBodyPreset = when {
    tint != VeraTokens.Ivory -> LumiCatalog.BODIES.first().copy(swatch = tint, eyeInk = ink)
    ink != VeraTokens.LumiEye -> body.copy(eyeInk = ink)
    else -> body
}

internal fun LumiAppearance.markGlint(mood: LumiMood, tint: Color, glint: Color): Color? =
    if (tint != VeraTokens.Ivory || mood == LumiMood.Error || flameId == LumiCatalog.DEFAULT_FLAME) glint else null

/** Shared calm-mode beam factor referenced by [VeraLumiStage]. */
internal object LumiSpec {
    const val CALM_BEAM_FACTOR = 0.75f
}

/**
 * Clean smiling Lumi + star mark used across empty, loading, error, profile, party, share,
 * and startup states (while the full animated [VeraLumiStage] / [VeraLumiFlareStage] stays
 * reserved for the pre-video media intro curtain).
 */
@Composable
fun LumiCompanion(
    mood: LumiMood = LumiMood.Idle,
    size: Dp = 112.dp,
    modifier: Modifier = Modifier,
    @Suppress("UNUSED_PARAMETER") beamIntensity: Float = 1f,
    interactive: Boolean = true,
    @Suppress("UNUSED_PARAMETER") gazeOverride: Offset? = null,
    depth: LumiDepth = LumiDepth.Page,
    greet: Int = 0,
) {
    LumiMark(
        size = size,
        tint = VeraTokens.Ivory,
        glintTint = if (mood == LumiMood.Error) VeraTokens.LumiErrorAmber else Dx.Accent,
        eyeCutout = VeraTokens.LumiEye,
        mood = mood,
        interactive = interactive,
        modifier = modifier,
        depth = depth,
        greet = greet,
    )
}

/**
 * Compact Wick–Porcelain Lumi with dot eyes, a four-point glint, quiet idle
 * life (blinks, curiosity glances, gentle star float), and interactive touch reactions
 * (soft hop + happy arcs, rapid-tap star-eye cheer combo, press-and-hold petting).
 * Freezes cleanly to its calm static pose when [VeraCalm] / Reduce Motion is enabled.
 */
@Composable
fun LumiMark(
    size: Dp = 20.dp,
    tint: Color = VeraTokens.Ivory,
    glintTint: Color = VeraTokens.BrandAmber,
    eyeCutout: Color = VeraTokens.LumiEye,
    mood: LumiMood = LumiMood.Idle,
    interactive: Boolean = true,
    modifier: Modifier = Modifier,
    /** Its calm pose, whatever the motion setting: a quiet mark beside a message (Home's "Couldn't reach your addons") */
    still: Boolean = false,
    /** On [LumiDepth.Frame] (Home's header) its star stays in its place while another Lumi shows */
    depth: LumiDepth = LumiDepth.Page,
    /** It hops each time this changes (not for its first value) */
    greet: Int = 0,
    /** What it's on is closing: the Lumi before it comes back now, while this one fades with the rest */
    leaving: Boolean = false,
    /** The phone's Lumi: looks around with a reason, gives under a finger, and its tuft and star hang loose. The TV's doesn't yet */
    lively: Boolean = true,
) {
    val calm = VeraCalm.current() || still
    val view = LocalView.current
    val look = VeraLook.lumiAppearance.value
    // One Lumi on the screen: this one leaves while a newer one shows (LumiOnScreen.kt).
    val spot = rememberLumiSpot(depth)
    if (leaving) SideEffect { LumiLineup.app.leave(spot) }
    val presence = rememberLumiPresence(spot)
    val starStays by rememberUpdatedState(depth == LumiDepth.Frame)
    val physics = remember(mood, calm, look, lively) { LumiMarkPhysics(mood, look, lively) }
    val frameTick = remember { mutableLongStateOf(0L) }
    val allowTouch by rememberUpdatedState(interactive && !calm)
    // Wakes the sleeping frame loop on a touch.
    val wake = remember { Channel<Unit>(Channel.CONFLATED) }

    var greeted by remember { mutableIntStateOf(greet) }
    LaunchedEffect(greet) {
        if (greet == greeted) return@LaunchedEffect
        greeted = greet
        if (calm) return@LaunchedEffect
        physics.hop()
        wake.trySend(Unit)
    }

    LaunchedEffect(physics, presence) {
        if (calm) {
            frameTick.longValue = 1L
            return@LaunchedEffect
        }
        var lastNs = 0L
        while (true) {
            val waitS = physics.idleWaitS(mood)
            // Gone (off-screen or hidden behind a newer Lumi): no frames until it's back.
            // An on-screen Frame star finishes its move first.
            if (!presence.here && (!presence.onScreen || (presence.value <= 0f && (waitS > 0f || !starStays)))) {
                lastNs = 0L
                snapshotFlow { presence.here }.first { it }
                continue
            }
            if (waitS > 0f) {
                // Still pose already drawn: request no frames until the next blink/glance or a touch.
                lastNs = 0L
                val waitMs = (waitS * 1000f).toLong().coerceAtLeast(1L)
                // Safe only because idleWaitS, tryReceive and receive run back to back on the main
                // thread with no suspension between them: keep it that way.
                wake.tryReceive()
                val sleptFrom = System.nanoTime()
                withTimeoutOrNull(waitMs) { wake.receive() }
                physics.skipIdle((System.nanoTime() - sleptFrom) / 1_000_000_000f)
            }
            withInfiniteAnimationFrameNanos { ns ->
                val dt = if (lastNs == 0L) 0.016f else (ns - lastNs) / 1_000_000_000f
                lastNs = ns
                physics.step(dt, mood)
                frameTick.longValue = ns
            }
        }
    }

    // Non-blocking gesture handler: yields vertical scrolling immediately if finger moves past touchSlop.
    val touchMod = Modifier.pointerInput(physics, presence, interactive) {
        val slop = viewConfiguration.touchSlop
        val holdMs = viewConfiguration.longPressTimeoutMillis
        awaitEachGesture {
            val down = awaitFirstDown(requireUnconsumed = false)
            if (!allowTouch || !presence.here) return@awaitEachGesture
            val downPos = down.position
            var lastPos = downPos
            val downTimeMs = System.currentTimeMillis()
            val w = this.size.width.toFloat().coerceAtLeast(1f)
            fun normX(px: Float) = ((px / w) * 2f - 1f).coerceIn(-1f, 1f)

            var petStarted = false
            var cancelledByDrag = false
            physics.onPress(normX(downPos.x))
            wake.trySend(Unit)

            try {
                while (true) {
                    val event = if (!petStarted) {
                        val rem = (holdMs - (System.currentTimeMillis() - downTimeMs)).coerceAtLeast(1L)
                        withTimeoutOrNull(rem) { awaitPointerEvent(PointerEventPass.Main) }
                    } else {
                        awaitPointerEvent(PointerEventPass.Main)
                    }
                    if (event == null) {
                        petStarted = true
                        VeraHaptics.hold(view)
                        physics.onHoldStart(normX(lastPos.x))
                        wake.trySend(Unit)
                        continue
                    }
                    val change = event.changes.firstOrNull { it.id == down.id } ?: break
                    lastPos = change.position
                    val dx = change.position.x - downPos.x
                    val dy = change.position.y - downPos.y
                    val distSq = dx * dx + dy * dy

                    if (petStarted) {
                        physics.onHoldMove(normX(change.position.x))
                        wake.trySend(Unit)
                    }

                    if (!change.pressed) {
                        if (!cancelledByDrag && !change.isConsumed) {
                            if (petStarted) {
                                physics.onHoldEnd(wasPetted = true)
                            } else if (distSq <= slop * slop) {
                                VeraHaptics.press(view)
                                physics.onTap()
                            }
                            wake.trySend(Unit)
                        } else if (petStarted) {
                            physics.onHoldEnd(wasPetted = false)
                        }
                        break
                    }

                    // If user starts scrolling before petting activates, yield cleanly to parent scroll containers.
                    if (!petStarted && distSq > slop * slop) {
                        cancelledByDrag = true
                        break
                    }
                    // A drag past touch slop is a scroll, not petting: drop the petting face at once.
                    if (petStarted && distSq > slop * slop) {
                        physics.onHoldEnd(wasPetted = false)
                        wake.trySend(Unit)
                        cancelledByDrag = true
                        break
                    }
                }
            } finally {
                physics.onRelease()
                if (physics.holding) physics.onHoldEnd(wasPetted = false)
                wake.trySend(Unit)
            }
        }
    }

    Spacer(
        modifier
            .size(size)
            .then(if (leaving) Modifier else Modifier.lumiSpot(spot))
            .clearAndSetSemantics {}
            .then(touchMod)
            .graphicsLayer()
            .drawWithCache {
                val w = this.size.width
                val h = this.size.height
                fun x(v: Float) = v / 24f * w
                fun y(v: Float) = v / 24f * h

                val unit = minOf(w, h) / look.artworkWidth
                val body = look.markBody(tint, eyeCutout)
                val glint = look.markGlint(mood, tint, glintTint)
                val art = LumiPortrait(look, 136f * unit / density, body, glint)
                val ink = body.eyeInk
                val sparks = glint ?: look.flame.swatch
                val scratchStar = Path()
                val comboMouth = Path().apply {
                    moveTo(-12f, 3f)
                    lineTo(12f, 3f)
                    cubicTo(12f, 20f, -12f, 20f, -12f, 3f)
                    close()
                }

                onDrawBehind {
                    @Suppress("UNUSED_EXPRESSION")
                    frameTick.longValue

                    if (unit <= 0f) return@onDrawBehind
                    val there = presence.value
                    val starThere = if (starStays && presence.onScreen) 1f else there
                    if (starThere <= 0f) return@onDrawBehind
                    val p = physics.pose
                    val isCombo = physics.comboTimer > 0f
                    fun DrawScope.posed(draw: DrawScope.() -> Unit) =
                        translate(w / 2, h / 2 + (67.5f + p.bodyDy) * unit) {
                            rotate(p.leanDeg, pivot = Offset.Zero) { scale(unit, unit, pivot = Offset.Zero, block = draw) }
                        }
                    if (there > 0f) faded(there) {
                        posed {
                            scale(p.sx, p.sy, pivot = Offset.Zero) {
                                drawIntoCanvas {
                                    art.body(it.nativeCanvas, p, calm)
                                }
                                translate(physics.faceX, -33f + look.faceOffsetY(p.faceY)) {
                                    if (isCombo) {
                                        drawMiniStar(scratchStar, Offset(-25f, 0f), 10f, ink, physics.eyeSpin)
                                        drawMiniStar(scratchStar, Offset(25f, 0f), 10f, ink, -physics.eyeSpin)
                                        scale(if (look.hasGlasses) .73f else 1f, 1f, pivot = Offset.Zero) {
                                            drawPath(comboMouth, ink)
                                            clipPath(comboMouth) {
                                                drawOval(VeraTokens.LumiBlush, Offset(-8f, 9f), Size(16f, 9f))
                                            }
                                        }
                                        drawIntoCanvas { art.cheerGlasses(it.nativeCanvas) }
                                    } else rotate(-p.leanDeg * .22f, pivot = Offset.Zero) {
                                        drawIntoCanvas {
                                            art.face(
                                                it.nativeCanvas, p,
                                                settled = physics.settled, concern = physics.concern,
                                                curious = mood == LumiMood.Empty,
                                                eyeDx = physics.eyeDx, eyeDy = physics.eyeDy,
                                            )
                                        }
                                    }
                                }
                            }
                        }
                    }
                    faded(starThere) {
                        posed {
                            translate(p.starX, p.starY) {
                                rotate(p.starAngle, pivot = Offset.Zero) {
                                    scale(p.starSize, p.starSize, pivot = Offset.Zero) {
                                        drawIntoCanvas { art.star(it.nativeCanvas) }
                                    }
                                }
                                if (physics.spark > 0f) {
                                    val d = physics.sparkProgress
                                    for (side in -1..1 step 2) {
                                        if (side < 0 && mood != LumiMood.Party) continue
                                        val z = physics.spark * (if (side > 0) 1f else .8f) / 37f
                                        translate(side * (39f + d * 14f), 14f - 17f * d + if (side > 0) 3f else 0f) {
                                            rotate(-6f + side * 18f * d, pivot = Offset.Zero) {
                                                scale(z, z, pivot = Offset.Zero) {
                                                    drawIntoCanvas { art.star(it.nativeCanvas) }
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }

                    // The original three-point burst stays in screen space while the star spins.
                    if (isCombo && there > 0f && physics.sparkProgress < .99f) {
                        val progress = physics.sparkProgress
                        val easeOut = 1f - (1f - progress) * (1f - progress)
                        val sparkAlpha = (1f - progress * progress).coerceIn(0f, 1f) * there
                        val sparkR = x(1.45f) * (1f - 0.55f * progress)
                        val dx = x(5.8f + 2.6f * easeOut)
                        val dy = y(5.6f - 2.2f * easeOut)
                        val spColor = sparks.copy(alpha = sparkAlpha * 0.92f)
                        drawMiniStar(scratchStar, Offset(x(12f) - dx, dy), sparkR, spColor, rotationDeg = 25f * progress)
                        drawMiniStar(scratchStar, Offset(x(12f) + dx, dy), sparkR * 0.85f, spColor, rotationDeg = -25f * progress)
                        drawMiniStar(scratchStar, Offset(x(12f), y(1.6f - 1.4f * easeOut)), sparkR * 0.9f, VeraTokens.LumiBeamCore.copy(alpha = sparkAlpha), rotationDeg = 45f * progress)
                    }
                }
            },
    )
}

/** [draw] at [alpha] as one picture: overlapping shapes don't show through each other */
private inline fun DrawScope.faded(alpha: Float, draw: DrawScope.() -> Unit) {
    if (alpha >= 1f) return draw()
    val canvas = drawContext.canvas.nativeCanvas
    // (room around it for a hop and its sparks, not the whole screen)
    val (w, h) = size
    val layer = canvas.saveLayerAlpha(-w, -h, 2 * w, 2 * h, (alpha * 255).toInt().coerceIn(0, 255))
    draw()
    canvas.restoreToCount(layer)
}

private fun DrawScope.drawMiniStar(
    scratch: Path,
    center: Offset,
    radius: Float,
    color: Color,
    rotationDeg: Float = 0f,
) {
    rotate(degrees = rotationDeg, pivot = center) {
        val inner = radius * 0.28f
        scratch.rewind()
        scratch.moveTo(center.x, center.y - radius)
        scratch.lineTo(center.x + inner, center.y - inner)
        scratch.lineTo(center.x + radius, center.y)
        scratch.lineTo(center.x + inner, center.y + inner)
        scratch.lineTo(center.x, center.y + radius)
        scratch.lineTo(center.x - inner, center.y + inner)
        scratch.lineTo(center.x - radius, center.y)
        scratch.lineTo(center.x - inner, center.y - inner)
        scratch.close()
        drawPath(scratch, color = color)
    }
}
