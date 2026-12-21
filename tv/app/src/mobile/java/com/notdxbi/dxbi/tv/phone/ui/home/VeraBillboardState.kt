package com.notdxbi.dxbi.tv.phone.ui.home

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import android.graphics.Bitmap
import androidx.compose.animation.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.toArgb
import androidx.compose.ui.node.currentValueOf
import androidx.compose.ui.node.invalidateMeasurement
import kotlin.math.abs
import kotlin.math.roundToInt
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import coil3.SingletonImageLoader
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.toBitmap
import com.notdxbi.dxbi.tv.phone.Title
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraWelcome
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraBarEdge
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook

object VeraBillboard {
    /** A sheet is over Home (Watch party): the card doesn't change title under it */
    val covered = kotlinx.coroutines.flow.MutableStateFlow(false)

    /** The colour of the card on screen (animated from one title's to the next), null until one is known */
    val colour = mutableStateOf<Color?>(null)

    /** How much of the card is still below Home's header (1: all of it, 0: scrolled away or not on Home) */
    val showing = mutableFloatStateOf(0f)

    // each picture's colour, worked out once while the app runs
    private val colours = mutableStateMapOf<String, Color>()

    /** The upright card's shape (~0.77): ~9% shorter than 0.70 so Continue Watching and the next row's heading show above the tab bar while keeping the billboard close to Continue Watching. */
    const val UPRIGHT = 0.77f

    // REV 45 (the UX audit's item 7): Continue Watching's play buttons above the tab bar on Home's first screen.
    /** How far down Continue Watching's play circles end, from the top of its row (px; 0 until it has been laid out) */
    val reach = mutableFloatStateOf(0f)

    /** Home has a Continue Watching row now (for its filter) */
    val withContinue = mutableStateOf(false)

    /** Continue Watching's row and a play circle in it: [reach] from the two, whichever is placed last (main quest phase 1 tried the buttons; the owner kept the beta's billboard size) */
    class Reach {
        var row: androidx.compose.ui.layout.LayoutCoordinates? = null
        var circle: androidx.compose.ui.layout.LayoutCoordinates? = null
        fun measure() {
            val r = row ?: return
            val c = circle ?: return
            if (!r.isAttached || !c.isAttached) return
            val y = r.localPositionOf(c, Offset(0f, c.size.height.toFloat())).y
            if (kotlin.math.abs(y - reach.floatValue) > .5f) reach.floatValue = y
        }
    }

    /** At most this much of the card goes: a short screen keeps a card, not a strip */
    const val MOST_CUT = .15f

    /**
     * How much shorter than a poster's shape the upright card is (px): just enough that Continue Watching's
     * play circles end 8 dp ([clear]) above the tab bar's top ([barTop], in the window) once Home's header is small, the
     * card's top at [top]; nothing with no Continue Watching ([reach] 0) or no bar; at most [MOST_CUT].
     */
    fun cutFor(natural: Float, top: Float, gap: Float, reach: Float, barTop: Float, clear: Float): Float {
        if (reach <= 0f || barTop <= 0f) return 0f
        val end = top + natural + gap + reach
        return (end - (barTop - clear)).coerceIn(0f, natural * MOST_CUT)
    }

    /** The upright card's size: a poster's shape ([UPRIGHT]) less [cutFor] (seeded from persisted fit, eased on change) */
    fun fit(top: Float): Modifier = VeraFitElement(top)

    private data class VeraFitElement(val top: Float) : androidx.compose.ui.node.ModifierNodeElement<VeraFitNode>() {
        override fun create() = VeraFitNode(top)
        override fun update(node: VeraFitNode) { node.updateTop(top) }
        override fun androidx.compose.ui.platform.InspectorInfo.inspectableProperties() {
            name = "veraBillboardFit"
            properties["top"] = top
        }
    }

