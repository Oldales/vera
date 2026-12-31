package com.notdxbi.dxbi.tv.phone.ui.story

import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.Path
import android.graphics.Shader
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.StorySlide
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiAppearance
import kotlin.math.abs
import kotlin.math.ceil
import kotlin.math.cos
import kotlin.math.exp
import kotlin.math.floor
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sin

// The other seven: the genres, the oldest film, a changed mind, the show that was left, the actor, the director, and the end.

private const val NAVY = 0xFF0F1B2E.toInt()

/** The genres race through the year, a title's picture for every hour of it; then the first opens up and its titles come by */
internal class GenresArt(parts: StoryParts, slide: StorySlide.Genres) : StoryArt(parts, slide, StoryInk(0xFFBFD9F1.toInt(), NAVY, RED, RED)) {
    /** [seen]: of the year's time gone by, how much was this title, in [STEPS] steps */
    private class Seen(val pic: StoryPic?, val seen: FloatArray, val blocks: Int)
    private class Lane(val name: String, val titles: List<Seen>, val all: FloatArray, val hours: Float) {
        val x = FloatArray(titles.size)
        val w = FloatArray(titles.size)
        var rest = 0f
        var y = 0f
        var high = 0f
    }
    /** Block's lane, its title there, and which part of that title's piece it is */
    private class Own(val lane: Int, val title: Int, val part: Int, val of: Int)

    private val starts = 760f
    private val lasts = 3000f
    private val opens = starts + lasts + 260f
    private val lanes: List<Lane>
    private val own: List<Own?>
    private val months: Array<String>
    private var worked = -1f
    private var open = 0f
    private val places = IntArray(slide.genres.size)
    private val spots = FloatArray(slide.genres.size)
    override val set: List<Block>
    override val text = words()
    override val settled = opens + 2200f

    init {
        val plays = parts.story.plays
        val sum = plays.sumOf { it.seconds }.toFloat().coerceAtLeast(1f)
        val seen = LinkedHashMap<String, FloatArray>()
        months = Array(STEPS + 1) { "" }
        var at = 0f
        var step = 0
        for (play in plays) {
            val own = seen.getOrPut(play.id) { FloatArray(STEPS + 1) }
            for (s in 0..STEPS) own[s] += (s * sum / STEPS - at).coerceIn(0f, play.seconds.toFloat())
            at += play.seconds
            val month = java.util.Calendar.getInstance().apply { timeInMillis = play.start }.get(java.util.Calendar.MONTH)
            while (step <= STEPS && (step * sum / STEPS <= at || play === plays.last())) months[step++] = StatsWords.monthNames()[month]
        }
        val shown = HashMap<String, Pair<Int, Int>>()
        val count = parts.plays.groupingBy { it.id }.eachCount()
        lanes = slide.genres.mapIndexed { l, genre ->
            // (in the order they were first watched; a year of hundreds has its small ones together at the end)
            val titles = seen.keys.filter { parts.story.title(it)?.genres?.contains(genre.name) == true }
            val large = titles.sortedByDescending { seen.getValue(it)[STEPS] }.take(MOST).toSet()
            val kept = titles.filter { it in large }
            kept.forEachIndexed { j, id -> if (id !in shown) shown[id] = l to j }
            val all = FloatArray(STEPS + 1) { s -> titles.sumOf { seen.getValue(it)[s].toDouble() }.toFloat() }
            Lane(genre.name, kept.map { Seen(parts.pics.poster(parts.story.title(it)?.title), seen.getValue(it), count[it] ?: 0) }, all, genre.seconds / 3600f)
        }
        val turn = HashMap<String, Int>()
        own = parts.plays.map { play ->
            shown[play.id]?.let { (lane, title) -> Own(lane, title, turn.getOrDefault(play.id, 0).also { turn[play.id] = it + 1 }, count.getValue(play.id)) }
        }
        set = List(n) { i ->
            val mine = own[i]
            if (mine == null) block(hash(i) * STORY_W, STORY_H + 60f, 10f, 10f, NAVY, 0f).apply { a = 0f }
            else block(0f, 0f, 1f, 1f, NAVY, 0f).apply { im = 1f; pic = lanes[mine.lane].titles[mine.title].pic }
        }
    }

    private fun value(of: FloatArray, p: Float): Float {
        val s = p * STEPS
        val i = s.toInt().coerceAtMost(STEPS - 1)
        return mix(of[i], of[i + 1], s - i)
    }
    private fun race(t: Float) = part(t, starts, lasts)

