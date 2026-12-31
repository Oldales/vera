package com.notdxbi.dxbi.tv.phone.ui.story

import android.graphics.Canvas
import android.graphics.Path
import com.notdxbi.dxbi.tv.phone.ui.StatsClock
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.phone.ui.Story
import com.notdxbi.dxbi.tv.phone.ui.StoryBlocks
import com.notdxbi.dxbi.tv.phone.ui.StoryPlay
import com.notdxbi.dxbi.tv.phone.ui.StorySay
import com.notdxbi.dxbi.tv.phone.ui.StorySlide
import com.notdxbi.dxbi.tv.phone.ui.StoryWords
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiAppearance
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.pow
import kotlin.math.sign
import kotlin.math.sin

/**
 * Where the scene is on a canvas of [width] × [height] pixels: as large as fits under [top] and over [bottom], in the middle,
 * standing on the lower edge. [left], [right], [low] and [high] are the canvas's edges in the scene's own units.
 */
internal class StoryStage(val width: Float, val height: Float, top: Float, bottom: Float) {
    val scale = minOf(width / STORY_W, (height - top - bottom) / STORY_H)
    val x = (width - STORY_W * scale) / 2
    val y = height - bottom - STORY_H * scale
    val left = -x / scale
    val right = STORY_W + x / scale
    val high = -y / scale
    val low = STORY_H + bottom / scale
}

/** What every slide is made from */
internal class StoryParts(
    val story: Story, val clock: StatsClock, val stage: StoryStage, val pen: StoryPen, val pics: StoryPics, own: LumiAppearance,
    /** The photos of the two people, by name */
    val photos: Map<String, String>,
    /** The colours of the slides that take them from the artwork */
    val looks: Map<StorySlide, StoryLook>, val grow: Float,
) {
    val blocks = StoryBlocks(story.plays)
    val n = blocks.count
    val lumi = StoryLumi(own)
    val plays: List<StoryPlay> = List(n, blocks::play)
    /** null: kept from this viewer. Its block has no picture */
    val titles: List<StatsTitle?> = plays.map { story.title(it.id)?.title }
    fun film(i: Int) = titles[i]?.film == true
    fun say(slide: StorySlide): StorySay = StoryWords.of(slide, story, clock)
    /** The blocks title by title, most watched first */
    val byTitle: List<Int> by lazy {
        val place = story.titles.withIndex().associate { (i, t) -> t.id to i }
        (0 until n).sortedBy { place[plays[it].id] ?: Int.MAX_VALUE }
    }
}

/** The ground of a slide, what's written on it, and its one colour. [gold]: Lumi's star, when the viewer's own can't be seen here */
internal class StoryInk(val ground: Int, val text: Int, val key: Int, val gold: Int)

/**
 * One slide: where its blocks are, and what else is there, at any moment. Everything here follows from the time alone, so a
 * slide can be drawn at any point of it.
 */
internal abstract class StoryArt(val parts: StoryParts, val slide: StorySlide, own: StoryInk, dark: Boolean = false) {
    private val look = parts.looks[slide]
    val ink: StoryInk = if (look == null) own else own.hued(look.hues, look.light && !dark)
    protected val pen get() = parts.pen
    protected val n get() = parts.n
    abstract val set: List<Block>
    abstract val text: StoryText
    open val lumi: LumiPart? = null
    /** The moment its picture is taken, and how it stands with Remove animations on */
    abstract val settled: Float
    /** From [turnsAt] on the ground is [turned], from [turnsX], [turnsY] outwards */
    open val turned: StoryInk? = null
    open val turnsAt = Float.MAX_VALUE
    open val turnsX = 0f
    open val turnsY = 0f

    val star: Int by lazy { turned.let { if (it == null) parts.lumi.star(ink.gold, ink.ground) else parts.lumi.star(ink.gold, ink.ground, it.ground) } }

    /** Block [i] at [t]: [b] is a copy of it */
    open fun move(b: Block, i: Int, t: Float) = Unit
    /** How much later than the first one block [i] sets off for this slide */
    open fun late(i: Int) = 0f
    /** Block [i] is there by itself: it doesn't come from the slide before */
    open fun appears(i: Int) = false
    /** Under and over the blocks. [a]: how far the slide has come in */
    open fun under(t: Float, a: Float) = Unit
    open fun over(t: Float, a: Float) = Unit
    /** Over Lumi */
    open fun last(o: LumiNow, t: Float) = Unit
    /** Round corners around all blocks: left, top, right, bottom, radius */
    open fun clip(t: Float): FloatArray? = null

