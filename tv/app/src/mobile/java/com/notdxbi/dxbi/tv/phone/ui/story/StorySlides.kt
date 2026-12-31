package com.notdxbi.dxbi.tv.phone.ui.story

import android.graphics.Paint
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.StorySlide
import com.notdxbi.dxbi.tv.phone.ui.StoryWords
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.ln
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

// The first six slides: the year, its hours, the week, the day, the number one and the binge. Places and times are the
// approved mockup's (round 6). What follows from the year's own numbers is worked out here, so any year fits.

internal const val CREAM = 0xFFFFF4E2.toInt()
internal const val YELLOW = 0xFFF2CD80.toInt()
internal const val DARK = 0xFF1D1505.toInt()

internal fun storyArt(parts: StoryParts, slide: StorySlide): StoryArt = slide.let {
    when (it) {
        is StorySlide.Year -> YearArt(parts, it)
        is StorySlide.Hours -> HoursArt(parts, it)
        is StorySlide.Week -> WeekArt(parts, it)
        is StorySlide.Clock -> ClockArt(parts, it)
        is StorySlide.Top -> TopArt(parts, it)
        is StorySlide.Binge -> BingeArt(parts, it)
        is StorySlide.Genres -> GenresArt(parts, it)
        is StorySlide.Oldest -> OldestArt(parts, it)
        is StorySlide.Changed -> ChangedArt(parts, it)
        is StorySlide.Left -> LeftArt(parts, it)
        is StorySlide.Actor -> ActorArt(parts, it)
        is StorySlide.Director -> DirectorArt(parts, it)
        is StorySlide.End -> EndArt(parts, it)
    }
}

/** A title's backdrop where a wide piece is needed, else its poster */
private fun StoryParts.frame(title: StatsTitle?, w: Float, h: Float): Frame =
    if (title != null && w > 100f && w / h > 1.05f) Frame(pics.wide(title), w, h, .5f, .35f) else Frame(pics.poster(title), w, h, .5f, .22f)

/** The year in figures. Lumi lands on them, and from there every block turns over to what it was */
private class YearArt(parts: StoryParts, slide: StorySlide) : StoryArt(parts, slide, StoryInk(0xFFBC4833.toInt(), CREAM, 0xFFF6CD74.toInt(), 0xFFF6CD74.toInt())) {
    private val land = 1330f
    private val lumiX = 350f
    override val text = words()
    override val settled = 6100f
    override val set: List<Block>

    init {
        val cells = figures(parts.story.year, n, STORY_SIDE, 332f, 29f, 24f, 16f, 16f)
        fun part(b: Brick) = (if (b.x > 206f) 1 else 0) + if (b.y > 578f) 2 else 0
        val places = cells.sortedWith(compareBy<Brick> { part(it) }.thenBy { it.y }.thenBy { it.x })
        val at = arrayOfNulls<Brick>(n)
        parts.byTitle.forEachIndexed { k, i -> at[i] = places[k] }
        // (a title's blocks in one figure show one picture together)
        val frames = parts.byTitle.groupBy { parts.plays[it].id to part(at[it]!!) }.values.flatMap { own ->
            val x0 = own.minOf { at[it]!!.x }
            val y0 = own.minOf { at[it]!!.y }
            val frame = parts.frame(parts.titles[own[0]], own.maxOf { at[it]!!.run { x + w } } - x0, own.maxOf { at[it]!!.run { y + h } } - y0)
            own.map { it to Triple(frame, x0, y0) }
        }.toMap()
        set = List(n) { i ->
            val (frame, x0, y0) = frames.getValue(i)
            at[i]!!.run {
                box(x + 1f, y + 1f, w - 2f, h - 2f, if (parts.film(i)) 0xFFF6CD74.toInt() else if (hash(i + 5) < .22f) 0xFFFADEC3.toInt() else CREAM)
                    .cut(frame, x - x0, y - y0, w, h)
            }
        }
    }

    override fun late(i: Int) = hash(i) * 380f

    override fun move(b: Block, i: Int, t: Float) {
        val d = hypot(b.x - lumiX, b.y - 332f)
        b.y += sin(part(t, land + d * .55f, 260f) * PI_F) * 7f * exp(-d / 330f)
        b.flip(part(t, land + 260f + d * 1.75f, 420f))
    }

