package com.notdxbi.dxbi.tv.diagnostics

import android.content.Context
import android.util.AtomicFile
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileNotFoundException
import java.util.UUID
import com.notdxbi.dxbi.tv.BuildConfigVersion
import com.notdxbi.dxbi.tv.playback.VeraPlayDay

internal object VeraCrashLog {
    private var installed = false
    // A queued write keeps its owner at the time of the failure. An unowned write can still be claimed by
    // the first sign-in while it waits for the disk.
    private class Owner(val account: String?) {
        var claimed: String? = null
    }
    @Volatile private var told = Owner(null)
    @Volatile private var generation = 0L
    // (one background thread for what isn't a crash: the player's thread doesn't wait on the disk, round 5 review)
    private val io by lazy {
        java.util.concurrent.Executors.newSingleThreadExecutor { task -> Thread(task, "vera-problem-log").apply { isDaemon = true } }
    }

    private fun file(context: Context) = AtomicFile(File(context.filesDir, "vera-native-problems.json"))
    private fun enabled(context: Context): Boolean {
        return runCatching {
            val raw = context.getSharedPreferences("plugin-settings", Context.MODE_PRIVATE).getString("dxbi", "{}")
            JSONObject(raw ?: "{}").optBoolean("veraProblemLog", false)
        }.getOrDefault(false)
    }

    @Synchronized
    fun saveSwitch(context: Context, save: () -> Unit) {
        save()
        if (!enabled(context)) {
            generation++
            try { clear(context) }
            catch (e: Exception) { Log.w("VeraCrashLog", "Could not clear diagnostics (${e.javaClass.simpleName})") }
        }
    }

    @Synchronized
    fun install(context: Context) {
        if (installed) return
        installed = true
        val previous = Thread.getDefaultUncaughtExceptionHandler()
        Thread.setDefaultUncaughtExceptionHandler { thread, error ->
            try {
                val site = error.stackTrace.take(25).hashCode()
                // (REV 67: where in Vera's or dx.bi's own code, innermost first; a hash alone couldn't be followed.
                // Best effort: nothing in collecting it may stop the crash being kept, REV 67 review)
                val where = try { veraCrashWhere(error) } catch (_: Throwable) { null }
                VeraExit.keep(context, error)
                record(context, "crash", "native", error.javaClass.simpleName, site, where = where)
            } catch (_: Throwable) {
                // (a diagnostic never replaces the crash it was about)
            } finally {
                previous?.uncaughtException(thread, error)
            }
        }
    }

    fun record(context: Context, kind: String, code: String, error: String? = null, errorCode: Int? = null,
               release: String? = null, streamKind: String? = null, attempt: String? = null,
               title: String? = null, position: Int? = null, length: Int? = null, where: String? = null,
               startedUnder: String? = null, stats: Map<String, Any>? = null) {
        val revision = generation
        if (!enabled(context)) return
        // (its account and time taken now, on the calling thread)
        val owner = told
        // (REV 67 review, round 4: a playback's title and place only under the account it was started for, checked
        // against this same snapshot of the owner the entry is filed under; none told yet, none kept)
        val ownTitle = startedUnder == null || (startedUnder.isNotEmpty() && (owner.claimed ?: owner.account) == startedUnder)
        // (REV 88: how a playback went, numbers and fixed words only; the page and the server check each again)
        val numbers = veraStats(stats)
        val more = if (ownTitle) VeraNativeMore(title?.takeIf { VERA_TITLE.matches(it) }, position?.takeIf { it in 0..86400 },
            length?.takeIf { it in 1..86400 }, where, numbers) else VeraNativeMore(where = where, stats = numbers)
        val now = System.currentTimeMillis()
        // (a crash is written before the process goes; anything else off the calling thread)
        if (kind == "crash") recordNow(context, kind, code, error, errorCode, release, streamKind, attempt, owner, now, revision, more)
        else {
            val app = context.applicationContext
            try { io.execute { recordNow(app, kind, code, error, errorCode, release, streamKind, attempt, owner, now, revision, more) } }
            catch (_: Exception) { recordNow(app, kind, code, error, errorCode, release, streamKind, attempt, owner, now, revision, more) }
        }
    }

