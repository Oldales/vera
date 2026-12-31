package com.notdxbi.dxbi.tv.phone.ui.shared

import android.graphics.Bitmap
import android.graphics.Paint
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.SystemClock
import android.view.PixelCopy
import android.view.Window
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.size
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.State
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.drawIntoCanvas
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.nativeCanvas
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitAll
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.coroutines.resume
import kotlin.math.cos
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * A ticket on its way from the stream list to the loading screen (vera/proofs/TicketRipSpec.lean): it rips over a still of the
 * list, and the half you keep stays on the loading screen until the video plays. The stream was asked for with the tap; nothing
 * waits for this. The player's loading screen gets the same one ([VeraStarting.HandoffSnapshot]) and goes on with it by the clock.
 */
@Stable
class VeraTicketFlight(
    /** The film's or series' name, said for the ticket on the loading screen */
    val name: String,
    /** How tall the ticket is, in dp */
    val h: Float,
    /** Its place in the app's window in px, and what the list shows of it there */
    val at: Offset, val seen: Rect,
    /** It had no stub left: a stream that didn't play before */
    val again: Boolean,
) {
    /** [rips]: over [still]; else the loading screen fades in from [since] */
    class Cue(val rips: Boolean, val since: Long)

    /** Null while its pictures are made: the list is still there */
    var cue by mutableStateOf<Cue?>(null)
        private set
    var art by mutableStateOf<TicketArt?>(null)
        private set

    /** The screen as it was at the tap; let go once the room is dark */
    internal var still by mutableStateOf<Bitmap?>(null)
        private set
    /** The colour under the ticket in the list */
    internal var under = Color.Black
        private set

    /** The loading screen has drawn over the list: its sheet can go */
    internal var covers by mutableStateOf(false)
        private set
    private var sheets: List<Window> = emptyList()

    /** The sheet is out of sight at once: closing, it would fade and slide over the ticket that rips */
    internal fun cover() {
        covers = true
        for (w in sheets) w.peekDecorView()?.alpha = 0f
    }

    /** The list is done with it: closed, or there again after all ([seen]) */
    fun letGo(seen: Boolean) {
        if (seen) for (w in sheets) w.peekDecorView()?.alpha = 1f
        sheets = emptyList()
    }

    suspend fun covered() { snapshotFlow { covers }.first { it } }

    /** [windows]: from the back to the front. [paint] makes the ticket's pictures. */
    internal fun prepare(calm: Boolean, windows: List<Window>, paint: () -> TicketArt) {
        sheets = windows.drop(1)
        CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate).launch {
            val made = async(Dispatchers.Default) { runCatching(paint).getOrNull() }
            val shot = if (calm || Build.VERSION.SDK_INT < 26) null else withTimeoutOrNull(TicketRip.STILL_MOST) { screen(windows) }
            // (no picture of the ticket, on a phone out of memory: the loading screen says the name itself)
            val picture = made.await()
            art = picture
            if (shot != null && picture != null) {
                val x = (at.x - 3).roundToInt().coerceIn(0, shot.width - 1)
                val y = seen.center.y.roundToInt().coerceIn(0, shot.height - 1)
                under = Color(shot.getPixel(x, y))
                still = shot
            }
            cue = Cue(still != null, SystemClock.uptimeMillis())
            delay(TicketRip.DARK.toLong() + 400)
            still = null
        }
    }

    /**
     * What the screen shows, ticket and all, without the system's own bars. The windows are copied side by side and put together
     * off the main thread, which is drawing the loading screen just then.
     */
    @androidx.annotation.RequiresApi(26)
    private suspend fun screen(windows: List<Window>): Bitmap? {
        val places = windows.map { w ->
            val decor = w.peekDecorView()?.takeIf { it.isAttachedToWindow && it.width > 0 && it.height > 0 } ?: return null
            Triple(decor.width, decor.height, IntArray(2).also(decor::getLocationOnScreen))
        }
        val thread = HandlerThread("ticket").apply { start() }
        return try {
            withContext(Dispatchers.Default) {
                val shots = windows.mapIndexed { i, w -> async { copy(w, places[i].first, places[i].second, Handler(thread.looper)) } }.awaitAll()
                val back = shots.first() ?: return@withContext null
                val c = android.graphics.Canvas(back)
                for (i in 1 until shots.size) {
                    val over = shots[i] ?: return@withContext null
                    c.drawBitmap(over, (places[i].third[0] - places[0].third[0]).toFloat(), (places[i].third[1] - places[0].third[1]).toFloat(), null)
                }
                back
            }
        } finally {
            thread.quitSafely()
        }
    }

    @androidx.annotation.RequiresApi(26)
    private suspend fun copy(w: Window, wide: Int, tall: Int, on: Handler): Bitmap? {
        // (a screen's picture is 10 MB or more: without the memory for it the loading screen fades in, as without a still)
        val shot = try { Bitmap.createBitmap(wide, tall, Bitmap.Config.ARGB_8888) } catch (_: OutOfMemoryError) { return null }
        val ok = suspendCancellableCoroutine { c ->
            try {
                PixelCopy.request(w, shot, { r -> if (c.isActive) c.resume(r == PixelCopy.SUCCESS) }, on)
            } catch (_: IllegalArgumentException) { // (the window has no surface: it's going)
                c.resume(false)
            }
        }
        return shot.takeIf { ok }
    }
}

