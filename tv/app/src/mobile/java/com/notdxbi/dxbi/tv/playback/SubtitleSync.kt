package com.notdxbi.dxbi.tv.playback

import android.content.Context
import android.os.Handler
import android.os.HandlerThread
import android.os.Looper
import android.os.Process
import android.util.Log
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.Player
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.CastFfmpegDecoder
import androidx.media3.exoplayer.ExoPlayer
import com.notdxbi.dxbi.tv.PlayerHost
import com.notdxbi.dxbi.tv.SubtitleFile
import java.util.concurrent.Executors
import java.util.concurrent.RejectedExecutionException
import kotlin.math.roundToLong

/**
 * Vera: subtitles that sync themselves, in the phone's player. It hears the sound the player has loaded ([VeraSoundListener]),
 * finds the speech in it on a thread of its own ([SyncEar]) and lets [SyncDirector] say which file should show and at what
 * timing; the player then shows that without stopping ([VeraSubtitleLead]). How it works: `tv/README.md`.
 *
 * Only for subtitles from an addon or next to the stream: a video's own are right already.
 * [tvDelayMs]: the timing they had on the TV the video comes back from, if it does.
 */
@OptIn(UnstableApi::class)
class SubtitleSync(
    private val context: Context, private val host: PlayerHost, private val prefs: VeraPlayerPrefs, tvDelayMs: Long?,
) : VeraSoundListener {
    // ---- The viewer's side (main thread)

    /** What the menu shows */
    var says by mutableStateOf(SyncSays.OFF)
        private set
    /** The file that shows instead of the one the player reads, by id */
    var shows by mutableStateOf<String?>(null)
        private set
    var on by mutableStateOf(prefs.autoSync)
        private set
    /** There's an addon's subtitle to sync */
    var possible by mutableStateOf(false)
        private set

    private val main = Handler(Looper.getMainLooper())
    private var exo: ExoPlayer? = null
    /** Counts what the viewer did, so that an answer from before it is dropped */
    private var turn = 0
    private var picked: String? = null
    /** The file the viewer picked last, or had on the TV: never swapped, also after Auto-sync was off for a while */
    private var kept: String? = null
    private var asked: SubtitleFile? = null
    /** The timing [asked] began with */
    private var began = SyncTiming.OWN
    private var lead: VeraSubtitleLead? = null
    /** What [lead] was when [asked] last showed: subtitles can be off for a while, or the video's own on */
    private var showed: VeraSubtitleLead? = null
    private var toldOf: String? = null
    private var fromTvMs = tvDelayMs
    /** How long it has played without a sound coming in */
    private var quiet = 0

    private val tick = object : Runnable {
        override fun run() {
            look()
            main.postDelayed(this, TICK_MS)
        }
    }
    private val moves = object : Player.Listener {
        override fun onTracksChanged(tracks: androidx.media3.common.Tracks) = look()
        override fun onPositionDiscontinuity(old: Player.PositionInfo, new: Player.PositionInfo, reason: Int) = look()
    }

    /** Vera's own timing of what shows, for a TV to go on with */
    val timing get() = lead?.let { SyncTiming(it.speed, it.shift) } ?: SyncTiming.OWN

    fun start(player: ExoPlayer) {
        exo = player
        player.addListener(moves)
        main.post(tick)
    }

    /** The viewer tapped this one in the menu ([trackId] as the player has it) */
    fun pick(trackId: String?) {
        turn++
        picked = trackId?.let(::fileId)
        main.post(::look)
    }

    /** Whether the subtitle with this id is the one on screen; null when that's the one the player reads */
    fun shows(trackId: String?): Boolean? = shows?.let { it == trackId?.let(::fileId) }

    /** − and +: how much later they show now */
    fun shift(byMs: Long): Long {
        if (byMs != 0L && on && possible) {
            turn++
            says = SyncSays.HELD
            work.post { director.press() }
        }
        return host.shiftSubtitles(byMs)
    }

    /** Reset */
    fun again() {
        turn++
        // (a TV's timing is still the player's own delay while the file is on its way)
        host.delaySubtitles(if (on && possible && lead == null) (-began.shift * 1000).roundToLong() else 0)
        if (!on) return
        work.post { director.again(); last = null }
        look()
    }

    fun turn(on: Boolean) {
        this.on = on
        prefs.autoSync = on
        turn++
        if (on) {
            // (from a TV, with this off so far: what it has now is what it goes on with)
            if (fromTvMs != null) fromTvMs = host.shiftSubtitles(0) else host.delaySubtitles(0)
        } else {
            // (as the file has it)
            val file = own
            lead?.let { was -> lead(if (file != null) VeraSubtitleLead(was.track, asked?.id ?: was.id, file, 1.0, 0.0) else null) }
            says = SyncSays.OFF
            work.post { director.off(); last = null }
        }
        asked = asked?.takeIf { on }
        look()
    }

    private fun lead(new: VeraSubtitleLead?) {
        lead = new
        if (new != null) showed = new
        shows = new?.id?.takeIf { it != asked?.id }
        host.lead(new)
    }

    /** The player's own file, once it's read here */
    private var own: VeraSubtitleFile? = null

    /** A borrowed sound is laid over the video's own, which the player says is on ([BorrowedAudio.mixed]) */
    var mixed: () -> Boolean = { false }
    fun tracksChanged() = look()

    private fun look() {
        val exo = exo ?: return
        playing = if (mixed()) BorrowTrack.ID else exo.currentTracks.groups.firstOrNull { it.type == C.TRACK_TYPE_AUDIO && it.isSelected }?.let { group ->
            (0 until group.length).firstOrNull(group::isTrackSelected)?.let {
                val raw = group.getTrackFormat(it).id.orEmpty().removePrefix(OWN)
                if (VeraStandbySlots.isBorrowSlot(raw)) BorrowTrack.ID else raw
            }
        }
        val turnedOn = host.subtitleFileOn()
        possible = turnedOn != null
        listens = on && (turnedOn != null || !begun)
        if (turnedOn == null) {
            // (after a jump back, one that was in time before shows in time again; nothing is worked out for it)
            val replayed = host.subtitleFileReplayed()
            val had = showed
            if (replayed != null && had != null && replayed.second.id == asked?.id) {
                if (lead?.track != replayed.first) lead(VeraSubtitleLead(replayed.first, had.id, had.file, had.speed, had.shift))
                return
            }
            // (off, or the video's own)
            if (lead != null) lead(null)
            return
        }
        val (track, file) = turnedOn
        val new = file.id != asked?.id
        // (as it was before subtitles were off, or the player gave the track another id)
        if (!new && lead?.track != track) (lead ?: showed)?.let { lead(VeraSubtitleLead(track, it.id, it.file, it.speed, it.shift)) }
        if (!on) {
            // (what turning it off left was for the file that was on then)
            if (lead?.isFor(track) == false) lead(null)
            return
        }
        val pick = picked == file.id
        if (pick) picked = null
        // (the first one can come from a TV: it stays the one, and the timing it had there is the player's delay until it's read here)
        val back = fromTvMs?.takeIf { new && !pick }
        if (new || pick) {
            began = if (back != null) SyncTiming(1.0, -back / 1000.0) else SyncTiming.OWN
            if (back == null) host.delaySubtitles(0)
            fromTvMs = null
        }
        asked = file
        if (new) {
            own = null
            showed = null
            lead(lead?.takeIf { it.id == file.id && it.track == track })
        }
        if (new || pick) says = SyncSays.LISTENING
        quiet = if (hears) 0 else if (exo.isPlaying) quiet + 1 else quiet
        val others = host.subtitleFiles().filter {
            it.id != file.id && it.url != file.url && !it.url.startsWith(BorrowSubtitleRules.SCHEME) && sameTongue(it.lang, file.lang)
        }.distinctBy { it.url }
        val at = exo.currentPosition / 1000.0
        val turn = turn
        val began = began
        val deaf = quiet * TICK_MS > DEAF_MS
        if (pick || back != null) kept = file.id
        val chosen = pick || new && file.id == kept
        work.post { direct(turn, at, file, others, chosen, began, deaf) }
    }

    /** What [direct] made of it */
    private class Answer(val state: SyncState, val asked: SubtitleFile, val file: VeraSubtitleFile?, val own: VeraSubtitleFile?, val says: SyncSays)

    private fun take(turn: Int, answer: Answer) {
        if (turn != this.turn || exo == null) return
        val (track, file) = host.subtitleFileOn() ?: return
        if (file.id != answer.asked.id) return
        val state = answer.state
        own = answer.own
        says = answer.says
        if (answer.file != null && !state.held) {
            val now = lead?.let { SyncShown(it.id, SyncTiming(it.speed, it.shift)) }
            val next = state.onScreen(file.id, now)
            if (next != null && next != now) lead(VeraSubtitleLead(track, next.file, answer.file, next.timing.speed, next.timing.shift))
            // (what the viewer added is over, and a TV's timing is in the lead now)
            host.delaySubtitles(0)
        }
        if (state.told && toldOf != state.file) {
            toldOf = state.file
            host.flash("These subtitles don't seem to match this video", 4000)
        }
    }

    fun release() {
        main.removeCallbacksAndMessages(null)
        exo?.removeListener(moves)
        exo = null
        listens = false
        fetching.shutdownNow()
        work.post {
            decoder?.release()
            decoder = null
            thread.quit()
        }
    }

    // ---- The listener's side (a thread of its own, which gives way to the video)

    private val thread = HandlerThread("VeraSync", Process.THREAD_PRIORITY_BACKGROUND).apply { start() }
    private val work = Handler(thread.looper)
    private val director = SyncDirector()
    /** The files that show or may be asked for again at any moment; of the others the director keeps the words only */
    private val files = HashMap<String, VeraSubtitleFile>()
    /** Those on their way to [files], and those that can't be had */
    private val coming = HashSet<String>()
    private val gone = HashSet<String>()
    /** What the last step went by: the same again would say the same */
    private var last: Any? = null

    private fun direct(turn: Int, at: Double, asked: SubtitleFile, others: List<SubtitleFile>, chosen: Boolean, began: SyncTiming, deaf: Boolean) {
        director.show(asked.id, chosen, others.map { it.id }, began)
        val all = others + asked
        for (id in director.wanted()) if (id != asked.id) all.firstOrNull { it.id == id }?.let(::fetch)
        if (chosen) gone -= asked.id
        need(asked)
        val by = listOf((at / SyncEar.PIECE_S).toInt(), director.sound.pieces, files.size, director.state)
        if (by != last) director.step(at)
        last = listOf(by[0], by[1], by[2], director.state)
        begun = director.sound.pieces >= BEGUN
        val state = director.state ?: return
        files.keys.retainAll(setOf(asked.id, state.file))
        all.firstOrNull { it.id == state.file }?.let(::need)
        val waits = director.waits || state.file != asked.id && state.file !in files
        val says = SyncSays.of(state, asked.id, deaf || broken >= BROKEN, waits, director.follows, director.found)
        val answer = Answer(state, asked, files[state.file], files[asked.id], says)
        main.post { take(turn, answer) }
    }

    private val fetching = Executors.newSingleThreadExecutor { Thread(it, "vera-sync-files") }

    /** This one is to show */
    private fun need(file: SubtitleFile) {
        if (file.id !in files && file.id !in gone && coming.add(file.id)) fetch(file)
    }

    private fun fetch(file: SubtitleFile, again: Boolean = true) {
        val shows = file.id in coming
        val job = Runnable {
            var read: VeraSubtitleFile? = null
            var lines: SyncFile? = null
            try {
                read = host.readSubtitles(file, shows)
                lines = read?.spoken()?.map { (from, to, text) -> SyncLine(from, to, text) }?.let(::SyncFile)
            } catch (e: RuntimeException) { // (a file nobody has tried before: it counts as one that can't be had)
                Log.w(TAG, "subtitles make no sense", e)
            }
            work.post {
                if (lines == null && again) work.postDelayed({ fetch(file, again = false) }, RETRY_MS)
                else {
                    if (shows) {
                        coming -= file.id
                        if (lines != null) files[file.id] = read!! else gone += file.id
                    }
                    // (what was read to show has the words too)
                    if (lines != null || file.id !in files) director.fetched(file.id, lines)
                    last = null
                }
            }
        }
        try {
            fetching.execute(job)
        } catch (e: RejectedExecutionException) { // (the player closed just now)
            Log.d(TAG, "closed: no more files")
        }
    }

    // ---- The sound

    private class Sample(val track: String, val format: Format, val timeUs: Long, val data: ByteArray)

    /** The sound track that plays, by the file's own id; null until it's known */
    @Volatile private var playing: String? = null
    @Volatile private var listens = on
    /** Enough of the video's start was heard to go by, should subtitles be turned on later */
    @Volatile private var begun = false
    @Volatile private var hears = false

    private val queue = ArrayDeque<Sample?>()
    private var held = 0
    private var full = false
    private var draining = false
    private val most = minOf(MOST, (Runtime.getRuntime().maxMemory() / 16).toInt())

    override fun wants(id: String): Boolean = listens && playing.let { it == null || it == id }

    override fun sound(id: String, format: Format, timeUs: Long, data: ByteArray) = add(Sample(id, format, timeUs, data))

    override fun jumped() = add(null)

    private fun add(sample: Sample?): Unit = synchronized(queue) {
        if (!listens) return
        // (too much at once: a hole in what's heard, rather than a video that waits)
        full = held > if (full) most / 2 else most
        if (full && sample != null) return
        queue += sample
        held += sample?.data?.size ?: 0
        if (!draining) {
            draining = true
            work.post(drain)
        }
    }

    private val drain = object : Runnable {
        override fun run() {
            val playing = playing
            if (playing == null) {
                work.postDelayed(this, TICK_MS)
                return
            }
            repeat(AT_ONCE) {
                val sample = synchronized(queue) {
                    if (queue.isEmpty()) {
                        draining = false
                        return
                    }
                    queue.removeFirst().also { held -= it?.data?.size ?: 0 }
                }
                if (sample == null) {
                    decoder?.reset()
                    ear?.jump()
                } else if (sample.track == playing) hear(sample)
            }
            work.post(this)
        }
    }

    private var decoder: CastFfmpegDecoder? = null
    private var decodes: Format? = null
    private var ear: SyncEar? = null
    private var broken = 0

    private fun hear(sample: Sample) {
        if (broken >= BROKEN) return
        try {
            if (decodes != sample.format) {
                decoder?.release()
                decoder = null
                decodes = sample.format
                if (!CastFfmpegDecoder.plays(sample.format.sampleMimeType)) {
                    Log.w(TAG, "no decoder for ${sample.format.sampleMimeType}")
                    broken = BROKEN
                    return
                }
                decoder = CastFfmpegDecoder(sample.format)
            }
            val decoder = decoder ?: return
            val ear = ear ?: SyncEar(SyncSpeech(context.assets.open("speech.bin").use { it.readBytes() })) { number, levels -> director.sound.hear(number, levels) }.also { ear = it }
            decoder.put(sample.timeUs, sample.data)
            while (true) {
                ear.put(decoder.take() ?: break)
                hears = true
            }
        } catch (e: Exception) { // (Media3's decoders throw kinds of their own; without sound the subtitles stay as they are)
            broken++
            Log.w(TAG, "the sound can't be read ($broken)", e)
            decoder?.release()
            decoder = null
            decodes = null
        } catch (e: OutOfMemoryError) { // (the film comes first: not again for this one)
            broken = BROKEN
            Log.w(TAG, "no memory to read the sound")
            decoder?.release()
            decoder = null
            decodes = null
        }
    }

    private companion object {
        const val TAG = "VeraSync"
        /** What the player puts before a file's id, once it has it next to the video */
        val PLACE = Regex("^\\d+:(?=(stream|addon|copy):)")
        fun fileId(trackId: String) = trackId.replace(PLACE, "")
        /** Media3 puts this before the ids of a video's own tracks when it has subtitle files next to it */
        const val OWN = "0:"
        const val TICK_MS = 500L
        const val DEAF_MS = 30_000L
        const val RETRY_MS = 15_000L
        /** A minute and a half of sound */
        const val BEGUN = 90 / SyncEar.PIECE_S
        const val MOST = 12 shl 20
        const val AT_ONCE = 32
        const val BROKEN = 3
    }
}

/** ([SyncRules.kt], with Android's own list of languages) */
fun sameTongue(a: String?, b: String?): Boolean = sameTongue(a, b, VeraSubtitles::sameLanguage)