    /** Where every lane and every piece in it is at [t] */
    private fun work(t: Float) {
        if (worked == t) return
        worked = t
        // (its place averaged over the last moment, so they slide past each other)
        spots.fill(0f)
        for (j in 0 until 10) {
            val p = race(max(starts + 250f, t - j * 34f))
            for (i in lanes.indices) {
                places[i] = 0
                val v = value(lanes[i].all, p)
                for (k in lanes.indices) if (k != i && value(lanes[k].all, p).let { it > v || (it == v && k < i) }) places[i]++
                spots[i] += places[i] / 10f
            }
        }
        val p = race(t)
        open = io(part(t, opens, 760f))
        // (the first one is the longest, unless some of its titles are kept from this viewer)
        val full = lanes.maxOf { it.all[STEPS] }.coerceAtLeast(1f)
        lanes.forEachIndexed { i, lane ->
            val end = if (i == 0) TOP + 26f else TOP + 26f + BIG + 34f + (i - 1) * 62f
            lane.y = mix(TOP + spots[i] * 108f + 26f, end, open)
            lane.high = mix(54f, if (i == 0) BIG else 26f, open)
            var kept = 0f
            lane.titles.forEachIndexed { j, title -> lane.w[j] = value(title.seen, p).also { kept += it } / full * STORY_IN }
            lane.rest = (value(lane.all, p) - kept).coerceAtLeast(0f) / full * STORY_IN
            if (i == 0 && open > 0f) roll(lane, t)
            var x = STORY_SIDE
            for (j in lane.w.indices) {
                lane.x[j] = x
                x += lane.w[j]
            }
        }
    }

    /** One title after the other makes itself wide */
    private fun roll(lane: Lane, t: Float) {
        val count = lane.titles.size
        if (count == 0) return
        val u = max(0f, t - opens - 500f) / 1050f
        val at = floor(u) + io(unit(u % 1f * 1.7f)) + 2f
        fun wide(j: Int): Float {
            val d = abs(j - at % count).let { min(it, count - it) }
            return 1f + 30f * exp(-d * d * 1.6f)
        }
        val all = (0 until count).sumOf { wide(it).toDouble() }.toFloat()
        for (j in 0 until count) lane.w[j] = mix(lane.w[j], wide(j) / all * STORY_IN, open)
        lane.rest *= 1f - open
    }

    /** The middle of a poster as high as the lane, in [b] */
    private fun fit(b: Block, lane: Lane, j: Int, part: Int, of: Int) {
        val w = lane.w[j]
        val h = lane.high / of
        b.x = lane.x[j] + w / 2
        b.y = lane.y + h * (part + .5f)
        b.w = if (w < .3f) 0f else w + .4f
        b.h = h + .4f
        b.pic = lane.titles[j].pic
        b.bw = max(w, lane.high / 1.5f)
        b.bh = lane.high
        b.fy = .24f
        b.px = (b.bw - w) / 2
        b.py = h * part
        b.pw = max(w, .01f)
        b.ph = h
    }

    override fun late(i: Int) = hash(i) * 160f

    override fun move(b: Block, i: Int, t: Float) {
        val mine = own[i] ?: return
        work(t)
        fit(b, lanes[mine.lane], mine.title, mine.part, mine.of)
    }

    private val piece = block(0f, 0f, 1f, 1f, NAVY, 0f).apply { im = 1f }

    override fun over(t: Float, a: Float) {
        work(t)
        lanes.forEachIndexed { i, lane ->
            // (the blocks are each in one lane only: here is the same title in its others)
            lane.titles.forEachIndexed { j, title ->
                if ((i > 0 || title.blocks == 0) && lane.w[j] > .3f) {
                    fit(piece, lane, j, 0, 1)
                    piece.a = a
                    pen.block(piece)
                }
            }
            if (lane.rest > .3f) pen.rect((lane.x.lastOrNull() ?: STORY_SIDE) + (lane.w.lastOrNull() ?: 0f), lane.y, lane.rest, lane.high, 0f, NAVY, a)
            val hours = value(lane.all, race(t)) / lane.all[STEPS].coerceAtLeast(1f) * lane.hours
            val near = lanes.minOf { if (it === lane) 999f else abs(it.y - lane.y) }
            val shows = a * unit(hours / min(1.5f, max(.01f, lane.hours * .5f))) * if (open > 0f) 1f else unit((near - 62f) / 34f)
            val size = mix(17f, if (i == 0) 20f else 15f, open)
            pen.label(lane.name, STORY_SIDE, lane.y - 8f, size, if (i == 0 && open > .5f) RED else NAVY, shows, Paint.Align.LEFT, true)
            // (as the small text above has it: under two hours in minutes)
            val time = if (lane.hours < 2f) StatsWords.time((hours * 3600f).toLong()) else "${Math.round(hours)}h"
            if (lane.hours < 2f || hours >= .5f) pen.label(time, STORY_SIDE + pen.width(lane.name, size, true) + 8f, lane.y - 8f, 14f, NAVY, shows * .72f, Paint.Align.LEFT)
        }
        pen.label(months[(race(t) * STEPS).toInt()], STORY_W - STORY_SIDE, TOP + 18f, 17f, NAVY, a * (1f - part(t, opens - 100f, 260f)), Paint.Align.RIGHT, true)
    }

