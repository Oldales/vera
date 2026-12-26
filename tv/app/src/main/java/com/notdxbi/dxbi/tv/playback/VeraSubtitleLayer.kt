package com.notdxbi.dxbi.tv.playback

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Rect
import android.graphics.RectF
import android.graphics.Typeface
import android.text.Layout
import android.text.Spanned
import android.text.SpannableString
import android.text.StaticLayout
import android.text.TextPaint
import android.text.style.ForegroundColorSpan
import android.view.View
import android.view.ViewGroup
import androidx.annotation.OptIn
import androidx.media3.common.text.Cue
import androidx.media3.common.text.CueGroup
import androidx.media3.common.util.UnstableApi
import androidx.media3.ui.SubtitleView
import kotlin.math.ceil
import kotlin.math.roundToInt

/**
 * Vera: what the player shows of the subtitles. Dialogue goes to Media3's [SubtitleView], in the viewer's size and
 * colours. Signs ([SignLook]) are drawn in a view of our own under it, by libass ([stage]); where that can't be, in the
 * file's size and colours and on the file's spot, and followed along its way when it has one. Dialogue that would land on a sign moves ([VeraSubtitlePlace]), so its size is measured here the way Media3 draws it.
 *
 * One per player; everything on the main thread.
 */
@OptIn(UnstableApi::class)
class VeraSubtitleLayer(private val dialogue: SubtitleView, private val clock: Clock, private val stage: VeraSignStage? = null) {
    /** Where the subtitles are in the video */
    interface Clock {
        val nowMs: Long
        val running: Boolean
        /** When something drawn now shows, as [System.nanoTime] counts */
        val soonNs: Long
    }

