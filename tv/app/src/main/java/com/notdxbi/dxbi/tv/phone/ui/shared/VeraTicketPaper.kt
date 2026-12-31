package com.notdxbi.dxbi.tv.phone.ui.shared

import android.graphics.Bitmap
import android.graphics.Matrix
import androidx.compose.runtime.Immutable
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.BlendMode
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Canvas
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageShader
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathFillType
import androidx.compose.ui.graphics.ShaderBrush
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.TileMode
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.CanvasDrawScope
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.clipPath
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import kotlin.math.PI
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.sin

/** The paper a stream's ticket is printed on. Every pair of ink and paper is checked by VeraTicketTest. */
@Immutable
class TicketPaper(
    val paper: Color, val ink: Color,
    /** The torn fibres, lighter than the paper's face */
    val core: Color,
    /** "Instant", and what's wrong with a stream */
    val good: Color, val bad: Color,
    internal val light: Float, internal val dark: Float, internal val stub: Float,
    /** How much darker it is once torn */
    private val wear: Float,
) {
    /** A ticket whose stream didn't play */
    val spent: TicketPaper by lazy {
        fun Color.worn(dark: Float): Color {
            val grey = red * .3f + green * .59f + blue * .11f
            return lerp(lerp(this, Color(grey, grey, grey), .65f), Color.Black, dark)
        }
        TicketPaper(paper.worn(wear), ink.worn(.2f), core.worn(wear + .1f), good.worn(.2f), bad.worn(.2f), light, dark, stub, wear)
    }

    companion object {
        val Dark = TicketPaper(Color(0xFF2A2A31), VeraTokens.Ivory, Color(0xFF6A6A76), Color(0xFF8FD3AC), Color(0xFFF0A583), .06f, .12f, .16f, .3f)
        /** Vera's own pick */
        val Best = TicketPaper(VeraTokens.BrandAmber, Color(0xFF1D1605), Color(0xFFFBE3AE), Color(0xFF1D1605), Color(0xFF1D1605), .13f, .07f, .055f, .1f)
    }
}

/** A ticket's outlines, [w] by [h] dp, drawn at [px] to a dp */
class TicketShape(val w: Float, val h: Float, val seed: Int, private val px: Float) {
    val tear = TicketRip.Tear(h, seed)

    private fun Path.to(x: Float, y: Float) = lineTo(x * px, y * px)
    private fun Path.round(x: Float, y: Float, r: Float, from: Float, by: Float) =
        arcTo(Rect(Offset(x * px, y * px), r * px), from, by, forceMoveTo = false)

    private fun Path.rightEnd() {
        val c = TicketRip.CORNER
        to(w - c, 0f); round(w - c, c, c, -90f, 90f)
        to(w, h - c); round(w - c, h - c, c, 0f, 90f)
    }

    private fun Path.leftEnd() {
        val c = TicketRip.CORNER
        to(c, h); round(c, h - c, c, 90f, 90f)
        to(0f, c); round(c, c, c, 180f, 90f)
        close()
    }

    /** All of it, with real holes */
    val whole: Path by lazy {
        Path().apply {
            fillType = PathFillType.EvenOdd
            moveTo(TicketRip.CORNER * px, 0f)
            to(TicketRip.STUB - TicketRip.NOTCH, 0f); round(TicketRip.STUB, 0f, TicketRip.NOTCH, 180f, -180f)
            rightEnd()
            to(TicketRip.STUB + TicketRip.NOTCH, h); round(TicketRip.STUB, h, TicketRip.NOTCH, 0f, -180f)
            leftEnd()
            for (k in 0 until TicketRip.holes(h)) addOval(Rect(Offset(TicketRip.STUB * px, TicketRip.holeY(k, h) * px), TicketRip.HOLE * px))
        }
    }

