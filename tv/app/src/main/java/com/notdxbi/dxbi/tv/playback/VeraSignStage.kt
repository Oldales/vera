package com.notdxbi.dxbi.tv.playback

import android.content.Context
import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Paint
import android.graphics.Rect
import android.os.Build
import android.os.Handler
import android.os.HandlerThread
import android.os.Process
import android.system.ErrnoException
import android.system.Os
import android.util.Log
import com.notdxbi.dxbi.tv.R
import io.github.peerless2012.ass.Ass
import io.github.peerless2012.ass.AssRender
import io.github.peerless2012.ass.AssTex
import io.github.peerless2012.ass.AssTexType
import io.github.peerless2012.ass.AssTrack
import java.io.File
import java.io.IOException
import java.util.concurrent.atomic.AtomicReference
import kotlin.math.max

/**
 * Vera: draws a file's signs with libass, which knows everything an ASS file can say (its fonts, shapes, turns, fades).
 * What people say isn't drawn here: that keeps the viewer's look.
 *
 * libass works on a thread of its own. Each frame of the video is known a little before it shows ([frame]); its signs are
 * drawn meanwhile, and [draw] puts them on screen with it. As that's a short while, the frame after it is drawn too, as far
 * as one can tell which that is ([VeraFramePace]). A device that can't keep up skips drawings, never the video.
 *
 * Rules and proofs: `vera/proofs/SubtitleStageSpec.lean`.
 *
 * [files]: where whole files were left; [delayMs]: how much later than the file says subtitles show at a moment of the video;
 * [onDrawn]: there's something new to [draw] (on any thread).
 */