    private val signs = SignView(dialogue.context, clock, stage)
    private val stack = VeraSubtitleStack(::rowsOnScreen)
    private val measure = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)
    private var textSize = SubtitleView.DEFAULT_TEXT_SIZE_FRACTION

    /** What shows now: the dialogue where the file has it, before any of it moved */
    private var talk = emptyList<Cue>()
    /** Where each block of dialogue is, by the edge it belongs to and its place across */
    private var places = emptyMap<Pair<Float, Float>, Place>()

    private class Place(val words: Set<String>, val y: Int)

    /** The room the dialogue was last placed in. Its padding follows a new size a moment later, with a layout of its own */
    private var roomNow = emptyList<Int>()
    /** How far the player's controls had pushed the dialogue up when it was last placed */
    private var liftNow = 0

    private val replace = Runnable {
        if (talk.isEmpty()) return@Runnable
        places = emptyMap()
        dialogue.setCues(placed())
    }

    init {
        signs.addOnLayoutChangeListener { _, l, t, r, b, oldL, oldT, oldR, oldB ->
            if (l != oldL || t != oldT || r != oldR || b != oldB) again()
        }
        dialogue.addOnLayoutChangeListener { v, _, _, _, _, _, _, _, _ ->
            val room = listOf(v.width, v.height, v.paddingTop, v.paddingBottom)
            if (room != roomNow) {
                roomNow = room
                again()
            }
        }
    }

    /** Before each frame: the controls came or went, and took the dialogue (not the signs) with them */
    fun follow() {
        if (lift() != liftNow && (places.isNotEmpty() || signs.any)) again()
        liftNow = lift()
    }

    /** The video goes on or stops, or the subtitles' time shifted: signs on their way are somewhere else */
    fun moved() {
        stage?.again()
        signs.invalidate()
        // (the last frames before a stop show a moment after it)
        signs.postInvalidateDelayed(LAST_FRAMES_MS)
    }

    private fun lift() = -dialogue.translationY.roundToInt()

    /** Puts the signs' view just under the dialogue's; [subtitlesOnScreen][com.notdxbi.dxbi.tv.PlayerActivity] sizes both */
    fun attach(parent: ViewGroup): View {
        (signs.parent as? ViewGroup)?.removeView(signs)
        parent.addView(signs, parent.indexOfChild(dialogue).coerceAtLeast(0), android.widget.FrameLayout.LayoutParams(0, 0))
        return signs
    }

    /** The dialogue's size, as [SubtitleView.setFractionalTextSize] takes it */
    fun setTextSize(fraction: Float) {
        textSize = fraction
        dialogue.setFractionalTextSize(fraction)
        again()
    }

    fun setTypeface(typeface: Typeface) {
        measure.typeface = typeface
    }

    /** Takes the signs out of what shows from now on; what comes back is the dialogue, for the player's own view */
    fun show(group: CueGroup): CueGroup {
        val lines = ArrayList<Cue>(group.cues.size)
        val boards = ArrayList<Pair<Cue, SignLook>>()
        for (marked in group.cues) {
            val (cue, look) = VeraSubtitleSigns.read(marked)
            if (look == null) lines += cue else boards += cue to look
        }
        signs.show(VeraSubtitleSigns.layers(boards))
        talk = stack.stack(VeraSubtitleClean.cleanCues(lines))
        return CueGroup(placed(), group.presentationTimeUs)
    }

    /** The picture or the text changed size: the same lines, measured again */
    private fun again() {
        signs.invalidate()
        // (this can come from inside a layout. What shows is read when it runs: it may have changed by then)
        dialogue.removeCallbacks(replace)
        dialogue.post(replace)
    }

    private fun placed(): List<Cue> {
        val before = places
        val after = HashMap<Pair<Float, Float>, Place>()
        val room = dialogue.height
        val inner = room - dialogue.paddingTop - dialogue.paddingBottom
        val out = if (room <= 0 || inner <= 0) talk else {
            // (nothing in the way and nothing moved: not measured at all)
            // (zoomed in, the signs' view is as big as the picture and the dialogue's only what one sees of it)
            val x = (signs.left - dialogue.left).toFloat()
            val y = (signs.top - dialogue.top).toFloat()
            val boards = if (talk.isEmpty()) emptyList() else signs.inTheWay().map { way -> RectF(way).apply { offset(x, y) } }
            if (boards.isEmpty() && before.isEmpty()) talk
            else talk.map { place(it, before, after, boards, room, inner) }
        }
        places = after
        return out.map { cue -> cue.text?.let { cue.buildUpon().setText(VeraSubtitleEdge.around(it)).build() } ?: cue }
    }

    private fun place(
        cue: Cue, before: Map<Pair<Float, Float>, Place>, after: MutableMap<Pair<Float, Float>, Place>,
        boards: List<RectF>, room: Int, inner: Int,
    ): Cue {
        // An ASS line with no spot of its own, at the bottom or the top. Nothing else has signs around it.
        if (cue.text == null || cue.lineType != Cue.LINE_TYPE_FRACTION || cue.verticalType != Cue.TYPE_UNSET) return cue
        // (Media3 says no spot at all when it doesn't know the line's style, and draws it in the middle at the bottom)
        val nowhere = cue.line == Cue.DIMEN_UNSET
        val up = when {
            nowhere || cue.lineAnchor == Cue.ANCHOR_TYPE_END -> true
            cue.lineAnchor == Cue.ANCHOR_TYPE_START -> false
            else -> return cue
        }
        val key = cue.line to cue.position
        // (on the picture, where the signs are: the controls push the dialogue's whole view up)
        val lift = lift()
        val edge = dialogue.paddingTop + (inner * if (nowhere) 1f else cue.line).roundToInt() - lift
        val base = if (up) room - edge else edge
        val text = layout(cue.text.toString())
        val width = (0 until text.lineCount).maxOf { text.getLineWidth(it) } + 2 * sidePadding()
        val left = if (cue.position == Cue.DIMEN_UNSET) (dialogue.width - width) / 2 else dialogue.width * cue.position - when (cue.positionAnchor) {
            Cue.ANCHOR_TYPE_END -> width
            Cue.ANCHOR_TYPE_MIDDLE -> width / 2
            else -> 0f
        }
        val ways = boards.filter { it.left < left + width && it.right > left }.map {
            if (up) VeraSubtitlePlace.Sign(room - ceil(it.bottom).toInt(), room - it.top.toInt())
            else VeraSubtitlePlace.Sign(it.top.toInt(), ceil(it.bottom).toInt())
        }
        val words = cue.text.toString().lineSequence().filter { it.isNotBlank() }.toSet()
        val prev = before[key]?.takeIf { p -> words.any { it in p.words } }?.y
        val y = VeraSubtitlePlace.place(prev, base, text.height, (textPx() * GAP).roundToInt(), room, ways)
        after[key] = Place(words, y)
        if (y == base) return cue
        val moved = ((if (up) room - y else y) + lift - dialogue.paddingTop).toFloat() / inner
        return cue.buildUpon().setLine(moved, Cue.LINE_TYPE_FRACTION)
            .setLineAnchor(if (up) Cue.ANCHOR_TYPE_END else Cue.ANCHOR_TYPE_START).build()
    }

    // Media3's SubtitlePainter: the text is a part of the height inside the padding, with an eighth of it on each side
    private fun textPx() = textSize * (dialogue.height - dialogue.paddingTop - dialogue.paddingBottom)
    private fun sidePadding() = (textPx() * .125f + .5f).toInt()

    private fun layout(text: String): StaticLayout {
        measure.textSize = textPx()
        return layout(text, measure, (dialogue.width - 2 * sidePadding()).coerceAtLeast(1), Layout.Alignment.ALIGN_CENTER, true)
    }

    /** How many lines of the picture some words take */
    private fun rowsOnScreen(text: String): Int =
        if (dialogue.width <= 0 || textPx() <= 0f) VeraSubtitleStack.rowsInFile(text) else layout(text).lineCount

    /** The signs, as their file has them */
    private class SignView(context: Context, private val clock: Clock, private val stage: VeraSignStage?) : View(context) {
        /** [box]: where it starts; [goX], [goY]: how far it goes from there */
        private class Board(val text: StaticLayout, val look: SignLook, val box: RectF, val border: Float, val goX: Float, val goY: Float) {
            /** Everything it passes over (`sweep` in the proof) */
            val way = RectF(box).apply { union(RectF(box).apply { offset(goX, goY) }) }
        }

        private var signs = emptyList<Pair<Cue, SignLook>>()
        private var boards = emptyList<Board>()
        private var laidOut = 0 to 0
        /** The words of the signs showing, laid out for a picture this size: a scene may have the same one a hundred times, and new ones each frame */
        private var texts = HashMap<List<Any?>, StaticLayout>()
        private var textsFor = 0 to 0
        private val fill = Paint()
        val any get() = signs.isNotEmpty()

        init {
            importantForAccessibility = IMPORTANT_FOR_ACCESSIBILITY_NO
            stage?.onDrawn = { postInvalidateOnAnimation() }
        }

        override fun onLayout(changed: Boolean, left: Int, top: Int, right: Int, bottom: Int) {
            val parent = parent as? View ?: return
            if (changed) stage?.size(width, height, Rect(maxOf(0, -left), maxOf(0, -top), minOf(width, parent.width - left), minOf(height, parent.height - top)))
        }

        fun show(signs: List<Pair<Cue, SignLook>>) {
            if (signs.isEmpty() && this.signs.isEmpty()) return
            this.signs = signs
            laidOut = 0 to 0
            invalidate()
        }

        /** Where the signs are and will go, but for those one can hardly see */
        fun inTheWay(): List<RectF> = boards().filter {
            maxOf(it.look.color ushr 24, if (it.border > 0) it.look.outline ushr 24 else 0) >= FAINT
        }.map { it.way }

        private fun boards(): List<Board> {
            if (laidOut != width to height) {
                val before = if (textsFor == width to height) texts else HashMap()
                texts = HashMap()
                textsFor = width to height
                boards = if (width <= 0 || height <= 0) emptyList() else signs.map { (cue, look) ->
                    val words = listOf(cue.text.toString(), cue.textAlignment, look.copy(move = null))
                    board(cue, look, texts.getOrPut(words) { before[words] ?: text(cue, look) })
                }
                laidOut = width to height
            }
            return boards
        }

        private fun text(cue: Cue, look: SignLook): StaticLayout {
            val paint = TextPaint(Paint.ANTI_ALIAS_FLAG or Paint.SUBPIXEL_TEXT_FLAG)
            paint.typeface = Typeface.create(
                Typeface.DEFAULT,
                (if (look.bold) Typeface.BOLD else 0) or (if (look.italic) Typeface.ITALIC else 0),
            )
            // (ASS counts a font's full height, Android the size it was drawn at)
            paint.textSize = 100f
            paint.textSize = 100f * look.size * height / (paint.fontMetrics.descent - paint.fontMetrics.ascent)
            paint.textScaleX = look.stretch
            val words = SpannableString(cue.text.toString())
            for (part in look.hidden) words.setSpan(ForegroundColorSpan(Color.TRANSPARENT), part.first, part.last + 1, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            val align = cue.textAlignment ?: Layout.Alignment.ALIGN_CENTER
            val wide = ceil(Layout.getDesiredWidth(words, paint)).toInt().coerceIn(1, if (look.wraps) width else Int.MAX_VALUE)
            val text = layout(words, paint, wide, align, false)
            // (words that had to wrap leave room at the sides)
            val needed = ceil((0 until text.lineCount).maxOf { text.getLineWidth(it) }).toInt().coerceIn(1, wide)
            return if (needed < wide) layout(words, paint, needed, align, false) else text
        }

        private fun board(cue: Cue, look: SignLook, text: StaticLayout): Board {
            val left = width * cue.position - when (cue.positionAnchor) {
                Cue.ANCHOR_TYPE_END -> text.width.toFloat()
                Cue.ANCHOR_TYPE_MIDDLE -> text.width / 2f
                else -> 0f
            }
            val top = height * cue.line - when (cue.lineAnchor) {
                Cue.ANCHOR_TYPE_END -> text.height.toFloat()
                Cue.ANCHOR_TYPE_MIDDLE -> text.height / 2f
                else -> 0f
            }
            // (no thicker than libass draws it: [VeraSubtitleSigns.drawn])
            val border = (if (look.box) look.border else minOf(look.border, VeraSubtitleSigns.MOST * look.size)) * height
            return Board(
                text, look, RectF(left - border, top - border, left + text.width + border, top + text.height + border), border,
                goX = look.move?.let { (it.x - cue.position) * width } ?: 0f,
                goY = look.move?.let { (it.y - cue.line) * height } ?: 0f,
            )
        }

        override fun onDraw(canvas: Canvas) {
            if (stage != null && !stage.broken) {
                if (stage.draw(canvas, clock.soonNs)) postInvalidateOnAnimation()
                return
            }
            val now = clock.nowMs
            for (b in boards()) {
                val gone = b.look.move?.part(now) ?: 0f
                canvas.save()
                canvas.translate(b.goX * gone, b.goY * gone)
                draw(canvas, b)
                canvas.restore()
            }
            if (clock.running && boards.any { b -> b.look.move.let { it != null && now < it.to } }) postInvalidateOnAnimation()
        }

        private fun draw(canvas: Canvas, b: Board) {
            val paint = b.text.paint
            if (b.look.box) {
                fill.color = b.look.outline
                canvas.drawRect(b.box, fill)
            }
            canvas.save()
            canvas.translate(b.box.left + b.border, b.box.top + b.border)
            if (!b.look.box && b.border > 0f && b.look.outline ushr 24 > 0) {
                paint.style = Paint.Style.STROKE
                paint.strokeJoin = Paint.Join.ROUND
                paint.strokeWidth = 2 * b.border
                paint.color = b.look.outline
                b.text.draw(canvas)
            }
            paint.style = Paint.Style.FILL
            paint.color = b.look.color
            b.text.draw(canvas)
            canvas.restore()
        }
    }

    private companion object {
        /** The air between dialogue that moved and the sign, as a part of its text's size */
        const val GAP = .2f
        /** Less solid than a quarter: a glow or a shade, which dialogue can go over */
        const val FAINT = 0x40
        /** Longer than a frame of the video waits to show */
        const val LAST_FRAMES_MS = 100L

        @Suppress("DEPRECATION") // (its replacement needs Android 6, and Media3 lays its lines out with this one)
        fun layout(text: CharSequence, paint: TextPaint, width: Int, align: Layout.Alignment, padding: Boolean) =
            StaticLayout(text, paint, width, align, 1f, 0f, padding)
    }
}
