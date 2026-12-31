package com.notdxbi.dxbi.tv.phone.ui.story

import android.graphics.Canvas
import android.graphics.Paint
import androidx.compose.ui.graphics.Color
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiAppearance
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMoodFace
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiPlayFace
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiPortrait
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiSpiralChoreo
import com.notdxbi.dxbi.tv.phone.ui.shared.sampleSpiralHop
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.max
import kotlin.math.min
import kotlin.math.pow
import kotlin.math.sign
import kotlin.math.sin
import kotlin.math.sqrt

// The viewer's own Lumi in the story: where it is and what it does at any moment of a slide. The hop, the soft body, the
// star's flight and the drawing are the app's; here is what a story needs on top: jumps of any length, and going from one
// face or outfit to the next.

/** The character guide's faces. How long one takes to come and to go, and where it moves the face: x, y, a turn, a stretch */
internal enum class LumiFace(val enter: Float, val leave: Float, val x: Float, val y: Float, val turn: Float, val stretch: Float) {
    REST(300f, 0f, 0f, 0f, 0f, 0f),
    WONDER(205f, 255f, 2f, -5f, 0f, .016f),
    DELIGHT(185f, 265f, 0f, 0f, 0f, 0f),
    SAD(355f, 390f, 0f, 4f, 0f, -.022f),
    SETTLED(440f, 480f, 0f, 1.8f, 0f, -.018f),
    CURIOUS(245f, 310f, 6f, -2.5f, -9f, .008f),
    SHY(340f, 380f, -5f, 3f, 5f, -.016f),
    GIGGLE(210f, 245f, 0f, -1f, 0f, -.013f),
    SLEEPY(520f, 480f, 0f, 2.5f, 4f, -.022f),
    STARTLED(105f, 370f, 0f, -2.5f, 0f, .03f),
    PROUD(270f, 340f, 0f, -3f, -3f, .017f),
    DUBIOUS(220f, 310f, 4f, 0f, 3f, 0f),
}

/** It leaves the ground at [at] and lands on [x], [y]. [high]: how much further up than it has to; [air]: how long that takes */
internal class LumiJump(val at: Float, val x: Float, val y: Float, val high: Float = Float.NaN, val air: Float = Float.NaN)

/** Lumi's part in a slide */
internal class LumiPart(
    val size: Float,
    val jumps: List<LumiJump>,
    val faces: List<Pair<Float, LumiFace>>,
    /** When the star takes off for its loop */
    val loops: List<Float> = emptyList(),
    /** What it wears here, over the viewer's own look */
    val wear: (LumiAppearance) -> LumiAppearance = { it },
    /** What it stands on goes up and down */
    val ride: ((Float) -> Float)? = null,
    /** Where it looks: x and y, -1 to 1. null: around */
    val look: ((Float) -> Pair<Float, Float>?)? = null,
)

/** Lumi at one moment */
internal class LumiNow {
    var x = 0f
    var y = 0f
    var size = 1f
    var star = 0
    var look = LumiAppearance.Default
    var worn = 1f
    val pose = LumiSpiralChoreo.Pose()
    var starUp = 0f
    var starTurn = 0f
    var shade = 1f
    var gazeX = 0f
    var gazeY = 0f
    var eyeDx = 0f
    var eyeDy = 0f
    var face = LumiFace.REST
    var eye = 0f
    var lift = 0f
    var jaw = 0f
    var laugh = 0f
    var blink = 0f
    var loop = false
}

/** [own]: the look the viewer made */
internal class StoryLumi(private val own: LumiAppearance) {
    private val portraits = HashMap<Pair<LumiAppearance, Int>, LumiPortrait>()
    private val choreos = HashMap<LumiAppearance, LumiSpiralChoreo>()
    private val other = LumiSpiralChoreo.Pose()
    private val mood = LumiMoodFace()
    private val play = LumiPlayFace()
    private val ink = Paint(Paint.ANTI_ALIAS_FLAG)

    /** The star keeps the viewer's colour where it can be told from the [grounds] */
    fun star(gold: Int, vararg grounds: Int): Int = own.flame.swatch.let { swatch ->
        val color = android.graphics.Color.argb(255, (swatch.red * 255).toInt(), (swatch.green * 255).toInt(), (swatch.blue * 255).toInt())
        if (grounds.all { starShows(color, it) }) color else gold
    }

