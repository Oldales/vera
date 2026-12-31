package com.notdxbi.dxbi.tv.phone.ui.story

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.PorterDuff
import android.graphics.PorterDuffColorFilter
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.StaticLayout
import android.text.TextPaint
import android.text.TextUtils
import android.text.style.MetricAffectingSpan
import android.view.animation.PathInterpolator
import com.notdxbi.dxbi.tv.phone.ui.StoryBit
import com.notdxbi.dxbi.tv.phone.ui.StorySay
import com.notdxbi.dxbi.tv.phone.ui.StoryStyle
import kotlin.math.ceil
import kotlin.math.pow

/** How a slide's logo stands in its headline: how high it may be, how far under the line it goes, and the room it adds */
internal class LogoSize(val height: Float, val under: Float, val room: Float = 0f)

/**
 * A slide's words: the headline comes up line by line from behind an edge, the small text fades in after it. Names of any
 * length fit: the headline gets smaller first, then the name is cut.
 */
internal class StoryText(
    say: StorySay, private val pen: StoryPen, size: Float, private val top: Float, grow: Float,
    private val ink: Int, ground: Int, private val logo: StoryPic?, private val logoSize: LogoSize?,
    /** When a number starts to count, and how long it does */
    private val countAt: Float = 0f, private val countMs: Float = 1f,
) {
    private class Line(val bits: List<StoryBit>, val size: Float, val y: Float, val high: Float)

    private val lines: List<Line>
    private val sub: StaticLayout?
    private val subY: Float
    private val tint = Paint(Paint.ANTI_ALIAS_FLAG or Paint.FILTER_BITMAP_FLAG)
    private var tinted = 0
    private val at = RectF()

    init {
        val step = size * 49f / 48f
        fun wide(bits: List<StoryBit>, at: Float) = bits.sumOf { pen.wide(it.text, at).toDouble() }.toFloat()
        fun List<StoryBit>.hasLogo() = any { it.style == StoryStyle.LOGO }
        val widest = say.lines.filterNot { it.hasLogo() }.maxOfOrNull { wide(it, size) } ?: 0f
        val shared = size * (ROOM / widest.coerceAtLeast(1f)).coerceIn(SMALLEST, 1f)
        var y = top
        lines = say.lines.map { bits ->
            val own = if (bits.hasLogo()) size * (ROOM / wide(bits, size).coerceAtLeast(1f)).coerceIn(SMALLEST, 1f) else shared
            val extra = if (bits.hasLogo() && logo != null) logoSize?.room ?: 0f else 0f
            Line(cut(bits, own), own, y + extra, step).also { y += step + extra }
        }
        subY = y + 12f
        sub = if (say.sub.isEmpty()) null else small(say.sub, grow, mixColor(ground, ink, .8f))
    }

    /** The long name of a line gives way */
    private fun cut(bits: List<StoryBit>, size: Float): List<StoryBit> {
        val over = bits.sumOf { pen.wide(it.text, size).toDouble() }.toFloat() - ROOM
        if (over <= 1f) return bits
        val long = bits.maxBy { it.text.length }
        pen.big.textSize = size
        val text = TextUtils.ellipsize(long.text, TextPaint(pen.big), pen.wide(long.text, size) - over, TextUtils.TruncateAt.END).toString()
        return bits.map { if (it === long) it.copy(text = text) else it }
    }

    private fun small(bits: List<StoryBit>, grow: Float, quiet: Int): StaticLayout {
        val text = SpannableStringBuilder()
        for (bit in bits) {
            val from = text.length
            text.append(bit.text)
            if (bit.style == StoryStyle.KEY) text.setSpan(Strong(pen.semibold, ink), from, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
        }
        val paint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG or Paint.LINEAR_TEXT_FLAG).apply {
            typeface = pen.medium
            textSize = 17f * grow
            letterSpacing = -.012f
            color = quiet
        }
        val own = paint.fontMetrics.let { it.descent - it.ascent }
        return StaticLayout.Builder.obtain(text, 0, text.length, paint, ceil(minOf(352f * grow, STORY_IN)).toInt())
            .setLineSpacing(24f * grow - own, 1f).setIncludePad(false).setAlignment(Layout.Alignment.ALIGN_NORMAL)
            .setBreakStrategy(Layout.BREAK_STRATEGY_BALANCED).setHyphenationFrequency(Layout.HYPHENATION_FREQUENCY_NONE).build()
    }

    private class Strong(private val face: Typeface, private val color: Int) : MetricAffectingSpan() {
        override fun updateMeasureState(paint: TextPaint) { paint.typeface = face }
        override fun updateDrawState(paint: TextPaint) {
            paint.typeface = face
            paint.color = color
        }
    }

    /** Where the first letters of line [i] end */
    fun end(i: Int): Float = STORY_SIDE + lines[i].let { line -> line.bits.sumOf { pen.wide(it.text, line.size).toDouble() } }.toFloat()

    /** [t] ms into its slide; [left] ms after the next slide came, null while this one shows. [ink], [key]: the colours now */
    fun draw(c: Canvas, t: Float, left: Float?, ink: Int, key: Int) {
        if (left != null && left >= 300f) return
        lines.forEachIndexed { i, line ->
            val by = if (left != null) -GO.getInterpolation(unit(left / 300f)) else 1f - COME.getInterpolation(part(t, 150f + i * 75f, 900f))
            if (by >= 1f) return@forEachIndexed
            val save = c.save()
            val em = line.high
            // (a logo may be higher than its line)
            c.clipRect(0f, line.y - (if (line.bits.any { it.style == StoryStyle.LOGO }) .5f else .05f) * em, STORY_W + 40f, line.y + 1.2f * em)
            c.translate(0f, by * 1.22f * 1.25f * em)
            line(c, line, t, ink, key)
            c.restoreToCount(save)
        }
        val text = sub ?: return
        val shows = if (left != null) 1f - unit(left / 160f) else COME.getInterpolation(part(t, 520f, 700f))
        if (shows <= 0f) return
        val save = if (shows < 1f) c.saveLayerAlpha(0f, subY - 12f, STORY_W, subY + text.height + 12f, (shows * 255).toInt()) else c.save()
        c.translate(STORY_SIDE, subY + 2f + if (left != null) 0f else (1f - shows) * 10f)
        text.draw(c)
        c.restoreToCount(save)
    }

    private fun line(c: Canvas, line: Line, t: Float, ink: Int, key: Int) {
        val paint = pen.big
        paint.textSize = line.size
        val metrics = paint.fontMetrics
        val y = line.y + (line.high - (metrics.descent - metrics.ascent)) / 2 - metrics.ascent
        var x = STORY_SIDE
        for (bit in line.bits) {
            val picture = if (bit.style == StoryStyle.LOGO && logoSize != null && pen.shown(logo) > 0f) logo?.bitmap else null
            if (picture != null && logoSize != null) {
                x += logo(c, picture, logoSize, x, y, key)
                continue
            }
            paint.textSize = line.size
            paint.color = if (bit.style == StoryStyle.PLAIN) ink else key
            val count = bit.style == StoryStyle.COUNT
            val text = if (count) "${Math.round(bit.text.toFloat() * part(t, countAt, countMs).pow(.92f))}" else bit.text
            paint.fontFeatureSettings = if (count) "tnum" else null
            c.drawText(text, x, y, paint)
            x += paint.measureText(text)
        }
        paint.fontFeatureSettings = null
    }

    /** In the slide's own colour, so it reads on any ground */
    private fun logo(c: Canvas, picture: Bitmap, size: LogoSize, x: Float, y: Float, key: Int): Float {
        val most = STORY_W - 20f - x - if (x == STORY_SIDE && size.height < 40f) 60f else 0f
        val scale = minOf(size.height / picture.height, most / picture.width)
        val w = picture.width * scale
        val h = picture.height * scale
        if (tinted != key) {
            tinted = key
            tint.colorFilter = PorterDuffColorFilter(key, PorterDuff.Mode.SRC_IN)
        }
        tint.alpha = (pen.shown(logo) * 255).toInt()
        val bottom = y + size.under - (size.height - h) / 2
        at.set(x, bottom - h, x + w, bottom)
        c.drawBitmap(picture, null, at, tint)
        return w
    }

    private companion object {
        const val ROOM = STORY_W - STORY_SIDE - 20f
        const val SMALLEST = .6f
        val COME = PathInterpolator(.22f, 1f, .36f, 1f)
        val GO = PathInterpolator(.5f, 0f, .8f, .3f)
    }
}