    @Synchronized
    private fun recordNow(context: Context, kind: String, code: String, error: String?, errorCode: Int?,
                          release: String?, streamKind: String?, attempt: String?, owner: Owner, now: Long, revision: Long,
                          more: VeraNativeMore = VeraNativeMore()) {
        try {
            if (!enabled(context)) return
            if (revision != generation) return
            val staged = read(context)
            // (the release's name never reaches the file: only its traits, REV 65 review)
            val traits = release?.let(::veraNativeTraits)?.ifEmpty { null }
            val retry = attempt?.takeIf { Regex("^[g-z]{5}$").matches(it) }
            // (no account told yet in this process: the file's, which nothing has changed since it started)
            val account = owner.claimed ?: owner.account ?: staged.account
            // (REV 189: the version it happened on, so one staged before an update isn't counted against the next)
            val version = veraLogVersion(BuildConfigVersion.name(context))
            if (staged.record(kind, code, error, errorCode, now, traits, streamKind, retry, account, more, version)) {
                write(context, staged)
            }
        } catch (e: Exception) {
            Log.w("VeraCrashLog", "Could not store diagnostic (${e.javaClass.simpleName})")
        }
    }

    /**
     * REV 88: a streamed playback that showed a picture, added to the day's count on this phone ("5 playbacks, 212 min",
     * no titles), so the problem log's stalls can be read against how much was watched. One entry per day, account,
     * and app version, handed to the page once the day is over. It doesn't take one of the 24 places kept for problems.
     */
    fun tally(context: Context, playedSeconds: Int) {
        val revision = generation
        if (!enabled(context)) return
        val owner = told
        val now = System.currentTimeMillis()
        val app = context.applicationContext
        val work = Runnable {
            synchronized(this) {
                try {
                    if (!enabled(app) || revision != generation) return@Runnable
                    val staged = read(app)
                    val account = owner.claimed ?: owner.account ?: staged.account
                    // (REV 104: with the day's play times, medians from VeraPlayTiming)
                    val day = veraDay(now)
                    val timing = runCatching { VeraPlayDay.medians(app, day) }.getOrDefault(emptyMap())
                    val version = veraLogVersion(BuildConfigVersion.name(app))
                    if (staged.tally(account, day, playedSeconds.coerceIn(0, 86400), now, timing, version)) write(app, staged)
                } catch (e: Exception) {
                    Log.w("VeraCrashLog", "Could not count the playback (${e.javaClass.simpleName})")
                }
            }
        }
        try { io.execute(work) } catch (_: Exception) { work.run() }
    }

    /**
     * The account signed in now, as the page knows it (REV 65 review): what's recorded from here belongs to it, even
     * before the server has confirmed it (it may be unreachable). "" when signed out: those wait for the next sign-in.
     */
    @Synchronized
    fun current(context: Context, account: String) {
        try {
            val staged = read(context)
            val previous = told
            if (previous.account == null || (previous.account.isEmpty() && account.isNotEmpty())) {
                previous.claimed = if (previous.account == null) staged.account.ifEmpty { account } else account
            }
            if (previous.account != account) told = Owner(account)
            if (staged.claim(account)) write(context, staged)
        } catch (e: Exception) {
            Log.w("VeraCrashLog", "Could not note the account (${e.javaClass.simpleName})")
        }
    }

    /**
     * The account the page last reported, as kept in the file between launches ("" when none, signed out, or the
     * problem log was off then: the page reports "" with the switch off). Read before this launch's page reports
     * (REV 148: the TV's sign-in-again notice).
     */
    @Synchronized
    fun lastAccount(context: Context): String = try {
        read(context).account
    } catch (e: Exception) {
        Log.w("VeraCrashLog", "Could not read the last account (${e.javaClass.simpleName})")
        ""
    }

    @Synchronized
    fun pending(context: Context, account: String): String = try {
        if (account.isEmpty() || !enabled(context)) {
            clear(context)
            ""
        } else {
            val staged = read(context)
            val (active, changed) = staged.pending(account, System.currentTimeMillis(), veraDay(System.currentTimeMillis()))
            if (changed) write(context, staged)
            JSONArray(active.map(::json)).toString()
        }
    } catch (e: Exception) {
        Log.w("VeraCrashLog", "Could not read diagnostics (${e.javaClass.simpleName})")
        ""
    }

    // (all the ids the page has taken, in one write: one write each, with the page waiting, was slow on a TV stick)
    @Synchronized
    fun acknowledgeAll(context: Context, account: String, ids: List<String>) {
        try {
            val staged = read(context)
            var changed = false
            for (id in ids) changed = staged.acknowledge(account, id) || changed
            if (changed) write(context, staged)
        } catch (e: Exception) {
            Log.w("VeraCrashLog", "Could not acknowledge diagnostics (${e.javaClass.simpleName})")
        }
    }