/** A ticket's clock: ms since its rip began, or since it began to fade in; below 0 while it isn't known yet */
@Composable
internal fun ticketClock(flight: VeraTicketFlight?, calm: Boolean): State<Long> {
    val now = remember(flight) { mutableLongStateOf(flight?.cue?.let { SystemClock.uptimeMillis() - it.since } ?: -1L) }
    LaunchedEffect(flight, calm) {
        val f = flight ?: return@LaunchedEffect
        val since = snapshotFlow { f.cue }.first { it != null }!!.since
        if (calm) now.longValue = TicketRip.OVER.toLong()
        while (now.longValue < TicketRip.OVER) withFrameNanos { now.longValue = (it / 1_000_000 - since).coerceAtLeast(0) }
    }
    return now
}

/** How far the loading screen has come over the list, 0 to 1 */
internal fun ticketDark(flight: VeraTicketFlight, rips: Boolean, ms: Long): Float = when {
    flight.cue == null || ms < 0 -> 0f
    rips -> VeraMotion.Standard.transform(TicketRip.hold((ms - TicketRip.DARK_FROM) / (TicketRip.DARK - TicketRip.DARK_FROM)))
    else -> VeraMotion.EaseOut.transform(TicketRip.hold(ms / VeraMotion.Dur.Ui.toFloat()))
}

/** "Starting…", once the ticket is nearly there */
internal fun ticketWords(rips: Boolean, ms: Long): Float = if (rips) TicketRip.hold((ms - TicketRip.WORDS_FROM) / TicketRip.WORDS) else 1f

/** The list as it was, under the loading screen as that comes: the ticket's own place is empty. [dark]: how far that has come */
@Composable
internal fun TicketStill(flight: VeraTicketFlight, rips: Boolean, dark: () -> Float, origin: () -> Offset) {
    Canvas(Modifier.fillMaxSize()) {
        // (without a still the page behind the list would show through: the sheet stays until it's all dark)
        if (flight.cue != null && !flight.covers && (rips || dark() >= 1f)) flight.cover()
        val still = flight.still ?: return@Canvas
        val o = origin()
        translate(-o.x, -o.y) {
            drawImage(still.asImageBitmap())
            drawRect(flight.under, flight.seen.topLeft, flight.seen.size)
        }
    }
}