    override val lumi = LumiPart(
        .7f, listOf(LumiJump(420f, 318f, 836f), LumiJump(opens + 60f, 318f, 836f, 60f, 440f)),
        listOf(
            0f to LumiFace.REST, 1100f to LumiFace.WONDER, 2300f to LumiFace.REST, opens to LumiFace.STARTLED, opens + 760f to LumiFace.DELIGHT,
            opens + 2500f to LumiFace.REST, opens + 5200f to LumiFace.SHY, opens + 6400f to LumiFace.REST,
        ),
    ) { if (it < opens + 400f) -.7f to -1f + race(it) * .5f else if (it < opens + 4600f) -.5f to -1f else null }

    private companion object {
        const val RED = 0xFFAA3A29.toInt()
        const val STEPS = 300
        const val MOST = 24
        const val TOP = 262f
        const val BIG = 268f
    }
}

/** Back in time: the figures count down through a film of each year, and the last one fills up to its poster */
internal class OldestArt(parts: StoryParts, slide: StorySlide.Oldest) : StoryArt(parts, slide, StoryInk(0xFF3B63C5.toInt(), CREAM, GOLD, GOLD)) {
    private val years: List<Int>
    private val frames: List<Frame?>
    private val figures: List<List<Brick>>
    private val wall = arrayOfNulls<Brick>(n)
    private val large = parts.pics.large(slide.title)
    private val ends: Float
    private val full: Float
    override val set: List<Block>
    override val text = words()
    override val settled: Float

    init {
        val films = parts.story.plays.filter { it.finished }.map { it.id }.distinct().mapNotNull(parts.story::title)
            .filter { it.title.film && (it.year ?: 0) > slide.year }.distinctBy { it.year }.sortedByDescending { it.year }
        val every = ceil(films.size / 9f).toInt().coerceAtLeast(1)
        val on = films.filterIndexed { i, _ -> i % every == 0 }
        years = listOf(parts.story.year) + on.map { it.year!! } + slide.year
        frames = listOf(null) + (on.map { it.title } + slide.title).map { Frame(parts.pics.poster(it), STORY_IN, HIGH, .5f, .5f) }
        figures = years.map { figures(it, n, STORY_SIDE, TOP, 29f, 26.3f, 16f, 20f) }
        ends = COUNTS + EACH * (years.size - 1)
        full = ends + 1500f
        settled = full + 2000f
        // (each block of the last figure takes the nearest place in a full wall)
        val last = figures.last()
        val rows = (n + 9) / 10
        last.indices.sortedWith(compareBy({ last[it].y }, { last[it].x })).chunked(10).forEachIndexed { r, row ->
            row.sortedBy { last[it].x }.forEachIndexed { c, i -> wall[i] = Brick(STORY_SIDE + c * STORY_IN / row.size, TOP + r * HIGH / rows, STORY_IN / row.size, HIGH / rows) }
        }
        set = List(n) { i -> wall[i]!!.run { box(x, y, w + .4f, h + .4f, if (parts.film(i)) ink.key else ink.text, 0f) } }
    }

    override fun late(i: Int) = hash(i) * 280f

    override fun move(b: Block, i: Int, t: Float) {
        val steps = years.size
        val q = ((t - COUNTS) / EACH).coerceIn(0f, steps - 1f)
        val k = min(steps - 2, q.toInt())
        val u = (q - k) * 1.5f
        val e = io(unit(u))
        val from = figures[k][i]
        val to = figures[k + 1][i]
        val end = wall[i]!!
        val f = io(part(t, full + (end.y - TOP) * .7f + hash(i) * 120f, 620f))
        val gap = 2f * (1f - f)
        val x = mix(mix(from.x, to.x, e), end.x, f)
        val y = mix(mix(from.y, to.y, e), end.y, f)
        val w = mix(mix(from.w, to.w, e), end.w, f)
        val h = mix(mix(from.h, to.h, e), end.h, f)
        b.x = x + w / 2
        b.y = y + h / 2
        b.w = w - gap + .4f * f
        b.h = h - gap + .4f * f
        b.r = 2.5f * (1f - f)
        val there = q >= steps - 1f
        val frame = frames[if (there) steps - 1 else if (u < .5f) k else k + 1]
        if (frame == null) b.im = 0f else {
            b.cut(frame, b.x - b.w / 2 - STORY_SIDE, b.y - b.h / 2 - TOP, b.w, b.h)
            if (there && large?.bitmap != null) b.pic = large
            b.im = if (there) 1f else unit(abs(u - .5f) * 5f)
        }
        b.front = f > 0f && f < 1f
    }

    override fun clip(t: Float): FloatArray? = (14f * part(t, full + 500f, 500f)).let { if (it > 0f) floatArrayOf(STORY_SIDE, TOP, STORY_SIDE + STORY_IN, TOP + HIGH, it) else null }

