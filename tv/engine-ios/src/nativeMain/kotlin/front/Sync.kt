package front

import com.notdxbi.dxbi.tv.phone.objects
import com.notdxbi.dxbi.tv.playback.CastPcm
import com.notdxbi.dxbi.tv.playback.SyncDirector
import com.notdxbi.dxbi.tv.playback.SyncEar
import com.notdxbi.dxbi.tv.playback.SyncFile
import com.notdxbi.dxbi.tv.playback.SyncHearing
import com.notdxbi.dxbi.tv.playback.SyncSays
import com.notdxbi.dxbi.tv.playback.SyncSpeech
import com.notdxbi.dxbi.tv.playback.sameTongue
import org.json.JSONObject

/**
 * One video's subtitles that sync themselves, as the iPhone's player uses it (`ios/Dxbi/Player/SubtitleAutoSync.swift`): Android's
 * own listener and rules (`SyncDirector`, `SyncHearing`, `SyncEar`), as `CastSync.kt` puts them together, since here too the
 * sound is read from the video's link a second time. The player has the clock, the files and the sound; this says which file to
 * read, which piece of sound to get, and what should show.
 *
 * Made for one video and dropped with it. One thread at a time, never the main one: a look at the timing takes a while.
 *
 * [weights]: speech.bin. Throws when it isn't whole.
 */
class SyncFront(weights: ByteArray) {
    private val director = SyncDirector()
    private val hearing = SyncHearing { director.look()!! }
    /** The file [hearing] goes by */
    private var hears: String? = null
    /** Pieces that can't be had, or without anything to hear */
    private val silent = HashSet<Int>()
    private val ear = SyncEar(SyncSpeech(weights)) { number, levels -> director.sound.hear(number, levels) }
    /** What the last step went by: the same again would say the same */
    private var last: Any? = null

    /**
     * The player shows a file by the viewer's pick or by itself: `{"file", "picked", "lang", "spoken", "others": [{"file", "lang",
     * "spoken"}]}`. `spoken`: the language itself behind the tag, as the player tells languages apart ("" for a tag that names none)
     */
    fun show(args: String) {
        val o = JSONObject(args)
        val spoken = HashMap<String, String>()
        fun lang(of: JSONObject) = of.optString("lang").also { spoken[it] = of.optString("spoken") }
        val lang = lang(o)
        val others = o.optJSONArray("others").objects().filter { other ->
            sameTongue(lang(other), lang) { a, b -> spoken[a].orEmpty().let { it.isNotEmpty() && it == spoken[b] } }
        }
        director.show(o.optString("file"), o.optBoolean("picked"), others.map { it.optString("file") })
        last = null
    }

    /** Auto-sync is off, or none of these files shows */
    fun off() {
        director.off()
        last = null
    }

    /** − or + */
    fun press() {
        director.press()
        last = null
    }

    /** Reset */
    fun again() {
        director.again()
        last = null
    }

    /** The files to read now, each once */
    fun wanted(): List<String> = director.wanted()

    /** [text]: the file as it is, null when it can't be had */
    fun fetched(file: String, text: ByteArray?) {
        director.fetched(file, text?.let { SyncFile(SyncText.read(it)) })
        last = null
    }

    /**
     * The pieces of sound to get next, [SyncEar.PIECE_S] seconds each: the first, and how many in one go (`together` in the proof),
     * [most] at the most. Null: none for the moment. The video is at [now] seconds and has this many [pieces].
     */
    fun next(now: Double, pieces: Int, most: Int): IntRange? {
        val state = director.state ?: return null
        if (state.held || state.told || !director.follows) return null
        if (hears != state.file) {
            hears = state.file
            hearing.again()
        }
        fun done(piece: Int) = director.sound.knows(piece) || piece in silent
        val first = hearing.next((now / SyncEar.PIECE_S).toInt(), pieces, ::done) ?: return null
        val end = minOf(hearing.until, first + most)
        return first until ((first + 1 until end).firstOrNull(::done) ?: maxOf(end, first + 1))
    }

    /**
     * The sound of [pieces], which starts at [timeUs], somewhat before the first of them: [channels] samples for each moment (left,
     * right, centre, bass, the others). A piece there's nothing to hear at isn't asked for again.
     */
    fun hear(pieces: IntRange, timeUs: Long, rate: Int, channels: Int, samples: ShortArray) {
        ear.jump()
        ear.put(CastPcm(timeUs, rate, channels, samples))
        for (piece in pieces) if (!director.sound.knows(piece)) silent += piece
    }

    /** Another sound plays: what couldn't be heard in the one before may be in this one */
    fun afresh() { silent.clear() }

    /**
     * What should show with the video at [now] seconds, or null with Auto-sync off: `{"file", "speed", "shift", "held", "told", "says",
     * "words"}`. [deaf]: its sound can't be had. [why]: "COUNTED" or "BUSY" while the sound isn't got for that reason
     */
    fun step(now: Double, deaf: Boolean, why: String?): String? {
        if (director.state == null) return null
        val by = listOf((now / SyncEar.PIECE_S).toInt(), director.sound.pieces, director.state)
        if (by != last) director.step(now)
        last = listOf(by[0], by[1], director.state)
        val state = director.state!!
        val says = SyncSays.of(state, director.asked, deaf, director.waits, director.follows, director.found)
        val instead = why?.let(SyncSays::valueOf)?.takeIf { says == SyncSays.LISTENING || says == SyncSays.FITS || says == SyncSays.SWITCHED }
        return json(
            "file" to state.file, "speed" to state.timing.speed, "shift" to state.timing.shift, "held" to state.held, "told" to state.told,
            "says" to (instead ?: says).name, "words" to (instead ?: says).words,
        ).toString()
    }
}
