package com.notdxbi.dxbi.tv.phone.ui.library

import android.content.Context
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import com.notdxbi.dxbi.tv.Cast
import com.notdxbi.dxbi.tv.Downloads
import com.notdxbi.dxbi.tv.PlaybackBus
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.VeraPlayAnswer
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting

/**
 * Vera: a finished download plays as its title's own. Play, Resume, an episode, Continue Watching and the
 * Downloads screen start it through Stremio's player screen (the plugin's phone.veraSavedLink, vera/patch.mjs
 * section 28), as any stream starts, so the time watched goes to the title: Continue Watching, the watched
 * marks, Library's "In progress" and Watch stats follow it, and Stremio keeps it for the other devices (when
 * there's no internet, once there is). The player reads the file from the phone (PhonePlayer: its address is
 * a finished download's), and Up next is the next episode's download when the phone has it.
 * When the page can't start it (it hasn't loaded, no addon gives the title's details, or the player doesn't
 * open), the download plays on its own as before; where it was left is kept (leftAlone) and told to the page
 * once it's ready: its player link opens without a player and "closes" at once at that place (report), so the
 * page records it as it records any stream (Continue Watching, the watched mark).
 */
object VeraSaved {
    @Composable
    fun visibleDownloads(s: Stremio?): List<Downloads.Item> {
        val viewer = s?.viewer?.collectAsState()?.value
        val rules = s?.veraRules?.collectAsState()?.value
        val on = VeraPlayAnswer.adultOn(viewer?.id, rules?.viewerId, rules?.adultContent, rules?.kidsAge, viewer?.kids)
        val items = Downloads.items.collectAsState().value
        return if (on) items else items.filter { VeraPlayAnswer.showSaved(on, it.stream) }
    }

    /** The app's Stremio (set by PhoneApp) */
    @Volatile
    var stremio: Stremio? = null
        private set

    private val scope = MainScope()
    private var waitingForPage = 0
    private var pageEnded = false
    private var pageRefusal: VeraPlayAnswer.Launch.Refused? = null

    /** The requested route ended before opening a player. Keep the cover while the local file takes over. */
    fun pageFailed(startingToken: Int): Boolean {
        if (startingToken <= 0 || startingToken != waitingForPage) return false
        pageEnded = true
        return true
    }

    /** The same, turned down by the last 18+ check */
    fun pageRefused(startingToken: Int, refusal: VeraPlayAnswer.Launch.Refused): Boolean {
        if (!pageFailed(startingToken)) return false
        pageRefusal = refusal
        return true
    }

    /** The finished download of this film or episode, if there is one */
    fun of(metaId: String, videoId: String?): Downloads.Item? = Downloads.find(metaId, videoId ?: metaId)?.takeIf { it.done }

    /**
     * The episodes saved after [item], in order, each the very next one: the next number in its season, or the
     * next season's first (at most 20). The plugin keeps a next season's first only when the title's episodes
     * say the one before ends its season.
     */
    fun following(item: Downloads.Item): List<Downloads.Item> {
        val out = mutableListOf<Downloads.Item>()
        var at = item
        val on = stremio?.let { it.veraAdultOn(it.viewer.value?.id) } == true
        while (out.size < 20) {
            val s = at.season ?: break
            val n = at.number ?: break
            val all = Downloads.items.value.filter { it.done && it.metaId == at.metaId && VeraPlayAnswer.showSaved(on, it.stream) }
            val next = all.firstOrNull { it.season == s && it.number == n + 1 } ?: all.firstOrNull { it.season == s + 1 && it.number == 1 } ?: break
            if (next.id == item.id || out.any { it.id == next.id }) break
            out += next
            at = next
        }
        return out
    }

    private fun withViewer(item: Downloads.Item, who: String?): Downloads.Item {
        if (who.isNullOrEmpty()) return item
        val tagged = JSONObject(item.stream.toString()).put("viewer", who)
        return Downloads.Item(item.id, tagged, item.state, item.percent, item.bytes, item.total, item.stopped, item.watchedAt)
    }