    override val lumi = LumiPart(
        .56f, listOf(LumiJump(260f, 338f, TOP + 1f, 80f, 560f), LumiJump(full - 60f, 338f, TOP + 1f, 48f, 420f)),
        listOf(
            0f to LumiFace.REST, ends - 500f to LumiFace.CURIOUS, ends + 500f to LumiFace.WONDER, full + 20f to LumiFace.STARTLED,
            full + 1100f to LumiFace.PROUD, full + 3400f to LumiFace.REST,
        ).sortedBy { it.first },
        wear = { it.copy(eyewearId = "bookworm") },
    ) { if (it < full + 900f) -.75f to .9f else null }

    private companion object {
        const val GOLD = 0xFFF8D973.toInt()
        const val TOP = 290f
        const val HIGH = STORY_IN * 1.5f
        const val COUNTS = 850f
        const val EACH = 290f
    }
}

/** A change of mind: the title's own poster, and a thumb of blocks that turns over and brings its colours back, or takes them */
internal class ChangedArt(parts: StoryParts, slide: StorySlide.Changed) :
    StoryArt(parts, slide, StoryInk(0xFF233243.toInt(), CREAM, 0xFFE9BD7C.toInt(), 0xFFD9644F.toInt()), dark = true) {
    private val up = slide.liked
    private val turns = 1750f
    private val floods = turns + 330f
    private val small = parts.pics.poster(slide.title)
    private val large = parts.pics.large(slide.title)
    private val round = Path()
    override val turned = inks(StoryInk(0xFFE9BD7C.toInt(), DARK, 0xFF973824.toInt(), 0xFFD9644F.toInt()))
    override val turnsAt = floods
    override val turnsX = X
    override val turnsY = Y
    override val text = parts.pics.logo(slide.title).let { words(logo = it, logoSize = LogoSize(50f, 14f, 9f)) }
    override val settled = floods + 1500f
    override val set: List<Block>

    init {
        /** Rows of a hand, 24 across: the thumb leans, four fingers under it, and the cuff */
        class Row(val x: Float, val y: Float, val w: Float) { var n = 1 }
        val thumb = listOf(12.4f to 16.2f, 11.8f to 16.8f, 11.6f to 17f, 11.3f to 17f, 10.8f to 16.8f, 10f to 16.4f, 9f to 16f, 8f to 15.6f)
        val fingers = listOf(listOf(22.4f, 23.2f, 22.4f), listOf(23.2f, 24f, 23.2f), listOf(22.6f, 23.4f, 22.6f), listOf(21f, 21.8f, 21f))
        val rows = thumb.mapIndexed { r, (a, b) -> Row(a, r.toFloat(), b - a) } +
            fingers.flatMapIndexed { f, ends -> ends.mapIndexed { r, end -> Row(7.4f, 8f + f * 3 + r + f * .34f, end - 7.4f) } } +
            List(11) { Row(1f, 9.4f + it, 4.6f) }
        repeat(n - rows.size) { rows.maxBy { it.w / it.n }.n++ }
        val cells = rows.flatMapIndexed { k, row ->
            val shares = List(row.n) { 1f + (hash(k * 9 + it) - .5f) * .7f }
            var x = row.x
            shares.map { share ->
                val w = share / shares.sum() * row.w
                block(X + (x + w / 2 - 12.5f) * 9.6f, Y + (row.y - 10f) * ROW, max(1f, w * 9.6f - 1.5f), ROW - 1.5f, turned.text, 2.5f).apply {
                    halo = 1f
                    front = true
                    x += w
                }
            }
        }
        set = List(n) { cells[it % cells.size] }
    }

    override fun late(i: Int) = 200f + hash(i) * 320f

    override fun move(b: Block, i: Int, t: Float) {
        val p = part(t, turns, 900f)
        val over = if (p > 0f) back(p) else 0f
        val an = PI_F * if (up) 1f - over else over
        val x = b.x - X
        val y = b.y - Y
        val z = 1f + sin(p * PI_F) * .13f
        b.x = X + (x * cos(an) - y * sin(an)) * z
        b.y = Y + (x * sin(an) + y * cos(an)) * z
        b.rot = an
        b.color = mixColor(CREAM, b.color, part(t, floods + 60f, 160f))
    }

    override fun under(t: Float, a: Float) {
        card(t, up)
        val f = part(t, floods, 700f)
        if (f <= 0f) return
        val save = pen.c.save()
        round.rewind()
        round.addCircle(X, Y, (1f - (1f - f).pow(2.2f)) * 760f, Path.Direction.CW)
        pen.c.clipPath(round)
        card(t, !up)
        pen.c.restoreToCount(save)
    }

    private fun card(t: Float, gray: Boolean) {
        val q = back(part(t, 260f, 760f))
        val shake = part(t, turns + 250f, 700f)
        val save = pen.c.save()
        pen.c.translate(STORY_SIDE + WIDE / 2 + 12f, 292f + WIDE * .75f + 10f + (1f - q) * 620f)
        pen.c.rotate((-.07f + (1f - q) * .3f + sin(shake * PI_F * 3) * .02f * (1f - shake)) * 180f / PI_F)
        pen.rect(-WIDE / 2, -WIDE * .75f, WIDE, WIDE * 1.5f, 12f, grounds(0xFF122334.toInt()))
        for (pic in listOf(small.takeIf { pen.shown(large) < 1f }, large)) pen.picture(pic, -WIDE / 2, -WIDE * .75f, WIDE, WIDE * 1.5f, 12f, gray = gray)
        pen.c.restoreToCount(save)
    }

    override val lumi = LumiPart(
        .58f, listOf(LumiJump(420f, 80f, 836f), LumiJump(floods + 640f, 80f, 836f, 44f, 380f)) + if (up) listOf(LumiJump(floods + 1090f, 80f, 836f, 44f, 380f)) else emptyList(),
        listOf(0f to LumiFace.REST, 900f to if (up) LumiFace.SAD else LumiFace.DELIGHT, floods - 120f to LumiFace.STARTLED, floods + 560f to if (up) LumiFace.DELIGHT else LumiFace.DUBIOUS) +
            listOf(floods + 2600f to LumiFace.REST, floods + 4200f to LumiFace.SHY, floods + 6000f to LumiFace.REST),
    ) { if (it < floods) .5f to .4f else if (it < floods + 3800f) .7f to -.7f else null }

    private companion object {
        const val X = 280f
        const val Y = 690f
        const val ROW = 11.6f
        const val WIDE = 262f
    }
}

