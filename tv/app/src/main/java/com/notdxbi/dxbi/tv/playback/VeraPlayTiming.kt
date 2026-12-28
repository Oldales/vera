package com.notdxbi.dxbi.tv.playback

import android.content.Context
import android.os.SystemClock
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import com.notdxbi.dxbi.tv.diagnostics.veraDay

/**
 * REV 104: how long a play takes, step by step, from the tap to the first picture (a TV has no taps to time from, only
 * its next episodes).
 *
 *  tap     Play / Resume on a title page, a Continue Watching card, or a direct Play (Home's billboard)
 *  pick    the stream chosen (Just press Play's pick, or the viewer's in the list: then not timed from the tap)
 *  link    the stream's link checked, the page asked to play it
 *  page    the page handed the stream to the app (Bridge.play)
 *  open    the player built and opening the stream (VeraPlayback.started)
 *  frame   the first picture
 *
 * The next episode is timed from the close of the one before ([nextClosed]) to its first picture, as from=next, or
 * from=next-prepared when the page had it ready (next-prepared.js):
 *
 *  page     the page heard of the close
 *  payload  the page saved that one's place, found and checked the next and handed it over (Bridge.play)
 *  open     its player built and opening the stream
 *  ttfb     that stream's first byte (within frame)
 *  frame    the first picture
 *
 * Each play is written to logcat ("VeraTiming"), and kept for the day (no titles) so the day's
 * "Streamed playbacks" entry in the problem log carries the medians.
 */
object VeraPlayTiming {
    private const val TAG = "VeraTiming"
    // (a tap more than this before the page hands a stream over isn't this play's: Up next, a retry, a stream switch)
    private const val TAP_FRESH_MS = 90_000L

    private var source = ""
    private var tapAt = 0L
    private var pickAt = 0L
    private var linkAt = 0L
    private var pageAt = 0L
    private var openAt = 0L
    private var manual = false
    private var resumed = false
    // (Play Next: when the player before closed, and what the page took from hearing of it, -1 when it didn't say)
    private var closedAt = 0L
    private var pageMs = -1L
    // (which hand-over the times are for: a player closing only clears its own; one that failed over to the page's
    // spare stream keeps them, the wait for that one being this play's)
    private var handOver = 0
    private var failedOver = 0
    // (the clock: a test's own)
    internal var clock: () -> Long = { SystemClock.elapsedRealtime() }

    @Synchronized
    fun tap(from: String) {
        clear()
        source = from
        tapAt = clock()
    }

    /**
     * The title page's own Play, unless a tap is already counting: one just before, or a direct Play's (Home's
     * billboard), whose page can take longer than 5 s to load; that one counts until its stream is picked
     */
    @Synchronized
    fun tapIfIdle(from: String) {
        val age = clock() - tapAt
        if (tapAt > 0 && (age < 5_000 || (source == "direct" && pickAt == 0L && age < TAP_FRESH_MS))) return
        tap(from)
    }

    /**
     * A play that isn't timed (a torrent, HLS, a download, a cast, another app): what was counting for it is
     * dropped, so it doesn't run into the next play's times
     */
    @Synchronized
    fun untimed() = clear()

    /** The player of hand-over [which] (opened's) closed: had it no picture, its times go (the next play's aren't these) */
    @Synchronized
    fun ended(which: Int) {
        if (which != 0 && which == handOver && which != failedOver && pageAt != 0L) clear()
    }

    /** The player failed before its picture, and the page tries its spare stream: still this play (before [ended]) */
    @Synchronized
    fun failingOver() {
        if (pageAt != 0L) failedOver = handOver
    }

    @Synchronized
    fun picked(byViewer: Boolean) {
        // (a stream picked in a list opened without Play: timed from the pick)
        if (tapAt == 0L || clock() - tapAt > TAP_FRESH_MS) { if (!byViewer) return; tap("list") }
        pickAt = clock()
        manual = byViewer
    }