    private class VeraFitNode(private var top: Float) :
        Modifier.Node(),
        androidx.compose.ui.node.LayoutModifierNode,
        androidx.compose.ui.node.CompositionLocalConsumerModifierNode {
        private var settled = false
        private var currentCut = 0f
        private var targetCut = 0f
        private var startCut = 0f
        private var snapPending = false
        private var animating = false
        private var animJob: kotlinx.coroutines.Job? = null
        private val cutAnim = androidx.compose.animation.core.Animatable(0f)

        fun updateTop(nextTop: Float) {
            if (top != nextTop) {
                top = nextTop
                invalidateMeasurement()
            }
        }

        override fun androidx.compose.ui.layout.MeasureScope.measure(
            measurable: androidx.compose.ui.layout.Measurable,
            constraints: androidx.compose.ui.unit.Constraints,
        ): androidx.compose.ui.layout.MeasureResult {
            if (!constraints.hasBoundedWidth) {
                val p = measurable.measure(constraints)
                return layout(p.width, p.height) { p.place(0, 0) }
            }
            val w = constraints.maxWidth
            val natural = w / UPRIGHT
            val cut = cutFor(
                natural, top + VeraWelcome.SPACE_SMALL.toPx(), com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.billboardGap.toPx(),
                if (withContinue.value) reach.floatValue else 0f, VeraBarEdge.top.floatValue, 8.dp.toPx(),
            )
            val ready = VeraBarEdge.top.floatValue > 0f && (!withContinue.value || reach.floatValue > 0f)
            val shownCut = when {
                !settled -> {
                    currentCut = cut
                    targetCut = cut
                    if (ready) settled = true
                    cut
                }
                !animating && abs(cut - currentCut) <= .5f -> {
                    currentCut = cut
                    cut
                }
                animating && abs(cut - targetCut) <= .5f -> {
                    val animVal = cutAnim.value
                    if (snapPending) startCut else animVal
                }
                else -> {
                    val from = if (animating) {
                        val animVal = cutAnim.value
                        if (snapPending) startCut else animVal
                    } else currentCut
                    targetCut = cut
                    if (VeraCalm.isOn(currentValueOf(LocalContext))) {
                        animJob?.cancel()
                        animating = false
                        snapPending = false
                        currentCut = cut
                        cut
                    } else {
                        startCut = from
                        animating = true
                        snapPending = true
                        animJob?.cancel()
                        if (isAttached) {
                            animJob = coroutineScope.launch {
                                cutAnim.snapTo(from)
                                snapPending = false
                                if (isAttached) invalidateMeasurement()
                                cutAnim.animateTo(cut, tween(VeraMotion.Dur.Ui, easing = VeraWelcome.EASE))
                                currentCut = cut
                                animating = false
                            }
                        }
                        from
                    }
                }
            }
            val h = (natural - shownCut).roundToInt().coerceAtLeast(0)
            val p = measurable.measure(androidx.compose.ui.unit.Constraints.fixed(w, h))
            return layout(w, h) { p.place(0, 0) }
        }

        override fun onDetach() {
            animJob?.cancel()
            animating = false
            snapPending = false
        }
    }

    /**
     * Home's header ground ([ground] scrolled, [shade] at the top, as before): over the card, nothing at the
     * top (the card's colour behind shows through) and scrolled, the card's colour (read during draw)
     */
    fun header(scrolled: Boolean, ground: Modifier, shade: Brush): Modifier =
        if (scrolled) {
            ground.drawBehind {
                val c = colour.value
                if (c != null) drawRect(c.copy(alpha = c.alpha * showing.floatValue.coerceIn(0f, 1f)))
            }
        } else {
            Modifier.drawBehind {
                if (colour.value == null || showing.floatValue <= 0f) drawRect(shade)
            }
        }

    // each title's poster as first shown since the app opened (by type:id), and which opening that was: the
    // app's screen (each opening has its own, with its own Stremio page, where the plugin counts the openings;
    // Android often keeps the app's process, and this object, between them)
    private val firstPoster = HashMap<String, String>()
    private var pinnedFor = 0

    /**
     * [t] with the poster it first showed with since the app opened ([screen]: the app's screen, from
     * System.identityHashCode). The plugin gives the next of a title's posters every third opening, but Home
     * first shows the list saved last time and the new one comes a moment later: without this the poster
     * would change under the viewer's eyes just as Home appears. (So an opening shows the poster the one
     * before chose, still changing every third opening.) A list that comes without a title's poster (TMDB
     * slow) keeps the one shown; a title that had none (its backdrop) takes its poster when one comes.
     */
    internal fun steady(t: Title, screen: Int): Title {
        if (screen != pinnedFor) { firstPoster.clear(); pinnedFor = screen }
        val key = t.type + ":" + t.id
        val p = t.poster ?: return firstPoster[key]?.let { t.copy(poster = it) } ?: t
        val kept = firstPoster.getOrPut(key) { p }
        return if (kept == p) t else t.copy(poster = kept)
    }

