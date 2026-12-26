package com.notdxbi.dxbi.tv.phone.ui.shared

import android.annotation.SuppressLint
import android.content.Context
import android.graphics.Canvas
import android.graphics.PixelFormat
import android.graphics.PorterDuff
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.Process
import android.view.Choreographer
import android.view.MotionEvent
import android.view.SurfaceHolder
import android.view.SurfaceView
import androidx.compose.animation.core.Easing
import androidx.compose.animation.core.LinearEasing
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.viewinterop.AndroidView
import kotlin.math.PI
import kotlin.math.atan2
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.roundToInt
import kotlin.math.sin
import kotlin.math.sqrt

/**
 * The launch intro. Once per process, over the first screen: it starts on the system splash's pose
 * (Wick–Porcelain Lumi at rest, centred in a 180 dp grid: res/drawable/
 * vera_splash_lumi.xml), Lumi jumps, the star climbs, hangs, flies a golden spiral off screen and back bigger,
 * curls in and grows until the screen is amber, the light goes out to black, then the profile picker rises in.
 * Reduce motion: stay still, fading to the saved look and then the next screen.
 *
 * It draws on a thread of its own (a SurfaceView above the window): a cold start keeps the main thread busy
 * (Stremio's page loading in its WebView, the first screens composing), and a flight drawn there stuttered.
 *
 * What it holds back while it plays: Home isn't composed until the screen is covered. The picker, a window of
 * its own over this one, opens behind it as it always would (its profiles and backdrop load meanwhile) but stays
 * hidden and untouchable until the light is out; then it's shown. One that opens later comes up as usual.
 */
object VeraLaunchIntro {
    private var claimed = false
    private var toPlay = false

    /** Home waits under the intro until the screen is fully covered */
    var holdsHome by mutableStateOf(false)
        private set

    /** A profile picker opened now stays hidden until the light has gone out, then rises in out of the black */
    var holdsPicker by mutableStateOf(false)
        private set

    /** Set by VeraStartup: the picker is open (hidden while [holdsPicker]) */
    @Volatile var pickerWaiting = false

    /** Compose-observable mirror of [pickerWaiting] so startup sheets wait until the picker closes. */
    var pickerShowing by mutableStateOf(false)
        internal set

    // Android 12+: the system splash covers the first frame until the main thread takes it off; the intro's
    // clock starts then, not while it's still hidden (main thread only)
    private var splashUp = false
    private var onSplashGone: (() -> Unit)? = null

    /** Phone.attach: the splash will be handed over to this activity ([splashGone] when it's off) */
    fun splashHandedOver() { splashUp = true }

    fun splashGone() {
        splashUp = false
        onSplashGone?.invoke()
        onSplashGone = null
    }

    /** [start] once nothing covers the intro's first frame any more (now, if nothing does) */
    internal fun whenSplashGone(start: () -> Unit) {
        if (splashUp) onSplashGone = start else start()
    }

    internal fun forgetSplashWait() { onSplashGone = null }

    /**
     * Phone.attach, before the first screen composes: true the first time in this process (a cold start), and
     * only then does the intro play. Home and the picker are held from here, so neither is made in the first frame.
     */
    fun claim(): Boolean {
        if (claimed) return false
        claimed = true
        toPlay = true
        holdsHome = true
        holdsPicker = true
        return true
    }

    /** Lab screen tests: go straight to the first screen without playing the launch animation */
    fun skip() {
        claimed = true
        toPlay = false
        holdsHome = false
        holdsPicker = false
    }

    /** The overlay: true once, if [claim] said this process plays the intro */
    internal fun takePlay(): Boolean = toPlay.also { toPlay = false }

    // the picker opened when the light went out has drawn its first frame (main thread)
    private var pickerShown = false
    private var onPickerShown: (() -> Unit)? = null

    /** WhoIsWatching, opened under the intro: its first shown frame is on screen */
    fun pickerDrawn() {
        pickerShown = true
        onPickerShown?.invoke()
        onPickerShown = null
    }

    internal fun whenPickerDrawn(then: () -> Unit) {
        if (pickerShown) then() else onPickerShown = then
    }

    internal fun forgetPickerWait() { onPickerShown = null }

    internal val pickerOnScreen get() = pickerShown

    internal fun releaseHome() {
        if (holdsHome) holdsHome = false
    }

    internal fun releasePicker() {
        releaseHome()
        if (holdsPicker) holdsPicker = false
    }