    /** The half you keep, torn along [tear] */
    val kept: Path by lazy {
        Path().apply {
            moveTo((TicketRip.STUB + TicketRip.NOTCH) * px, 0f)
            rightEnd()
            to(TicketRip.STUB + TicketRip.NOTCH, h); round(TicketRip.STUB, h, TicketRip.NOTCH, 0f, -90f)
            for (k in tear.bits.indices.reversed()) {
                val b = tear.bits[k]
                for (j in b.x.indices.reversed()) to(TicketRip.STUB + b.x[j], b.y(j))
                to(TicketRip.STUB, b.from)
                if (k > 0) round(TicketRip.STUB, TicketRip.holeY(k - 1, h), TicketRip.HOLE, 90f, -180f)
            }
            round(TicketRip.STUB, 0f, TicketRip.NOTCH, 90f, -90f)
            close()
        }
    }

    /** The stub, along the same line */
    val stub: Path by lazy {
        Path().apply {
            moveTo(TicketRip.CORNER * px, 0f)
            to(TicketRip.STUB - TicketRip.NOTCH, 0f); round(TicketRip.STUB, 0f, TicketRip.NOTCH, 180f, -90f)
            tear.bits.forEachIndexed { k, b ->
                for (j in b.x.indices) to(TicketRip.STUB + b.x[j], b.y(j))
                to(TicketRip.STUB, b.to)
                if (k < tear.bits.lastIndex) round(TicketRip.STUB, TicketRip.holeY(k, h), TicketRip.HOLE, -90f, -180f)
            }
            round(TicketRip.STUB, h, TicketRip.NOTCH, -90f, -90f)
            leftEnd()
        }
    }

    /** The torn line itself */
    val line: Path by lazy {
        Path().apply {
            for (b in tear.bits) {
                moveTo(TicketRip.STUB * px, b.from * px)
                for (j in b.x.indices) to(TicketRip.STUB + b.x[j], b.y(j))
                to(TicketRip.STUB, b.to)
            }
        }
    }

    fun hairs(ofKept: Boolean) = Path().apply {
        for (s in tear.hairs) if ((s.dx < 0) == ofKept) {
            moveTo(s.x * px, s.y * px)
            quadraticTo((s.x + s.dx * .5f) * px, (s.y + s.dy * .1f) * px, (s.x + s.dx) * px, (s.y + s.dy) * px)
        }
    }
}

/** The grain of the paper: short soft fibres, light and dark. Drawn once; [TicketGrain.ready] is null until then. */
object TicketGrain {
    private const val SIDE = 220

    val picture: Bitmap by lazy {
        val r = TicketRip.dice(5)
        val out = Bitmap.createBitmap(SIDE, SIDE, Bitmap.Config.ARGB_8888)
        val c = android.graphics.Canvas(out)
        val p = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply { style = android.graphics.Paint.Style.STROKE }
        val way = android.graphics.Path()
        repeat(2600) {
            val a = r() * 2 * PI.toFloat()
            val l = 1 + r() * 4
            val x = r() * SIDE
            val y = r() * SIDE
            val alpha = r()
            p.color = if (r() < .5f) android.graphics.Color.argb(((.03f + alpha * .06f) * 255).toInt(), 255, 255, 255)
                else android.graphics.Color.argb(((.02f + alpha * .05f) * 255).toInt(), 40, 25, 0)
            p.strokeWidth = .5f + r() * .6f
            way.rewind()
            way.moveTo(x, y)
            way.quadTo(x + cos(a) * l * .5f + r() - .5f, y + sin(a) * l * .5f + r() - .5f, x + cos(a) * l, y + sin(a) * l)
            c.drawPath(way, p)
        }
        out
    }

    /** At [px] to a dp: the picture is two of its own to one */
    fun brush(px: Float): ShaderBrush = ShaderBrush(
        ImageShader(picture.asImageBitmap(), TileMode.Repeated, TileMode.Repeated).apply { setLocalMatrix(Matrix().apply { setScale(px / 2, px / 2) }) },
    )
}