    /** What a card shows: the poster upright, the backdrop sideways or when there's no poster */
    internal fun picture(t: Title, wide: Boolean): String? = if (wide) t.backdrop else t.poster ?: t.backdrop

    /** The colour of [url]'s picture, worked out from a small copy of it (null while it loads or when it fails) */
    @Composable
    internal fun colourOf(url: String?): Color? {
        val context = LocalContext.current
        // (the colours and fit metrics kept on this phone, loaded off-main so Frame 0 never blocks on disk I/O)
        LaunchedEffect(url) {
            load(context)
            if (url != null) workOut(context, url)
        }
        return url?.let { colours[it] }
    }

    // ---- ready before Home shows: colours kept on the phone, posters loaded ahead ----

    @Volatile private var kept: android.content.SharedPreferences? = null
    @Volatile private var prefsLoaded = false
    @Volatile private var savedReach = 0f
    @Volatile private var savedBarTop = 0f
    private val prefsMutex = Mutex()
    private val prefsLock = Any()
    private val ioScope = kotlinx.coroutines.CoroutineScope(kotlinx.coroutines.SupervisorJob() + Dispatchers.IO)

    /** Raise when [posterColour] works a colour out differently: the colours kept on phones are then dropped */
    private const val COLOURS_VERSION = 3

    /** Warm persisted billboard fit metrics and poster colours off the main thread during app init */
    internal fun preload(context: android.content.Context) {
        if (!prefsLoaded) ioScope.launch { load(context) }
    }

    /** The colours worked out before and the card fit dimensions, kept on this phone (off-main I/O) */
    private suspend fun load(context: android.content.Context) {
        if (prefsLoaded) return
        prefsMutex.withLock {
            if (prefsLoaded) return
            val app = context.applicationContext
            val loaded = withContext(Dispatchers.IO) {
                val p = kept ?: app.getSharedPreferences("vera-billboard", android.content.Context.MODE_PRIVATE).also { kept = it }
                if (p.getInt("coloursVersion", 0) != COLOURS_VERSION) p.edit().remove("colours").putInt("coloursVersion", COLOURS_VERSION).apply()
                val o = runCatching { org.json.JSONObject(p.getString("colours", null) ?: "{}") }.getOrElse { org.json.JSONObject() }
                val map = HashMap<String, Color>()
                for (u in o.keys()) map[u] = Color(o.optLong(u).toInt())
                Triple(map, p.getFloat("lastReach", 0f), p.getFloat("lastBarTop", 0f))
            }
            for ((u, c) in loaded.first) if (!colours.containsKey(u)) colours[u] = c
            savedReach = loaded.second
            savedBarTop = loaded.third
            if (reach.floatValue <= 0f && savedReach > 0f) reach.floatValue = savedReach
            if (VeraBarEdge.top.floatValue <= 0f && savedBarTop > 0f) VeraBarEdge.top.floatValue = savedBarTop
            prefsLoaded = true
        }
    }

    private fun keep(context: android.content.Context, url: String, c: Color) {
        colours[url] = c
        val app = context.applicationContext
        ioScope.launch {
            synchronized(prefsLock) {
                val p = kept ?: app.getSharedPreferences("vera-billboard", android.content.Context.MODE_PRIVATE).also { kept = it }
                val o = runCatching { org.json.JSONObject(p.getString("colours", null) ?: "{}") }.getOrElse { org.json.JSONObject() }
                o.remove(url)
                o.put(url, c.toArgb().toLong() and 0xFFFFFFFFL)
                // (the oldest go first: org.json keeps the order things were put in)
                val names = o.keys().asSequence().toList()
                names.take((names.size - 80).coerceAtLeast(0)).forEach { o.remove(it) }
                p.edit().putString("colours", o.toString()).apply()
            }
        }
    }