/** The show that was left: it plays until the last episode seen, then it's on pause, and Lumi waits */
internal class LeftArt(parts: StoryParts, slide: StorySlide.Left) : StoryArt(parts, slide, StoryInk(0xFFCDDD98.toInt(), 0xFF181F0E.toInt(), RED, 0xFFDC904F.toInt())) {
    private val watched = slide.watched
    private val aired = slide.aired
    private val steps = min(aired, 40)
    private val seen = if (aired == steps) watched else (watched * steps / aired).coerceIn(1, steps - 1)
    private val strip = IntArray(n) { -1 }
    private val starts = 800f
    private val lasts = 1900f
    private val stops = starts + lasts
    private val off = mixColor(ink.ground, ink.text, .2f)
    private val pic = parts.pics.wideLarge(slide.title)
    override val set: List<Block>
    override val text = parts.pics.logo(slide.title).let { words(logo = it, logoSize = LogoSize(32f, -1f)) }
    override val settled = stops + 6300f

    init {
        val order = (0 until n).sortedBy { parts.plays[it].id != slide.title.id }
        val wide = STORY_IN / steps
        val rows = ceil((n - steps) / 8f).toInt()
        val high = min(12f, 150f / rows)
        val made = arrayOfNulls<Block>(n)
        order.forEachIndexed { k, i ->
            made[i] = if (k < steps) {
                strip[i] = k
                box(STORY_SIDE + k * wide + min(1f, wide * .15f), LINE, wide - min(2f, wide * .3f), 22f, if (k < seen) ink.key else off)
            } else (k - steps).let { m ->
                val c = m % 8
                block(206f + (if (c < 4) -51f else 18f) + (c % 4 + .5f) * 11f, TOP + HIGH / 2 + (m / 8 - rows / 2f + .5f) * high, 9.4f, high - 1.6f, CREAM, 2f).apply { front = true }
            }
        }
        set = List(n) { made[it]!! }
    }

    override fun late(i: Int) = max(0, strip[i]) * 12f
    override fun appears(i: Int) = strip[i] < 0

    override fun move(b: Block, i: Int, t: Float) {
        val k = strip[i]
        if (k >= 0) {
            if (k >= seen) return
            val p = part(t, starts + (k + 1f) / seen * lasts - 90f, 240f)
            b.color = mixColor(off, b.color, unit(p * 2f))
            b.h *= 1f + .5f * sin(p * PI_F)
            return
        }
        val p = part(t, stops + 40f + hash(i) * 190f, 560f)
        val q = back(p)
        b.y = mix(STORY_H + 60f, b.y, q)
        b.x = mix(206f + (hash(i + 2) - .5f) * 300f, b.x, out(p))
        b.a = if (p > 0f) 1f else 0f
        b.rot = (1f - q) * (hash(i) - .5f) * 5f
    }