    private fun hop(t: Float, look: LumiAppearance, out: LumiSpiralChoreo.Pose) {
        sampleSpiralHop(t, out, look.bodySize)
        out.leanDeg = 0f
        out.bodyDx = 0f
        out.joy = 0f
        out.wonder = 0f
        out.tipAlpha = 1f
        out.flight = 0f
        out.stretch = 1f
        out.gazeWeight = 0f
        out.gazeX = 0f
        out.gazeY = 0f
    }

    private fun LumiSpiralChoreo.Pose.towards(o: LumiSpiralChoreo.Pose, q: Float) {
        sx = mix(sx, o.sx, q)
        sy = mix(sy, o.sy, q)
        clearance = mix(clearance, o.clearance, q)
        round = mix(round, o.round, q)
        drop = mix(drop, o.drop, q)
        puff = mix(puff, o.puff, q)
        cheeks = mix(cheeks, o.cheeks, q)
        faceY = mix(faceY, o.faceY, q)
        lids = mix(lids, o.lids, q)
        bend = mix(bend, o.bend, q)
        wickDy = mix(wickDy, o.wickDy, q)
        flick = mix(flick, o.flick, q)
        hatMotion = mix(hatMotion, o.hatMotion, q)
        if (q > .5f) hopMs = o.hopMs
    }

    private fun LumiSpiralChoreo.Pose.stand() { bodyDy = -clearance - drop * sy }

    /** Lumi [t] ms into a slide where it does [part]; [was]: on the slide before. null: it isn't there yet */
    fun at(part: LumiPart, star: Int, t: Float, was: LumiNow?): LumiNow? {
        val jumps = part.jumps
        val j = jumps.indexOfLast { t >= it.at }
        if (j < 0 && was == null) return null
        fun air(i: Int) = jumps[i].air.let { if (it.isNaN()) (if (i == 0) 640f else 420f) else it }
        val fromX = if (j > 0) jumps[j - 1].x else was?.x ?: jumps[0].x
        val fromY = if (j > 0) jumps[j - 1].y else was?.y ?: (STORY_H + 150f)
        val fromSize = if (j > 0) part.size else was?.size ?: part.size
        val toX = if (j >= 0) jumps[j].x else fromX
        val toY = if (j >= 0) jumps[j].y else fromY
        val land = if (j < 0) -1e4f else jumps[j].at + air(j)
        val o = LumiNow()
        val pose = o.pose
        o.x = toX
        o.y = toY
        o.size = if (j >= 0) part.size else fromSize
        o.star = star
        val high = if (j < 0) 0f else jumps[j].high.let { if (it.isNaN()) (if (j == 0) 90f else 60f) else it }
        val tall = high + max(0f, fromY - toY) * .22f

        // The outfit changes at the top of the first jump
        val mine = part.wear(own)
        val old = was?.look ?: mine
        val first = if (j < 0) 0f else if (j > 0) 1f else unit((t - jumps[0].at) / air(0))
        o.look = if (first < .42f) old else mine
        o.worn = if (old == mine) 1f else if (first < .42f) 1f - ease((first - .18f) / .24f) else if (first >= 1f) 1f else back(unit((first - .42f) / .4f))

        if (j >= 0 && t < land) {
            val q = unit((t - jumps[j].at) / air(j))
            val over = max(0f, tall - 40f * part.size)
            val turned = sign(toX - fromX)
            val at = 310f + 380f * q
            hop(at, o.look, pose)
            o.x = mix(fromX, toX, q)
            o.size = mix(fromSize, part.size, ease(q))
            o.y = mix(fromY, toY, q) - over * 4f * q * (1f - q)
            pose.leanDeg = turned * 9f * sin(q * PI_F) * min(1f, abs(toX - fromX) / 120f) * (1f - q * .5f)
            o.starUp = 9f * pulse(at, 305f, 520f, 645f, 774f) * (1f + min(1.6f, over / 70f))
            o.starTurn = turned * 34f * sin(q * PI_F) * min(1f, over / 60f)
            o.shade = 0f
        } else {
            val since = t - land
            val at = if (since < 560f) 690f + since else 1300f
            hop(min(1250f, at), o.look, pose)
            o.shade = unit(since / 70f)
            val hard = 1f + min(.55f, (if (j < 0) 0f else max(0f, toY - fromY) * .3f + tall) / 380f) * ease(at, 690f, 730f)
            pose.sx = pose.sx.pow(hard)
            pose.sy = pose.sy.pow(hard)
            if (since < 90f) o.starUp = 9f * pulse(at, 305f, 520f, 645f, 774f)
            // (the next crouch can start before the last landing is over)
            jumps.getOrNull(j + 1)?.takeIf { it.at - t < 145f }?.let {
                val crouch = 310f - (it.at - t)
                hop(crouch, o.look, other)
                pose.towards(other, if (since < 560f) ease((crouch - 165f) / 110f) else 1f)
            }
            val breath = sin(t / 3800f * PI_F * 2f)
            pose.sy *= 1f + .011f * breath
            pose.sx /= 1f + .0055f * breath
            pose.bend += .7f * sin(t / 900f)
            o.starUp += 1.5f + 1.5f * sin(t / 760f)
            // (an ear or a tassel twitches)
            pose.hatMotion += .3f * ring((t + 500f) % 3100f, 48f, 117f)
            part.loops.lastOrNull { t >= it && t < it + LumiSpiralChoreo.CYCLE_MS }?.let {
                choreos.getOrPut(o.look) { LumiSpiralChoreo(o.look.accessory, o.look.bodySize) }.pose(t - it, pose)
                o.loop = true
                o.starUp = 0f
                o.shade = 1f - pulse(t - it, 305f, 360f, 640f, 700f)
            }
        }
        if (!o.loop) pose.stand()
        part.ride?.let { o.y += it(t) }
        face(part, t, was, o)
        gaze(part, t, o)
        val blink = (t + 900f) % 3300f
        val shut = if (blink < 60f) ease(blink / 60f) else if (blink < 84f) 1f else if (blink < 190f) 1f - ease((blink - 84f) / 106f) else 0f
        o.blink = if (o.blink > 0f) o.blink else if (o.loop) shut * (1f - pose.eyeWeight) else shut
        return o
    }