    override val lumi = LumiPart(
        .5f, listOf(LumiJump(land - 640f, lumiX, 332f, 130f)), listOf(0f to LumiFace.REST, land + 420f to LumiFace.WONDER, land + 1350f to LumiFace.REST),
        loops = listOf(land + 1500f, land + 9000f), ride = { sin(part(it, land, 260f) * PI_F) * 7f },
    ) { if (it > land + 300f && it < land + 1450f) -.8f to 1f else null }
}

/** All of it back to back: a strip is a day of January, and the days after it */
private class HoursArt(parts: StoryParts, slide: StorySlide.Hours) : StoryArt(parts, slide, StoryInk(YELLOW, DARK, 0xFFB3412C.toInt(), 0xFFC94C34.toInt())) {
    private val starts = 850f
    private val lasts = 2800f
    private val from = FloatArray(n)
    private val long = FloatArray(n)
    private val played: Float
    private val all: Float
    private val rows: Int
    private val named: Boolean
    private val step: Float
    private val high: Float
    private val top: Float

    /** The rest of a block that goes on in the next strip */
    private val over = arrayOfNulls<Block>(n)
    private val row = IntArray(n)
    override val set: List<Block>
    override val text = words(countAt = starts, countMs = lasts)
    override val settled = starts + lasts + 2700f
    private val lumiX: Float

    init {
        var at = 0f
        val runs = HashMap<String, FloatArray>()
        for (i in parts.byTitle) {
            from[i] = at
            long[i] = (parts.blocks.seconds(i) / 3600).toFloat()
            runs.getOrPut(parts.plays[i].id) { floatArrayOf(at, 0f) }[1] += long[i]
            at += long[i]
        }
        played = at
        // (days from before the diary only have their time: they come last, without pictures)
        all = max(at, slide.seconds / 3600f)
        rows = ceil(all / 24f - 1e-4f).toInt().coerceAtLeast(1)
        named = rows <= 12
        step = min((836f - 292f) / rows, 135f)
        high = if (named) step - 25f else max(2f, step - min(3f, step * .3f))
        top = 292f + (836f - 292f - rows * step) * .5f
        fun piece(i: Int, r: Int): Block {
            val (begin, length) = runs.getValue(parts.plays[i].id).let { it[0] to it[1] }
            val a = max(begin, r * 24f)
            val z = min(begin + length, r * 24f + 24f)
            val x0 = max(from[i], r * 24f)
            val x1 = min(from[i] + long[i], r * 24f + 24f)
            val left = STORY_SIDE + wide(x0 - r * 24f)
            return box(left + min(.8f, wide(x1 - x0) * .2f), rowY(r), max(1f, wide(x1 - x0) - 1.6f), high, 0xFFD2AD67.toInt(), 2.5f)
                .cut(parts.frame(parts.titles[i], max(wide(z - a), 6f), high), wide(x0 - a), 0f, wide(x1 - x0), high)
        }
        set = List(n) { i ->
            row[i] = floor(from[i] / 24f + 1e-4f).toInt().coerceAtMost(rows - 1)
            if (from[i] + long[i] > (row[i] + 1) * 24f + 1e-3f && row[i] + 1 < rows) over[i] = piece(i, row[i] + 1).apply { im = 0f }
            piece(i, row[i])
        }
        lumiX = min(330f, (STORY_SIDE + wide(all - (rows - 1) * 24f) + STORY_W - STORY_SIDE) / 2 + 6f)
    }

    private fun wide(hours: Float) = hours / 24f * STORY_IN
    private fun rowY(r: Int) = top + r * step + if (named) 22f else 0f
    private fun now(t: Float) = part(t, starts, lasts).pow(.92f) * all

    override fun late(i: Int) = from[i] / all * 380f

    override fun move(b: Block, i: Int, t: Float) {
        val p = unit((now(t) - from[i]) * 1.1f)
        b.im = p
        b.h *= 1f + .1f * sin(p * PI_F)
    }

    override fun under(t: Float, a: Float) {
        for (r in 0 until rows) {
            if (r < rows - 1) pen.rect(STORY_SIDE, rowY(r), STORY_IN, high, 4f, DARK, a * .1f)
            if (named) pen.label("${r + 1} January", STORY_SIDE, rowY(r) - 7f, 13f, DARK, a * mix(.5f, 1f, unit((now(t) - r * 24f) * .5f)), Paint.Align.LEFT)
        }
    }