    @Synchronized
    fun linked() {
        if (tapAt == 0L) return
        linkAt = clock()
    }

    /** The player closed to go on to the next episode: its times run from here, whatever was counting before */
    @Synchronized
    fun nextClosed() {
        clear()
        closedAt = clock()
    }

    /** The page handed a stream to the app: [json] is native.play's (startMs > 0: it goes on from a saved place;
     *  veraNextMs: it is the next episode, and what the page took for it) */
    @Synchronized
    fun handedOver(json: String) {
        val now = clock()
        val play = try { JSONObject(json) } catch (_: Exception) { JSONObject() }
        if (tapAt > 0 && now - tapAt > TAP_FRESH_MS) clear()
        // (its spare stream, after the next episode's own failed, is still that wait; any other play isn't)
        val spare = failedOver != 0 && failedOver == handOver
        if (closedAt > 0 && (now - closedAt > TAP_FRESH_MS || !(play.has("veraNextMs") || spare))) clear()
        handOver++
        if (closedAt > 0) {
            source = if (play.optBoolean("veraNextPrepared")) "next-prepared" else "next"
            pageMs = play.optLong("veraNextMs", -1L)
        } else if (tapAt == 0L) source = "auto"
        resumed = play.optLong("startMs", 0L) > 0L
        pageAt = now
        openAt = 0L
    }

    /** The player opened the stream: which hand-over it is (0: none being timed), for [ended] */
    @Synchronized
    fun opened(): Int {
        if (pageAt == 0L) return 0
        openAt = clock()
        return handOver
    }

    /** The first picture: this play's times (logcat, and the day's samples) */
    @Synchronized
    fun firstFrame(context: Context, ttfbMs: Long?, network: String?) {
        val timed = finish(ttfbMs, network) ?: return
        Log.i(TAG, timed.line)
        runCatching { VeraPlayDay.add(context.applicationContext, timed.kind, timed.fromTap, timed.daily) }
    }

    /** One play's times: its logcat line, and the steps that count for the day */
    internal class Timed(val line: String, val kind: String, val fromTap: Boolean, val daily: Map<String, Long>)

    /** Ends the play that is counting, at its first picture (null: none is) */
    @Synchronized
    internal fun finish(ttfbMs: Long?, network: String?): Timed? {
        if (pageAt == 0L || openAt == 0L) return null
        val now = clock()
        val ttfb = ttfbMs?.takeIf { it >= 0 }
        if (closedAt > 0) return nextTimes(now, ttfb, network).also { clear() }
        val steps = linkedMapOf<String, Long>()
        val fromTap = tapAt > 0 && !manual
        if (fromTap && pickAt > 0) steps["pick"] = pickAt - tapAt
        if (pickAt > 0 && linkAt > 0) steps["link"] = linkAt - pickAt
        val before = if (linkAt > 0) linkAt else if (pickAt == 0L && tapAt > 0) tapAt else 0L
        if (before > 0) steps["page"] = pageAt - before
        steps["open"] = openAt - pageAt
        steps["frame"] = now - openAt
        if (fromTap) steps["total"] = now - tapAt
        ttfb?.let { steps["ttfb"] = it }
        val kind = if (resumed) "resume" else "play"
        val line = line(kind, network, steps)
        clear()
        return Timed(line, kind, fromTap, steps)
    }

    private fun line(kind: String, network: String?, steps: Map<String, Long>) =
        "$kind from=$source${if (manual) " (picked in list)" else ""} net=${network ?: "?"} " +
            steps.entries.joinToString(" ") { "${it.key}=${it.value}" }

