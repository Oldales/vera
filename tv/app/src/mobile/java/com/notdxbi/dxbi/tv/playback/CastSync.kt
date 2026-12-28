package com.notdxbi.dxbi.tv.playback

import android.content.Context
import android.net.ConnectivityManager
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.PowerManager
import android.os.Process
import android.os.SystemClock
import android.util.Log
import java.io.IOException
import kotlin.math.abs

/**
 * Vera: subtitles that sync themselves while a TV plays the video. The phone reads the video's sound from its link itself
 * ([CastEars], as little of it as [SyncHearing] needs), [SyncDirector] says what should show, as in the phone's player, and the
 * [CastRun] has the TV show that. How it works and what it costs: `tv/README.md`.
 */
class CastSync(
    private val app: Context, private val url: String, private val agent: String, private val guard: VeraMediaGuard,
    /** Its sound can be read from the link: it isn't one of parts */
    private val file: Boolean,
    private val source: CastSubtitleSource, private val prefs: VeraPlayerPrefs, private val languages: List<String>,
    private val say: (String) -> Unit,
) {
    // ---- The viewer's side (main thread)

    private val main = Handler(Looper.getMainLooper())
    private var run: CastRun? = null
    /** Counts what the viewer did, so that an answer from before it is dropped */
    private var turn = 0
    private fun tell(what: () -> Unit) {
        val turn = ++this.turn
        work.post {
            heard = turn
            what()
            last = null
        }
    }
    private var asked: String? = null
    private var others: List<String> = emptyList()
    private var picked = false
    private var comesHeld = false
    private var toldOf: String? = null
    /** When the video last began, was moved or loaded: that it waits then is nothing the phone does */
    private var movedMs = 0L
    private var waited = false

    /** How it begins */
    val first get() = CastAutoSync(prefs.autoSync)

    /** [held]: the viewer had moved the lines by then, and that stays theirs */
    fun begin(run: CastRun, held: Boolean) {
        this.run = run
        comesHeld = held
        work.post(go)
    }

    /** The viewer chooses a subtitle, maybe the one that shows, or tries it once more */
    fun pick() {
        turn++
        picked = true
    }

    /** − or + */
    fun press() {
        val run = run?.takeIf { it.state.sync?.on == true && it.state.choice.subtitle != null } ?: return
        tell { director.press() }
        run.sync(CastAutoSync(true, SyncSays.HELD))
    }

    /** Reset */
    fun again() {
        val run = run?.takeIf { it.state.sync?.on == true } ?: return
        tell { director.again() }
        run.sync(CastAutoSync(true))
    }

    fun turn(on: Boolean) {
        prefs.autoSync = on
        asked = null
        tell { director.off() }
        run?.sync(CastAutoSync(on))
    }

    /** Something changed on the TV, or was asked of it */
    fun look(state: CastSessionState) {
        val now = SystemClock.elapsedRealtime()
        val ui = state.ui(null)
        if (!state.seen || state.seekAsked) movedMs = now
        val waits = ui.playback == CastUiState.Playback.BUFFERING
        if (waits && !waited && now - movedMs > SETTLES_MS && now - readMs < SETTLES_MS) stalls++
        waited = waits
        val plays = ui.playback == CastUiState.Playback.PLAYING && !ui.standsStill && state.seen && !state.reconnecting
        // (one that was asked for plays only once the phone has it)
        val sound = if (state.soundAsked) view.sound else ui.audio.firstOrNull { it.chosen }?.id
        view = View(state.sync?.on == true, ui.positionMs, ui.positionAtMs, plays, ui.speed, sound)
        if (state.sync?.on != true) return
        val file = state.choice.subtitle
        val language = state.subtitles.firstOrNull { it.url == file }?.language
        val others = state.subtitles.filter { it.url != file && sameTongue(it.language, language) }.map { it.url }.distinct()
        val new = file != asked
        if (!new && !picked && others == this.others) return
        val chosen = (new || picked) && state.picked
        asked = file
        this.others = others
        picked = false
        if (new) toldOf = null
        // (from the phone's player, or from before Vera was closed: it can be another file by then)
        val began = state.choice.fit
        val held = new && (comesHeld || state.choice.offsetMs != 0L)
        comesHeld = false
        tell {
            if (file == null) director.off()
            else {
                director.show(file, chosen, others, began?.timing ?: SyncTiming.OWN, began?.file ?: file)
                if (failed.remove(file)) again[file] = 0
            }
            if (held) director.press()
        }
    }

    private fun take(turn: Int, asked: String, state: SyncState, says: SyncSays, found: Boolean, certain: Boolean) {
        val run = run ?: return
        if (turn != this.turn || asked != this.asked || run.state.sync?.on != true) return
        // (no reload on top of a TV that waits for the video)
        val there = if (state.held || !found || stalls >= STALLS) null else run.fit(asked, CastFit(state.file, state.timing), certain && view.plays)
        val fits = says == SyncSays.FITS || says == SyncSays.SWITCHED
        run.sync(CastAutoSync(true, when {
            there == CastRun.Fits.REFUSED -> SyncSays.REFUSED
            // (found, but not on the TV yet)
            there == CastRun.Fits.WAITS && fits -> SyncSays.LISTENING
            else -> says
        }))
        if (state.told && toldOf != state.file) {
            toldOf = state.file
            say("These subtitles don't seem to match this video")
        }
    }

    fun release() {
        run = null
        main.removeCallbacksAndMessages(null)
        closed = true
        ears?.close()
        work.removeCallbacksAndMessages(null)
        work.post {
            ears?.release()
            ears = null
            awake(false)
            thread.quitSafely()
        }
    }

    // ---- The listener's side (a thread of its own)

    /** Where the video is, and whether it moves */
    private class View(val on: Boolean, val placeMs: Long, val atMs: Long, val plays: Boolean, val speed: Double, val sound: String?) {
        fun nowS() = (if (plays) placeMs + (SystemClock.elapsedRealtime() - atMs).coerceAtLeast(0) * speed else placeMs.toDouble()) / 1000
    }

    @Volatile private var view = View(false, 0, 0, false, 1.0, null)
    @Volatile private var closed = false
    @Volatile private var ears: CastEars? = null
    /** When the phone last read from the link, and how often the TV waited for the video then */
    @Volatile private var readMs = 0L
    @Volatile private var stalls = 0

    private val thread = HandlerThread("VeraCastSync", Process.THREAD_PRIORITY_BACKGROUND).apply { start() }
    private val work = Handler(thread.looper)
    private val director = SyncDirector()
    private val hearing = SyncHearing { director.look()!! }
    /** The file [hearing] goes by */
    private var hears: String? = null
    /** Pieces without anything to hear */
    private val silent = HashSet<Int>()
    /** Files that couldn't be had, and when they're asked for once more */
    private val again = HashMap<String, Long>()
    /** Files that couldn't be had then either, until the viewer asks for them */
    private val failed = HashSet<String>()
    private var last: Any? = null
    private var piece = -1
    /** At how many pieces in a row the timing was sure, and the same */
    private var row = 0
    private var before: SyncState? = null
    private var broken = 0
    private var deaf = !file
    /** The sound the TV plays, when that was last looked at */
    private var wants: String? = null

    private val go = object : Runnable {
        override fun run() {
            if (closed) return
            val wait = step()
            if (!closed) work.postDelayed(this, wait)
        }
    }
    /** What the viewer did up to this [turn] is known here */
    private var heard = 0

    private fun step(): Long {
        val view = view
        val asked = director.state
        if (!view.on || asked == null) {
            awake(false)
            return IDLE_MS
        }
        listenTo(view.sound)
        val metered = (app.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager).isActiveNetworkMetered
        if (!metered) fetch()
        val now = view.nowS()
        follow(now)
        val state = director.state!!
        if (hears != state.file) {
            hears = state.file
            hearing.again()
        }
        val counted = metered && !deaf
        val busy = stalls >= STALLS
        answer(state, if (counted) SyncSays.COUNTED else if (busy) SyncSays.BUSY else null)
        val listens = view.plays && !deaf && !counted && !busy && !state.held && !state.told
        awake(listens && (director.follows || director.waits))
        return if (listens && director.follows) listen(now) else IDLE_MS
    }

    /** Another sound plays: from here on that one is heard, as in the phone's player. What was heard so far still says where the lines go. */
    private fun listenTo(id: String?) {
        if (id == null || id == wants) return
        wants = id
        if (!file || ears?.sound == id) return
        drop()
        silent.clear()
        broken = 0
        deaf = false
    }

    private fun drop() {
        ears?.close()
        ears?.release()
        ears = null
    }

    /** Hears one more piece, and says how long to wait for the next: twice as fast as the video plays is enough */
    private fun listen(now: Double): Long {
        val began = SystemClock.elapsedRealtime()
        try {
            val ears = ears ?: CastEars.of(url, agent, guard, SyncSpeech(app.assets.open("speech.bin").use { it.readBytes() })) { number, levels -> director.sound.hear(number, levels) }.also {
                this.ears = it
                if (closed) it.close()
                readMs = began
                if (!it.open(view.sound, languages)) {
                    Log.w(TAG, "nothing to listen to")
                    drop()
                    deaf = true
                    return 0
                }
            }
            val number = hearing.next((now / SyncEar.PIECE_S).toInt(), ears.pieces) { director.sound.knows(it) || it in silent } ?: return IDLE_MS
            readMs = began
            if (!ears.hear(number)) silent += number
            readMs = SystemClock.elapsedRealtime()
            broken = 0
            return (EACH_MS - (readMs - began)).coerceAtLeast(0)
        } catch (e: Exception) { // (Media3's readers and decoders throw kinds of their own; without sound the subtitles stay as they are)
            if (closed) return IDLE_MS
            broken++
            Log.w(TAG, "the sound can't be read ($broken): ${e.javaClass.simpleName}")
            drop()
            if (e is VeraMediaGuard.Blocked || broken >= BROKEN) deaf = true
            return if (e is IOException) AGAIN_MS else IDLE_MS
        }
    }

    private fun follow(now: Double) {
        val by = listOf((now / SyncEar.PIECE_S).toInt(), director.sound.pieces, director.state, director.waits)
        if (by == last) return
        director.step(now)
        last = listOf(by[0], by[1], director.state, by[3])
        val here = by[0] as Int
        val state = director.state!!
        val same = before.let { it != null && it.file == state.file && abs(it.timing.at(now) - state.timing.at(now)) <= SAME_S }
        // (within one piece another timing can come of what was heard since: that one isn't certain yet)
        if (here == piece && same) return
        piece = here
        row = if (!director.certain) 0 else if (same) row + 1 else 1
        before = state
    }

    private fun answer(state: SyncState, why: SyncSays?) {
        val turn = heard
        val asked = director.asked
        val found = director.found
        val certain = row >= CERTAIN
        val says = SyncSays.of(state, asked, deaf, director.waits, director.follows, found)
        val instead = why?.takeIf { says == SyncSays.LISTENING || says == SyncSays.FITS || says == SyncSays.SWITCHED }
        // (what it says is off does nothing either)
        main.post { take(turn, asked, state, instead ?: says, found && why == null, certain) }
    }

    private fun fetch() {
        val now = SystemClock.elapsedRealtime()
        val due = again.filterValues { it <= now }.keys.toList()
        for (name in director.wanted() + due) {
            if (closed) return
            val lines = source.read(name)?.let { SyncFile(CastVtt.spoken(it)) }
            if (lines == null && name !in due) again[name] = now + REFETCH_MS
            else {
                again -= name
                if (lines == null) failed += name
                director.fetched(name, lines)
            }
        }
    }

    // (a phone with its screen off sleeps, and then nobody moves the subtitles)
    private val wake = (app.getSystemService(Context.POWER_SERVICE) as PowerManager)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "vera:cast-sync").apply { setReferenceCounted(false) }
    private fun awake(on: Boolean) {
        if (on) wake.acquire(AWAKE_MS) else if (wake.isHeld) wake.release()
    }

    private companion object {
        const val TAG = "VeraCastSync"
        const val IDLE_MS = 1_000L
        const val EACH_MS = SyncEar.PIECE_S * 1_000L / 2
        const val AGAIN_MS = 10_000L
        /** Longer than the phone's server keeps saying no by itself */
        const val REFETCH_MS = 15_000L
        const val AWAKE_MS = 60_000L
        const val SETTLES_MS = 15_000L
        /** The TV waited for the video this often while the phone read it too */
        const val STALLS = 2
        const val BROKEN = 3
        const val CERTAIN = 3
        const val SAME_S = 0.5
    }
}