    /** The last face lets go first, then the new one comes, eyes before mouth */
    private fun face(part: LumiPart, t: Float, was: LumiNow?, o: LumiNow) {
        val f = part.faces.indexOfLast { t >= it.first }.coerceAtLeast(0)
        val (from, next) = part.faces[f]
        val before = if (f > 0) part.faces[f - 1].second else was?.face ?: LumiFace.REST
        val since = t - from
        val gone = if (before == LumiFace.REST) 0f else min(170f, before.leave * .5f)
        val leaving = since < gone
        o.face = if (leaving) before else next
        fun phase(late: Float): Float = when {
            leaving -> 1f - ease(since / gone)
            o.face == LumiFace.REST -> 0f
            else -> ease((since - gone - late * o.face.enter) / (o.face.enter * (1f - late)))
        }
        o.eye = phase(0f)
        o.lift = phase(.12f)
        o.jaw = phase(if (o.face == LumiFace.SLEEPY) .56f else .28f)
        if (o.face == LumiFace.GIGGLE) o.laugh = o.lift * sin(PI_F * 2f * (max(0f, since - gone - o.face.enter) % 840f) / 420f).pow(2)
        // (heavy lids close, they don't open first)
        if (before == LumiFace.SLEEPY && next == LumiFace.SETTLED) {
            if (leaving) {
                o.eye = 1f
                o.lift = 1f
                o.blink = mix(.5f, 1f, ease(since / gone))
            } else o.eye = max(.97f, o.eye)
        }
        val stretch = 1f + o.face.stretch * o.lift + .022f * o.laugh
        o.pose.sy *= stretch
        o.pose.sx /= sqrt(stretch)
    }

    private fun gaze(part: LumiPart, t: Float, o: LumiNow) {
        if (o.loop) {
            val p = o.pose
            o.gazeX = p.gazeX * p.gazeWeight
            o.gazeY = p.gazeY * p.gazeWeight
            o.eyeDx = p.eyeWeight * (9f * (p.eyeX - o.gazeX) + 1.6f * p.eyeX)
            o.eyeDy = p.eyeWeight * (6f * (p.eyeY - o.gazeY) + .8f * p.eyeY)
            return
        }
        val want = part.look?.invoke(t)
        if (want != null) {
            o.gazeX = want.first.coerceIn(-1f, 1f)
            o.gazeY = want.second.coerceIn(-1f, 1f)
            return
        }
        val n = (t / 1500f).toInt()
        val w = ease((t - n * 1500f) / 170f)
        o.gazeX = mix((hash(n + 2) - .5f) * .7f, (hash(n + 3) - .5f) * .7f, w)
        o.gazeY = mix((hash(n + 7) - .5f) * .5f, (hash(n + 8) - .5f) * .5f, w)
    }