    /** The next episode's times. The day's medians get only the steps that mean the same for any play: its "page" isn't a
     *  tap's, and its total no play's. */
    private fun nextTimes(now: Long, ttfb: Long?, network: String?): Timed {
        val steps = linkedMapOf<String, Long>()
        val handed = pageAt - closedAt
        if (pageMs >= 0) {
            val payload = pageMs.coerceAtMost(handed)
            steps["page"] = handed - payload
            steps["payload"] = payload
        } else steps["page"] = handed
        steps["open"] = openAt - pageAt
        ttfb?.let { steps["ttfb"] = it }
        steps["frame"] = now - openAt
        steps["total"] = now - closedAt
        val kind = if (resumed) "resume" else "play"
        return Timed(line(kind, network, steps), kind, false, steps.filterKeys { it == "open" || it == "ttfb" || it == "frame" })
    }

    /** What's counting, for tests: the tap's source and time, the pick's and the hand-over's */
    @Synchronized
    internal fun state() = "source=$source tap=$tapAt pick=$pickAt link=$linkAt page=$pageAt open=$openAt"

    private fun clear() {
        source = ""; tapAt = 0L; pickAt = 0L; linkAt = 0L; pageAt = 0L; openAt = 0L; manual = false; resumed = false
        closedAt = 0L; pageMs = -1L
    }
}

/**
 * The day's play times on this phone (no titles), for the day's entry in the problem log: medians of each step,
 * kept in the app's own preferences until the day changes.
 */
internal object VeraPlayDay {
    private const val PREFS = "vera-play-timing"
    private const val CAP = 200

    @Synchronized
    fun add(context: Context, kind: String, fromTap: Boolean, steps: Map<String, Long>) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val day = veraDay(System.currentTimeMillis())
        val all = runCatching { JSONObject(prefs.getString("samples", "{}") ?: "{}") }.getOrDefault(JSONObject())
        val today = if (all.optString("day") == day) all else JSONObject().put("day", day)
        fun push(key: String, value: Long) {
            val list = today.optJSONArray(key) ?: JSONArray().also { today.put(key, it) }
            if (list.length() < CAP) list.put(value.coerceIn(0, 600_000))
        }
        for ((step, ms) in steps) if (step != "total") push(step, ms)
        // (the whole wait, by what was pressed: a new play, or going on from where it stopped)
        if (fromTap) steps["total"]?.let { push(if (kind == "resume") "resume" else "play", it) }
        prefs.edit().putString("samples", today.toString()).apply()
    }

    /** The day's medians, as the problem log's names: playMs, resumeMs, pickMs… (empty: none timed that day) */
    @Synchronized
    fun medians(context: Context, day: String): Map<String, Int> {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val all = runCatching { JSONObject(prefs.getString("samples", "{}") ?: "{}") }.getOrDefault(JSONObject())
        if (all.optString("day") != day) return emptyMap()
        return veraPlayMedians(all)
    }
}

/** The medians of a day's samples ({"play": [ms…], "pick": […]…}), and how many plays and resumes were timed */
internal fun veraPlayMedians(samples: JSONObject): Map<String, Int> {
    val out = linkedMapOf<String, Int>()
    fun list(key: String): List<Long> = samples.optJSONArray(key)?.let { a -> (0 until a.length()).map { a.optLong(it) } }.orEmpty()
    fun median(values: List<Long>): Int? = values.sorted().takeIf { it.isNotEmpty() }?.let { s ->
        (if (s.size % 2 == 1) s[s.size / 2] else (s[s.size / 2 - 1] + s[s.size / 2]) / 2).toInt()
    }
    list("play").let { if (it.isNotEmpty()) { out["timedPlays"] = it.size; out["playMs"] = median(it)!! } }
    list("resume").let { if (it.isNotEmpty()) { out["timedResumes"] = it.size; out["resumeMs"] = median(it)!! } }
    for (step in listOf("pick", "link", "page", "open", "frame", "ttfb")) median(list(step))?.let { out[step + "Ms"] = it }
    (list("play") + list("resume")).maxOrNull()?.let { out["slowestMs"] = it.toInt() }
    return out
}