    override fun over(t: Float, a: Float) {
        val n = now(t)
        over.forEachIndexed { i, b ->
            if (b == null) return@forEachIndexed
            b.a = a
            b.im = unit((n - (row[i] + 1) * 24f) * 1.1f)
            pen.block(b)
        }
        for (r in (played / 24f).toInt() until rows) {
            val x0 = max(played, r * 24f)
            val x1 = min(n, r * 24f + 24f)
            if (all - played > .5f && x1 > x0) pen.rect(STORY_SIDE + wide(x0 - r * 24f), rowY(r), wide(x1 - x0), high, 2.5f, DARK, .22f)
        }
        val r = min(rows - 1, floor(n / 24f).toInt())
        val shows = if (t > starts - 200f) a * (1f - part(t, starts + lasts, 350f)) else 0f
        val out = min(5f, step * .4f)
        pen.rect(STORY_SIDE + wide(n - r * 24f) - 2f, rowY(r) - out, 4f, high + out * 2, 2f, DARK, shows)
    }

    override val lumi = LumiPart(
        .54f, listOf(LumiJump(260f, lumiX, rowY(rows - 1) + high)),
        listOf(0f to LumiFace.REST, 1500f to LumiFace.WONDER, 2300f to LumiFace.REST, 2900f to LumiFace.SLEEPY, starts + lasts + 500f to LumiFace.SETTLED),
    ) { t ->
        val n = now(t)
        val r = floor(n / 24f)
        if (t < starts + lasts) (STORY_SIDE + wide(n - r * 24f) - lumiX) / 150f to (r - rows + 1) / 3f else 0f to .5f
    }

    override fun last(o: LumiNow, t: Float) = zzz(o, t, starts + lasts + 900f, DARK)
}

/** The day of the week a moment is on, by the phone's own clock: 0 Monday … 6 */
private fun weekday(ms: Long): Int = (java.util.Calendar.getInstance().apply { timeInMillis = ms }.get(java.util.Calendar.DAY_OF_WEEK) + 5) % 7

/** The week: films drop onto their day, then the towers open into their posters */
private class WeekArt(parts: StoryParts, slide: StorySlide.Week) : StoryArt(parts, slide, StoryInk(0xFF1C4839.toInt(), CREAM, YELLOW, 0xFFF2A16B.toInt())) {
    private class Place(val x: Float, val y: Float, val towerX: Float, val towerY: Float, val turn: Int, val drop: Int)

    private val best = slide.weekday
    private val opens = 2050f
    private val day = STORY_IN / 7
    private val brick: Float
    private val places = arrayOfNulls<Place>(n)
    override val set: List<Block>
    override val text = words()
    override val settled = opens + 2700f
    override val lumi: LumiPart?