    internal suspend fun saveFit(context: android.content.Context, reachPx: Float, barTopPx: Float) {
        if (reachPx <= 0f && barTopPx <= 0f) return
        val nextR = if (reachPx > 0f) reachPx else savedReach
        val nextB = if (barTopPx > 0f) barTopPx else savedBarTop
        if (abs(nextR - savedReach) <= .5f && abs(nextB - savedBarTop) <= .5f) return
        savedReach = nextR
        savedBarTop = nextB
        val app = context.applicationContext
        withContext(Dispatchers.IO) {
            synchronized(prefsLock) {
                val p = kept ?: app.getSharedPreferences("vera-billboard", android.content.Context.MODE_PRIVATE).also { kept = it }
                val ed = p.edit()
                if (nextR > 0f) ed.putFloat("lastReach", nextR)
                if (nextB > 0f) ed.putFloat("lastBarTop", nextB)
                ed.apply()
            }
        }
    }

    /** [url]'s colour, worked out (and kept) when it isn't known yet */
    private suspend fun workOut(context: android.content.Context, url: String) {
        load(context)
        if (colours.containsKey(url)) return
        val result = SingletonImageLoader.get(context).execute(small(context, url)) as? SuccessResult ?: return
        val found = withContext(Dispatchers.Default) { posterColour(result.image.toBitmap()) }
        found?.let { keep(context, url, it) }
    }

    // a 36 × 54 copy of [url]: enough for its colour, and it brings the whole file to the phone's disk. Kept out
    // of the memory cache: there it would take the place of the card's own copy (the same key)
    private fun small(context: android.content.Context, url: String) =
        ImageRequest.Builder(context).data(url).size(36, 54).allowHardware(false).memoryCachePolicy(coil3.request.CachePolicy.DISABLED).build()

    /** [url] on the phone's disk, and its colour worked out, for a card shown later (false: it didn't load) */
    private suspend fun ahead(context: android.content.Context, url: String): Boolean {
        load(context)
        if (colours.containsKey(url)) return SingletonImageLoader.get(context).execute(small(context, url)) is SuccessResult
        workOut(context, url)
        return colours.containsKey(url)
    }

    /** The upright card's size in pixels (the phone held upright: its narrow side less the two 16 dp margins) */
    internal fun cardSize(context: android.content.Context): Pair<Int, Int> {
        val m = context.resources.displayMetrics
        val w = (minOf(m.widthPixels, m.heightPixels) - 32 * m.density).toInt().coerceAtLeast(1)
        return w to (w / UPRIGHT).toInt()
    }

    /**
     * A card's picture as the card asks for it (upright: at the card's size, so a picture loaded ahead is the one
     * the card takes from memory). Fill and inexact, as AsyncImage itself fills them in for a cropped picture:
     * a copy decoded any other way doesn't count as the same in Coil's memory cache and is decoded again.
     */
    internal fun request(context: android.content.Context, url: String?, wide: Boolean): Any? {
        if (url == null || wide) return url
        val (w, h) = cardSize(context)
        return ImageRequest.Builder(context).data(url).size(w, h).scale(coil3.size.Scale.FILL).precision(coil3.size.Precision.INEXACT).build()
    }

    /**
     * Before Home shows (from the startup picker): the first two cards' posters ready to draw, the others'
     * downloaded, and every colour worked out, so Home opens with its picture and colour at once
     */
    suspend fun warm(context: android.content.Context, titles: List<Title>) {
        load(context)
        val loader = SingletonImageLoader.get(context)
        // the first two cards each on their own, side by side (a slow second never holds up the first): the
        // poster drawn ready, its logo at its own size (the card's TitleArt takes a copy that size from
        // memory) and its colour
        kotlinx.coroutines.coroutineScope {
            titles.take(2).forEach { t ->
                launch {
                    t.logo?.let { logo -> launch { loader.execute(ImageRequest.Builder(context).data(logo).build()) } }
                    picture(t, false)?.let { url ->
                        loader.execute(request(context, url, false) as ImageRequest)
                        workOut(context, url)
                    }
                }
            }
        }
        // then the rest only to the disk, with their colours (bounded parallel 3 instead of serial)
        val rest = titles.drop(2).mapNotNull { picture(it, false) }
        if (rest.isNotEmpty()) {
            val sem = kotlinx.coroutines.sync.Semaphore(3)
            kotlinx.coroutines.coroutineScope {
                rest.forEach { url ->
                    launch {
                        sem.acquire()
                        try { ahead(context, url) } finally { sem.release() }
                    }
                }
            }
        }
    }