    @Synchronized
    fun acknowledge(context: Context, account: String, id: String) {
        try {
            val staged = read(context)
            if (staged.acknowledge(account, id))
                write(context, staged)
        } catch (e: Exception) {
            Log.w("VeraCrashLog", "Could not acknowledge diagnostic (${e.javaClass.simpleName})")
        }
    }

    @Synchronized
    fun clear(context: Context) {
        val staged = read(context)
        if (staged.entries.isEmpty()) return
        staged.entries.clear()
        write(context, staged)
    }

    // A file that can't be read (cut short, an older or newer shape) is replaced with an empty one: left as it was,
    // every later failure was dropped on that device for good (round 5 review)
    private fun read(context: Context): VeraNativeQueue {
        val raw = try { file(context).readFully() } catch (_: FileNotFoundException) { return VeraNativeQueue() }
        return try {
            parse(raw.toString(Charsets.UTF_8))
        } catch (e: Exception) {
            Log.w("VeraCrashLog", "Unreadable diagnostics file replaced (${e.javaClass.simpleName})")
            file(context).delete()
            VeraNativeQueue()
        }
    }

    internal fun parse(text: String): VeraNativeQueue {
        if (text.startsWith("[")) {
            val legacy = JSONArray(text)
            return VeraNativeQueue(entries = MutableList(legacy.length()) { entry(legacy.getJSONObject(it)) })
        }
        val data = JSONObject(text)
        val queue = data.getJSONArray("entries")
        return VeraNativeQueue(data.optString("account"), MutableList(queue.length()) { entry(queue.getJSONObject(it)) })
    }

    private fun entry(row: JSONObject): VeraNativeEvent {
        val kind = row.getString("kind")
        // Legacy staged entries provide the same ID and timestamp. Use a fixed code
        // for those entries so the old free text never leaves this device.
        val code = row.optString("code", when (kind) {
            "crash" -> "native"
            "update" -> "failed"
            else -> "offered"
        })
        val at = row.getLong("at")
        return VeraNativeEvent(row.getString("id"), row.optString("account"), kind, code,
            row.optString("error").ifEmpty { null }, row.opt("errorCode") as? Int, row.optLong("firstAt", at),
            at, row.optInt("count", 1), row.optBoolean("sealed"),
            row.optString("traits").ifEmpty { null }, row.optString("streamKind").ifEmpty { null },
            row.optString("attempt").ifEmpty { null },
            VeraNativeMore(row.optString("title").ifEmpty { null }, row.opt("position") as? Int, row.opt("length") as? Int,
                row.optString("where").ifEmpty { null }, veraStats(row.optJSONObject("stats")?.let { o -> o.keys().asSequence().associateWith { o.get(it) } })),
            veraLogVersion(row.optString("version")))
    }

    internal fun json(event: VeraNativeEvent): JSONObject =
        JSONObject().put("id", event.id).put("account", event.account).put("kind", event.kind).put("code", event.code)
            .put("error", event.error).put("errorCode", event.errorCode).put("firstAt", event.firstAt)
            .put("at", event.at).put("count", event.count).put("sealed", event.sealed)
            .put("traits", event.traits).put("streamKind", event.streamKind).put("attempt", event.attempt)
            .put("title", event.more.title).put("position", event.more.position).put("length", event.more.length)
            .put("where", event.more.where).put("version", event.version)
            .put("stats", event.more.stats.takeIf { it.isNotEmpty() }?.let { JSONObject(it) })

    private fun write(context: Context, staged: VeraNativeQueue) {
        val file = file(context)
        val stream = file.startWrite()
        try {
            val data = JSONObject().put("account", staged.account).put("entries", JSONArray(staged.entries.map(::json)))
            stream.write(data.toString().toByteArray(Charsets.UTF_8))
            file.finishWrite(stream)
        } catch (error: Exception) {
            file.failWrite(stream)
            throw error
        }
    }
}

internal data class VeraNativeEvent(
    val id: String,
    var account: String,
    val kind: String,
    val code: String,
    val error: String?,
    val errorCode: Int?,
    val firstAt: Long,
    var at: Long,
    var count: Int = 1,
    var sealed: Boolean = false,
    // (a player entry: the release's traits ("hevc, dv"), never its name; its kind; a retry's attempt id)
    val traits: String? = null,
    val streamKind: String? = null,
    val attempt: String? = null,
    // (REV 67: the title and place a player entry was about; where a crash happened)
    val more: VeraNativeMore = VeraNativeMore(),
    // (REV 189: the app version it happened on, "2.38.18900"; none in a file an older build wrote)
    val version: String? = null,
)