    init {
        val films = parts.story.plays.filter { it.finished && parts.story.title(it.id)?.title?.film == true }.take(n)
        val days = films.map { weekday(it.start) }
        val own = parts.blocks.give(films)
        brick = min(20f, 470f / (0..6).maxOf { d -> days.count { it == d } }.coerceAtLeast(1))
        val order = films.indices.sortedBy { days[it] != best }
        val gap = 6f
        fun width(cols: Int) = (STORY_IN - gap * (cols - 1)) / cols
        fun rows(cols: Int) = (films.size + cols - 1) / cols
        fun top(cols: Int) = 836f - rows(cols) * width(cols) * 1.5f - (rows(cols) - 1) * gap
        // (as large as they fit, and rather with room for Lumi beside the last ones)
        val fit = (3..14).filter { top(it) >= 285f }.ifEmpty { listOf(14) }
        val cols = fit.take(3).firstOrNull { rows(it) * it - films.size > 1 } ?: fit[0]
        val w = width(cols)
        val h = w * 1.5f
        val seen = IntArray(7)
        val stacked = films.indices.map { k -> seen[days[k]]++ }
        order.forEachIndexed { slot, k ->
            val i = own[k]
            if (i >= 0) places[i] = Place(
                STORY_SIDE + slot % cols * (w + gap) + w / 2, top(cols) + slot / cols * (h + gap) + h / 2,
                STORY_SIDE + (days[k] + .5f) * day, FOOT - (stacked[k] + .5f) * brick, slot, k,
            )
        }
        val filmOf = own.withIndex().associate { (k, i) -> i to k }
        set = List(n) { i ->
            val place = places[i]
            if (place == null) block(hash(i) * STORY_W, STORY_H + 60f + hash(i + 3) * 90f, 12f, 12f, GREEN).apply { a = 0f }
            else {
                val k = filmOf.getValue(i)
                block(place.x, place.y, w, h, if (days[k] == best) YELLOW else GREEN, 5f).cut(Frame(parts.pics.poster(parts.story.title(films[k].id)?.title), w, h)).apply {
                    im = 1f
                    front = true
                }
            }
        }
        val spare = rows(cols) * cols - films.size
        val towerX = STORY_SIDE + (best + .5f) * day
        val x = STORY_W - STORY_SIDE - (spare * (w + gap) - gap) / 2
        lumi = if (spare < 2 || spare * (w + gap) < 84f) null else LumiPart(
            .62f,
            listOf(
                LumiJump(760f, towerX, FOOT - seen[best] * brick, 40f, 640f), LumiJump(opens + 90f, x, 836f, 70f, 640f),
                LumiJump(opens + 1500f, x, 836f, 40f, 380f), LumiJump(opens + 1960f, x, 836f, 40f, 380f),
            ),
            listOf(
                0f to LumiFace.WONDER, 1500f to LumiFace.DELIGHT, opens - 40f to LumiFace.STARTLED, opens + 900f to LumiFace.REST,
                opens + 1420f to LumiFace.DELIGHT, opens + 3000f to LumiFace.REST,
            ),
        ) { if (it > opens + 1100f) -.8f to -.7f else if (it < 1450f) .2f to -.9f else 0f to .6f }
    }

    override fun late(i: Int) = places[i]?.let { it.drop * 24f } ?: (hash(i) * 200f)

    override fun move(b: Block, i: Int, t: Float) {
        val s = places[i] ?: return
        val p = part(t, opens + s.turn * min(26f, 900f / n), 620f)
        val q = out(p)
        b.x = mix(s.towerX, b.x, q)
        b.y = mix(s.towerY, b.y, q) - sin(p * PI_F) * 26f
        b.w = mix(day - 5f, b.w, back(p))
        b.h = mix(max(1f, brick - 2.5f), b.h, back(p))
        b.r = mix(2.5f, 5f, q)
        b.im = part(p, .12f, .4f)
        b.rot = sin(p * PI_F) * (hash(i) - .5f) * .5f
    }

    override fun over(t: Float, a: Float) {
        val shows = a * (1f - part(t, opens - 60f, 260f))
        for (d in 0..6) pen.label(StoryWords.day(d), STORY_SIDE + (d + .5f) * day, 830f, 13f, if (d == best) YELLOW else CREAM, shows)
    }

    private companion object {
        const val FOOT = 806f
        const val GREEN = 0xFF71B496.toInt()
    }
}

/** The day as a clock: a mark goes round, and everything that was started shoots out where it passes */
private class ClockArt(parts: StoryParts, slide: StorySlide.Clock) : StoryArt(parts, slide, StoryInk(0xFF11152A.toInt(), CREAM, ORANGE, 0xFFF6C783.toInt())) {
    private val best = slide.hour
    private val starts = 520f
    private val lasts = 1700f
    private val slot = IntArray(n)
    private val inSlot = IntArray(n)
    private val long: Float
    override val set: List<Block>
    override val text = words()
    override val settled = 3900f

    /** What was on, and from when it's in the middle of the clock */
    private val shows: List<Pair<StoryPic, Float>>

