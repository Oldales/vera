package com.notdxbi.dxbi.tv.phone.ui.story

import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.ColorMatrix
import android.graphics.ColorMatrixColorFilter
import android.graphics.LinearGradient
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.Shader
import android.graphics.Typeface
import android.os.SystemClock
import androidx.core.content.res.ResourcesCompat
import coil3.imageLoader
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.toBitmap
import com.notdxbi.dxbi.tv.R
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

// What the story is drawn with: its pictures, and one pen for blocks, pictures and words on a canvas.

/** A picture of the story, or the next best one. Until it's there [bitmap] is null and what shows it has its plain colour */
internal class StoryPic(val urls: List<String>, val width: Int, val height: Int) {
    @Volatile var bitmap: Bitmap? = null
        private set
    @Volatile var since = 0L
        private set
    private val done = CompletableDeferred<Unit>()

    /** There now, or there won't be one */
    suspend fun wait() = done.await()

    fun got(picture: Bitmap?) {
        if (picture != null) {
            picture.prepareToDraw()
            since = SystemClock.uptimeMillis()
            bitmap = picture
        }
        done.complete(Unit)
    }
}

/** The story's pictures, each once however many slides show it. [start] fetches them in the order they were asked for */
internal class StoryPics(private val context: Context) {
    private val all = LinkedHashMap<String, StoryPic>()
    private val started = HashSet<StoryPic>()
    private val asked = LinkedHashSet<StoryPic>()
    private var posters = 0

    /** What [make] asks for */
    @Synchronized
    fun <T> asking(make: () -> T): Pair<T, List<StoryPic>> {
        asked.clear()
        return make() to asked.toList()
    }

    @Synchronized
    private fun of(key: String, urls: List<String?>, width: Int, height: Int): StoryPic? {
        all[key]?.let { return it.also(asked::add) }
        val from = urls.filterNotNull().distinct().ifEmpty { return null }
        return StoryPic(from, width, height).also { all[key] = it; asked += it }
    }

    private fun hub(title: StatsTitle, kind: String, size: String) = if (title.id.startsWith("tt")) "https://images.metahub.space/$kind/$size/${title.id}/img" else null

    /** (a year of hundreds of titles: the ones past [MOST_POSTERS] stay plain blocks) */
    fun poster(title: StatsTitle?): StoryPic? {
        if (title == null) return null
        val key = "p${title.id}"
        if (key !in all && ++posters > MOST_POSTERS) return null
        return of(key, listOf(title.card().poster), 260, 390)
    }

    /** (a poster of the viewer's own addon stays theirs) */
    fun large(title: StatsTitle): StoryPic? = of("P${title.id}", listOf(hub(title, "poster", "large").takeIf { title.poster?.contains("metahub") != false }, title.card().poster), 720, 1080)
    fun wide(title: StatsTitle): StoryPic? = of("w${title.id}", listOf(title.card().backdrop, title.card().poster), 640, 360)
    fun wideLarge(title: StatsTitle): StoryPic? = of("W${title.id}", listOf(title.card().backdrop, title.card().poster), 1280, 720)
    fun still(title: StatsTitle, season: Int?, episode: Int?): StoryPic? =
        if (season == null || episode == null || !title.id.startsWith("tt")) wide(title)
        else of("e${title.id}/$season/$episode", listOf("https://episodes.metahub.space/${title.id}/$season/$episode/w780.jpg", title.card().backdrop), 480, 270)
    fun logo(title: StatsTitle): StoryPic? = of("l${title.id}", listOf(hub(title, "logo", "medium")), 640, 240)
    fun photo(url: String): StoryPic? = of("f$url", listOf(url), 720, 1080)

    @Synchronized
    fun start(scope: CoroutineScope) {
        for ((key, pic) in all.toList()) if (started.add(pic)) scope.launch {
            // (they fade in, so one that comes late is no jump)
            val picture = pic.urls.firstNotNullOfOrNull { load(it, pic) }
            pic.got(if (key.startsWith("l") && picture != null) withContext(Dispatchers.Default) { storyLogo(picture) } else picture)
        }
    }

    /** (not kept by the app's own cache too: the story has it for as long as it's open) */
    private suspend fun load(url: String, pic: StoryPic): Bitmap? {
        val request = ImageRequest.Builder(context).data(url).size(pic.width, pic.height).allowHardware(false).memoryCachePolicy(CachePolicy.DISABLED).build()
        return (context.imageLoader.execute(request) as? SuccessResult)?.image?.toBitmap()
    }

    private companion object { const val MOST_POSTERS = 80 }
}