/** REV 189: an app version as the problem log takes it (log-redact.js's veraLogVersion): a beta's or preview's base */
private val VERA_LOG_VERSION = Regex("^\\d{1,4}\\.\\d{1,4}\\.\\d{1,6}(?=$|[.-])")

internal fun veraLogVersion(name: String?): String? = name?.let { VERA_LOG_VERSION.find(it)?.value }

internal data class VeraNativeMore(
    val title: String? = null,
    val position: Int? = null,
    val length: Int? = null,
    val where: String? = null,
    // (REV 88: a playback's numbers and fixed words, vera/sync/log-redact.js's; a day's count)
    val stats: Map<String, Any> = emptyMap(),
)

/** REV 88: what a playback's numbers may be: a short name, a whole number or a short plain word (the page checks each) */
internal fun veraStats(raw: Map<String, Any?>?): Map<String, Any> =
    raw.orEmpty().entries.filter { (key, value) ->
        Regex("^[a-zA-Z]{1,24}$").matches(key) && when (value) {
            is Int -> true
            is String -> value.length <= 32 && Regex("^[\\w +.-]*$").matches(value)
            else -> false
        }
    }.take(24).associate { (key, value) -> key to value!! }.toSortedMap()

/** The day, on this phone's clock: 2026-11-26 */
internal fun veraDay(at: Long): String = java.text.SimpleDateFormat("yyyy-MM-dd", java.util.Locale.ROOT).format(java.util.Date(at))

/** REV 104: the day's play times the problem log takes (vera/sync/log-redact.js) */
internal val VERA_TIMING_KEYS = setOf("timedPlays", "playMs", "timedResumes", "resumeMs", "pickMs", "linkMs", "pageMs",
    "openMs", "frameMs", "ttfbMs", "slowestMs")

private fun VeraNativeEvent.isDay() = kind == "player" && code == "daily"

// (the same ids as vera/sync/log-redact.js's VERA_LOG_TITLE)
internal val VERA_TITLE = Regex("^(?:tt\\d{1,10}|kitsu:\\d{1,9}|tmdb:\\d{1,9})(?::\\d{1,4}:\\d{1,5})?$")

/**
 * Where a crash happened, for the problem log (REV 67): up to three of the app's own frames, innermost first, as
 * "File.kt:123" (vera/sync/log-redact.js's VERA_LOG_WHERE). The app's own code first (Vera's and dx.bi's), else the
 * first frames; no message, which could hold anything.
 */
private val VERA_SOURCE = Regex("^[A-Z][A-Za-z]{0,48}\\.(?:kt|java)$")

internal fun veraCrashWhere(error: Throwable): String? {
    var root = error
    for (i in 0 until 8) root = (try { root.cause } catch (_: Throwable) { null })?.takeIf { it !== root } ?: break
    val frames = root.stackTrace.filter { it.fileName != null && it.lineNumber > 0 && VERA_SOURCE.matches(it.fileName) }
    val own = frames.filter { it.className.startsWith("com.notdxbi.") || it.className.startsWith("com.oldales.") }
    return (own.ifEmpty { frames }).take(3).joinToString(" < ") { "${it.fileName}:${it.lineNumber}" }.ifEmpty { null }
}