/** The bare paper of [outline]: its face, its grain, the light on it, and the stub a little darker */
fun DrawScope.ticketFace(outline: Path, look: TicketPaper, grain: ShaderBrush?, wide: Float, tall: Float, stub: Float) {
    drawPath(outline, look.paper)
    if (grain != null) drawPath(outline, grain)
    if (stub > 0) drawPath(outline, Brush.horizontalGradient(0f to Color.Black.copy(alpha = look.stub), 1f to Color.Black.copy(alpha = look.stub), 1f to Color.Transparent, startX = 0f, endX = stub, tileMode = TileMode.Clamp))
    drawPath(outline, Brush.verticalGradient(0f to Color.White.copy(alpha = look.light), .34f to Color.White.copy(alpha = 0f), .341f to Color.Black.copy(alpha = 0f), 1f to Color.Black.copy(alpha = look.dark), startY = 0f, endY = tall))
}

/** The torn edge of the half you keep, or of the stub */
fun DrawScope.ticketFibres(shape: TicketShape, look: TicketPaper, kept: Boolean, px: Float, strong: Boolean) {
    clipPath(if (kept) shape.kept else shape.stub) { drawPath(shape.line, look.core, style = Stroke((if (strong) 2.6f else 1.5f) * px)) }
    drawPath(shape.hairs(kept), look.core, style = Stroke(.55f * px, cap = StrokeCap.Round))
}

/**
 * Both halves of a ticket as pictures, for the time they bend. [words]: what's printed on all of it, drawn as the list had it;
 * [name]: the film's, for the half you keep.
 */
class TicketArt(val shape: TicketShape, val look: TicketPaper, val px: Float, words: Bitmap, name: Bitmap) {
    /** One half: [left] dp of the ticket is its left edge, and there's [ROOM] of nothing on every side */
    class Half(val left: Float, val wide: Float, val tall: Float, val printed: Bitmap, val blank: Bitmap, val named: Bitmap?, val fibres: Bitmap, val white: Bitmap)

    val stub = half(kept = false, words, null)
    val kept = half(kept = true, words, name)

    private fun half(kept: Boolean, words: Bitmap, name: Bitmap?): Half {
        val left = if (kept) TicketRip.STUB - PAD else -ROOM
        val wide = if (kept) shape.w - left + ROOM else TicketRip.STUB + PAD + ROOM
        val tall = shape.h + 2 * ROOM
        val outline = if (kept) shape.kept else shape.stub
        val grain = TicketGrain.brush(px)
        fun page(draw: DrawScope.() -> Unit): Bitmap {
            val out = Bitmap.createBitmap(ceil(wide * px).toInt(), ceil(tall * px).toInt(), Bitmap.Config.ARGB_8888)
            CanvasDrawScope().draw(Density(px), LayoutDirection.Ltr, Canvas(out.asImageBitmap()), Size(out.width.toFloat(), out.height.toFloat())) {
                translate(-left * px, ROOM * px, draw)
            }
            return out
        }
        fun DrawScope.face() = ticketFace(outline, look, grain, shape.w * px, shape.h * px, if (kept) 0f else TicketRip.STUB * 2 * px)
        fun DrawScope.printed(what: Bitmap) { face(); clipPath(outline) { drawImage(what.asImageBitmap()) } }
        return Half(
            left, wide, tall,
            printed = page { printed(words) },
            blank = page { face(); if (!kept) drawPath(outline, Color.White.copy(alpha = .08f)) },
            named = name?.let { page { printed(it) } },
            fibres = page { ticketFibres(shape, look, kept, px, strong = true) },
            white = page { drawPath(outline, Color.White, blendMode = BlendMode.Src) },
        )
    }

    companion object {
        /** How far a half reaches over the line, for its torn fibres */
        const val PAD = 6f
        const val ROOM = 2f
    }
}