/** A logo without the clear space around it. null: it's a whole picture, and in one colour nothing of it could be read */
private fun storyLogo(picture: Bitmap): Bitmap? {
    val w = picture.width
    val h = picture.height
    val dots = IntArray(w * h).also { picture.getPixels(it, 0, w, 0, 0, w, h) }
    var left = w
    var right = -1
    var top = h
    var bottom = -1
    var full = 0
    for (y in 0 until h) for (x in 0 until w) if (dots[y * w + x] ushr 24 > 60) {
        full++
        if (x < left) left = x
        if (x > right) right = x
        if (y < top) top = y
        if (y > bottom) bottom = y
    }
    if (right <= left || bottom <= top) return null
    val wide = right - left + 1
    val high = bottom - top + 1
    if (full > wide * high * .8f) return null
    return Bitmap.createBitmap(picture, left, top, wide, high)
}

/** One pen draws one canvas at a time. [saves]: it draws a slide to be saved, and every picture shows at once */
internal class StoryPen(context: Context, val saves: Boolean = false) {
    private val heading: Typeface = checkNotNull(ResourcesCompat.getFont(context, R.font.bricolage_grotesque_700))
    private val strong: Typeface = checkNotNull(ResourcesCompat.getFont(context, R.font.inter_600))
    val medium: Typeface = checkNotNull(ResourcesCompat.getFont(context, R.font.inter_500))
    val semibold: Typeface get() = strong