    /** A colour that belongs to the ground, and one that belongs to the key */
    protected fun grounds(color: Int) = color.hued(look?.hues?.main)
    protected fun keys(color: Int) = color.hued(look?.hues?.second)
    /** (a second ground is always a light one) */
    protected fun inks(own: StoryInk) = if (look == null) own else own.hued(look.hues, light = true)

    protected fun words(size: Float = 48f, logo: StoryPic? = null, logoSize: LogoSize? = null, top: Float = 80f, countAt: Float = 0f, countMs: Float = 1f) =
        StoryText(parts.say(slide), pen, size, top, parts.grow, ink.text, ink.ground, logo, logoSize, countAt, countMs)

    /** Three z's, one after the other */
    protected fun zzz(o: LumiNow, t: Float, from: Float, color: Int) {
        for (i in 0..2) {
            if (t < from + i * 500f) continue
            val q = ((t - from) / 2600f + i / 3f) % 1f
            pen.label(
                "z", o.x + (34f + q * 26f + sin(q * 7f) * 4f) * o.size * 1.3f, o.y - (62f + q * 60f) * o.size * 1.3f, (13f + q * 13f) * o.size * 1.5f, color,
                sin(q * PI_F) * .9f, title = true,
            )
        }
    }

    fun inkAt(t: Float): StoryInk = turned?.takeIf { t > turnsAt + 240f } ?: ink
}

/**
 * Plays the slides on a canvas: the ground opens where the finger was, every block flies from its place on the last slide to
 * its place on this one, and Lumi jumps along.
 */
internal class StoryScene(val arts: List<StoryArt>, private val calm: Boolean) {
    private val parts = arts[0].parts
    private val pen = parts.pen
    private val stage = parts.stage
    private val n = parts.n
    var at = -1
        private set
    private var began = 0L
    private var tapX = STORY_W / 2
    private var tapY = STORY_H
    private var ground = 0
    private var was: LumiNow? = null
    private var before = -1
    private var beforeT = 0f
    private val from = List(n) { Block() }
    private val shown = List(n) { Block() }
    private val target = Block()

    private fun time(now: Long): Float = if (calm) arts[at].settled else (now - began).toFloat()

    /** Slide [next] from now on. [x], [y]: where it was tapped, in pixels */
    fun show(next: Int, now: Long, x: Float? = null, y: Float? = null) {
        if (next == at) return
        if (at < 0) {
            // (the first ones come up from below)
            arts[next].set.forEachIndexed { i, b ->
                from[i].set(b).apply {
                    im = 0f
                    this.x = STORY_W / 2 + (hash(i) - .5f) * 900f
                    this.y = STORY_H + 80f + hash(i + 9) * 500f
                    rot = (hash(i + 4) - .5f) * 4f
                }
            }
            ground = arts[next].ink.ground
        } else {
            val t = time(now)
            place(t)
            shown.forEachIndexed { i, b -> from[i].set(b) }
            was = lumiAt(t)
            val art = arts[at]
            ground = (art.turned?.takeIf { t > art.turnsAt } ?: art.ink).ground
            before = at
            beforeT = t
        }
        tapX = x?.let { (it - stage.x) / stage.scale } ?: (STORY_W / 2)
        tapY = y?.let { (it - stage.y) / stage.scale } ?: STORY_H
        at = next
        began = now
    }

    /** The colours at the top of the screen now */
    fun inkAt(now: Long): StoryInk = arts[at].inkAt(time(now))

    private fun lumiAt(t: Float): LumiNow? {
        val part = arts[at].lumi ?: return was?.let { parts.lumi.gone(it, t) }
        return parts.lumi.at(part, arts[at].star, t, was)
    }