internal class VeraNativeQueue(
    var account: String = "",
    val entries: MutableList<VeraNativeEvent> = mutableListOf(),
) {
    private fun expire(now: Long) = entries.removeAll { it.at < now - 30L * 86400000 }

    fun claim(currentAccount: String): Boolean {
        var changed = account != currentAccount
        account = currentAccount
        if (currentAccount.isNotEmpty()) for (entry in entries) {
            if (entry.account.isEmpty()) {
                entry.account = currentAccount
                changed = true
            }
        }
        return changed
    }

    fun record(kind: String, code: String, error: String?, errorCode: Int?, now: Long,
               traits: String? = null, streamKind: String? = null, attempt: String? = null, owner: String = account,
               more: VeraNativeMore = VeraNativeMore(), version: String? = null): Boolean {
        expire(now)
        val existing = entries.find {
            !it.sealed && it.account == owner && it.kind == kind && it.code == code &&
                it.error == error && it.errorCode == errorCode && it.traits == traits && it.streamKind == streamKind &&
                it.attempt == attempt && it.more == more && it.version == version
        }
        if (existing != null) {
            existing.count = (existing.count + 1).coerceAtMost(10000)
            existing.at = maxOf(now, existing.at)
            return true
        }
        // (REV 88: the days' counts don't take a problem's place)
        if (entries.count { !it.isDay() } >= 24) {
            val ordinary = entries.filter { it.kind != "crash" && !it.isDay() }.minByOrNull { it.at }
            val oldest = ordinary ?: if (kind == "crash") entries.minByOrNull { it.at } else null
            if (oldest == null) return false
            entries.remove(oldest)
        }
        entries.add(VeraNativeEvent(UUID.randomUUID().toString(), owner, kind, code, error, errorCode, now, now,
            traits = traits, streamKind = streamKind, attempt = attempt, more = more, version = version))
        return true
    }

    /** REV 88: a streamed playback added to its day's count (at most seven daily entries) */
    fun tally(owner: String, day: String, playedSeconds: Int, now: Long,
              timing: Map<String, Int> = emptyMap(), version: String? = null): Boolean {
        expire(now)
        val today = entries.find {
            it.isDay() && !it.sealed && it.account == owner && it.more.stats["day"] == day && it.version == version
        }
        val before = today?.more?.stats.orEmpty()
        val seconds = ((before["playedSeconds"] as? Int) ?: 0) + playedSeconds
        val stats = veraStats(mapOf("day" to day, "playbacks" to ((before["playbacks"] as? Int) ?: 0) + 1,
            "playedSeconds" to seconds.coerceAtMost(86400), "minutes" to (seconds / 60).coerceAtMost(1440)) +
            // (REV 104: the day's play times, the newest medians; kept when a close had none)
            before.filterKeys { it in VERA_TIMING_KEYS } + timing.filterKeys { it in VERA_TIMING_KEYS })
        if (today != null) {
            entries[entries.indexOf(today)] = today.copy(at = maxOf(now, today.at), more = VeraNativeMore(stats = stats))
            return true
        }
        while (entries.count { it.isDay() } >= 7) entries.remove(entries.filter { it.isDay() }.minBy { it.at })
        entries.add(VeraNativeEvent(UUID.randomUUID().toString(), owner, "player", "daily", null, null, now, now,
            more = VeraNativeMore(stats = stats), version = version))
        return true
    }

    // Seal the events before handing them out. A crash after the page writes
    // its queue but before acknowledgment must retain the same ID and count.
    // (REV 88: a day's count once the day is over, so it goes once with all of it)
    fun pending(verifiedAccount: String, now: Long, today: String = veraDay(now)): Pair<List<VeraNativeEvent>, Boolean> {
        var changed = expire(now)
        val active = entries.filter { it.account == verifiedAccount && !(it.isDay() && !it.sealed && it.more.stats["day"] == today) }
        for (entry in active) {
            if (!entry.sealed) {
                entry.sealed = true
                changed = true
            }
        }
        return active to changed
    }

    fun acknowledge(account: String, id: String): Boolean =
        entries.removeAll { it.account == account && it.id == id }
}

/**
 * A release's traits, the same rules as vera/picker/prefs.js's veraTraitsOf (verified against
 * vera/test/fixtures/native-traits.json in VeraCrashLogTest.kt and vera/test/problem-log-android.test.mjs):
 * what the problem log may say about a stream. The name itself, an addon's text, stays out.
 */
internal fun veraNativeTraits(release: String): String {
    val rules = listOf(
        "hevc" to """\b(?:x265|h\.?265|hevc)\b""",
        "av1" to """\bav1\b""",
        "vp9" to """\bvp9\b""",
        "h264" to """\b(?:x264|h\.?264|avc)\b""",
        "vc1" to """\bvc[ ._-]?1\b""",
        "mpeg2" to """\b(?:mpeg[ ._-]?2|mpg2)\b""",
        "10bit" to """\b(?:10[ .-]?bits?|hi10p?|main ?10)\b""",
        "dv" to """\b(?:dv|dovi|dolby[ .-]?vision)\b""",
        "hdr10+" to """\bhdr10(?:\+|plus)""",
        "atmos" to """\batmos\b""",
        "truehd" to """\btrue[ .-]?hd\b""",
        "dts" to """\bdts\b""",
        "eac3" to """(?:\be-?ac-?3\b|\bddp|\bdd\+|dolby digital plus)""",
        "opus" to """\bopus\b""",
        "2160p" to """\b(?:2160p|4k|uhd)\b""",
    )
    return rules.filter { (_, rule) -> Regex(rule, RegexOption.IGNORE_CASE).containsMatchIn(release) }.joinToString(", ") { it.first }
}