    override fun under(t: Float, a: Float) {
        val open = out(part(t, 260f, 620f))
        if (open <= 0f) return
        val left = parts.stage.left
        val wide = parts.stage.right - left
        val save = pen.c.save()
        val h = HIGH * open
        pen.c.clipRect(left, TOP + (HIGH - h) / 2, left + wide, TOP + (HIGH + h) / 2)
        pen.rect(left, TOP, wide, HIGH, 0f, grounds(0xFF292F1E.toInt()))
        pen.picture(pic, left, TOP, wide, HIGH, fx = min(t, stops) / stops * .62f + .25f)
        pen.rect(left, TOP, wide, HIGH, 0f, grounds(0xFF0C1008.toInt()), part(t, stops, 260f) * .42f)
        pen.c.restoreToCount(save)
        val shows = part(t, stops + 200f, 400f)
        pen.label("$watched watched", STORY_SIDE, LINE + 41f, 14f, ink.key, shows, Paint.Align.LEFT)
        pen.label("${aired - watched} to go", STORY_W - STORY_SIDE, LINE + 41f, 14f, ink.text, shows, Paint.Align.RIGHT)
    }

    override val lumi = LumiPart(
        .76f, listOf(LumiJump(420f, 206f, 836f)),
        listOf(
            0f to LumiFace.REST, 900f to LumiFace.WONDER, stops + 60f to LumiFace.STARTLED, stops + 1000f to LumiFace.CURIOUS,
            stops + 2600f to LumiFace.SLEEPY, stops + 4300f to LumiFace.SETTLED,
        ),
        wear = { it.withHeadwear("nightcap") },
    ) { if (it < stops + 900f) 0f to -1f else if (it < stops + 2500f) 0f to .3f else null }

    override fun last(o: LumiNow, t: Float) = zzz(o, t, stops + 4700f, ink.text)

    private companion object {
        const val RED = 0xFFA53246.toInt()
        const val TOP = 276f
        const val HIGH = 366f
        const val LINE = TOP + HIGH + 14f
    }
}

/** The actor seen the most: the portrait comes together out of the blocks, and their titles are dealt from behind it */
internal class ActorArt(parts: StoryParts, slide: StorySlide.Actor) : StoryArt(parts, slide, StoryInk(0xFF355B5A.toInt(), CREAM, YELLOW, YELLOW)) {
    // (without a photo their first title is in its place)
    private val photo = parts.photos[slide.name]?.let(parts.pics::photo)
    private val titles = if (photo != null || slide.titles.size == 1) slide.titles else slide.titles.drop(1)
    private val cards = titles.map { parts.pics.poster(it) }
    private val count = cards.size
    private val wide = if (count > 3) 128f else 144f
    private val order = cards.indices.sortedByDescending { abs(it - (count - 1) / 2f) }
    private val far = FloatArray(n)
    override val set: List<Block>
    override val text = words(43f)
    override val settled = deal(count) + 800f

    init {
        val rows = (n + 9) / 10
        val frame = if (photo != null) Frame(photo, WIDE * 1.28f, HIGH * 1.28f, .5f, .02f) else Frame(parts.pics.large(slide.titles[0]), WIDE, HIGH, .5f, .1f)
        set = List(n) { i ->
            val r = i / 10
            val here = if (r == rows - 1) n - r * 10 else 10
            val w = WIDE / here
            val h = HIGH / rows
            val x = i % 10 * w
            val y = r * h
            far[i] = hypot(x + w / 2 - WIDE / 2, y + h / 2 - HIGH * .36f)
            box(LEFT + x, TOP + y, w + .5f, h + .5f, ink.key, 0f).cut(frame, x + if (photo != null) WIDE * .14f else 0f, y + if (photo != null) HIGH * .02f else 0f, w, h).apply {
                im = 1f
                front = true
            }
        }
    }

    private fun deal(i: Int) = 1500f + i * 300f
    override fun late(i: Int) = hypot(i % 10 - 4.5f, (i / 10 - 4f) * .9f) * 62f

    /** The blocks stand apart until the first title is dealt, then they close up; every card gives the picture a knock */
    override fun move(b: Block, i: Int, t: Float) {
        val apart = 1f - io(part(t, 1250f, 420f))
        b.w -= 2.6f * apart
        b.h -= 2.6f * apart
        b.r = 2.5f * apart
        for (j in cards.indices) {
            val k = part(t, deal(j) + far[i] * .5f, 240f)
            if (k > 0f && k < 1f) b.y -= sin(k * PI_F) * 5f * exp(-far[i] / 150f)
        }
    }

    override fun under(t: Float, a: Float) = order.forEach { card(it, t) }

    private fun card(i: Int, t: Float) {
        val p = part(t, deal(i), 720f)
        if (p == 0f) return
        val q = back(p)
        val u = if (count > 1) i / (count - 1f) * 2f - 1f else 0f
        val since = t - deal(count) - 900f
        val turn = if (since > 0f) sin(unit((since % (count * 1500f) - i * 1500f) / 1300f) * PI_F) else 0f
        val an = u * (if (count > 3) .42f else .335f) * q + sin(t / 1700f + i) * .012f
        val r = mix(190f, 392f + (1f - abs(u)) * 12f, q) + turn * 22f
        val z = mix(.7f, 1f, unit(q))
        val h = wide * 1.5f
        val save = pen.c.save()
        pen.c.translate(206f + sin(an) * r, 760f - cos(an) * r)
        pen.c.rotate(an * 180f / PI_F)
        pen.c.scale(z, z)
        pen.rect(-wide / 2, -h / 2, wide, h, 9f, grounds(0xFF317774.toInt()))
        pen.picture(cards[i], -wide / 2, -h / 2, wide, h, 9f)
        pen.edge(-wide / 2, -h / 2, wide, h, 9f, 1f)
        pen.c.restoreToCount(save)
    }