    /** Preload the first 2 late-arriving posters into memory with their colour before crossfading over a backdrop */
    suspend fun warmPosters(context: android.content.Context, titles: List<Title>) {
        if (titles.isEmpty()) return
        load(context)
        val loader = SingletonImageLoader.get(context)
        kotlinx.coroutines.coroutineScope {
            titles.take(2).forEach { t ->
                val url = t.poster ?: return@forEach
                launch {
                    (request(context, url, false) as? ImageRequest)?.let { loader.execute(it) }
                    workOut(context, url)
                }
            }
        }
    }

    /** The posters the plugin will give at its next change (every third opening), from phone.billboard's veraNext */
    val upcoming = mutableStateOf<List<String>>(emptyList())

    fun upcoming(urls: List<String>) {
        if (urls != upcoming.value) upcoming.value = urls
    }

    /** Clears per-profile tint, upcoming prefetch URLs, and pinned first-poster cache on profile switch (REV 87). */
    fun onViewerSwitch() {
        colour.value = null
        showing.floatValue = 0f
        upcoming.value = emptyList()
        firstPoster.clear()
        VeraLogoPick.clear()
    }

    fun clearLogoPicks() {
        VeraLogoPick.forget()
    }

    // (the posters already brought ahead while the app runs: Home's card coming back into view asks again)
    private val fetched = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()

    /** The next change's posters to the phone's disk, with their colours */
    internal suspend fun fetchUpcoming(context: android.content.Context, urls: List<String>) {
        // (one that didn't load, offline say, is tried again next time)
        urls.filter { it !in fetched }.forEach { if (ahead(context, it)) fetched.add(it) }
    }

    /**
     * A picture's colour, spread around a card: the hue most of its coloured pixels share (a
     * picture with hardly any colour: its grey), kept dark enough for white words on it and never loud
     */
    internal fun posterColour(b: Bitmap): Color? {
        val w = b.width
        val h = b.height
        if (w <= 0 || h <= 0) return null
        val px = IntArray(w * h)
        b.getPixels(px, 0, w, 0, 0, w, h)
        val weight = FloatArray(24)
        val sumH = FloatArray(24)
        val sumS = FloatArray(24)
        val sumV = FloatArray(24)
        var grey = 0f
        var greyV = 0f
        var counted = 0
        val hsv = FloatArray(3)
        for (p in px) {
            if ((p ushr 24) < 128) continue
            android.graphics.Color.colorToHSV(p, hsv)
            val s = hsv[1]
            val v = hsv[2]
            if (v < 0.1f) continue // near black says nothing of the picture's colour
            counted++
            // (a muted poster's tint counts: a grey-green forest is green, a cold grey is slate blue)
            if (s < 0.08f) { grey += 1f; greyV += v; continue }
            val k = (hsv[0] / 15f).toInt().coerceIn(0, 23)
            val vivid = s * v
            weight[k] += vivid
            sumH[k] += hsv[0] * vivid
            sumS[k] += s * vivid
            sumV[k] += v * vivid
        }
        if (counted == 0) return null
        // the strongest hue with its two neighbours
        var best = 0
        var bestWeight = -1f
        for (k in 0 until 24) {
            val around = weight[(k + 23) % 24] + weight[k] + weight[(k + 1) % 24]
            if (around > bestWeight) { bestWeight = around; best = k }
        }
        if (bestWeight < counted * 0.012f) {
            // hardly any colour: deep filmic slate-warm obsidian
            val v = if (grey > 0f) greyV / grey else 0.4f
            return VeraLook.gradeCinemaShadow(
                hue = 212f,
                sat = 0.14f,
                value = 0.18f + 0.16f * v,
                satMin = 0.08f,
                satMax = 0.22f,
                valueMin = 0.16f,
                valueMax = 0.30f,
                satScale = 1f,
            )
        } else {
            val total = weight[best]
            val h = if (total > 0f) sumH[best] / total else best * 15f + 7.5f
            var s = 0f
            var v = 0f
            var all = 0f
            for (k in intArrayOf((best + 23) % 24, best, (best + 1) % 24)) { s += sumS[k]; v += sumV[k]; all += weight[k] }
            s /= all
            v /= all
            return VeraLook.gradeCinemaShadow(
                hue = h,
                sat = s,
                value = 0.18f + 0.18f * v,
                satMin = 0.24f,
                satMax = 0.62f,
                valueMin = 0.16f,
                valueMax = 0.30f,
                satScale = 0.90f,
            )
        }
    }
}