/** The ticket itself. [rest]: where the middle of the half you keep comes to lie, or null where the screen has no place for it */
@Composable
internal fun TicketOnTop(flight: VeraTicketFlight, rips: Boolean, clock: State<Long>, origin: () -> Offset, rest: () -> Offset?, stays: Boolean, strength: () -> Float) {
    val stage = remember(flight, flight.art) { flight.art?.let { TicketStage(it, flight.again) } } ?: return
    Canvas(Modifier.fillMaxSize()) {
        val ms = clock.value
        if (flight.cue == null || ms < 0) return@Canvas
        val a = stage.art
        val to = rest()
        val o = origin()
        val left = (flight.at.x - o.x) / a.px
        val top = (flight.at.y - o.y) / a.px
        val mid = Offset(left + (TicketRip.STUB + a.shape.w) / 2, top + a.shape.h / 2)
        // (whole pixels, so its words stay sharp)
        fun whole(v: Float) = v.roundToInt() / a.px
        val home = to?.let { Offset(whole(it.x - (TicketRip.STUB + a.shape.w) / 2 * a.px), whole(it.y - a.shape.h / 2 * a.px)) }
        val alpha = strength()
        if (alpha <= 0f) return@Canvas
        if (!rips) {
            if (home != null && stays) stage.lying(this, home, alpha * ticketDark(flight, false, ms))
            return@Canvas
        }
        val t = ms.toFloat() + if (flight.again) TicketRip.TEAR else 0f
        // the list's own edges let go of it as it tears
        val free = TicketRip.run(t)
        val seen = flight.seen.translate(-o)
        val far = 80 * a.px
        val over = Rect(
            (seen.left - far) * (1 - free) - far * free, seen.top * (1 - free) - far * free,
            (seen.right + far) * (1 - free) + (size.width + far) * free, seen.bottom * (1 - free) + (size.height + far) * free,
        )
        drawIntoCanvas { c ->
            c.save()
            if (free < 1f) c.clipRect(over)
            val landing = home ?: Offset(left, mid.y - a.shape.h / 2)
            val leaving = if (home != null && stays) 1f else 1 - TicketRip.soft((t - TicketRip.TEAR - 60) / 200)
            stage.play(this, t, Offset(left, top), landing, alpha, leaving)
            c.restore()
        }
    }
}

/** Seven holes of the ticket, lighting up one after the other while the stream starts */
@Composable
internal fun TicketHoles(calm: Boolean) {
    val ms = remember { mutableLongStateOf(0L) }
    LaunchedEffect(calm) { while (!calm) withFrameNanos { ms.longValue = it / 1_000_000 } }
    Row(horizontalArrangement = Arrangement.Center) {
        Canvas(Modifier.size(width = (7 * 5 + 6 * 7).dp, height = 5.dp)) {
            for (k in 0 until 7) {
                val t = Math.floorMod(ms.longValue - 90L * k, 1300L) / 1300f
                val up = if (t < .22f) VeraMotion.Standard.transform(t / .22f) else 1 - VeraMotion.Standard.transform(TicketRip.hold((t - .22f) / .38f))
                drawCircle(VeraTokens.BrandAmber, 2.5f.dp.toPx(), Offset((2.5f + 12 * k).dp.toPx(), size.height / 2), alpha = if (calm) .6f else .22f + .78f * up)
            }
        }
    }
}