    override fun clip(t: Float): FloatArray? = (14f * part(t, 1450f, 300f)).let { if (it > 0f) floatArrayOf(LEFT, TOP - 6f, LEFT + WIDE, TOP + HIGH, it) else null }

    override val lumi = LumiPart(
        .62f, listOf(LumiJump(420f, 206f, 836f, 70f, 600f), LumiJump(deal(count) + 260f, 206f, 836f, 22f, 340f)),
        listOf(
            0f to LumiFace.REST, 1200f to LumiFace.WONDER, deal(count) + 200f to LumiFace.DELIGHT, deal(count) + 2100f to LumiFace.REST,
            deal(count) + 4200f to LumiFace.SHY, deal(count) + 5400f to LumiFace.REST,
        ),
    ) { if (it < deal(count) + 2600f) sin(unit((it - 1500f) / (count * 300f)) * PI_F * 2 - PI_F) * .7f to -1f else null }

    private companion object {
        const val WIDE = 236f
        const val HIGH = 318f
        const val LEFT = STORY_W / 2 - WIDE / 2
        const val TOP = 404f
    }
}

/** Who made them: one face, and their films going round it */
internal class DirectorArt(parts: StoryParts, slide: StorySlide.Director) : StoryArt(parts, slide, StoryInk(0xFF44326E.toInt(), 0xFFF7EEFF.toInt(), PINK, PINK)) {
    private val name = slide.name
    private val photo = parts.photos[name]?.let(parts.pics::photo)
    private val count = slide.titles.size
    private val wide = if (count > 6) 84f else 106f
    private val place = IntArray(n) { -1 }
    private val ring = FloatArray(n)
    override val set: List<Block>
    override val text = words(45f)
    override val settled = 3400f

    init {
        val plays = parts.story.plays
        val titles: List<StatsTitle> = slide.titles
        parts.blocks.give(titles.map { t -> plays.firstOrNull { it.id == t.id } ?: plays[0] }).forEachIndexed { j, i -> if (i >= 0) place[i] = j }
        var at = 0
        val others = place.count { it < 0 }
        set = List(n) { i ->
            val j = place[i]
            if (j >= 0) block(X, Y, wide, wide * 1.5f, ink.key, 7f).cut(Frame(parts.pics.poster(titles[j]), wide, wide * 1.5f)).apply {
                im = 1f
                front = true
            } else {
                ring[i] = at++ / others.toFloat() * PI_F * 2
                block(X + sin(ring[i]) * (R + 9f), Y - cos(ring[i]) * (R + 9f), 2.4f, 7f, ink.key, 1.2f).apply { rot = ring[i] }
            }
        }
    }

    override fun late(i: Int) = if (place[i] >= 0) place[i] * 70f else hash(i) * 260f
    override fun appears(i: Int) = place[i] >= 0

    override fun move(b: Block, i: Int, t: Float) {
        val j = place[i]
        if (j < 0) {
            val an = ring[i] - t / 9000f
            val z = 1f + .55f * max(0f, sin(an * 3 + t / 420f)).pow(3)
            b.x = X + sin(an) * (R + 5f + 3.5f * z)
            b.y = Y - cos(an) * (R + 5f + 3.5f * z)
            b.rot = an
            b.h *= z
            return
        }
        val p = back(part(t, 620f + j * 110f, 800f))
        val an = j / count.toFloat() * PI_F * 2 + t / 7500f + (1f - p) * 1.6f
        b.x = X + sin(an) * 146f * p
        b.y = Y - cos(an) * 190f * p
        b.w *= mix(.3f, 1f, unit(p))
        b.h *= mix(.3f, 1f, unit(p))
        b.a = unit(p * 6f)
        b.rot = sin(t / 7500f * 2 + j) * .035f
    }

    override fun over(t: Float, a: Float) {
        val p = back(part(t, 240f, 700f))
        if (p <= 0f) return
        val r = R * p
        pen.circle(X, Y, r, if (photo == null) ink.key else grounds(0xFF361E61.toInt()))
        if (photo == null) pen.label(StatsWords.initials(name), X, Y + 19f * p, 54f * p, ink.ground, title = true)
        else pen.picture(photo, X - r, Y - r, r * 2, r * 2, r, fx = .5f, fy = .12f)
    }