    val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    val line = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE; strokeCap = Paint.Cap.ROUND }
    private val image = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private val small = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG).apply { typeface = strong }
    val big = Paint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG).apply { typeface = heading; letterSpacing = -.042f }
    private val matrix = Matrix()
    private val shaders = HashMap<StoryPic, Pair<Bitmap, BitmapShader>>()
    private val washes = HashMap<Int, LinearGradient>()
    private val grey = ColorMatrixColorFilter(
        ColorMatrix().apply { setSaturation(0f); postConcat(ColorMatrix(floatArrayOf(.72f, 0f, 0f, 0f, 10f, 0f, .72f, 0f, 0f, 10f, 0f, 0f, .72f, 0f, 10f, 0f, 0f, 0f, 1f, 0f))) },
    )

    lateinit var c: Canvas
    var now = 0L

    /** 0 until [pic] is there, then up to 1 */
    fun shown(pic: StoryPic?): Float {
        if (pic?.bitmap == null) return 0f
        return if (saves) 1f else unit((now - pic.since) / 220f)
    }

    private fun shader(pic: StoryPic, bitmap: Bitmap): BitmapShader {
        shaders[pic]?.let { if (it.first === bitmap) return it.second }
        return BitmapShader(bitmap, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).also { shaders[pic] = bitmap to it }
    }

    /**
     * [pic] over [left], [top], [w] × [h]: the piece at [px], [py] of [pw] × [ph] in a box of [bw] × [bh] that it fills,
     * where [fx] and [fy] say what stays of a picture of another shape.
     */
    private fun piece(
        pic: StoryPic, left: Float, top: Float, w: Float, h: Float, bw: Float, bh: Float, fx: Float, fy: Float,
        px: Float, py: Float, pw: Float, ph: Float, r: Float, alpha: Float, gray: Boolean,
    ) {
        val bitmap = pic.bitmap ?: return
        val scale = maxOf(bw / bitmap.width, bh / bitmap.height)
        val kx = w / pw
        val ky = h / ph
        matrix.setScale(scale * kx, scale * ky)
        matrix.postTranslate(left - ((bitmap.width * scale - bw) * fx + px) * kx, top - ((bitmap.height * scale - bh) * fy + py) * ky)
        val shader = shader(pic, bitmap)
        shader.setLocalMatrix(matrix)
        image.shader = shader
        image.alpha = (alpha * 255).toInt().coerceIn(0, 255)
        image.colorFilter = if (gray) grey else null
        if (r > .3f) c.drawRoundRect(left, top, left + w, top + h, r, r, image) else c.drawRect(left, top, left + w, top + h, image)
    }

    /** All of [pic] that a box of that size shows */
    fun picture(
        pic: StoryPic?, left: Float, top: Float, w: Float, h: Float, r: Float = 0f, fx: Float = .5f, fy: Float = .3f,
        alpha: Float = 1f, gray: Boolean = false,
    ) {
        if (pic == null) return
        val a = alpha * shown(pic)
        if (a > .01f && w > 0f && h > 0f) piece(pic, left, top, w, h, w, h, fx, fy, 0f, 0f, w, h, minOf(r, w / 2, h / 2), a, gray)
    }

    /** The light edge of a poster that lies on something */
    fun edge(left: Float, top: Float, w: Float, h: Float, r: Float, alpha: Float) {
        line.color = 0xFFFFFFFF.toInt()
        line.alpha = (alpha * .14f * 255).toInt()
        line.strokeWidth = 1f
        c.drawRoundRect(left + .5f, top + .5f, left + w - .5f, top + h - .5f, r, r, line)
    }

    fun rect(left: Float, top: Float, w: Float, h: Float, r: Float, color: Int, alpha: Float = 1f) {
        if (alpha <= 0f || w <= 0f || h <= 0f) return
        fill.color = color
        fill.alpha = (alpha * (color ushr 24)).toInt().coerceIn(0, 255)
        val round = minOf(r, w / 2, h / 2)
        if (round > .3f) c.drawRoundRect(left, top, left + w, top + h, round, round, fill) else c.drawRect(left, top, left + w, top + h, fill)
    }

    fun circle(x: Float, y: Float, r: Float, color: Int, alpha: Float = 1f) {
        if (alpha <= 0f || r <= 0f) return
        fill.color = color
        fill.alpha = (alpha * 255).toInt()
        c.drawCircle(x, y, r, fill)
    }

    fun stroke(x0: Float, y0: Float, x1: Float, y1: Float, width: Float, color: Int, alpha: Float) {
        line.color = color
        line.alpha = (alpha * 255).toInt().coerceIn(0, 255)
        line.strokeWidth = width
        c.drawLine(x0, y0, x1, y1, line)
    }

    fun block(b: Block) {
        if (b.a <= .01f || b.w <= 0f || b.h <= 0f) return
        val save = c.save()
        c.translate(b.x, b.y)
        if (b.rot != 0f) c.rotate(b.rot * 180f / PI_F)
        val left = -b.w / 2
        val top = -b.h / 2
        val r = minOf(b.r, b.w / 2, b.h / 2)
        val pic = b.pic
        val im = if (pic == null || b.im <= 0f) 0f else unit(b.im) * shown(pic)
        if (im < 1f || b.share < 1f) rect(left, top, b.w, b.h, r, b.color, b.a)
        if (im > .01f && pic != null) {
            val w = b.w * b.share
            piece(pic, left + b.w - w, top, w, b.h, b.bw, b.bh, b.fx, b.fy, b.px, b.py, b.pw, b.ph, if (b.share < 1f) 0f else r, b.a * im, false)
            if (b.share < 1f) wash(left + b.w - w, top, w, b.h, b.color, b.a) else if (b.w > 40f && b.r > 3f) edge(left, top, b.w, b.h, r, b.a * im)
        }
        b.words?.let { (one, two) ->
            val x = STORY_SIDE - STORY_W / 2
            label(one, x, -9f + minOf(32f, b.h * .46f) * .35f, minOf(32f, b.h * .46f), CREAM, b.a, Paint.Align.LEFT, true)
            label(two, x + 1f, 18f + 4.7f, 13.5f, CREAM, b.a * .85f, Paint.Align.LEFT)
        }
        c.restoreToCount(save)
    }

    /** The colour runs out over the picture */
    private fun wash(left: Float, top: Float, w: Float, h: Float, color: Int, alpha: Float) {
        val gradient = washes.getOrPut(color) {
            fun at(a: Float) = color and 0xFFFFFF or ((a * 255).toInt() shl 24)
            LinearGradient(0f, 0f, 1f, 0f, intArrayOf(at(1f), at(.62f), at(.08f), at(0f)), floatArrayOf(0f, .18f, .42f, 1f), Shader.TileMode.CLAMP)
        }
        matrix.setScale(w, 1f)
        matrix.postTranslate(left, 0f)
        gradient.setLocalMatrix(matrix)
        fill.color = 0xFF000000.toInt()
        fill.alpha = (alpha * 255).toInt()
        fill.shader = gradient
        c.drawRect(left, top, left + w, top + h, fill)
        fill.shader = null
    }

    /** One line, [y] is what it stands on */
    fun label(text: String, x: Float, y: Float, size: Float, color: Int, alpha: Float = 1f, align: Paint.Align = Paint.Align.CENTER, title: Boolean = false) {
        if (alpha <= 0f) return
        small.typeface = if (title) heading else strong
        small.textSize = size
        small.color = color
        small.alpha = (alpha * 255).toInt().coerceIn(0, 255)
        small.textAlign = align
        c.drawText(text, x, y, small)
    }

    fun width(text: String, size: Float, title: Boolean = false): Float {
        small.typeface = if (title) heading else strong
        small.textSize = size
        return small.measureText(text)
    }

    /** A headline's */
    fun wide(text: String, size: Float): Float {
        big.textSize = size
        return big.measureText(text)
    }

    private companion object { const val CREAM = 0xFFFFF4E2.toInt() }
}