    init {
        val count = IntArray(48)
        val minutes = IntArray(n) { parts.clock.minuteOfDay(parts.plays[it].start) }
        for (i in 0 until n) {
            slot[i] = (minutes[i] / 30).coerceIn(0, 47)
            inSlot[i] = count[slot[i]]++
        }
        long = min(24f, 226f / count.max())
        set = List(n) { i ->
            val r = away(i)
            block(X + sin(angle(i)) * r, Y - cos(angle(i)) * r, max(3f, r * PI_F * 2 / 48 - 2.5f), max(1f, long - 2.4f), ORANGE, 2.5f).apply { rot = angle(i) }
        }
        val pics = LinkedHashMap<String, StoryPic?>()
        fun pic(title: StatsTitle) = pics.getOrPut(title.id) { if (pics.size < 12) parts.pics.wide(title) else null }
        val won = parts.byTitle.filter { minutes[it] / 60 == best }.mapNotNull { parts.titles[it] }.distinctBy { it.id }.mapNotNull(::pic)
        val byHour = (0..23).mapNotNull { h ->
            (0 until n).filter { minutes[it] / 60 == h }.mapNotNull { parts.titles[it] }.groupingBy { it }.eachCount().maxByOrNull { it.value }?.key?.let(::pic)
                ?.let { it to passes(h * 2) }
        }
        shows = byHour + if (won.isEmpty()) emptyList() else List(40) { won[it % won.size] to starts + lasts + 350f + it * 1100f }
    }

    private fun angle(i: Int) = (slot[i] + .5f) / 48f * PI_F * 2
    private fun away(i: Int) = R0 + 12f + (inSlot[i] + .5f) * long
    private fun hand(t: Float) = io(part(t, starts, lasts))
    /** When the hand is at half hour [s] */
    private fun passes(s: Int) = starts + lasts * (.12f + s / 48f * .76f)

    override fun late(i: Int) = hash(i) * 240f

    override fun move(b: Block, i: Int, t: Float) {
        val q = back(part(t, passes(slot[i]) + inSlot[i] * min(15f, 200f / n * 15f), 620f))
        val r = mix(R0 - 18f, away(i), q)
        b.x = X + sin(angle(i)) * r
        b.y = Y - cos(angle(i)) * r
        b.w = mix(3f, b.w, unit(q))
        b.h = mix(min(3f, b.h), b.h, unit(q))
        b.a = unit(q * 3f)
        if (slot[i] / 2 != best) b.color = mixColor(b.color, 0xFF4D568B.toInt(), part(t, starts + lasts + 500f, 600f))
    }

    override fun over(t: Float, a: Float) {
        pen.circle(X, Y, R1, 0xFF1D2241.toInt(), a)
        val now = shows.indexOfLast { it.second <= t }
        for (k in max(0, now - 1)..now) shows[k].let { (pic, from) -> pen.picture(pic, X - R1, Y - R1, R1 * 2, R1 * 2, R1, .5f, .3f, a * part(t, from, 240f)) }
        for (i in 0 until 24) if (i % 6 != 0) tick(i / 12f * PI_F, 116f, 121f, 2f, CREAM, a * .4f)
        pen.label("0", X, Y - 114f, 14f, CREAM, a)
        pen.label("6", X + 119f, Y + 5f, 14f, CREAM, a)
        pen.label("12", X, Y + 124f, 14f, CREAM, a)
        pen.label("18", X - 119f, Y + 5f, 14f, CREAM, a)
        tick(PI_F * 2 * hand(t) + io(part(t, starts + lasts + 80f, 700f)) * (best + .5f) / 12f * PI_F, 94f, 127f, 7f, ORANGE, a)
    }

    private fun tick(at: Float, from: Float, to: Float, width: Float, color: Int, a: Float) =
        pen.stroke(X + sin(at) * from, Y - cos(at) * from, X + sin(at) * to, Y - cos(at) * to, width, color, a)

    override val lumi = LumiPart(
        .6f, listOf(LumiJump(200f, 84f, 836f)),
        listOf(
            0f to LumiFace.REST, starts + lasts * .8f to LumiFace.STARTLED, starts + lasts + 500f to LumiFace.DELIGHT, 4300f to LumiFace.REST,
            5600f to LumiFace.CURIOUS, 7000f to LumiFace.REST, 8200f to LumiFace.SLEEPY,
        ),
    ) { t ->
        val at = PI_F * 2 * hand(t)
        if (t < starts + lasts + 300f) .6f + sin(at) * .4f to -.35f - cos(at) * .6f else .3f to -.9f
    }

    private companion object {
        const val X = 270f
        const val Y = 652f
        const val R1 = 104f
        const val R0 = 132f
        const val ORANGE = 0xFFF3AB60.toInt()
    }
}