    // (standing on the name; under the films when that's too short to stand on beside the first line)
    override val lumi = (min(304f, text.end(1) - 28f)).let { x ->
        val beside = x - 34f > text.end(0)
        LumiPart(
            if (beside) .5f else .42f, listOf(if (beside) LumiJump(420f, x, 131f, 34f, 560f) else LumiJump(420f, 46f, 848f)),
            listOf(
                0f to LumiFace.REST, 1250f to LumiFace.DUBIOUS, 2500f to LumiFace.PROUD, 4600f to LumiFace.REST, 6200f to LumiFace.GIGGLE,
                6900f to LumiFace.REST,
            ),
            wear = { it: LumiAppearance -> it.withHeadwear("beret") },
        ) { if (it < 1300f) (if (beside) -.4f to .8f else .6f to -.8f) else null }
    }

    private companion object {
        const val PINK = 0xFFF6B9E1.toInt()
        const val X = 206f
        const val Y = 566f
        const val R = 76f
    }
}

/** The end: every block is what it was, going by like the credits, and the viewer's own Lumi says goodbye */
internal class EndArt(parts: StoryParts, slide: StorySlide.End) : StoryArt(parts, slide, StoryInk(BLACK, CREAM, GOLD, GOLD)) {
    private val cols = 5 + 2 * ceil(max(0f, -parts.stage.left - 20f) / STEP).toInt()
    private val all = (n + cols - 1) / cols * (HIGH + GAP)
    private val low = shade(430f, 664f, false)
    private val high = shade(0f, 120f, true)
    override val set: List<Block>
    override val text = words(54f, top = 664f)
    override val settled = 2050f

    init {
        // (titles in turn, so no two of the same are beside each other)
        val titles = parts.story.titles.filter { t -> parts.story.plays.any { it.id == t.id } }.mapNotNull { parts.pics.poster(it.title) }
        set = List(n) { i ->
            block(0f, 0f, WIDE, HIGH, 0xFF2A2A30.toInt(), 8f).apply {
                if (titles.isNotEmpty()) cut(Frame(titles[(i + i / cols * 2) % titles.size], WIDE, HIGH))
                im = 1f
            }
        }
    }

    private fun shade(from: Float, to: Float, down: Boolean) = LinearGradient(
        0f, from, 0f, to, if (down) intArrayOf(0xD90C0C0E.toInt(), 0x000C0C0E) else intArrayOf(0x000C0C0E, 0xB80C0C0E.toInt(), BLACK), if (down) null else floatArrayOf(0f, .55f, 1f), Shader.TileMode.CLAMP,
    )

    override fun late(i: Int) = i % 25 * 16f

    override fun move(b: Block, i: Int, t: Float) {
        val s = t * .022f * out(part(t, 300f, 1800f)) + 120f * (1f - out(part(t, 200f, 1500f)))
        val c = i % cols
        val odd = c % 2 == 1
        val v = (i / cols * (HIGH + GAP) + (if (odd) s + 70f else -s)).mod(all) - HIGH * 1.5f
        val u = (c - (cols - 1) / 2) * STEP
        b.x = 206f + u * cos(LEAN) - (v - 300f) * sin(LEAN)
        b.y = 300f + u * sin(LEAN) + (v - 300f) * cos(LEAN)
        b.rot = LEAN
        if (b.y > STORY_H + HIGH) b.a = 0f
    }

    override fun over(t: Float, a: Float) {
        val alpha = (part(t, 40f, 260f) * 255).toInt()
        val stage = parts.stage
        fun shade(gradient: LinearGradient, top: Float, bottom: Float) {
            pen.fill.color = BLACK
            pen.fill.alpha = alpha
            pen.fill.shader = gradient
            pen.c.drawRect(stage.left - 1f, top, stage.right + 1f, bottom, pen.fill)
            pen.fill.shader = null
        }
        shade(low, 430f, stage.low + 1f)
        shade(high, min(0f, stage.high) - 1f, 120f)
        // (nothing else on a slide says so)
        if (!pen.saves) pen.label("Hold any slide to share or download it", STORY_SIDE, 829f, 12.5f, CREAM, .62f * a * part(t, 1300f, 600f), Paint.Align.LEFT)
    }

    override val lumi = LumiPart(
        .54f, listOf(LumiJump(700f, 349f, 776f, 120f)),
        listOf(0f to LumiFace.REST, 1420f to LumiFace.DELIGHT, 2100f to LumiFace.REST, 7100f to LumiFace.GIGGLE, 8900f to LumiFace.REST), loops = listOf(2250f, 9200f),
    )

    private companion object {
        const val BLACK = 0xFF0C0C0E.toInt()
        const val GOLD = 0xFFF6CD74.toInt()
        const val WIDE = 104f
        const val HIGH = 156f
        const val GAP = 8f
        const val STEP = WIDE + GAP
        const val LEAN = -.13f
    }
}