    /** Every block at [t], on its way from where it was. Its picture is gone before it lands, and the new one comes */
    private fun place(t: Float) {
        val art = arts[at]
        for (i in 0 until n) {
            val b = shown[i].set(art.set[i])
            art.move(b, i, t)
            val p = if (calm) 1f else io(part(t, 40f + art.late(i), 860f))
            if (p >= 1f || art.appears(i)) continue
            val f = from[i]
            target.set(b)
            b.x = mix(f.x, b.x, p)
            b.y = mix(f.y, b.y, p)
            b.w = mix(f.w, b.w, p)
            b.h = mix(f.h, b.h, p)
            b.r = mix(f.r, b.r, p)
            b.a = mix(f.a, b.a, p)
            var turn = (b.rot - f.rot) % (PI_F * 2)
            if (abs(turn) > PI_F) turn -= sign(turn) * PI_F * 2
            b.rot = f.rot + turn * p
            b.color = mixColor(f.color, b.color, p)
            if (p < .5f) {
                b.picture(f)
                b.im = f.im * (1f - unit(p * 2.4f))
            } else {
                b.im = target.im * unit((p - .5f) * 2.4f)
                b.share = 1f
            }
            b.words = null
            b.halo = p * target.halo
            b.front = target.front || f.im > 0f
        }
    }

    fun draw(c: Canvas, now: Long) {
        if (at < 0) return
        pen.c = c
        pen.now = now
        val save = c.save()
        val fades = if (calm && before >= 0) unit((now - began) / 200f) else 1f
        if (fades < 1f) {
            val art = at
            at = before
            scene(c, arts[at].settled)
            at = art
            c.saveLayerAlpha(0f, 0f, stage.width, stage.height, (fades * 255).toInt())
        }
        scene(c, time(now))
        c.restoreToCount(save)
    }

    private fun scene(c: Canvas, t: Float) {
        val art = arts[at]
        val save = c.save()
        c.translate(stage.x, stage.y)
        c.scale(stage.scale, stage.scale)
        ground(art, t)
        place(t)
        val a = if (calm) 1f else part(t, 460f, 420f)
        val reach = turnedTo(art, t)
        art.under(t, a)
        // (in the ground's colour, so a shape made of blocks can be read over a picture)
        for (b in shown) if (b.halo > 0f) {
            val g = 7f * b.halo
            val turned = c.save()
            c.translate(b.x, b.y)
            c.rotate(b.rot * 180f / PI_F)
            pen.rect(
                -b.w / 2 - g, -b.h / 2 - g, b.w + g * 2, b.h + g * 2, 7f,
                if (reach > hypot(b.x - art.turnsX, b.y - art.turnsY)) art.turned!!.ground else art.ink.ground,
            )
            c.restoreToCount(turned)
        }
        val blocks = c.save()
        art.clip(t)?.let { (l, top, r, bottom, round) -> c.clipPath(Path().apply { addRoundRect(l, top, r, bottom, round, round, Path.Direction.CW) }) }
        for (b in shown) if (!b.front && seen(b)) pen.block(b)
        for (b in shown) if (b.front && seen(b)) pen.block(b)
        c.restoreToCount(blocks)
        art.over(t, a)
        val lumi = if (calm) art.lumi?.let { parts.lumi.at(it, art.star, t, null) } else lumiAt(t)
        if (lumi != null) {
            parts.lumi.draw(c, lumi)
            if (art.lumi != null) art.last(lumi, t)
        }
        if (!calm && before >= 0) arts[before].let { old -> old.inkAt(beforeT).let { old.text.draw(c, beforeT, t, it.text, it.key) } }
        val ink = art.inkAt(t)
        art.text.draw(c, t, null, ink.text, ink.key)
        c.restoreToCount(save)
    }

    private fun seen(b: Block) = b.y + b.h + b.w > stage.high && b.y - b.h - b.w < stage.low

    private fun ground(art: StoryArt, t: Float) {
        val w = stage.right - stage.left
        val h = stage.low - stage.high
        val f = if (calm) 1f else 1f - (1f - part(t, 0f, 560f)).pow(2.4f)
        if (f < 1f) pen.rect(stage.left - 1f, stage.high - 1f, w + 2f, h + 2f, 0f, ground)
        if (f >= 1f) pen.rect(stage.left - 1f, stage.high - 1f, w + 2f, h + 2f, 0f, art.ink.ground)
        else pen.circle(tapX, tapY, f * hypot(w, h) * 1.02f, art.ink.ground)
        val reach = turnedTo(art, t)
        if (reach > 0f) pen.circle(art.turnsX, art.turnsY, reach, art.turned!!.ground)
    }

    /** How far the second ground has come */
    private fun turnedTo(art: StoryArt, t: Float) =
        if (art.turned == null || t <= art.turnsAt) 0f else (1f - (1f - part(t, art.turnsAt, 700f)).pow(2.2f)) * hypot(stage.right - stage.left, stage.low - stage.high)
}