/** Number one: every episode shows its own picture, then they turn over together into the poster */
private class TopArt(parts: StoryParts, slide: StorySlide.Top) : StoryArt(parts, slide, StoryInk(0xFFF3E7D3.toInt(), 0xFF1A1510.toInt(), 0xFFAB472C.toInt(), 0xFFD3663F.toInt())) {
    private class Tile(val x: Float, val y: Float, val first: Block, val place: Int)

    private val turns = 2500f
    private val tiles = arrayOfNulls<Tile>(n)
    private val left = parts.stage.left
    private val wide = parts.stage.right - left
    private val high = parts.stage.low - TOP
    private val small = parts.pics.poster(slide.title)
    private val large = parts.pics.large(slide.title)
    override val set: List<Block>
    override val text = parts.pics.logo(slide.title).let { words(logo = it, logoSize = LogoSize(58f, 10f, 9f)) }
    override val settled = turns + 2200f

    init {
        val plays = parts.story.plays.filter { it.id == slide.title.id }.sortedWith(compareBy({ it.season ?: 0 }, { it.episode ?: 0 }, { it.start })).distinctBy { Triple(it.season, it.episode, if (it.episode == null) it.start else 0L) }.take(48)
        // (a film, or a show of a few episodes: its one wide picture in pieces)
        val own = !slide.title.film && plays.size >= 6
        val wanted = if (own) plays else List(12) { plays.firstOrNull() ?: parts.plays[0] }
        val count = wanted.size
        val cols = if (!own) 3 else (1..8).minBy { cols ->
            val rows = (count + cols - 1) / cols
            abs(ln(wide / cols / (high / rows) / 1.78f)) + (cols * rows - count) * .25f
        }
        val rows = (count + cols - 1) / cols
        val whole = Frame(parts.pics.wideLarge(slide.title), wide, high, .5f, .35f)
        val blocks = parts.blocks.give(wanted)
        val poster = Frame(small, wide, high, .5f, .1f)
        val made = arrayOfNulls<Block>(n)
        blocks.forEachIndexed { k, i ->
            val r = k / cols
            val here = if (r == rows - 1) count - r * cols else cols
            val w = wide / here
            val h = high / rows
            val x = k % cols * w
            val y = r * h
            val first = Block().apply { if (own) cut(Frame(parts.pics.still(slide.title, wanted[k].season, wanted[k].episode), w, h)) else cut(whole, x, y, w, h) }
            tiles[i] = Tile(x, y, first, k)
            made[i] = box(left + x, TOP + y, w + .5f, h + .5f, grounds(0xFF1A1510.toInt()), 0f).cut(poster, x, y, w, h).apply {
                im = 1f
                front = true
            }
        }
        set = List(n) { i -> made[i] ?: block(hash(i) * STORY_W, STORY_H + 60f + hash(i + 3) * 120f, 14f, 14f, mixColor(ink.ground, ink.text, .16f)) }
    }

    override fun late(i: Int) = tiles[i]?.let { it.place * 34f } ?: (hash(i) * 160f)

    override fun move(b: Block, i: Int, t: Float) {
        val s = tiles[i] ?: return
        val p = part(t, turns + (s.x / wide + s.y / high * 1.5f) * 430f, 520f)
        if (large?.bitmap != null) b.pic = large
        if (p < 1f) {
            b.w -= 2.5f
            b.h -= 2.5f
            b.r = 2f
        }
        if (p < .5f) {
            b.picture(s.first)
            b.im = part(t, 440f + s.place * 34f, 300f)
        }
        if (p > 0f && p < 1f) b.w *= max(.02f, abs(cos(io(p) * PI_F)))
    }

    // (on the edge of the picture, never over it)
    override val lumi = LumiPart(
        .54f, listOf(LumiJump(330f, 348f, TOP + 1f, 70f, 520f), LumiJump(turns + 330f, 348f, TOP + 1f, 52f, 480f)),
        listOf(
            0f to LumiFace.REST, 900f to LumiFace.WONDER, turns - 500f to LumiFace.REST, turns + 260f to LumiFace.STARTLED,
            turns + 1000f to LumiFace.DELIGHT, turns + 2700f to LumiFace.REST,
        ),
    ) { if (it < turns + 1200f) -.8f + part(it, 800f, 1300f) * .5f to .9f else null }