    fun play(context: Context, item: Downloads.Item, fromStart: Boolean = false) {
        val app = context.applicationContext
        val s = stremio
        val lastPrefs = who(app)
        val startedAccount = currentAccount(s)
        val startedViewer = s?.viewer?.value?.id
        val who = startedViewer ?: lastPrefs.getString("last", null)
        val isKids = s?.viewer?.value?.kids ?: lastPrefs.getBoolean("lastKids", false)
        val scoped = withViewer(item, who)
        val label = "Starting your download"
        fun playOffline(startingToken: Int, subtitleStart: JSONObject? = null) {
            Downloads.play(context, scoped, fromStart, startingToken, subtitleStart)
        }
        val lastPinLocked = lastPrefs.getBoolean("lastPinLocked", false)
        val isOnline = online(app)
        // (P0-A #7: what the download was stored as when it was saved; one saved before P0-A is "legacy")
        val stored = VeraPlayAnswer.storedOf(item.stream)
        if (isOfflinePinBlocked(lastPinLocked, online = isOnline, engineReady = s?.ready?.value == true, sessionUnlocked = sessionUnlocked)) {
            VeraNotice.say(app, "Downloads open once Vera has connected and your profile is unlocked.")
            return
        }
        if (s == null || !item.done || item.metaId.isEmpty() || item.type.isEmpty()) {
            if (isKids) { VeraNotice.say(app, "This title isn't allowed on a kids profile."); return }
            if (isOfflinePinBlocked(lastPinLocked, online = isOnline, engineReady = s != null && s.ready.value, sessionUnlocked = sessionUnlocked)) {
                VeraNotice.say(app, "Downloads open once Vera has connected and your profile is unlocked.")
                return
            }
            // (no page to ask: 18+ unknown, so off; only a download stored clean plays on its own)
            when (val out = VeraPlayAnswer.savedOutcome(adultOn = false, stored = stored, answer = VeraPlayAnswer.Missing)) {
                VeraPlayAnswer.Saved.PlayOffline -> playOffline(VeraStarting.begin(label, instant = true))
                is VeraPlayAnswer.Saved.Block -> VeraNotice.say(app, out.message)
                VeraPlayAnswer.Saved.Verify -> VeraNotice.say(app, VeraPlayAnswer.VERIFY_MESSAGE)
                is VeraPlayAnswer.Saved.PlayOnline -> Unit
            }
            return
        }
        fun stale(): Boolean {
            val curViewer = s.viewer.value?.id
            if (startedViewer != null && curViewer != who) return true
            if (curViewer != null && curViewer != who) return true
            if (startedAccount != null && currentAccount(s) != startedAccount) return true
            return false
        }
        // (the page may be up without a connection: the subtitle setting as it is now, not as it was saved. The viewer and
        // their 18+ setting are read after that wait too)
        suspend fun playOfflineAsSet(startingToken: Int, storedNow: VeraPlayAnswer.Stored) {
            val start = s.veraSubtitleStart(scoped.stream, who)
            if (!VeraStarting.isCurrent(startingToken)) return
            if (stale()) {
                VeraStarting.end()
                return
            }
            when (val out = VeraPlayAnswer.savedOutcome(s.veraAdultOn(who), storedNow, VeraPlayAnswer.Missing)) {
                VeraPlayAnswer.Saved.PlayOffline -> {
                    // (the player goes by it too: a title found to be 18+ just now leaves nothing of its sound)
                    VeraPlayAnswer.withReclassified(scoped.stream, VeraPlayAnswer.storedName(storedNow))
                    playOffline(startingToken, start)
                }
                is VeraPlayAnswer.Saved.Block -> {
                    VeraStarting.end()
                    VeraNotice.say(app, out.message)
                }
                VeraPlayAnswer.Saved.Verify -> {
                    VeraStarting.end()
                    VeraNotice.say(app, VeraPlayAnswer.VERIFY_MESSAGE)
                }
                is VeraPlayAnswer.Saved.PlayOnline -> error("A local fallback cannot have a player link")
            }
        }
        // (the page may still be starting: Stremio.veraSavedLink waits up to 20 s for it, except with no network,
        // where a page that isn't up won't be soon: it plays on its own at once, and is told to the page later)
        val token = VeraStarting.begin(label)
        scope.launch {
            if (isKids) {
                val allowed = runCatching {
                    s.veraCallForViewer(who, "phone.veraDecide", item.type, item.metaId) as? Boolean
                }.getOrNull() == true
                if (!VeraStarting.isCurrent(token)) return@launch
                if (!allowed || stale()) {
                    VeraStarting.end()
                    if (!stale()) {
                        kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) {
                            VeraNotice.say(app, "This title isn't allowed on a kids profile.")
                        }
                    }
                    return@launch
                }
            }
            // (a replay handing over right now finishes first, a few seconds at most: the page has one player
            // link at a time, and the replay's must never become a player, nor this play be taken for it)
            for (i in 0 until 80) {
                if (replaying == null) break
                delay(250)
            }
            if (!VeraStarting.isCurrent(token)) return@launch
            if (stale()) { VeraStarting.end(); return@launch }
            val saved = s.veraSavedLink(scoped.stream, JSONArray(following(item).map { withViewer(it, who).stream }), wait = online(app), veraViewer = who)
            val answer = saved.answer
            // (P0-A: a legacy download takes the class found online, and a stored clean one becomes adult if found
            // adult online; adult stays adult, and a failed lookup changes nothing. AdultSafetySpec reclassify)
            val nowStored = Downloads.reclassify(app, item, saved.found)
            if (!VeraStarting.isCurrent(token)) return@launch
            if (stale()) { VeraStarting.end(); return@launch }
            // (P0-A #7: the page's refusal stops it; with no answer or a title that couldn't be checked, the file plays on
            // its own only when it was stored clean, or with 18+ on now. AdultSafetySpec.lean savedOutcome)
            val link = when (val out = VeraPlayAnswer.savedOutcome(s.veraAdultOn(who), nowStored, answer)) {
                is VeraPlayAnswer.Saved.PlayOnline -> out.link
                VeraPlayAnswer.Saved.PlayOffline -> {
                    if (!isKids) playOfflineAsSet(token, nowStored) else VeraStarting.end()
                    return@launch
                }
                is VeraPlayAnswer.Saved.Block -> {
                    VeraStarting.end()
                    kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) { VeraNotice.say(app, out.message) }
                    return@launch
                }
                VeraPlayAnswer.Saved.Verify -> {
                    VeraStarting.end()
                    kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.Main) { VeraNotice.say(app, VeraPlayAnswer.VERIFY_MESSAGE) }
                    return@launch
                }
            }
            waitingForPage = token
            pageEnded = false
            pageRefusal = null
            // (the page leaves what the TV plays with this, and writes nothing for it any more)
            Cast.save()
            try {
                when (val launch = s.veraPlayLink(link, who, fromStart, nextToken = token)) {
                    VeraPlayAnswer.Launch.Started -> Unit
                    VeraPlayAnswer.Launch.NotStarted -> pageFailed(token)
                    is VeraPlayAnswer.Launch.Refused -> pageRefused(token, launch)
                }
                // Let the page hand the stream over with subtitles and skips. After 15 s, play the file directly.
                for (attempt in 0 until 60) {
                    if (waitingForPage == token && pageEnded) break
                    delay(250)
                    if (!VeraStarting.isCurrent(token)) return@launch
                    if (stale()) { VeraStarting.end(); return@launch }
                }
                val ends = pageRefusal?.takeIf { waitingForPage == token }?.let { VeraPlayAnswer.savedEnds(it, isKids) }
                if (ends != null) {
                    if (VeraStarting.isCurrent(token)) {
                        VeraStarting.end()
                        if (!stale()) VeraNotice.say(app, ends)
                    }
                    return@launch
                }
            } finally {
                if (waitingForPage == token) waitingForPage = 0
            }
            if (!VeraStarting.isCurrent(token)) return@launch
            if (stale()) { VeraStarting.end(); return@launch }
            if (!isKids) {
                // Invalidate the page's launch before falling back, keeping the existing cover visible.
                val offlineToken = VeraStarting.begin(label, instant = true)
                VeraStarting.onCancel?.invoke(token)
                playOfflineAsSet(offlineToken, nowStored)
            } else VeraStarting.end()
        }
    }

    private fun online(context: Context): Boolean = runCatching {
        val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as android.net.ConnectivityManager
        cm.getNetworkCapabilities(cm.activeNetwork)?.hasCapability(android.net.NetworkCapabilities.NET_CAPABILITY_INTERNET) == true
    }.getOrDefault(true)

    // ---------------------------------------------------------------------------------------------
    // Played on its own: told to the page later

    private fun alone(context: Context) = context.applicationContext.getSharedPreferences("vera-saved-alone", Context.MODE_PRIVATE)
    private fun who(context: Context) = context.applicationContext.getSharedPreferences("vera-saved-who", Context.MODE_PRIVATE)
    private fun currentAccount(s: Stremio?): String? = s?.account?.value?.accountKey?.takeIf { it.isNotEmpty() }
    private fun matchesAccount(recAcct: String, s: Stremio?): Boolean =
        com.notdxbi.dxbi.tv.phone.veraStartupMatchesAccount(recAcct, s?.account?.value)

    /** The account signed in; before the page has said it, the last one this phone had */
    internal fun account(context: Context): String = currentAccount(stremio) ?: who(context.applicationContext).getString("lastAccount", null).orEmpty()

    /** This viewer of this account is on. Without an account nothing can say so. */
    internal fun isOn(viewer: String, account: String) = viewer.isNotEmpty() && viewer == stremio?.viewer?.value?.id && matchesAccount(account, stremio)

    /** Clears pending offline replay records and cached last viewer/account on sign-out or account switch (REV 88). */
    fun onSignOut(context: Context) {
        sessionUnlocked = false
        val app = context.applicationContext
        // Mark any in-flight replay cancelled instead of nulling so report() still intercepts the hand-off and prevents PhonePlayer opening on SignInScreen
        replaying?.cancelled = true
        // (whether the last profile was a kids or PIN-locked one stays: signed out, or before the next profile is on,
        // the downloads stay closed until an unlocked grown-up's profile is chosen)
        val kids = who(app).getBoolean("lastKids", false)
        val pinLocked = who(app).getBoolean("lastPinLocked", false)
        val edit = who(app).edit().clear()
        if (kids) edit.putBoolean("lastKids", true)
        if (pinLocked) edit.putBoolean("lastPinLocked", true)
        edit.apply()
        alone(app).edit().clear().apply()
    }

    /** Whether the last profile this phone had on was a kids one (kept across sign-out: see [onSignOut]) */
    fun lastKids(context: Context): Boolean = who(context).getBoolean("lastKids", false)

    /** Whether the last profile this phone had on required a PIN to open (kept across sign-out: see [onSignOut]) */
    fun lastPinLocked(context: Context): Boolean = who(context).getBoolean("lastPinLocked", false)

    /** Records whether the active profile is PIN-locked for offline fail-closed checks. */
    fun notePinLocked(context: Context, locked: Boolean) {
        who(context.applicationContext).edit().putBoolean("lastPinLocked", locked).apply()
    }

    /** In-memory flag: true only after an adult profile was confirmed unlocked during this live app process. */
    @Volatile
    internal var sessionUnlocked: Boolean = false

    /** Pure offline downloads gate: blocked whenever the last profile was a kids profile or PIN-locked (unless unlocked this session). */
    internal fun offlineDownloadsBlocked(lastKids: Boolean, lastPinLocked: Boolean, sessionUnlocked: Boolean = false): Boolean =
        lastKids || (lastPinLocked && !sessionUnlocked)

    /** Pure offline PIN gate for [play]: blocks cold-start offline playback on a PIN-locked profile, while allowing same-session offline playback once unlocked. */
    internal fun isOfflinePinBlocked(
        lastPinLocked: Boolean,
        online: Boolean,
        engineReady: Boolean,
        sessionUnlocked: Boolean = false,
    ): Boolean = lastPinLocked && !sessionUnlocked && (!online || !engineReady)

    /** Whether offline Downloads must stay closed on this device until Vera connects and unlocks a profile. */
    fun offlineDownloadsBlocked(context: Context): Boolean = offlineDownloadsBlocked(lastKids(context), lastPinLocked(context), sessionUnlocked)

    /**
     * Pure check of whether [profiles] (from `phone.veraProfiles`) indicates a PIN-locked active profile
     * (either `mustChoose`, or the active profile having `pinToOpen` or `stremioPin`).
     */
    internal fun isPinLockedProfile(profiles: JSONObject?, viewerId: String? = null): Boolean {
        if (profiles == null) return false
        if (profiles.optBoolean("mustChoose", false)) return true
        val list = profiles.optJSONArray("list") ?: return false
        val targetId = viewerId?.takeIf { it.isNotEmpty() } ?: profiles.optString("current")
        var active: JSONObject? = null
        var anyPin = false
        for (i in 0 until list.length()) {
            val p = list.optJSONObject(i) ?: continue
            val hasPin = p.optBoolean("pinToOpen", false) || p.optBoolean("stremioPin", false)
            if (hasPin) anyPin = true
            if (targetId.isNotEmpty() && p.optString("id") == targetId) active = p
        }
        return if (active != null) {
            active.optBoolean("pinToOpen", false) || active.optBoolean("stremioPin", false)
        } else {
            anyPin
        }
    }

    /** Pure check of whether [profiles] indicates the active profile is a kids profile. */
    internal fun isKidsProfile(profiles: JSONObject?, viewerId: String? = null): Boolean {
        if (profiles == null) return false
        val list = profiles.optJSONArray("list") ?: return false
        val targetId = viewerId?.takeIf { it.isNotEmpty() } ?: profiles.optString("current")
        if (targetId.isEmpty()) return false
        for (i in 0 until list.length()) {
            val p = list.optJSONObject(i) ?: continue
            if (p.optString("id") == targetId) return p.optInt("kids", 0) > 0
        }
        return false
    }

    /**
     * Persists lock & kids flags from a `phone.veraProfiles` snapshot so offline checks stay accurate.
     * Only a live (`fresh = true`) snapshot from the engine may clear `lastKids`/`lastPinLocked` or mark
     * [sessionUnlocked]; a cached startup snapshot (`fresh = false`) may only ratchet restrictions up.
     */
    fun noteProfiles(context: Context, profiles: JSONObject?, viewerId: String? = null, fresh: Boolean = false) {
        if (profiles == null) return
        val app = context.applicationContext
        val prefs = who(app)
        val pinLocked = isPinLockedProfile(profiles, viewerId)
        val targetId = viewerId?.takeIf { it.isNotEmpty() } ?: profiles.optString("current")
        val list = profiles.optJSONArray("list")
        val active = if (list != null && targetId.isNotEmpty()) {
            (0 until list.length()).asSequence()
                .mapNotNull { list.optJSONObject(it) }
                .firstOrNull { it.optString("id") == targetId }
        } else null
        val isKids = active != null && active.optInt("kids", 0) > 0
        val edit = prefs.edit()
        if (fresh) {
            edit.putBoolean("lastPinLocked", pinLocked)
            if (active != null) {
                edit.putString("last", targetId).putBoolean("lastKids", isKids)
            }
            sessionUnlocked = !profiles.optBoolean("mustChoose", false) && !isKids
        } else {
            // Never let a stale cached disk snapshot weaken persisted Kids/PIN restrictions or unlock this session.
            if (pinLocked) edit.putBoolean("lastPinLocked", true)
            if (isKids) edit.putBoolean("lastKids", true)
            if (profiles.optBoolean("mustChoose", false) || isKids) sessionUnlocked = false
        }
        edit.apply()
    }

    /** Records the active signed-in account immediately after a direct account switch clears prior state (REV 88). */
    fun noteAccount(context: Context, account: String) {
        if (account.isNotEmpty()) who(context.applicationContext).edit().putString("lastAccount", account).apply()
    }

    /**
     * PhonePlayer: a download playing on its own was left here. Kept, with its stream (the download may be
     * deleted before the page is ready: Delete watched), until the page has it. Whose it is: the profile on, or
     * (the page not ready) the last one this phone had on; neither known, it's kept and never told to anyone.
     * Scoped by account and profile so two accounts or profiles watching the same download never cross-contaminate.
     */
    fun leftAlone(context: Context, id: String, stream: JSONObject, positionMs: Long, durationMs: Long, ended: Boolean, creditsAt: Double = 0.0, atZero: Boolean = false) {
        val prefs = who(context)
        val account = currentAccount(stremio) ?: prefs.getString("lastAccount", null)
        val viewer = stremio?.viewer?.value?.id ?: prefs.getString("last", null)
        val o = JSONObject().put("stream", stream).put("pos", positionMs).put("dur", durationMs).put("ended", ended)
            .put("creditsAt", if (creditsAt > 0.0 && creditsAt.isFinite()) creditsAt else 0.0)
            // (Vera, REV 140: brought back to 0:00 after it played: told to the page, so Stremio forgets the old place)
            .put("atZero", atZero)
            .put("account", account ?: JSONObject.NULL)
            .put("viewer", viewer ?: JSONObject.NULL).put("id", id)
        alone(context).edit().putString("${account ?: "?"}|${viewer ?: "?"}|$id", o.toString()).apply()
    }

    /** What's being told to the page now: its stream's address, where it was left, and whose it is */
    private class Replay(val url: String, val rec: JSONObject, val viewer: String) {
        val id = java.util.UUID.randomUUID().toString()
        // (true recorded, false refused when another profile came on, null still waiting)
        @Volatile var recorded: Boolean? = null
        @Volatile var cancelled: Boolean = false
    }

    @Volatile
    private var replaying: Replay? = null

    /** PhoneApp: once the page is ready (now or later, every 30 s), what played on its own is told to it */
    suspend fun runReplays(context: Context, s: Stremio) = coroutineScope {
        val app = context.applicationContext
        stremio = s
        try {
            // (the last account and profile this phone had on: whose a download played before the page was ready is, and whether it was a kids or PIN-locked profile)
            launch {
                s.veraStartupProfiles.collect { profiles ->
                    if (profiles != null) noteProfiles(app, profiles, s.viewer.value?.id, fresh = s.veraStartupFresh.value)
                }
            }
            launch {
                s.viewer.collect { v ->
                    v?.id?.let { id ->
                        val edit = who(app).edit().putString("last", id).putBoolean("lastKids", v.kids)
                        if (v.kids) sessionUnlocked = false
                        val snap = s.veraStartupProfiles.value
                        if (snap != null) {
                            val locked = isPinLockedProfile(snap, id)
                            if (s.veraStartupFresh.value || locked) edit.putBoolean("lastPinLocked", locked)
                        }
                        edit.apply()
                        if (s.ready.value) {
                            launch {
                                (runCatching { s.veraCall("phone.veraProfiles") as? JSONObject }.getOrNull())
                                    ?.let { noteProfiles(app, it, s.viewer.value?.id, fresh = true) }
                            }
                        }
                    }
                }
            }
            launch { s.account.collect { a -> a?.accountKey?.takeIf { it.isNotEmpty() }?.let { who(app).edit().putString("lastAccount", it).apply() } } }
            while (true) {
                s.engine.ready.first { it }
                replayAll(app, s)
                delay(30_000)
            }
        } finally {
            if (stremio === s) stremio = null
        }
    }

    /** Nothing playing or starting, and the page ready: a replay may run */
    internal fun quiet(s: Stremio) = stremio === s && s.engine.ready.value && PlaybackBus.activePlayback == null &&
        PlaybackBus.player == null && !PlaybackBus.hasTransition() && VeraStarting.text.value == null

    /** And no TV either: while the next video for it is looked for nothing plays, and a replay would take the page away from that */
    private fun replayMayRun(s: Stremio) = quiet(s) && !Cast.busy

    private suspend fun replayAll(app: Context, s: Stremio) {
        val acct = currentAccount(s) ?: return
        val prefs = alone(app)
        for (key in prefs.all.keys.toList()) {
            if (!replayMayRun(s) || currentAccount(s) != acct) return
            val rec = prefs.getString(key, null)?.let { runCatching { JSONObject(it) }.getOrNull() }
            val stream = rec?.optJSONObject("stream")
            val url = stream?.optString("url").orEmpty()
            if (rec == null || stream == null || url.isEmpty()) {
                android.util.Log.w("VeraSaved", "dropping an unreadable record $key")
                prefs.edit().remove(key).apply()
                continue
            }
            // (whose it is must be known and match both the signed-in account and the active profile; fail closed on missing account)
            val recAcct = rec.optString("account").takeIf { !rec.isNull("account") && it.isNotEmpty() } ?: continue
            if (!matchesAccount(recAcct, s)) continue
            val whose = rec.optString("viewer").takeIf { !rec.isNull("viewer") && it.isNotEmpty() } ?: continue
            if (whose != s.viewer.value?.id) continue
            // (only a link the page gave now replays it; a refusal or no answer leaves it for later)
            val link = (s.veraSavedLink(stream, JSONArray(), veraViewer = whose).answer as? VeraPlayAnswer.Link)?.link ?: continue
            // (asked again after the lookup: something may have started, or another profile/account come on, meanwhile)
            if (!replayMayRun(s) || whose != s.viewer.value?.id || currentAccount(s) != acct) return
            val replay = Replay(url, rec, whose)
            replaying = replay
            try {
                if (s.veraPlayLink(link, whose, savedReplay = replay.id) != VeraPlayAnswer.Launch.Started) return
                for (i in 0 until 80) {
                    delay(250)
                    if (replay.recorded != null) break
                }
            } finally {
                if (replaying === replay) replaying = null
            }
            if (replay.recorded == true) {
                prefs.edit().remove(key).apply()
                android.util.Log.i("VeraSaved", "told the page where $key was left (${rec.optLong("pos")} ms, ended ${rec.optBoolean("ended")})")
            }
        }
    }

    /**
     * Replay a download's progress only while its account, profile and playback slot are still available.
     */
    fun report(json: String, reject: (String) -> Unit): Boolean {
        val handed = runCatching { JSONObject(json) }.getOrNull() ?: return false
        val replayId = handed.optString("veraSavedReplay").takeIf { it.isNotEmpty() } ?: return false
        val id = handed.optString("playbackId")
        val r = replaying?.takeIf { it.id == replayId }
        val s = stremio
        if (r == null || r.cancelled || s == null || !replayMayRun(s) || id.isEmpty() ||
            !matchesAccount(r.rec.optString("account"), s) || s.viewer.value?.id != r.viewer ||
            handed.optString("viewer") != r.viewer || handed.optString("url") != r.url) {
            r?.recorded = false
            reject(id)
            return true
        }
        PlaybackBus.started(json)
        r.recorded = PlaybackBus.closed(r.rec.optLong("pos"), r.rec.optLong("dur"), r.rec.optBoolean("ended"), null,
            playbackId = id, creditsAt = r.rec.optDouble("creditsAt", 0.0), veraAtZero = r.rec.optBoolean("atZero"))
        return true
    }
}