    /** It leaves a slide that has no place for it; null: it's gone */
    fun gone(was: LumiNow, t: Float): LumiNow? {
        if (t > 460f) return null
        val q = t / 460f
        return LumiNow().also {
            it.x = was.x
            it.y = was.y - 240f * q * (1f - q) * (1f - q) + 420f * q * q
            it.size = was.size
            it.star = was.star
            it.look = was.look
            it.shade = 0f
            hop(310f + 380f * min(.98f, q), was.look, it.pose)
            it.pose.stand()
        }
    }

    fun draw(c: Canvas, o: LumiNow) {
        val art = portraits.getOrPut(o.look to o.star) { LumiPortrait(o.look, 136f, glint = Color(o.star)) }
        val p = o.pose
        if (o.shade > 0f) {
            ink.color = android.graphics.Color.argb((.17f * o.shade * 255).toInt(), 0, 0, 0)
            c.drawOval(o.x - 64f * o.size * p.sx, o.y + .5f - 3.4f * o.size, o.x + 64f * o.size * p.sx, o.y + .5f + 3.4f * o.size, ink)
        }
        val save = c.save()
        c.translate(o.x, o.y)
        c.scale(o.size, o.size)
        val body = c.save()
        c.translate(p.bodyDx, p.bodyDy)
        c.rotate(p.leanDeg)
        c.scale(p.sx, p.sy)
        art.body(c, p, calm = false, worn = o.worn)
        c.translate(7f * o.gazeX + o.face.x * o.eye, -33f + o.look.faceOffsetY(5f * o.gazeY + p.faceY + o.face.y * o.lift - o.laugh))
        c.rotate(o.face.turn * o.lift - p.leanDeg * .27f)
        face(c, art, o)
        c.restoreToCount(body)
        if (o.loop) {
            c.translate(p.starX, p.starY)
            c.rotate(p.stretchDir)
            c.scale(p.stretch, 1f / p.stretch)
            c.rotate(p.starAngle - p.stretchDir)
            c.scale(p.starSize, p.starSize)
        } else {
            val turn = LumiSpiralChoreo.REST_ANGLE + p.hatMotion * 2.1f + o.starTurn
            val rad = turn * PI_F / 180f
            val lean = p.leanDeg * PI_F / 180f
            val tip = LumiSpiralChoreo.STAR_TIP * LumiSpiralChoreo.REST_SIZE
            val x = (13f + p.bend) * p.sx
            val y = (-81f + p.wickDy - o.look.accessory.liftAt(p.sy)) * p.sy
            c.translate(p.bodyDx + x * cos(lean) - y * sin(lean) + sin(rad) * tip, p.bodyDy + x * sin(lean) + y * cos(lean) - cos(rad) * tip - 4f - o.starUp)
            c.rotate(turn)
            c.scale(LumiSpiralChoreo.REST_SIZE, LumiSpiralChoreo.REST_SIZE)
        }
        art.star(c)
        c.restoreToCount(save)
    }

    private fun face(c: Canvas, art: LumiPortrait, o: LumiNow) {
        val p = o.pose
        val glad = o.face == LumiFace.DELIGHT || o.face == LumiFace.PROUD
        val sad = o.face == LumiFace.SAD
        mood.happy.place(if (glad) o.eye else 0f, if (glad) o.lift else 0f, if (glad) o.jaw else 0f)
        mood.sad.place(if (sad) o.eye else 0f, if (sad) o.lift else 0f, if (sad) o.jaw else 0f)
        play.giggle = if (o.face == LumiFace.GIGGLE) o.eye else 0f
        play.laugh = o.laugh
        play.startled = if (o.face == LumiFace.STARTLED) o.eye else 0f
        play.sleepy = if (o.face == LumiFace.SLEEPY) o.eye else 0f
        play.yawn = if (o.face == LumiFace.SLEEPY) .8f * o.jaw else 0f
        val settled = if (o.face == LumiFace.SETTLED) o.eye else 0f
        if (o.face == LumiFace.WONDER) p.wonder = o.jaw
        if (o.face == LumiFace.CURIOUS) p.wonder = .8f * o.jaw
        if (o.face == LumiFace.SHY) p.cheeks = max(p.cheeks, .38f * o.eye)
        p.lids = max(max(p.lids, o.blink), settled)
        art.face(
            c, p.also { it.gazeX = o.gazeX }, settled = settled, concern = if (o.face == LumiFace.DUBIOUS) .6f * o.jaw else 0f,
            curious = o.face == LumiFace.CURIOUS, eyeDx = o.eyeDx, eyeDy = o.eyeDy, mood = mood, play = play, worn = o.worn,
        )
    }
}