/** Draws both halves, on nets that are made once */
private class TicketStage(val art: TicketArt, private val again: Boolean) {
    private val h = art.shape.h
    private val w = art.shape.w
    private val dust = TicketRip.Dust(h, art.shape.seed)
    private val kept = Sheet(art.kept)
    private val stub = Sheet(art.stub)
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG or Paint.ANTI_ALIAS_FLAG)

    fun play(on: DrawScope, t: Float, from: Offset, home: Offset, alpha: Float, leaving: Float) {
        val c = on.drawContext.canvas.nativeCanvas
        if (!again) TicketRip.stub(t, w, h)?.let { stub.draw(c, it, from, 0f, alpha) }
        if (t < TicketRip.TEAR + TicketRip.LAND) {
            kept.draw(c, TicketRip.kept(t, w, h, home.x - from.x, home.y - from.y, again), from, TicketRip.named(t), alpha * leaving)
        } else {
            lying(on, home, alpha * leaving)
            sheen(on, home, (t - TicketRip.SHEEN_FROM) / TicketRip.SHEEN, alpha * leaving)
        }
        if (!again) for (q in dust.at(t)) on.translate((from.x + q.x) * art.px, (from.y + q.y) * art.px) {
            rotate(Math.toDegrees(q.turn.toDouble()).toFloat(), Offset.Zero) {
                drawRect(art.look.core, Offset(-q.size, -q.size * .35f) * art.px, Size(q.size * 2, q.size * .7f) * art.px, alpha = q.alpha * alpha)
            }
        }
    }

    /** Flat on the loading screen, at [home] */
    fun lying(on: DrawScope, home: Offset, alpha: Float) = kept.draw(on.drawContext.canvas.nativeCanvas, FLAT, home, 1f, alpha)

    /** The projector's light passes over it once */
    private fun sheen(on: DrawScope, home: Offset, k: Float, alpha: Float) {
        if (k <= 0f || k >= 1f) return
        val px = art.px
        on.translate(home.x * px, home.y * px) {
            clipPath(art.shape.kept) {
                val x = (TicketRip.STUB - 90 + (w - TicketRip.STUB + 90) * VeraMotion.Standard.transform(k)) * px
                drawRect(
                    Brush.linearGradient(0f to Color.Transparent, .5f to Color.White.copy(alpha = .34f), 1f to Color.Transparent, start = Offset(x, 0f), end = Offset(x + 88 * px, 16 * px)),
                    alpha = alpha,
                )
            }
        }
    }

    private inner class Sheet(private val half: TicketArt.Half) {
        private val net = TicketRip.Net(half.left, -TicketArt.ROOM, half.wide, half.tall, h)
        private val tint = IntArray(TicketRip.POINTS)
        private val spread = FloatArray(TicketRip.POINTS * 2)

        fun draw(c: android.graphics.Canvas, p: TicketRip.Pose, from: Offset, named: Float, alpha: Float) {
            val seen = alpha * p.fade
            if (seen <= .002f) return
            net.lay(p, from.x, from.y, art.px)
            // its shadow, softer the higher it is
            for (s in 0 until SHADES) {
                val a = s * 2.4f
                val q = sqrt((s + .5f) / SHADES)
                for (i in 0 until TicketRip.POINTS) {
                    val far = (1 + net.high[i] * .3f) * q * art.px
                    spread[i * 2] = net.shade[i * 2] + cos(a) * far
                    spread[i * 2 + 1] = net.shade[i * 2 + 1] + sin(a) * far
                    tint[i] = grey(0f, seen * .54f / SHADES / (1 + net.high[i] * .01f))
                }
                c.drawBitmapMesh(half.white, TicketRip.ACROSS, TicketRip.DOWN, spread, 0, tint, 0, paint)
            }
            // the face: what's printed gives way to the film's name through blank paper
            val name = half.named
            if (name == null || named <= 0f) face(c, half.printed, p, seen, 1f)
            else if (named < .5f) { face(c, half.printed, p, seen, 1f); face(c, half.blank, p, seen, named * 2) }
            else { if (named < 1f) face(c, half.blank, p, seen, 1f); face(c, name, p, seen, named * 2 - 1) }
            // where it has turned over
            if (net.light.any { it < 0 }) mesh(c, half.blank) { i -> net.light[i].let { if (it < 0) grey(-it * p.dim, seen) else 0 } }
            if (p.torn > 0) mesh(c, half.fibres) { i -> if (net.light[i] < 0) 0 else grey(net.light[i].coerceAtMost(1f) * p.dim, seen * TicketRip.hold((p.torn - net.y(i)) / 4 + .5f)) }
            // brighter than its own colour where it faces the light
            if (net.light.any { it > 1.004f }) mesh(c, half.white) { i -> grey(1f, seen * (net.light[i] - 1).coerceAtLeast(0f) * p.dim) }
        }

        private fun face(c: android.graphics.Canvas, picture: Bitmap, p: TicketRip.Pose, seen: Float, much: Float) =
            mesh(c, picture) { i -> net.light[i].let { if (it < 0) 0 else grey(it.coerceAtMost(1f) * p.dim, seen * much) } }

        private inline fun mesh(c: android.graphics.Canvas, picture: Bitmap, of: (Int) -> Int) {
            for (i in 0 until TicketRip.POINTS) tint[i] = of(i)
            c.drawBitmapMesh(picture, TicketRip.ACROSS, TicketRip.DOWN, net.at, 0, tint, 0, paint)
        }
    }

    private fun grey(v: Float, a: Float): Int {
        val g = (v * 255).roundToInt().coerceIn(0, 255)
        return ((a * 255).roundToInt().coerceIn(0, 255) shl 24) or (g shl 16) or (g shl 8) or g
    }

    private val FLAT = TicketRip.Pose((TicketRip.STUB + w) / 2, h / 2, TicketRip.NOTCH, 999f, 1f, .5f, 88f, bend = 0f, x = 0f, y = 0f, z = 0f, spinX = 0f, spinY = 0f, spinZ = 0f)

    private companion object { const val SHADES = 8 }
}