    internal fun finished() = releasePicker()
}

/** Over everything on a cold start; nothing after it has played. */
@Composable
fun VeraLaunchIntroOverlay(
    /** The phone's: the eyes lead, the landings travel, the tuft is loose and the flight is quicker. The TV's doesn't yet */
    lively: Boolean = true,
) {
    val play = remember { VeraLaunchIntro.takePlay() }
    var gone by remember { mutableStateOf(!play) }
    if (gone) return
    val calm = VeraCalm.current()
    // (never leaves Home or the picker held, whatever ends it)
    DisposableEffect(Unit) { onDispose { VeraLaunchIntro.finished() } }
    AndroidView(
        factory = { LaunchIntroView(it, calm, lively) { gone = true } },
        modifier = Modifier.fillMaxSize().clearAndSetSemantics { },
        onRelease = { it.stop() },
    )
}

/**
 * The intro's surface. Its first frame is drawn with the window's own (the splash's pose, so the splash goes in
 * one step); after that a thread of its own runs the clock and draws, so nothing on the main thread holds it up.
 * The main thread only hears the beats it acts on: covered (Home may compose), light out (the picker may open).
 */
@SuppressLint("ViewConstructor")
internal class LaunchIntroView(
    context: Context,
    private val calm: Boolean,
    private val lively: Boolean,
    private val onGone: () -> Unit,
) : SurfaceView(context), SurfaceHolder.Callback2 {
    // Stremio initialises VeraLook before PhoneApp composes the overlay. Read once on
    // the main thread, so even surface recreation during the hop uses the same outfit.
    private val look = VeraLook.lumiAppearance.value
    private val main = Handler(Looper.getMainLooper())
    private val density = resources.displayMetrics.density

    // what's drawn, and the surface it's drawn on: the main thread draws the first frame, the intro's thread the rest
    private val lock = Any()
    private var scene: LaunchIntro? = null
    private var surfaceOk = false
    private var t = 0.0
    private var alpha = 1f

    // main thread
    private var thread: HandlerThread? = null
    private var render: Handler? = null
    private var shown = false
    @Volatile private var stopped = false

    // the intro's thread
    private var choreographer: Choreographer? = null
    private var phase = Phase.PLAY
    private var last = 0L
    private var ticking = false
    private var frames = 0
    private var coverSent = false
    private var fadeMs = 0.0
    private var fadeEase: Easing = LinearEasing
    private var fadeT = 0.0

    private enum class Phase { PLAY, WAIT, FADE, DONE }

    init {
        setZOrderOnTop(true)
        holder.setFormat(PixelFormat.TRANSLUCENT)
        holder.addCallback(this)
        importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO_HIDE_DESCENDANTS
    }

    // (nothing under it is tapped while it plays)
    @SuppressLint("ClickableViewAccessibility")
    override fun onTouchEvent(event: MotionEvent) = true

    override fun surfaceCreated(holder: SurfaceHolder) = Unit

    override fun surfaceChanged(holder: SurfaceHolder, format: Int, width: Int, height: Int) {
        synchronized(lock) {
            scene = LaunchIntro(width / density, height / density, look, calm, lively)
            surfaceOk = true
        }
    }

    override fun surfaceRedrawNeeded(holder: SurfaceHolder) {
        // drawn here, the frame is on screen with the window's
        draw()
        if (!shown) {
            shown = true
            VeraLaunchIntro.whenSplashGone(::startClock)
            // (no splash after all, e.g. a launch the system shows none for: the intro starts anyway)
            main.postDelayed({ VeraLaunchIntro.forgetSplashWait(); startClock() }, SPLASH_WAIT_MS)
        } else {
            render?.post { resume() }
        }
    }

    override fun surfaceDestroyed(holder: SurfaceHolder) {
        // (away from the app: the clock waits; the lock means no frame is being drawn on it as this returns)
        synchronized(lock) { surfaceOk = false }
    }

    private fun startClock() {
        if (stopped || thread != null) return
        val th = HandlerThread("VeraLaunchIntro", Process.THREAD_PRIORITY_DISPLAY).also { it.start() }
        thread = th
        render = Handler(th.looper).also { it.post { choreographer = Choreographer.getInstance(); resume() } }
    }

    // ---- the intro's thread ----

    private fun resume() {
        if (stopped || ticking || (phase != Phase.PLAY && phase != Phase.FADE)) return
        ticking = true
        last = 0L
        choreographer?.postFrameCallback(tick)
    }

    private val tick = object : Choreographer.FrameCallback {
        override fun doFrame(now: Long) {
            ticking = false
            if (stopped) return
            if (!synchronized(lock) { surfaceOk }) return   // (resumed by the next surfaceRedrawNeeded)
            // (a long frame holds the picture rather than skipping part of the flight)
            val dt = if (last == 0L) 0.0 else ((now - last) / 1_000_000.0).coerceIn(0.0, LaunchIntro.MAX_STEP)
            last = now
            step(dt)
            if (!stopped && (phase == Phase.PLAY || phase == Phase.FADE)) {
                ticking = true
                choreographer?.postFrameCallback(this)
            }
        }
    }

    private fun step(dt: Double) {
        when (phase) {
            Phase.PLAY -> if (calm) {
                // Only opacity changes. A saved look gets the same 95–210 ms reveal,
                // without a crouch, jump or moving eyes.
                val ready = if (look.isDefault) ++frames >= 2 else synchronized(lock) {
                    t = min(t + dt, LaunchIntro.REVEALED)
                    t >= LaunchIntro.REVEALED
                }
                draw()
                if (ready) { phase = Phase.WAIT; main.post(::lightOut) }
            } else {
                val next = min(LaunchIntro.after(synchronized(lock) { t }, dt, lively), LaunchIntro.DIM_END.toDouble())
                synchronized(lock) { t = next }
                draw()
                if (next >= LaunchIntro.COVER_T && !coverSent) { coverSent = true; main.post { if (!stopped) VeraLaunchIntro.releaseHome() } }
                if (next >= LaunchIntro.DIM_END) { phase = Phase.WAIT; main.post(::lightOut) }
            }
            Phase.FADE -> {
                fadeT += dt
                val p = min(1.0, fadeT / fadeMs)
                synchronized(lock) { alpha = 1f - fadeEase.transform(p.toFloat()) }
                draw()
                if (p >= 1) { phase = Phase.DONE; main.post(::done) }
            }
            else -> Unit
        }
    }

    private fun fadeOut(ms: Int, ease: Easing) {
        if (stopped) return
        fadeMs = ms.toDouble(); fadeEase = ease; fadeT = 0.0
        phase = Phase.FADE
        resume()
    }

    // ---- main thread ----

    private fun lightOut() {
        if (stopped) return
        val picker = VeraLaunchIntro.pickerWaiting
        VeraLaunchIntro.releasePicker()
        if (picker) {
            // the picker's window, already open over this and hidden, is shown and rises in on it, opaque from its
            // first shown frame (calm: it cross-fades in over the pose), so this goes once that frame is drawn
            VeraLaunchIntro.whenPickerDrawn {
                main.removeCallbacks(pickerLate)
                if (calm) main.postDelayed(::done, LaunchIntro.RM_MS + 20L) else done()
            }
            main.postDelayed(pickerLate, PICKER_WAIT_MS)
            // (a profile settled in the frame the light went out: no picker will open, so nothing is waited for)
            afterFrames(3) {
                if (!VeraLaunchIntro.pickerWaiting && !VeraLaunchIntro.pickerOnScreen) { main.removeCallbacks(pickerLate); pickerLate.run() }
            }
        } else {
            // anything else comes up out of it once a frame has drawn (avoid holding 3 main-thread frames of solid black during cold WebView boot: #26)
            afterFrames(1) { render?.post { if (calm) fadeOut(LaunchIntro.RM_MS, LinearEasing) else fadeOut(180, VeraMotion.EaseOut) } }
        }
    }

    // (the picker wasn't opened after all, e.g. a profile was settled as the light went out: what's under it shows)
    private val pickerLate = Runnable {
        VeraLaunchIntro.forgetPickerWait()
        render?.post { fadeOut(if (calm) LaunchIntro.RM_MS else 180, if (calm) LinearEasing else VeraMotion.EaseOut) }
    }

    private fun afterFrames(n: Int, then: () -> Unit) {
        val ch = Choreographer.getInstance()
        var left = n
        ch.postFrameCallback(object : Choreographer.FrameCallback {
            override fun doFrame(frameTimeNanos: Long) {
                if (stopped) return
                if (--left > 0) ch.postFrameCallback(this) else then()
            }
        })
    }

    private fun done() {
        if (!stopped) onGone()
    }

    /** The view is going: its thread ends, and nothing it posted runs. */
    fun stop() {
        if (stopped) return
        stopped = true
        main.removeCallbacksAndMessages(null)
        VeraLaunchIntro.forgetSplashWait()
        VeraLaunchIntro.forgetPickerWait()
        // (no frame is drawn on the surface while it's taken down)
        synchronized(lock) { surfaceOk = false }
        holder.removeCallback(this)
        thread?.quitSafely()
    }

    override fun onDetachedFromWindow() {
        stop()
        super.onDetachedFromWindow()
    }

    /** One frame, on either thread */
    private fun draw() = synchronized(lock) {
        val s = scene ?: return@synchronized
        if (!surfaceOk) return@synchronized
        // (the GPU draws it: a full-screen software frame costs 15-50 ms, too slow for the flight)
        val c = (if (Build.VERSION.SDK_INT >= 26) holder.lockHardwareCanvas() else holder.lockCanvas()) ?: return@synchronized
        try {
            c.drawColor(0, PorterDuff.Mode.CLEAR)
            if (alpha <= 0f) return@synchronized
            val layer = alpha < 1f
            if (layer) c.saveLayerAlpha(0f, 0f, c.width.toFloat(), c.height.toFloat(), (alpha * 255).roundToInt())
            s.draw(c, t, density)
            if (layer) c.restore()
        } finally {
            holder.unlockCanvasAndPost(c)
        }
    }

    private companion object {
        const val SPLASH_WAIT_MS = 1500L
        const val PICKER_WAIT_MS = 1500L
    }
}