    private companion object { const val TOP = 268f }
}

/** The binge: episodes slide in under Lumi, who has to jump each time */
private class BingeArt(parts: StoryParts, slide: StorySlide.Binge) : StoryArt(parts, slide, StoryInk(0xFFE5A1B8.toInt(), 0xFF270B16.toInt(), RED, RED)) {
    // (the first one, and the last eight of a long night)
    private val episodes = if (slide.episodes.size <= MOST) slide.episodes else slide.episodes.take(1) + slide.episodes.takeLast(MOST - 1)
    private val count = episodes.size
    private val high = min(76f, 520f / count)
    private val slab = IntArray(n) { -1 }
    private val wide = parts.stage.right - parts.stage.left
    private val ends = comes(count - 1) + 460f
    private val tones = intArrayOf(grounds(0xFF270B16.toInt()), grounds(0xFF9C2A40.toInt()), grounds(0xFF701F35.toInt()))
    override val set: List<Block>
    override val text = words()
    override val settled = ends + 1500f

    init {
        val plays = parts.story.plays
        val own = parts.blocks.give(
            episodes.map { e -> plays.firstOrNull { it.id == slide.title.id && it.season == e.season && it.episode == e.episode && it.start == e.start } ?: plays.firstOrNull { it.id == slide.title.id } ?: plays[0] },
        )
        own.forEachIndexed { j, i -> if (i >= 0) slab[i] = j }
        set = List(n) { i ->
            val j = slab[i]
            if (j < 0) block(hash(i) * STORY_W, STORY_H + 40f, 10f, 10f, ink.key).apply { a = 0f }
            else box(parts.stage.left, STORY_H - (j + 1) * high, wide, high + .6f, tones[j % 3], 0f)
                .cut(Frame(parts.pics.still(slide.title, episodes[j].season, episodes[j].episode), PICTURE, high, .5f, .22f)).apply {
                    im = 1f
                    share = PICTURE / wide
                    front = true
                    words = (if (j == 0) "Just one." else "One more.") to said(j)
                }
        }
    }

    private fun said(j: Int): String = episodes[j].run {
        val at = StatsWords.clock(parts.clock.minuteOfDay(start), parts.clock.hours24)
        if (season == null || episode == null) at else "$at, S$season E$episode"
    }

    private fun comes(j: Int) = 620f + j * 440f
    private fun side(j: Int) = if (j % 2 == 1) 1 else -1
    override fun appears(i: Int) = slab[i] >= 0

    override fun move(b: Block, i: Int, t: Float) {
        val j = slab[i]
        if (j < 0) return
        val p = part(t, comes(j), 380f)
        b.x += side(j) * (1f - out(p)) * (wide + 30f)
        if (p == 0f) b.a = 0f
        val after = t - comes(j + 1) - 400f
        if (j < count - 1 && after > 0f) b.x += ring(after, 26f, 90f) * 5f * side(j)
    }

    /** What is under the lowest one, where the screen goes on */
    override fun under(t: Float, a: Float) {
        val p = part(t, comes(0), 380f)
        if (p > 0f) pen.rect(parts.stage.left + side(0) * (1f - out(p)) * (wide + 30f), STORY_H - .5f, wide, parts.stage.low - STORY_H + 1f, 0f, tones[0])
    }

    override val lumi = LumiPart(
        .6f, listOf(LumiJump(90f, 330f, STORY_H - 6f, 60f, 400f)) + episodes.indices.map { LumiJump(comes(it) - 80f, 330f, STORY_H - (it + 1) * high, 62f, 415f) },
        listOf(0f to LumiFace.REST, comes(0) - 20f to LumiFace.STARTLED, comes(1) to LumiFace.DELIGHT) +
            (if (count > 4) listOf(comes(3) - 60f to LumiFace.STARTLED, comes(4) - 60f to LumiFace.GIGGLE) else emptyList()) +
            listOf(ends + 500f to LumiFace.SLEEPY, ends + 3200f to LumiFace.PROUD),
        wear = { it.withEars("hifi") },
    ) { if (it < ends) 0f to .7f else null }

    private companion object {
        const val MOST = 9
        const val PICTURE = 232f
        const val RED = 0xFFB53248.toInt()
    }
}