class VeraSignStage private constructor(
    private val context: Context, private val files: VeraSignLines, private val delayMs: (timeMs: Long) -> Long,
) : VeraSignSink {
    private class Drawn(val picture: Bitmap, val x: Int, val y: Int)
    private class Line(val start: Long, val stop: Long, val text: ByteArray)

    var onDrawn: () -> Unit = {}
    /** It can't be used after all (it won't load, or there's no room left on the device for its settings): signs are drawn without it from here on */
    @Volatile var broken = false
        private set
    private var over = false

    private val thread = HandlerThread("VeraSigns", Process.THREAD_PRIORITY_DISPLAY).apply { start() }
    private val work = Handler(thread.looper)
    private val redraw = Runnable { render() }
    // (the video stopped, and the frame drawn ahead never came)
    private val undo = Runnable { if (guess != null) redo() }
    /** The frame to draw next: only ever the newest */
    private val next = AtomicReference<VeraFrame?>()

    // ---- on the thread of libass ----
    private var ass: Ass? = null
    private var renderer: AssRender? = null
    private var track: AssTrack? = null
    private var fonts = ArrayList<Pair<String, ByteArray>>()
    private var fontBytes = 0L
    private val known = HashSet<Pair<String, Int>>()
    private var head: ByteArray? = null
    private var fileNow: String? = null
    private var lines = ArrayList<Line>()
    private var most = LINES
    private var width = 0
    private var height = 0
    /** The part of the picture that's on screen */
    private var seen = Rect()
    private var videoWidth = 0
    private var videoHeight = 0
    private var last: VeraFrame? = null
    private val pace = VeraFramePace()
    /** The frame that should come next, already drawn */
    private var guess: VeraFrame? = null
    private var blank = true
    private val paint = Paint(Paint.FILTER_BITMAP_FLAG)

    private val drawings = VeraDrawings<Drawn>()

    fun font(name: String, data: ByteArray) {
        work.post {
            // (the file is opened again after some jumps)
            if (broken || !known.add(name to data.contentHashCode())) return@post
            ass?.let { return@post it.addFont(name, data) }
            fonts.add(name to data)
            fontBytes += data.size
            // (libass keeps its own copy, outside the memory the video's buffer is in)
            if (fontBytes > Runtime.getRuntime().maxMemory() / 16) library()
        }
    }

    override fun track(head: String?) {
        work.post {
            this.head = head?.let { withColumns(it).toByteArray() }
            fileNow = null
            restart()
        }
        again()
    }

    override fun line(startMs: Long, lengthMs: Long, line: ByteArray) {
        work.post {
            if (track == null) fresh()
            if (track == null) return@post
            val new = Line(startMs, startMs + lengthMs, line)
            lines.add(new)
            add(new)
            // (after a jump the frame can be there before its lines are)
            guess?.let { if (it.timeMs - delayMs(it.timeMs) in new.start until new.stop) guess = null }
            if ((last ?: return@post).let { it.timeMs - delayMs(it.timeMs) } in new.start until new.stop) redo()
        }
    }

    override fun file(name: String) {
        work.post {
            if (name == fileNow) return@post
            head = null
            restart()
            fileNow = name
            fresh()
            files.file(name)?.let { track?.readBuffer(it) }
            redo()
        }
    }

    override fun jumped() {
        // (a whole file is all there, wherever the video goes)
        work.post { if (fileNow == null) restart() }
    }

    /** A frame of the video is on its way to the screen: at [timeMs] in the video, shown at [shownNs] */
    fun frame(timeMs: Long, shownNs: Long) {
        next.set(VeraFrame(timeMs, shownNs))
        ask()
    }

    /** The same frame, drawn anew: something else about it changed */
    fun again() {
        work.post(::redo)
    }

    private fun redo() {
        next.compareAndSet(null, last ?: return)
        ask()
    }

    private fun ask(waitMs: Long = 0) {
        work.removeCallbacks(redraw)
        work.postDelayed(redraw, waitMs)
    }

    /** The whole picture's size on screen, and the part of it one can see: zoomed in, its edges are outside */
    fun size(width: Int, height: Int, seen: Rect) {
        work.post {
            this.width = width
            this.height = height
            this.seen = seen
            forget()
            sizes()
        }
        again()
    }

    /** The video's own size: blurs and turns are counted in it */
    fun video(width: Int, height: Int) {
        work.post {
            videoWidth = width
            videoHeight = height
            sizes()
        }
    }

    fun release() {
        if (over) return
        over = true
        onDrawn = {}
        // (big ones: closing one video after another shouldn't wait for the system to find them)
        drawings.end().forEach { it.picture.recycle() }
        work.removeCallbacksAndMessages(null)
        work.post {
            track?.release()
            renderer?.release()
            ass?.release()
            track = null
            renderer = null
            ass = null
        }
        thread.quitSafely()
    }

    /** Draws the signs of the frame on screen at [nowNs]. Whether there's another to come. */
    fun draw(canvas: Canvas, nowNs: Long): Boolean {
        drawings.at(nowNs)?.run { canvas.drawBitmap(picture, x.toFloat(), y.toFloat(), null) }
        return drawings.more
    }

    // ---- on the thread of libass ----

    private fun sizes() {
        val r = renderer ?: return
        if (width > 0 && height > 0) r.setFrameSize(width, height)
        if (videoWidth > 0 && videoHeight > 0) r.setStorageSize(videoWidth, videoHeight)
    }

    /** No lines at all. The next one starts a track: most videos never have a sign, and need no libass */
    private fun restart() {
        lines = ArrayList()
        most = LINES
        guess = null
        pace.forget()
        forget()
        track?.release()
        track = null
    }

    /**
     * libass only hands out a picture when it differs from its last one. Once that isn't what's on screen any more (the
     * lines went, or another part of the picture shows), it has to forget it, or the same sign would never come back.
     */
    private fun forget() {
        if (track != null) renderer?.renderFrame(NEVER, AssTexType.BITMAP_ALPHA)?.images?.forEach { it.bitmap?.recycle() }
    }

    /** An empty track, with the head of the file */
    private fun fresh() {
        val library = library() ?: return
        val old = track
        track = library.createTrack().also { new ->
            head?.let { new.readBuffer(it) }
            renderer?.setTrack(new)
        }
        old?.release()
    }

    /** Here and not when the player opens: a video without a sign never loads it */
    private fun library(): Ass? {
        if (ass != null || broken) return ass
        try {
            System.loadLibrary("asskt")
            settings(context)
        } catch (e: UnsatisfiedLinkError) {
            return broke(e)
        } catch (e: IOException) {
            return broke(e)
        } catch (e: ErrnoException) {
            return broke(e)
        }
        return Ass().also { new ->
            ass = new
            fonts.forEach { (name, data) -> new.addFont(name, data) }
            fonts = ArrayList()
            renderer = new.createRender().also { it.setCacheLimit(GLYPHS, PICTURES_MB) }
            sizes()
        }
    }

    private fun broke(why: Throwable): Ass? {
        Log.e(TAG, "libass can't be set up: signs are drawn without it", why)
        broken = true
        fonts = ArrayList()
        lines = ArrayList()
        onDrawn()
        return null
    }

    private fun add(line: Line) {
        track?.readChunk(line.start, line.stop - line.start, line.text)
    }

    /** Lets go of the lines that are over at [t] (`keep` in the proof), once there are many: libass looks at all of them each time */
    private fun keep(t: Long) {
        if (lines.size < most) return
        lines = lines.filterTo(ArrayList()) { t < it.stop }
        most = max(LINES, lines.size * 2)
        // (an empty track doesn't make libass forget)
        if (lines.isEmpty()) forget()
        fresh()
        lines.forEach(::add)
    }

    private fun render() {
        val frame = next.get() ?: return
        // (all pictures still in use: this frame waits, and a newer one may take its place)
        if (!drawings.room(System.nanoTime())) return ask(BUSY_MS)
        // (unless a newer one came meanwhile, which has asked for its turn)
        next.compareAndSet(frame, null)
        val guessed = guess
        guess = null
        val new = frame !== last
        last = frame
        work.removeCallbacks(undo)
        val after = if (new) pace.after(frame) else null
        if (width <= 0 || height <= 0) return
        if (renderer == null || track == null) {
            if (!blank) put(null, frame.shownNs)
            return
        }
        // (a little slack: the viewer's delay can change, and a frame can be drawn again)
        keep(frame.timeMs - delayMs(frame.timeMs) - SLACK_MS)
        if (!new || guessed == null || !VeraFramePace.right(guessed, frame, delayMs(frame.timeMs), edges())) draw(frame)
        if (after == null || next.get() != null || !drawings.room(System.nanoTime())) return
        draw(after)
        guess = after
        work.postDelayed(undo, (after.shownNs - System.nanoTime()) / 1_000_000 + LOST_MS)
    }

    // (a whole file's aren't known here)
    private fun edges() = if (fileNow != null) null else lines.asSequence().flatMap { sequenceOf(it.start, it.stop) }

    private fun draw(frame: VeraFrame) {
        val drawn = renderer?.renderFrame(frame.timeMs - delayMs(frame.timeMs), AssTexType.BITMAP_ALPHA)
        when {
            drawn == null -> if (!blank) put(null, frame.shownNs)
            // (nothing changed since the last one)
            drawn.images == null -> return
            else -> put(compose(drawn.images!!), frame.shownNs)
        }
    }

    private fun put(drawn: Drawn?, shownNs: Long) {
        blank = drawn == null
        if (drawings.put(drawn, shownNs)) onDrawn() else drawn?.picture?.recycle()
    }

    /** All the pieces of a frame's signs as one picture, no bigger than they need; null when none is in sight */
    private fun compose(pieces: Array<AssTex>): Drawn? {
        val room = Rect()
        for (p in pieces) if (p.bitmap != null) room.union(p.x, p.y, p.x + p.w, p.y + p.h)
        if (!room.intersect(seen)) return null
        val picture = picture(room.width(), room.height())
        val canvas = Canvas(picture)
        for (p in pieces) {
            val shape = p.bitmap ?: continue
            // (libass says RRGGBBAA, and its alpha the other way round)
            paint.color = 0xFF - (p.color and 0xFF) shl 24 or (p.color ushr 8)
            canvas.drawBitmap(shape, (p.x - room.left).toFloat(), (p.y - room.top).toFloat(), paint)
            shape.recycle()
        }
        return Drawn(picture, room.left, room.top)
    }

    private fun picture(width: Int, height: Int): Bitmap {
        val old = drawings.spare()?.picture
        if (old != null && old.allocationByteCount >= width * height * 4) {
            old.reconfigure(width, height, Bitmap.Config.ARGB_8888)
            old.eraseColor(0)
            return old
        }
        old?.recycle()
        // (with room to spare: signs move and grow, and a new picture for each frame takes longer than its signs do)
        val whole = this.width * this.height
        val pixels = if (width * height > whole / 4) whole else whole / 4
        return Bitmap.createBitmap(this.width, (pixels + this.width - 1) / this.width, Bitmap.Config.ARGB_8888).apply {
            reconfigure(width, height, Bitmap.Config.ARGB_8888)
        }
    }

    companion object {
        private const val TAG = "VeraSigns"
        /** Lines libass has before those that are over go */
        private const val LINES = 400
        private const val SLACK_MS = 1000L
        /** No line shows then */
        private const val NEVER = -86_400_000L
        private const val BUSY_MS = 8L
        /** Longer than a frame takes at 24 a second */
        private const val LOST_MS = 60L
        private const val GLYPHS = 4000
        private const val PICTURES_MB = 48
        private var ready = false

        /** Null where libass isn't used: signs are drawn in a simpler way ([VeraSubtitleLayer]) */
        fun create(context: Context, files: VeraSignLines, delayMs: (timeMs: Long) -> Long): VeraSignStage? {
            // (its Kotlin side leaves three references behind for each piece of a frame, and Android 7 ends an app at 512)
            if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return null
            return VeraSignStage(context.applicationContext, files, delayMs)
        }

        /** Very old MKV files leave out what a line's columns are, and libass then takes none of them */
        internal fun withColumns(head: String): String =
            if (COLUMNS.containsMatchIn(head)) head
            else head.trimEnd() + "\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n"
        private val COLUMNS = Regex("""\[Events]\s*(?:[;!].*\s+)*Format\s*:""", RegexOption.IGNORE_CASE)

        /**
         * Where libass finds fonts a file asks for but doesn't bring: the device's, and the app's. Few of the usual names from
         * Windows are on Android, so those get one that looks like them.
         */
        @Synchronized
        private fun settings(context: Context) {
            if (ready) return
            val own = File(context.filesDir, "subtitle-fonts").apply { mkdirs() }
            for ((name, id) in listOf("inter_400" to R.font.inter_400, "inter_500" to R.font.inter_500, "inter_600" to R.font.inter_600, "inter_700" to R.font.inter_700)) {
                val file = File(own, "$name.ttf")
                if (!file.exists()) {
                    // (whole or not at all)
                    val part = File(own, "$name.part")
                    context.resources.openRawResource(id).use { from -> part.outputStream().use(from::copyTo) }
                    if (!part.renameTo(file)) throw IOException("$part can't become $file")
                }
            }
            fun alias(names: List<String>, use: List<String>) = names.joinToString("") { name ->
                "<match target=\"pattern\"><test name=\"family\" compare=\"eq\" ignore-blanks=\"true\"><string>$name</string></test>" +
                    use.joinToString("", "<edit name=\"family\" mode=\"append\" binding=\"same\">", "</edit>") { "<string>$it</string>" } + "</match>"
            }
            val conf = File(context.filesDir, "subtitle-fonts.conf")
            conf.writeText(
                "<?xml version=\"1.0\"?><!DOCTYPE fontconfig SYSTEM \"fonts.dtd\"><fontconfig>" +
                    "<dir>${own.path}</dir><dir>/system/fonts</dir><dir>/product/fonts</dir>" +
                    "<cachedir>${File(context.cacheDir, "subtitle-fonts").path}</cachedir>" +
                    alias(SERIF, listOf("Noto Serif")) + alias(MONO, listOf("Droid Sans Mono", "Cutive Mono")) + alias(SANS, listOf("Inter")) +
                    "</fontconfig>",
            )
            Os.setenv("FONTCONFIG_FILE", conf.path, true)
            ready = true
        }

        private val SERIF = listOf(
            "Times New Roman", "Times", "Georgia", "Garamond", "Cambria", "Palatino Linotype", "Book Antiqua", "Constantia", "Baskerville Old Face", "serif",
        )
        private val MONO = listOf("Courier New", "Consolas", "Lucida Console", "monospace")
        private val SANS = listOf(
            "Arial", "Helvetica", "Trebuchet MS", "Verdana", "Tahoma", "Calibri", "Segoe UI", "Open Sans", "Franklin Gothic Medium", "Gill Sans MT", "Century Gothic",
            "sans-serif",
        )
    }
}