/** Soft Landing on the v10 launch flight, in dp. */
internal class LaunchIntro(
    private val w: Float,
    private val h: Float,
    private val appearance: LumiAppearance = VeraLook.lumiAppearance.value,
    private val calm: Boolean = false,
    private val lively: Boolean = true,
) {
    companion object {
        /** How much faster the flight runs than it was drawn. Lumi's own hop keeps its time (LumiMarkSpec.lean). */
        const val QUICK = 1.28

        /** Where the film is [dt] ms after [t]. All the other times here are the film's. */
        fun after(t: Double, dt: Double, lively: Boolean): Double {
            if (!lively) return t + dt
            val hop = max(0.0, LAND - t)
            return if (dt <= hop) t + dt else max(t, LAND) + (dt - hop) * QUICK
        }

        /** The same the other way round: how long the film has run at [t]. */
        fun ranFor(t: Double) = if (t <= LAND) t else LAND + (t - LAND) / QUICK

        const val REVEALED = 210.0
        const val U = 7.5                    // dp per LumiMark grid unit: 24 units = 180 dp
        const val JUMP = 64.0
        const val HOLD = 160.0; const val CROUCH = 270.0; const val LIFT = 390.0; const val APEX = 480.0
        const val LAND = 650.0; const val RISE_T = 680.0; const val LAUNCH = 760.0
        const val PATH_END = 1880.0
        const val COVER_T = 2140f
        const val DIM_END = 2290f
        const val RM_MS = 120
        const val MAX_STEP = 50.0
        const val HOP = 400.0
        const val REACT_FALLBACK = 1535.0     // where the star comes back on a 412 x 915 phone
        const val RISE = 70.0
        const val R0 = 86.0
        const val BIN = 0.55
        const val A1 = 1.15 * PI; const val A2 = 2.1 * PI; const val A_END = 3.75 * PI
        const val SIZE_POW = 0.45; const val K_END = 2.5; const val SPEED_POW = 0.55
        const val COVER = 110.0
        const val RAMP_IN = 0.16
        const val SPIN = 0.22; const val SPIN_IN = 150.0
        const val PIVOT_X = 12.0; const val PIVOT_Y = 7.5
        val PHI = (1 + sqrt(5.0)) / 2
        val SB = ln(PHI) / (PI / 2)
        val TRAVEL_D = RAMP_IN / 2 + (1 - RAMP_IN)

        const val GROUND = 0xFF09090B.toInt()
        const val AMBER = 0xFFE5A93C.toInt()
        const val BLACK = 0xFF000000.toInt()
        private val EMBER = floatArrayOf(128f, 62f, 20f)
        private val AMBER_RGB = floatArrayOf(229f, 169f, 60f)

        fun clamp(v: Double, a: Double = 0.0, b: Double = 1.0) = min(b, max(a, v))
        fun lerp(a: Double, b: Double, p: Double) = a + (b - a) * p
        fun win(t: Double, a: Double, b: Double) = clamp((t - a) / (b - a))
        fun eOut(p: Double) = 1 - (1 - p) * (1 - p)
        fun eIn(p: Double) = p * p
        fun ss(p: Double) = p * p * (3 - 2 * p)
        private fun ease(t: Double, a: Double, b: Double) = ss(win(t, a, b))
        private fun pulse(t: Double, a: Double, b: Double, c: Double, d: Double) =
            ease(t, a, b) * (1 - ease(t, c, d))
        fun sInt(q: Double) = q * q * q - q * q * q * q / 2
        fun expLerp(a: Double, b: Double, p: Double) = a * (b / a).pow(p)
        fun pitch(a: Double) = if (a <= A1) SB else if (a >= A2) -BIN else lerp(SB, -BIN, ss((a - A1) / (A2 - A1)))

        /** amber -> ember -> black as the light goes out */
        fun dimColour(q: Double): Int {
            val c = IntArray(3) { i ->
                (if (q < 0.5) lerp(AMBER_RGB[i].toDouble(), EMBER[i].toDouble(), q * 2)
                else lerp(EMBER[i].toDouble(), 0.0, q * 2 - 1)).roundToInt()
            }
            return android.graphics.Color.rgb(c[0], c[1], c[2])
        }
    }

    private val cx = w / 2.0
    private val cy = h / 2.0
    private val gx = cx - 12 * U
    private val gy = cy - 12 * U
    private var react = Double.POSITIVE_INFINITY

    /** The splash, first hop and reaction share a single pose on the launch surface. */
    internal class Motion(private val size: LumiBodySize = LumiBodySize.DEFAULT, private val lively: Boolean = true) {
        private val pose = LumiSpiralChoreo.Pose()
        var softness = 0f
            private set

        fun sample(t: Double, react: Double): LumiSpiralChoreo.Pose {
            val p = pose
            // The model sheet takes off at 310 ms and lands at 690 ms.
            sampleSpiralHop(t.toFloat() + 40f, p, size)
            softness = ease(t, 95.0, REVEALED).toFloat()
            val q = win(t, CROUCH, LAND)
            val extraLift = (4 * q * (1 - q) * 20.16).toFloat()
            p.bodyDy = -p.clearance - p.drop * p.sy - extraLift
            p.joy = pulse(t, 1620.0, 1750.0, 1885.0, 2010.0).toFloat()
            p.lids = max(p.lids, p.joy)
            p.wonder = max(
                pulse(t, 370.0, 438.0, 443.0, 510.0),
                pulse(t, 1465.0, 1550.0, 1595.0, 1708.0),
            ).toFloat()
            if (t >= react && t < react + HOP) reaction(t - react, p)
            if (lively) {
                landing((t - LAND).toFloat(), 1f, p)
                val back = (t - react - .82 * HOP).toFloat()
                landing(back, .55f, p)
                p.sy -= .030f * beat(back, 20f, 80f, 95f, 260f)
                p.sx += .024f * beat(back, 20f, 80f, 95f, 260f)
            }
            return p
        }

        private fun beat(t: Float, a: Float, b: Float, c: Float, d: Float) =
            smoothstep((t - a) / (b - a)) * (1f - smoothstep((t - c) / (d - c)))

        /** A landing travels up from the belly: the tuft whips, then the face and the cheeks follow. */
        private fun landing(ms: Float, k: Float, p: LumiSpiralChoreo.Pose) {
            val full = beat(ms, 60f, 165f, 190f, 430f)
            p.faceY += k * 2.6f * beat(ms, 35f, 120f, 140f, 330f)
            p.cheeks = max(p.cheeks, k * .42f * full * size.cheeks / .53f)
            p.puff += k * .30f * full
            p.wickDy += k * (3.2f * beat(ms, 20f, 95f, 110f, 260f) - 1.5f * beat(ms, 170f, 300f, 320f, 520f))
        }

        // A small flinch and second hop when the returning star comes into view.
        private fun reaction(elapsed: Double, p: LumiSpiralChoreo.Pose) {
            val phase = elapsed / HOP
            val flinch = if (phase < 0.15) eOut(phase / 0.15) else 1 - eOut(win(phase, 0.15, 0.3175))
            val lift = sin(PI * win(phase, 0.15, 0.82))
            val land = sin(PI * win(phase, 0.82, 1.0))
            p.sx = (1 + (0.05 * flinch - 0.035 * lift + 0.06 * land) * 2 / 3).toFloat()
            p.sy = (1 + (-0.07 * flinch + 0.05 * lift - 0.08 * land) * 2 / 3).toFloat()
            p.bodyDy = (-16 * lift * 0.94).toFloat()
            p.round = (0.65 * lift).toFloat()
            p.drop = (3 * lift).toFloat()
            p.cheeks = (0.29 * pulse(elapsed, 195.0, 282.0, 310.0, 375.0)).toFloat() * size.cheeks / .53f
            p.hatMotion = (flinch - lift + land).toFloat()
        }
    }

    private val motion = Motion(appearance.bodySize, lively)
    private val tuft = LumiTuft()

    // The v10 flight uses its original vertical launch speed for the rise and directional stretch.
    // This reference point is only sampled through LIFT. The drawn star follows the moving wick.
    private fun attachedY(t: Double): Double {
        val dy = -JUMP * eOut(win(t, CROUCH, APEX))
        val sy = if (t < CROUCH) 1 - 0.16 * eOut(win(t, HOLD, CROUCH)) else {
            val stretch = lerp(0.84, 1.14, eOut(win(t, CROUCH, CROUCH + 60)))
            lerp(stretch, 1.0, eOut(win(t, CROUCH + 60, APEX)))
        }
        return gy + PIVOT_Y * U + dy + 8 * (1 - sy) * U * 2 / 3
    }

    // ---- the flight ----
    private val startX = gx + PIVOT_X * U
    private val startY = gy + PIVOT_Y * U - JUMP
    private val hoverY = startY - RISE
    private val poleX = startX
    private val poleY = hoverY + R0

    private val n = (A_END / 0.002).roundToInt() + 1
    private val px = DoubleArray(n)
    private val py = DoubleArray(n)
    private val pr = DoubleArray(n)
    private val pl = DoubleArray(n)
    private val pc = DoubleArray(n)
    private val pu = DoubleArray(n)
    private val ps = DoubleArray(n) { 1.0 }
    private val cost: Double
    private val lift0Y: Double
    private val liftV: Double

    init {
        val da = 0.002
        var lr = ln(R0)
        for (i in 0 until n) {
            val a = i * da
            if (i > 0) lr += da * pitch(a - da / 2)
            val r = exp(lr)
            val ang = -PI / 2 - a
            px[i] = poleX + r * cos(ang); py[i] = poleY + r * sin(ang); pr[i] = r
        }
        var len = 0.0
        for (i in 1 until n) {
            val dl = hypot(px[i] - px[i - 1], py[i] - py[i - 1])
            len += dl; pl[i] = len
            pc[i] = pc[i - 1] + dl / ((pr[i] + pr[i - 1]) / 2 / R0).pow(SPEED_POW)
        }
        for (i in 0 until n) pu[i] = pl[i] / len
        cost = pc[n - 1]
        var iMax = 0
        for (i in 1 until n) if (pr[i] > pr[iMax]) iMax = i
        val sMax = (pr[iMax] / R0).pow(SIZE_POW)
        val lPE = atCost(costAt(PATH_END), pl)
        for (i in 0 until n) {
            ps[i] = if (i <= iMax) max(1.0, (pr[i] / R0).pow(SIZE_POW))
            else lerp(sMax, K_END, ss(clamp((pl[i] - pl[iMax]) / (lPE - pl[iMax]))))
        }
        lift0Y = attachedY(LIFT)
        liftV = (attachedY(LIFT) - attachedY(LIFT - 1)) * (RISE_T - LIFT)
        // the moment the star comes back on screen: Lumi's startled hop
        var offA = -1.0
        var back = -1.0
        var t = LAUNCH
        while (t < PATH_END) {
            val v = onScreen(posAt(t))
            if (!v && offA < 0) offA = t
            if (v && offA >= 0 && back < 0) back = t
            t += 5
        }
        react = if (back >= 0) back else REACT_FALLBACK
    }

    private fun index(c: Double): Int {
        var lo = 0; var hi = n - 1
        while (hi - lo > 1) { val m = (lo + hi) ushr 1; if (pc[m] < c) lo = m else hi = m }
        return lo
    }

    private fun atCost(c: Double, arr: DoubleArray): Double {
        val lo = index(c); val hi = min(lo + 1, n - 1)
        val k = if (pc[hi] > pc[lo]) (c - pc[lo]) / (pc[hi] - pc[lo]) else 0.0
        return lerp(arr[lo], arr[hi], k)
    }

    private fun travel(p: Double) = (RAMP_IN * sInt(min(p, RAMP_IN) / RAMP_IN) + clamp(p - RAMP_IN, 0.0, 1 - RAMP_IN)) / TRAVEL_D
    private fun costAt(t: Double) = travel(win(t, LAUNCH, COVER_T.toDouble())) * cost

    private class Pos(val x: Double, val y: Double, val size: Double, val flying: Boolean)

    private fun posAt(t: Double): Pos {
        if (t < LIFT) return Pos(startX, attachedY(t), 1.0, false)
        if (t < LAUNCH) {
            val p = win(t, LIFT, RISE_T)
            val h00 = 2 * p * p * p - 3 * p * p + 1
            val h10 = p * p * p - 2 * p * p + p
            return Pos(startX, h00 * lift0Y + h10 * liftV + (1 - h00) * hoverY, 1.0, true)
        }
        val c = costAt(t)
        val x = atCost(c, px); val y = atCost(c, py)
        if (t < PATH_END) return Pos(x, y, atCost(c, ps), true)
        return Pos(x, y, expLerp(K_END, COVER, eIn(win(t, PATH_END, COVER_T.toDouble()))), true)
    }

    private fun onScreen(s: Pos): Boolean {
        val r = 5.3 * U * s.size
        return s.x > -r && s.x < w + r && s.y > -r && s.y < h + r
    }

    private fun spinAt(t: Double) =
        if (t < CROUCH) 0.0 else SPIN * (SPIN_IN * sInt(min(1.0, (t - CROUCH) / SPIN_IN)) + max(0.0, t - CROUCH - SPIN_IN))

    private class Star(val x: Double, val y: Double, val s: Double, val rot: Double, val stretch: Double, val dir: Double)

    private fun starAt(t: Double): Star {
        val s = posAt(t)
        var stretch = 1.0; var dir = 0.0
        if (s.flying) {
            val q = posAt(t - 16)
            val vx = s.x - q.x; val vy = s.y - q.y
            val v = hypot(vx, vy) / 16
            stretch = 1 + clamp(v * 0.09, 0.0, 0.22) * clamp(1 - (s.size - K_END) / 3)
            dir = atan2(vy, vx) * 180 / PI
        }
        return Star(s.x, s.y, s.size, spinAt(t), stretch, dir)
    }


    // ---- drawing (dp) ----
    private val splash = LumiPortrait(LumiAppearance.Default)
    private val saved = if (appearance.isDefault) null else LumiPortrait(appearance)

    fun draw(c: Canvas, t: Double, density: Float) {
        if (t >= COVER_T) {
            // a short full-amber hold, then the light goes out the way a tungsten bulb does, to black
            c.drawColor(BLACK)
            val d = win(t, COVER_T + 30.0, DIM_END.toDouble())
            if (d < 1) c.drawColor(dimColour(eIn(d)))
            return
        }
        val clock = if (calm) 0.0 else t
        val star = starAt(clock)
        if (t >= PATH_END) {
            // The curved star contains a 16 dp disc at unit scale. Once it covers every corner,
            // stop scaling a path thousands of pixels across. The reveal still waits for COVER_T.
            val farthest = hypot(max(star.x, w - star.x), max(star.y, h - star.y))
            if (16 * star.s / star.stretch >= farthest + 2) {
                c.drawColor(AMBER)
                return
            }
        }
        c.drawColor(GROUND)
        c.save()
        c.scale(density, density)
        val reveal = if (saved == null) 0.0 else ease(t, 95.0, REVEALED)
        if (reveal < 1.0) drawLumi(c, clock, star, splash)
        if (saved != null && reveal > 0.0) {
            // Blend two opaque portraits, including the background. A translucent
            // hat over the old wick would leave the tip visible through its crown.
            if (reveal < 1.0) {
                c.saveLayerAlpha(w / 2 - 150f, h / 2 - 140f, w / 2 + 150f, h / 2 + 100f, (255 * reveal).roundToInt())
                c.drawColor(GROUND)
            }
            drawLumi(c, clock, star, saved)
            if (reveal < 1.0) c.restore()
        }
        c.restore()
    }

    private fun lookX(t: Double, late: Double) =
        clamp((posAt(max(0.0, t - late)).x - cx) / 140, -1.0, 1.0) * ease(t, 545 + late, 725 + late)

    private fun lookY(t: Double, late: Double): Double {
        val to = clamp((posAt(max(0.0, t - late)).y - (cy + 17.5)) / 145, -1.0, 1.0)
        return lerp(-1.0, to, ease(t, 510.0, 790.0)) * ease(t, max(0.0, 10 + (late - 45) * .6), 155 + (late - 45) * .8)
    }

    private fun drawLumi(c: Canvas, t: Double, star: Star, portrait: LumiPortrait) {
        val p = motion.sample(t, react)
        // Lumi looks up before take-off, then follows the flight with a 45 ms delay. A lively one follows with its eyes
        // first, then the face, and the body last.
        val late = if (lively) 85.0 else 45.0
        val vx = lookX(t, late)
        val vy = lookY(t, late)
        val crouch = pulse(t, 145.0, 215.0, 220.0, 270.0)
        val turn = if (lively) lookX(t, 170.0) else vx
        val lean = turn * if (lively) 4.2 else 3.5
        val x = cx + 4 * turn
        val y = cy + 9 * U + p.bodyDy
        var eyeX = 0f
        var eyeY = 0f
        if (lively) {
            eyeX = LumiEyes.limitX((3.4 * (lookX(t, 12.0) - vx) + 1.4 * vx).toFloat())
            eyeY = LumiEyes.limitY((3.0 * (lookY(t, 12.0) - vy) + vy).toFloat())
            if (portrait !== saved || !appearance.accessory.coversWick) {
                p.leanDeg = lean.toFloat()
                p.bodyDx = (4 * turn).toFloat()
                p.trail(tuft, (ranFor(t) / 1000).toFloat(), 0.8f)
            }
        }
        val wickX = 13f + p.bend
        val wickY = -81f + p.wickDy

        c.save()
        c.translate(x.toFloat(), y.toFloat())
        c.rotate(lean.toFloat())
        c.scale(p.sx, p.sy)
        p.gazeX = vx.toFloat()
        p.gazeY = vy.toFloat()
        p.tipAlpha = (1 - ease(t, 310.0, 450.0)).toFloat()
        portrait.body(c, p, calm, if (calm && portrait === saved) 1f else motion.softness)
        val faceDy = (vy * 5 + p.faceY).toFloat()
        c.translate((vx * 7).toFloat(), -33f + if (portrait === saved) appearance.faceOffsetY(faceDy) else faceDy)
        c.rotate((-lean * 0.27).toFloat())
        portrait.face(c, p, eyeDx = eyeX, eyeDy = eyeY)
        c.restore()

        // Anchor the lower point of the star to the moving tuft, then ease into the original spiral.
        val tx = wickX * p.sx
        val crownLift = if (portrait === saved) appearance.accessory.liftAt(p.sy) else 0f
        val ty = (wickY - crownLift) * p.sy
        val radians = lean * PI / 180
        val crownX = x + tx * cos(radians) - ty * sin(radians)
        val crownY = y + tx * sin(radians) + ty * cos(radians)
        val lift = ease(t, 315.0, 420.0)
        val size = star.s * lerp(0.86, 1.0, ease(t, 440.0, 1020.0)) * (1 - 0.075 * crouch + 0.04 * p.flick)
        val angle = star.rot - 6 * (1 - lift) + crouch * 7
        val tip = 37 * size
        val ax = lerp(crownX + sin(angle * PI / 180) * tip, star.x, ease(t, 310.0, 580.0))
        val attached = crownY - cos(angle * PI / 180) * tip - 4 - pulse(t, 0.0, 134.0, 135.0, 245.0) * 4
        val rise = if (t < RISE_T) hoverY + 76 * eIn(1 - win(t, 325.0, RISE_T)) else star.y
        val ay = lerp(attached, rise, lift)

        c.save()
        c.translate(ax.toFloat(), ay.toFloat())
        c.rotate(star.dir.toFloat())
        c.scale(star.stretch.toFloat(), (1 / star.stretch).toFloat())
        c.rotate((angle - star.dir).toFloat())
        c.scale(size.toFloat(), size.toFloat())
        // Return a custom star to Cinema Amber before the star fills the display
        // and the launch dimmer takes over.
        val amber = if (portrait === saved && appearance.flameId != LumiCatalog.DEFAULT_FLAME) {
            ease(t, 1600.0, PATH_END)
        } else 0.0
        if (amber < 1.0) portrait.star(c)
        if (amber > 0.0) {
            if (amber < 1.0) c.saveLayerAlpha(-40f, -40f, 40f, 40f, (255 * amber).roundToInt())
            splash.star(c)
            if (amber < 1.0) c.restore()
        }
        c.restore()
    }
}
