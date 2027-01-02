package com.notdxbi.dxbi.tv.playback

import android.media.AudioFormat
import android.media.AudioTrack
import android.util.Log
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.PlaybackException
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.util.UnstableApi
import androidx.media3.common.util.Util
import androidx.media3.decoder.ffmpeg.FfmpegLibrary
import androidx.media3.exoplayer.ExoPlaybackException
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.MediaSource
import com.notdxbi.dxbi.tv.BuildConfigVersion
import com.notdxbi.dxbi.tv.DevicePlatform
import com.notdxbi.dxbi.tv.PlaybackBus
import com.notdxbi.dxbi.tv.PlayerHost
import com.notdxbi.dxbi.tv.diagnostics.VeraCrashLog
import com.notdxbi.dxbi.tv.diagnostics.VeraExit
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import java.io.IOException
import java.util.Collections
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.MainScope
import kotlinx.coroutines.asExecutor
import kotlinx.coroutines.cancel
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.suspendCancellableCoroutine
import kotlinx.coroutines.withTimeoutOrNull
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONArray
import org.json.JSONObject

/**
 * Vera: languages the video doesn't have, from another copy of the same episode or film. The page says which copies have
 * them (`vera/playback/borrow-audio.js`); where one is as long as the video, its sound is read on its own and plays with
 * this picture ([BorrowTrack]), else the player goes on with that copy. How it works: `tv/README.md`. Main thread.
 */
@OptIn(UnstableApi::class)
class BorrowedAudio(
    private val host: PlayerHost, private val stream: JSONObject, private val prefs: VeraPlayerPrefs, private val listener: VeraSoundListener?,
    /** Only a video from the internet that is one file has a length and a link to compare */
    val possible: Boolean,
    /** The player waits for this sound, not for the video's connection */
    private val onWait: () -> Unit,
    /** A copy that was opened has text subtitles too ([BorrowedSubtitles.remember]). Off the main thread. */
    private val onSubtitles: (BorrowCopySpec, BorrowTextIndex, BorrowLink) -> Unit = { _, _, _ -> },
    /** [working] changed */
    private val onWorking: () -> Unit = {},
    /** What it may take of this device's memory */
    private val limits: BorrowLimits,
    /** Current measured line speed in bps (0 when unknown); gates sequential fallback and bounded MKV burst. */
    private val lineBps: () -> Long = { 0L },
    /** Current film average bitrate in bps (0 when unknown); gates sequential single-piece fallback. */
    private val filmBps: () -> Long = { 0L },
    /** True when streaming on cellular (tighter 8 MiB first-MKV burst cap). */
    private val mobileData: () -> Boolean = { false },
    /** Writes down whether the sound is in time (the phone's `BorrowSyncCheck`); null: nothing does */
    private val makeCheck: (() -> BorrowCheck)? = null,
    /** Read matching full text subtitles from the same borrowed copy alongside its audio (phone only; off on TV's fixed memory budget). */
    private val borrowSubtitles: Boolean = limits.lotBytes == null,
    /** Mixes it into the video's own sound; null: the player changes to it as to another track (a TV) */
    private val mix: BorrowMix? = null,
    /** Not a connection that counts its data */
    private val freeLine: () -> Boolean = { false },
    /** The viewer's languages, for the one that's got ready before they ask ([BorrowMixRules.which]) */
    private val wantedLanguages: () -> List<String> = { emptyList() },
    /** Compares a copy with the video before it's heard; null (a TV): one as long as the video is taken to fit */
    private val proof: BorrowProof? = null,
) {
    /** [languages], [looking], [getting], [failed] or [has] changed: for a menu that isn't Compose, the TV's. Main thread. */
    var onStateChanged: (() -> Unit)? = null
    /** What the menu shows under More languages; null until it was looked up */
    var languages by mutableStateOf<List<BorrowLanguage>?>(null)
        private set
    var looking by mutableStateOf(false)
        private set
    /** The one on its way */
    var getting by mutableStateOf<BorrowLanguage?>(null)
        private set
    /** One is getting ready, or the spare is: whatever else would load waits */
    val working get() = getting != null || failoverJob?.isActive == true
    /** True while borrowed audio is priming or starving (C2 pauses while this is true). */
    val busy: Boolean get() = working || starvedMs > 0L
    /** Those that couldn't be had: the open menu lies over the message that says so */
    var failed by mutableStateOf<Set<BorrowLanguage>>(emptySet())
        private set
    /** Those of [failed] that are there, but belong to something else than this video */
    var unfit by mutableStateOf<Set<BorrowLanguage>>(emptySet())
        private set
    /** The one there is */
    var has by mutableStateOf<BorrowLanguage?>(null)
        private set
    /** It's mixed into the video's own sound, which stays the track the player reads: the menu goes by this then, not by the player */
    var mixed by mutableStateOf(false)
        private set
    /** Another sound is heard, which the player knows nothing of ([mixed]): what goes by its tracks looks again. Main thread. */
    var onMixed: (() -> Unit)? = null
    /** Only another stream has this language: the player asks before it goes on with that one, which starts anew. Or it can't be told
     *  whether a sound fits: it asks before that's heard. */
    var offer by mutableStateOf<BorrowOffer?>(null)
        private set

    /** The language that's listened to until it's known how it fits ([listen]). The video's own sound, or what was borrowed before, plays on. */
    var syncing by mutableStateOf<BorrowLanguage?>(null)
        private set
    /** How the one that plays goes with the video */
    var sync by mutableStateOf(BorrowSync.NONE)
        private set
    private var listenJob: Job? = null
    /** Whether *Try again* can be: not while another language is listened to, which they chose later */
    val canSyncAgain: Boolean get() = sync == BorrowSync.FAILED && syncing == null && getting == null

    /** Copy URL and MKV track number of the currently active borrowed subtitle slot, if any (used to hide the duplicate *From another copy* row). */
    var activeSubtitleKey by mutableStateOf<Pair<String, Long>?>(null)
        private set

    /** How much later or earlier the viewer has it */
    private val videoKey = stream.optString("videoId").ifEmpty { stream.optString("metaId") }
    val timing = BorrowTiming(prefs, videoKey, ::stillAllowed).also { it.far = { mixed } }
    /** Moves the sound that plays, in the player's own line of sound */
    val shift: BorrowShift? get() = sources?.shift

    private val scope = MainScope()
    private val turns = BorrowTurns()
    private var sources: BorrowSource? = null
    /** Only writes down whether it's in time */
    private val checks = lazy { makeCheck?.invoke() }
    private val check by checks
    private var exo: ExoPlayer? = null
    private var asking: Job? = null
    private var failoverJob: Job? = null
    private var track: BorrowTrack? = null
    private var trackTurn = 0
    /** Belongs to [track]: takes over when that one is lost, once. Only an index: no thread, nothing open. */
    private var spare: BorrowSpare? = null
    private val compare = proof?.let {
        BorrowCompare(
            it, BorrowCopySpec(stream.optString("url"), stream.optJSONObject("headers")?.let { h -> h.keys().asSequence().associateWith(h::optString) }.orEmpty()),
            limits, stream.optString("originalLanguage"),
            link = { copy, size -> makeLink(copy, LinkedHashSet(), expects = size) },
            spoken = ::spoken, allowed = ::stillAllowed,
            inOneGo = { bytes ->
                // (the film goes first, but not for ever: on a slow line it never has much)
                var waited = 0L
                while (filmBufMs < BorrowRules.FILM_LOW_MS && waited < FILM_WAIT_MS) { Thread.sleep(WAIT_STEP_MS); waited += WAIT_STEP_MS }
                BorrowFitRules.inOneGo(freeLine(), lineBps(), bytes)
            },
            saved = { files -> prefs.borrowFit(videoKey, files) }, save = { files, what -> prefs.borrowFit(videoKey, files, what) },
        )
    }
    /** How much video there was at the last [watch] */
    @Volatile private var filmBufMs = Long.MAX_VALUE
    /** What [offer] is about when it can be played anyway */
    private var unsure: BorrowUnsure? = null
    /** Compares [spares] until one fits, which is [spare] then */
    private var spareJob: Job? = null
    private var spares = emptyList<BorrowSpare>()
    /** The copy [track] is from, when that was compared */
    private var playing: BorrowSpare? = null
    /** Finds out how [track] goes with the video further on ([keep]) */
    private var keepJob: Job? = null
    /** [track] can't go on, and whether there's a spare isn't known yet */
    private var lostMeanwhile: Pair<IOException, Int>? = null
    /** Loading for the current pick. Only a locally checked stretch may be mixed before a verdict. */
    private var trying: BorrowTrack? = null
    private var previewing: BorrowTrack? = null
    private var previewJob: Job? = null

    private fun stopPreview() {
        previewJob?.cancel()
        previewJob = null
        previewing?.let { mix?.rest(it) }
        previewing = null
    }

    /** The comparison can be waiting on a distant part of either file. Use only sound already
     *  here, one contiguous piece at a time. Never pass these looks to the saved verdict. */
    private suspend fun followPreview(player: ExoPlayer, sound: BorrowTrack, window: BorrowWindowMs, turn: Int) {
        val proof = proof ?: return
        fun current() = previewing === sound && trying === sound && turns.turn == turn && !sound.over &&
            sound.viewerUs == 0L && canMix(player, sound.format) && stillAllowed()
        var check = BorrowBufferCheck(sound, ownTrackId(), window.untilMs)
        while (!window.fading && current()) {
            val start = window.untilMs
            val left = start - player.currentPosition
            if (left <= 0 || start + BorrowWindowMs.STEP_MS > player.duration) return
            if (left <= BorrowRules.READY_MARGIN_MS + BorrowFitRules.NARROW_MS && player.isPlaying) {
                check = check.at(ownTrackId(), start)
                val result = proof.buffered(check)
                if (result != null && check.first == ownTrackId() &&
                    !window.extend(start, player.currentPosition, current(), result.offMs)) return
            }
            delay(TICK_MS)
        }
    }
    /** The video's own sound that played last: it's back when the other is lost */
    private var own: TrackSelectionOverride? = null
    private fun ownTrackId() = own?.let { it.mediaTrackGroup.getFormat(it.trackIndices[0]).id?.substringAfterLast(':') }
    private var starvedMs = 0L
    /** [track] gets ready to be heard again, and the video's own sound plays until then */
    private var returning = false
    /** The last episode's sound was looked for, or the viewer has chosen since */
    private var started = false
    private var playedMs = 0L
    @Volatile
    private var lengthMismatch = false
    /** The player's wait for it was reported */
    private var waitTold = false
    private var lastLog: BorrowLog.Entry? = null
    /** What the file takes of the line whose sound plays, when it's read whole; 0 when only its sound is */
    @Volatile private var wholeBps = 0L
    /** The viewer's other language, opened and loaded a little before they asked: only for the pick that asks for it */
    private var ahead: BorrowAhead? = null
    private var aheadJob: Job? = null
    private var aheadTried = false
    /** Until when a sound that isn't heard goes on loading; 0: it doesn't */
    private var warmSince = 0L
    private var aheadSince = 0L
    private val filmWatch = BorrowFilmWatch()
    private val thin = BorrowThin()
    /** What was written down of the video's own sound coming in ([told]) */
    private var fallsTold = 0
    private var holesTold = false
    private var outSince = 0L
    private var outTold = false

    private fun stateChanged() { onStateChanged?.invoke() }

    fun sources(all: MediaSource.Factory): MediaSource.Factory =
        if (possible) BorrowSource(all, delayUs = { host.subtitleDelayUs }).also { sources = it } else all

    private val moves = object : Player.Listener {
        override fun onTracksChanged(tracks: androidx.media3.common.Tracks) {
            tracks.groups.firstOrNull {
                it.type == C.TRACK_TYPE_AUDIO && it.isSelected &&
                    it.mediaTrackGroup.id != BorrowTrack.ID &&
                    !VeraStandbySlots.isBorrowSlot(it.mediaTrackGroup.id)
            }?.let { g ->
                own = TrackSelectionOverride(g.mediaTrackGroup, (0 until g.length).first(g::isTrackSelected))
            }
        }

        override fun onPositionDiscontinuity(old: Player.PositionInfo, new: Player.PositionInfo, reason: Int) {
            val seek = reason == Player.DISCONTINUITY_REASON_SEEK || reason == Player.DISCONTINUITY_REASON_SEEK_ADJUSTMENT
            if (!BorrowRules.isJump(old.positionMs, new.positionMs, seek)) return
            filmWatch.reset()
            thin.reset()
            // (mixed in, the player doesn't read it, so nobody else tells it)
            if (returning || mixed || warmSince > 0) track?.seek(new.positionMs * 1000)
            stopPreview()
            if (!returning) trying?.seek(new.positionMs * 1000)
            if (aheadSince > 0) ahead?.track?.seek(new.positionMs * 1000)
        }
    }

    fun start(player: ExoPlayer) {
        if (!possible) return
        exo = player
        mix?.onBroken = { which ->
            Log.w(TAG, "${which.format.sampleMimeType} can't be mixed")
            if (which === previewing) stopPreview()
            else if (which === track && mixed) {
                val name = has?.name ?: "borrowed"
                // (another language they picked since goes on being looked for, as in [lost])
                if (asking?.isActive != true) stop()
                drop()
                prefs.borrowed = null
                host.flash("The $name audio doesn't play on this device. Back to the video's own", 5000)
            } else if (which === track) mix?.rest(which)
        }
        player.addListener(moves)
        scope.launch {
            while (isActive) {
                delay(TICK_MS)
                watch()
            }
        }
    }

    fun release() {
        exo?.removeListener(moves)
        exo = null
        stop()
        scope.cancel()
        prefs.borrowedSince = null
        dropAhead()
        mixed = false
        mix?.close()
        if (checks.isInitialized()) check?.close()
        track?.close()
        track = null
        spare = null
        activeSubtitleKey = null
    }

    /** The language heard now, when it's another copy's: what the series goes on in ([BorrowTurns.heard]) */
    val heard: String?
        get() {
            val player = exo ?: return null
            val current = track ?: return null
            // (mixed in, its slot is never the one that's selected)
            if (mixed) return turns.heard(has, sources?.activeSlotId, sources?.activeSlotId, mix?.heard == true || !current.map.known(player.currentPosition * 1000))
            val selectedSlot = player.currentTracks.groups.firstOrNull {
                it.type == C.TRACK_TYPE_AUDIO && it.isSelected
            }?.mediaTrackGroup?.id
            return turns.heard(has, sources?.activeSlotId, selectedSlot, current.playedAt(player.currentPosition * 1000))
        }

    /** Real display format for the active standby borrow slot (null for inactive standby slots). */
    fun slotFormat(slotId: String?): Format? = slotId?.let { sources?.formatFor(it) }

    /** The own sound's format, whatever plays now: a TV or another app plays that */
    fun ownFormat(playing: Format?): Format? = if (playing?.id == BorrowTrack.ID || VeraStandbySlots.isBorrowSlot(playing?.id)) own?.let { it.mediaTrackGroup.getFormat(it.trackIndices[0]) } else playing

    /** The video's sound tracks, without the borrowed one */
    private fun spoken(): List<BorrowSpoken> = exo?.currentTracks?.groups.orEmpty()
        .filter { it.type == C.TRACK_TYPE_AUDIO && it.mediaTrackGroup.id != BorrowTrack.ID && !VeraStandbySlots.isBorrowSlot(it.mediaTrackGroup.id) }
        .flatMap { g -> (0 until g.length).filter(g::isTrackSupported).map { spoken(g.getTrackFormat(it), plays = true) } }

    private fun spoken(f: Format, plays: Boolean) = BorrowSpoken(
        f.language, f.label, plays,
        PlayerTrackController.isCommentaryLabel(f.label) || f.roleFlags and (C.ROLE_FLAG_COMMENTARY or C.ROLE_FLAG_DESCRIBES_VIDEO) != 0,
        channels = f.channelCount.coerceAtLeast(0),
    )

    /** Those the video doesn't have, nor the borrowed sound is */
    fun others(): List<BorrowLanguage> = if (exo?.currentTracks?.isEmpty != false && has == null) emptyList() else (spoken() + listOfNotNull(has?.let { track }?.let { spoken(it.group.getFormat(0), plays = true) })).let { mine -> languages.orEmpty().filter { it != has && !BorrowRules.has(mine, it, stream.optString("originalLanguage")) } }

    // ---- What there is

    /** [early]: nobody asked, so it's only answered from the streams the page has, with those that are ready */
    private suspend fun page(method: String, vararg more: Any, early: Boolean = false): Any? {
        val what = JSONObject().put("type", stream.optString("metaType")).put("metaId", stream.optString("veraTitle"))
            .put("videoId", stream.optString("videoId")).put("hash", stream.optString("hash"))
        if (early) what.put("early", true)
        val app = DevicePlatform.stremio() ?: return null
        val who = stream.optString("viewer")
        return if (who.isEmpty()) app.veraCall(method, what, *more) else app.veraCallForViewer(who, method, what, *more)
    }

    /** What the menu says when it has none of [others] to show */
    fun note(): String = BorrowNote.of(possible, looking, found())

    private fun found(): Int? = languages?.let { others().size + if (has != null) 1 else 0 }

    /** The Audio menu opened */
    fun look() {
        val exo = exo
        // (they may be about to choose: what's ready is brought to where the video is now)
        if (exo != null && stillAllowed()) {
            // (one they never picked only loads where that costs nothing)
            ahead?.track?.takeIf { !it.over && freeLine() }?.let { it.prime(exo.currentPosition * 1000, buffered(exo)); aheadSince = now() }
            track?.takeIf { mix != null && !mixed && turns.sound == BorrowTurns.Sound.OWN && !it.over }?.let {
                if (warmSince == 0L) it.prime(exo.currentPosition * 1000, buffered(exo))
                warmSince = now()
            }
        }
        if (!possible || !BorrowNote.looks(looking, found())) return
        looking = true
        stateChanged()
        scope.launch {
            languages = parse(page("phone.veraAudioElsewhere") as? JSONArray)
            looking = false
            stateChanged()
        }
    }

    private fun parse(list: JSONArray?): List<BorrowLanguage>? =
        list?.let { l -> (0 until l.length()).map { l.getJSONObject(it) }.map { BorrowLanguage(it.getString("name"), it.getString("code"), it.optString("region")) } }

    // ---- Choosing

    /** The viewer chose one of the video's own */
    fun pickOwn() {
        started = true
        turns.pickOwn()
        offer = null
        if (mixed) {
            mix?.own()
            mixed(false)
            // (it stays ready for a while: they may only want to compare)
            warmSince = now()
        }
        val prevSubLang = track?.subtitles?.format?.language ?: has?.code
        stop()
        sources?.clearSubtitle()
        activeSubtitleKey = null
        exo?.let { leaveBorrowSub(it, prevSubLang) }
        prefs.borrowed = null
        prefs.borrowedSince = null
    }

    /**
     * The viewer chose the borrowed one in the list again. [select] has the player read it: at once when it plays already or enough of it
     * is there, else the video goes on with its own sound until then, as with a first pick (`turnsNow` in the proof).
     */
    fun pickAgain(select: () -> Unit) {
        if (!stillAllowed()) return
        val language = has ?: return
        val which = track ?: return
        val exo = exo ?: return
        // (it was just lost, and the spare is on its way; or it's getting ready already)
        if (failoverJob?.isActive == true || returning) {
            // (they keep this one all the same: another isn't to come on over it)
            if (syncing != null) {
                offer = null
                stopListening()
                stateChanged()
            }
            return
        }
        offer = null
        val plays = turns.sound == BorrowTurns.Sound.BORROWED
        stop()
        val turn = turns.pick()
        trackTurn = turn
        remember(language)
        fun ready(): Boolean {
            val at = exo.currentPosition * 1000
            which.follow(at, buffered(exo))
            return BorrowRules.turnsNow(plays, which.aheadUs(at) / 1000)
        }
        if (!plays) which.prime(exo.currentPosition * 1000, buffered(exo))
        fun anew() {
            // (its copy is gone: looked for as if it was never there)
            turns.found(turn, BorrowTurns.Answer.STAY)
            if (track === which) drop()
            pick(language)
        }
        fun begin() {
            // (in pieces it can only be mixed)
            if (!which.map.simple && !canMix(exo, which.format)) return anew()
            turns.found(turn, BorrowTurns.Answer.BORROW)
            activateBorrowSub(which.subtitles)
            if (!plays || mixed) mixIn(exo, which)
            select()
            playing?.let { if (sync == BorrowSync.FAILED && it.fit is BorrowFit.Unsure && it.listen?.verdict(freeLine()) == null) listenOn(which, it) }
        }
        if (ready()) return begin()
        returning = true
        getting = language
        failed -= language
        stateChanged()
        onWorking()
        asking = scope.launch {
            val began = now()
            while (!which.over && stillAllowed() && now() - began < PRIME_MS && !ready()) delay(150)
            val there = !which.over && stillAllowed() && ready()
            asking = null
            returning = false
            getting = null
            stateChanged()
            onWorking()
            if (there) begin() else anew()
        }
    }

    private fun stopListening() {
        if (listenJob?.isActive == true && spareJob?.isActive != true) compare?.done()
        listenJob?.cancel()
        listenJob = null
        syncing = null
        if (sync == BorrowSync.SYNCING) sync = BorrowSync.FAILED
    }

    private fun stop() {
        if (asking?.isActive == true && spareJob?.isActive != true) compare?.done()
        stopListening()
        asking?.cancel()
        asking = null
        // (what was being got ready is nobody's again, with its limit)
        if (aheadJob?.isActive == true && aheadAsked) { aheadAsked = false; compare?.most = aheadMost }
        // (the player never came to read it, so nobody else says it may rest)
        if (returning) track?.let { it.rest(); mix?.rest(it) }
        returning = false
        val failing = failoverJob?.isActive == true
        failoverJob?.cancel()
        failoverJob = null
        stopPreview()
        trying?.close()
        trying = null
        getting = null
        stateChanged()
        onWorking()
        starvedMs = 0
        // (its sound was lost already, and now nothing takes over)
        if (failing) drop()
    }

    private fun remember(language: BorrowLanguage) {
        prefs.borrowed = listOf(language.name, language.code, language.region).joinToString("|")
        prefs.audioLanguage = language.code
    }

    /** The last episode's sound was borrowed: this one's too, when it doesn't have the language itself */
    private fun again() {
        val (name, code, region) = prefs.borrowed?.split('|')?.takeIf { it.size == 3 } ?: return
        val language = BorrowLanguage(name, code, region)
        val since = prefs.borrowedSince
        val crashed = since != null && VeraExit.crashedSince(host.activity, since)
        if (BorrowRules.comesBack(saved = true, BorrowRules.has(spoken(), language, stream.optString("originalLanguage")), marked = since != null, crashed)) pick(language, byItself = true)
        else if (crashed) {
            Log.w(TAG, "the app closed on it the last time: it stays off")
            prefs.borrowed = null
            prefs.borrowedSince = null
            host.flash("Vera closed with the ${language.name} audio on last time, so it's off now. You can pick it again under Audio", 6000)
        }
    }

    /** The player can't go on. When that's this sound's doing the film does, with its own: true. */
    fun failed(error: PlaybackException): Boolean {
        val exo = exo ?: return false
        val e = error as? ExoPlaybackException ?: return false
        val mime = e.rendererFormat?.sampleMimeType
        // (a sound output that fails doesn't always say for which track, but it's one of the sound's own codes)
        val sound = MimeTypes.isAudio(mime) || error.errorCode in PlaybackException.ERROR_CODE_AUDIO_TRACK_INIT_FAILED..PlaybackException.ERROR_CODE_AUDIO_TRACK_OFFLOAD_INIT_FAILED
        // (mixed in, the player doesn't read it: whatever failed is the video's)
        val plays = turns.sound == BorrowTurns.Sound.BORROWED && track != null && !mixed
        if (!BorrowRules.itsFault(plays, e.type == ExoPlaybackException.TYPE_RENDERER, sound, e.type == ExoPlaybackException.TYPE_UNEXPECTED)) return false
        Log.w(TAG, "the player failed on ${track?.format?.sampleMimeType}: ${error.errorCodeName}", error)
        VeraCrashLog.record(host.activity, "player", "failed", null, error.errorCode)
        val name = has?.name ?: "borrowed"
        stop()
        drop()
        prefs.borrowed = null
        host.flash("The $name audio doesn't play on this device. Back to the video's own", 5000)
        exo.prepare()
        return true
    }

    private fun viewerMatches(): Boolean {
        val who = stream.optString("viewer")
        return who.isEmpty() || DevicePlatform.stremio()?.viewer?.value?.id == who
    }

    private fun stillAllowed(): Boolean = viewerMatches() && (!stream.optBoolean("veraAdultAllowed") ||
        DevicePlatform.stremio()?.veraAdultOn(stream.optString("viewer")) == true)

    private fun videoHost(): String =
        stream.optString("resolvedUrl").toHttpUrlOrNull()?.host
            ?: stream.optString("url").toHttpUrlOrNull()?.host
            ?: ""

    private fun guardFor(): VeraMediaGuard = VeraMediaGuard(stream, ::stillAllowed)

    private fun makeLink(copy: BorrowCopySpec, without: MutableSet<String>, expects: Long = -1L): BorrowLink? {
        val agent = "dxbi-tv/${BuildConfigVersion.name(host.activity)}"
        val place = copy.url.toHttpUrlOrNull() ?: return null
        val http = VeraHttp.streamClientBuilder().connectTimeout(8, TimeUnit.SECONDS).readTimeout(12, TimeUnit.SECONDS)
            .addNetworkInterceptor(VeraStreamHeaderInterceptor(place, copy.headers, agent))
        return BorrowLink(http, copy.url, agent, guardFor(), onBlocked = { without += copy.url }, expects = expects)
    }

    /** The video goes on as it is until the other sound is there. */
    fun pick(language: BorrowLanguage, byItself: Boolean = false) = pick(language, byItself, null)

    /** [anyway]: the viewer wants this one although it can't be told whether it fits. Or it's known by now, and comes on by itself. */
    private fun pick(language: BorrowLanguage, byItself: Boolean, anyway: BorrowUnsure?) {
        if (!possible || getting == language || !stillAllowed()) return
        started = true
        if (!byItself && offer?.language == language) return takeOffer()
        offer = null
        // (it's being got ready already: that one is waited for)
        val coming = aheadJob?.takeIf { it.isActive && aheadLanguage == language }
        // (if it's only being listened to, that ends with the place it's at, and goes on here from what was found)
        if (!byItself) prefs.lastAudio = language.code
        val theirs = if (coming != null) trying else null
        if (coming == null) aheadJob?.cancel() else trying = null
        if (coming == null && ahead?.language != language) dropAhead()
        stop()
        aheadAsked = coming != null
        compare?.most = Long.MAX_VALUE
        spareJob?.cancel()
        compare?.count()
        trying = theirs
        val turn = turns.pick()
        getting = language
        onWorking()
        failed -= language
        unfit -= language
        stateChanged()
        asking = scope.launch {
            var openStartMs = now()
            // (the last copy has what's left of [ALL_MS])
            fun left() = minOf(PRIME_MS, ALL_MS - (now() - openStartMs))
            coming?.join()
            // (a tap while the video is still being opened: how long it is says which copies fit)
            val opening = now()
            while ((exo?.duration ?: 0) <= 0 && now() - opening < PRIME_MS && stillAllowed()) delay(WAIT_STEP_MS)
            openStartMs = now()
            var round = (if (anyway != null) anyway(anyway, language, ::left) else takeAhead(language)?.takeIf { waitUntilReady(it.found!!, minOf(AHEAD_MS, left())) != null })
                ?: if (anyway != null && byItself) Round(listOf(anyway.copy.copy), BorrowOpenOutcome(null, null, 0, 0, 0, 1, 0, false), null, null, null, "", true, 0)
                else look(language, byItself, ::left)
            if (anyway == null && BorrowRules.triesAgain(0, round.found != null || round.unsure != null, byItself, round.link.isNotEmpty(), round.copies.isNotEmpty(), round.wire) && left() > AGAIN_MS && stillAllowed()) {
                Log.i(TAG, "none of ${round.copies.size}, once more")
                delay(AGAIN_MS)
                round = look(language, byItself, ::left)
            }
            var found = round.found
            var keptSpare = round.spare
            val chosen = round.chosen
            val openOutcome = round.outcome
            val copies = round.copies
            val link = round.link
            val vHost = videoHost()
            val mismatch = found == null && (byItself && lengthMismatch || round.others)
            val allowed = stillAllowed()
            if (!allowed) {
                if (previewing === found) stopPreview()
                found?.close()
                found = null
                keptSpare = null
            }
            val answer = (if (!allowed) BorrowTurns.Answer.STAY else if (found != null) BorrowTurns.Answer.BORROW else if (round.unsure != null) BorrowTurns.Answer.ASK
                else if (link.isNotEmpty()) BorrowTurns.Answer.SWITCH else BorrowTurns.Answer.STAY)
                .let { if (byItself) BorrowTurns.byItself(it) else it }
            if (!turns.found(turn, answer)) {
                if (previewing === found) stopPreview()
                found?.close()
                compare?.done()
                return@launch
            }
            val winnerCost = chosen?.cost
            val logEntry = BorrowLog.Entry(
                lang = language.code,
                copiesOffered = copies.size,
                opened = openOutcome.openedCount,
                refusedOver1Rps = openOutcome.refusedOverCap,
                allRefusedFallback = openOutcome.allRefusedFallback,
                winnerContainer = if (winnerCost?.isMp4 == true) "mp4" else if (chosen != null) "mkv" else "none",
                winnerHostSameAsVideo = chosen != null && vHost.isNotEmpty() && BorrowRules.sameServiceKey(chosen.host) == BorrowRules.sameServiceKey(vHost),
                winnerTracks = winnerCost?.totalTracks ?: 0,
                winnerChannels = chosen?.format?.channelCount?.coerceAtLeast(0) ?: 0,
                winnerEstReqPerSec = winnerCost?.estimatedReqPerSec ?: 0.0,
                winnerGopSec = winnerCost?.avgCueGapSec ?: 0.0,
                winnerBitrateBps = winnerCost?.bitrateBps ?: 0L,
                sparePresent = keptSpare != null,
                spareSameHostAsWinner = keptSpare != null && chosen != null && BorrowRules.sameServiceKey(keptSpare.host) == BorrowRules.sameServiceKey(chosen.host),
                openWallMs = openOutcome.openWallMs,
                primeWallMs = round.primeWallMs,
                openRequests = openOutcome.openRequests,
                openBytes = openOutcome.openBytes,
                failoverReason = "none",
                outcome = answer.name.lowercase(),
                winnerSequential = chosen?.sequentialOnly == true,
                fit = BorrowFitRules.word(round.fit, found?.map ?: BorrowMap.NONE),
                fitLaterMs = (found?.takeIf { !it.map.simple }?.let { it.laterUs - it.viewerUs } ?: round.fit?.laterUs ?: 0) / 1000,
                compared = compare?.compared ?: 0,
                compareWallMs = compare?.wallMs ?: 0,
                compareRequests = compare?.requests ?: 0,
            )
            lastLog = logEntry
            BorrowLog.record(logEntry)
            getting = null
            onWorking()
            when (answer) {
                BorrowTurns.Answer.BORROW -> {
                    asking = null // (done with looking: from here on its spare may take over)
                    stateChanged()
                    play(found!!, language, turn, keptSpare, wholeBps(chosen), of = round.copy)
                    proveSpare(round.spares)
                }
                BorrowTurns.Answer.ASK -> {
                    unsure = round.unsure
                    // (they can have it played at once: until it's told, the row in the menu says so)
                    offer = BorrowOffer(language, "", anyway = true)
                    syncing = language
                    stateChanged()
                }
                BorrowTurns.Answer.SWITCH -> {
                    ask(BorrowOffer(language, link))
                    // (the phone has a button for it, once the menu is closed)
                    if (limits.lotBytes != null) host.flash("Only another stream has ${language.name}. Pick it again to switch", 5000)
                }
                BorrowTurns.Answer.STAY -> {
                    failed += language
                    if (mismatch) unfit += language
                    stateChanged()
                    host.flash(
                        if (mismatch) "${language.name} audio doesn't match this copy. Using its own."
                        else "Couldn't get ${language.name} audio for this one",
                        3500,
                    )
                }
            }
            if (answer != BorrowTurns.Answer.BORROW) {
                asking = null
                if (answer == BorrowTurns.Answer.ASK) round.unsure?.let { listen(it, turn, byItself) } else compare?.done()
                // (what plays goes on, and its spare was being looked at)
                if (track != null && spare == null) proveSpare(spares)
            }
        }
    }

    /**
     * More places of [copy] until it's known how it goes with the video. [BorrowFit.Unsure]: it can't be told. What plays goes first, and
     * [goesOn] says whether anybody still wants to know. It ends at [till].
     */
    private suspend fun hearOut(compare: BorrowCompare, copy: BorrowSpare, till: Long, lowMs: Long = BorrowRules.FILM_LOW_MS, leaves: Long = BorrowPace.LOW, goesOn: () -> Boolean): BorrowFit? {
        // (what it waits for can take a while, and whoever asked may be gone sooner)
        suspend fun rest(mostMs: Long) { val end = minOf(till, now() + mostMs); while (now() < end && goesOn()) delay(WAIT_STEP_MS) }
        while (goesOn() && stillAllowed()) {
            val exo = exo ?: return null
            val fit = compare.verdict(copy, exo.duration, freeLine())
            if (fit != null && fit !is BorrowFit.Unsure) return fit
            val left = till - now()
            if (left <= 0) return fit ?: BorrowFit.Unsure(copy.listen?.guess())
            val apart = freeLine() && canMix(exo, copy.format) && BorrowListen.asksPieces(compare.found(copy), copy.apart, ended = fit != null || left <= PRIME_MS)
            if (fit != null && !apart) return fit
            val busy = asking?.isActive == true || failoverJob?.isActive == true || spareJob?.isActive == true
            // (near its end the video has little left to load)
            val low = filmBufMs < lowMs && exo.isLoading
            if (busy || low || paceLeft(copy) < leaves + LOOK_TAKES) rest(TICK_MS)
            else if (apart) {
                val at = exo.currentPosition
                compare.apart(copy, exo.duration, at, at + PIECES_AHEAD_MS, minOf(PRIME_MS, left), leaves)
                // (it is, though maybe not known yet where the viewer is: [placed])
                if (copy.fit === BorrowFit.Moves) return BorrowFit.Moves
            } else if (!compare.listen(copy, exo.duration, PRIME_MS, leaves)) rest(SPARE_LATER_MS)
        }
        return null
    }

    /** Whether one that was cut, or runs at another speed, can be played where the viewer is. That's found out by [till] or not at all. */
    private suspend fun placed(compare: BorrowCompare, copy: BorrowSpare, till: Long, leaves: Long = BorrowPace.RESERVE): Boolean {
        val exo = exo ?: return false
        if (!looksOn(copy)) return false
        val left = minOf(PRIME_MS, till - now())
        if (left > 0) exo.currentPosition.let { compare.pieces(copy, exo.duration, it, it + PIECES_AHEAD_MS, left, leaves) }
        return way(copy) != null
    }

    /** The one *Play anyway* is for, of those that aren't known to be something else, or cut where that can't be played */
    private fun offered(language: BorrowLanguage, copies: List<BorrowSpare>): BorrowUnsure? = BorrowListen.offers(copies.map { if (it.fit === BorrowFit.Moves && !looksOn(it)) BorrowFit.Another else it.fit })?.let(copies::get)
        ?.let { BorrowUnsure(language, it, BorrowFit.Unsure(it.listen?.guess() ?: (it.fit as? BorrowFit.Unsure)?.guessMs), copies) }

    /** What can't be told yet is listened to while the video goes on with what it has. Once one fits it comes on by itself (`comesOn`). */
    private fun listen(of: BorrowUnsure, turn: Int, byItself: Boolean) {
        val compare = compare ?: return
        val language = of.language
        if (!byItself) host.flash("Syncing the ${language.name} audio. It comes on by itself", 4000)
        listenJob = scope.launch {
            var ready: BorrowSpare? = null
            // (all of them together: `one_time_for_all`)
            val till = now() + LISTEN_MS
            for (copy in of.all.take(LISTEN_COPIES)) {
                val fit = hearOut(compare, copy, till) { turns.turn == turn } ?: break
                // (*Play anyway* can be tapped while this one is placed, or the next one is listened to)
                if (turns.turn == turn) unsure = offered(language, of.all)
                if (fit is BorrowFit.Fits || fit === BorrowFit.Moves && placed(compare, copy, till)) { ready = copy; break }
            }
            if (turns.turn != turn) return@launch
            listenJob = null // (from here on it's a pick like any other, which would stop this)
            syncing = null
            offer = null
            stateChanged()
            if (!stillAllowed()) return@launch compare.done()
            if (ready != null) return@launch pick(language, byItself = true, BorrowUnsure(language, ready, ready.fit!!))
            compare.done()
            unsure = offered(language, of.all)
            if (unsure == null) {
                failed += language
                unfit += language
                host.flash("${language.name} audio doesn't match this copy. Using its own.", 3500)
            } else {
                ask(BorrowOffer(language, "", anyway = true))
            }
        }
    }

    /** The viewer didn't want to wait: [which] plays by a guess, and is put in its place once that's known */
    private fun listenOn(which: BorrowTrack, copy: BorrowSpare) {
        val compare = compare ?: return
        val language = has ?: return
        // (one is listened to at a time, and the language they chose last goes first)
        if (syncing != null) { sync = BorrowSync.FAILED; return }
        listenJob?.cancel()
        sync = BorrowSync.SYNCING
        listenJob = scope.launch {
            val till = now() + LISTEN_MS
            val fit = hearOut(compare, copy, till) { track === which && !which.over }
            val fits = fit is BorrowFit.Fits || fit === BorrowFit.Moves && placed(compare, copy, till)
            if (track !== which) return@launch
            listenJob = null
            val map = if (fits && stillAllowed()) way(copy) else null
            if (map == null) {
                sync = BorrowSync.FAILED
                stateChanged()
                return@launch compare.done()
            }
            // (`landed`: what they set by ear was for want of this)
            timing.reset()
            // (the player's own line of sound can't be moved that far while it plays)
            if (!mixed) return@launch pick(language, byItself = true, BorrowUnsure(language, copy, copy.fit!!))
            which.fit(map)
            sync = BorrowSync.SYNCED
            stateChanged()
            keep(which, copy)
        }
    }

    /** The viewer wants the one that plays to be tried once more */
    fun syncAgain() {
        val which = track ?: return
        val copy = playing ?: return
        if (!canSyncAgain || !stillAllowed()) return
        copy.listen?.again()
        copy.apart = false
        copy.fit = BorrowFit.Unsure(copy.listen?.guess())
        listenOn(which, copy)
    }

    private fun ask(new: BorrowOffer) {
        offer = new
        // (it doesn't lie over the film for good)
        scope.launch { delay(OFFER_MS); if (offer === new) leaveOffer() }
        stateChanged()
    }

    /** The viewer wants the other stream: the page goes on with it from this second. Or the sound that may not fit. */
    fun takeOffer() {
        val offer = offer ?: return
        this.offer = null
        if (!stillAllowed()) return stateChanged()
        if (offer.anyway) return pick(offer.language, byItself = false, anyway = unsure)
        remember(offer.language)
        PlaybackBus.veraSwitch = offer.link
        PlaybackBus.veraSwitchLabel = "${offer.language.name} audio"
        host.flash("Switching to a stream with ${offer.language.name} audio…", 3000)
        host.finishWith()
    }

    fun leaveOffer() {
        offer = null
        stateChanged()
    }

    // ---- The viewer's other language, before they ask

    private var aheadLanguage: BorrowLanguage? = null
    /** They picked it while it was being got ready */
    private var aheadAsked = false
    /** [BorrowCompare.most] while nobody asked for it */
    private var aheadMost = Long.MAX_VALUE

    private class BorrowAhead(val language: BorrowLanguage, val round: Round, val track: BorrowTrack)

    private fun early(exo: ExoPlayer) {
        val aheadMs = if (exo.isLoading) exo.totalBufferedDuration else Long.MAX_VALUE
        if (!BorrowMixRules.early(mix != null, freeLine(), limits.behindBytes < BorrowTrack.DEFAULT_BEHIND_BYTES, exo.isPlaying, playedMs, aheadMs, aheadTried,
                busy = asking?.isActive == true || listenJob?.isActive == true || spareJob?.isActive == true || track != null || !started)) return
        aheadTried = true
        if (!stillAllowed()) return
        aheadJob = scope.launch {
            // (only from the list the page has already, and only what that says is ready: nobody asked for it)
            val all = parse(page("phone.veraAudioElsewhere", early = true) as? JSONArray) ?: return@launch
            if (languages == null) languages = all
            // (not one they picked already, without luck)
            val language = BorrowMixRules.which(wantedLanguages(), others().filter { it !in failed && it !in unfit && it != unsure?.language }) ?: return@launch
            aheadLanguage = language
            val began = now()
            val before = compare?.bytes ?: 0
            // (not once they picked it: then it's theirs)
            aheadMost = before + BorrowMixRules.EARLY_BYTES
            if (!aheadAsked) compare?.most = aheadMost
            try {
                // (once they picked it no other copy is begun with here: the one that's compared is what they wait for, and the rest is theirs)
                fun left() = if (aheadAsked) maxOf(LEAST_MS, PRIME_MS - (now() - began)) else minOf(PRIME_MS, ALL_MS - (now() - began))
                var round = look(language, byItself = true, left = ::left, early = true, goesOn = ::worksEarly)
                if (round.found == null) round = round.unsure?.let { hearEarly(it) } ?: return@launch
                val found = round.found ?: return@launch
                trying = null
                // (what's there stays, and the next piece is only asked for when they open the menu or pick it)
                found.rest()
                ahead = BorrowAhead(language, round, found)
                Log.i(TAG, "${language.code} is ready, ${now() - began} ms")
            } finally {
                Log.i(TAG, "early: ${((compare?.bytes ?: 0) - before) shr 20} MB compared, ${now() - began} ms")
                compare?.most = Long.MAX_VALUE
                // (whoever asked goes on with the video's file, and lets go of it later)
                if (asking?.isActive != true && listenJob?.isActive != true && spareJob?.isActive != true) compare?.done()
            }
        }
    }

    private fun worksEarly() = BorrowMixRules.worksOn(freeLine(), stillAllowed(), aheadAsked, compare?.spent == true)

    /** Goes on with what the early look couldn't tell until one fits, and loads that one (`BorrowMixSpec.lean`, section 7). Nothing of it is heard or said: it isn't
     *  [listen], which belongs to a pick. null: none so far, and [BorrowCompare] keeps what's known for whoever picks it. */
    private suspend fun hearEarly(of: BorrowUnsure): Round? {
        val compare = compare ?: return null
        val till = now() + LISTEN_MS
        for (copy in of.all.take(LISTEN_COPIES)) {
            val fit = hearOut(compare, copy, till, BorrowMixRules.EARLY_AHEAD_MS, BorrowPace.EARLY, ::worksEarly) ?: return null
            // (one in pieces can need another look where they are, and by now they may wait for it: then it's theirs)
            if (fit is BorrowFit.Fits || fit === BorrowFit.Moves && !aheadAsked && placed(compare, copy, till, BorrowPace.EARLY)) return anyway(BorrowUnsure(of.language, copy, copy.fit!!), of.language) { PRIME_MS }
        }
        return null
    }

    private fun takeAhead(language: BorrowLanguage): Round? {
        val ahead = ahead ?: return null
        this.ahead = null
        aheadSince = 0
        // (in pieces it may not be known yet how it goes where they are by now: then it's looked at again)
        if (ahead.language != language || ahead.track.over || !stillAllowed() || !ahead.track.map.known((exo?.currentPosition ?: 0) * 1000)) {
            ahead.track.close()
            return null
        }
        trying = ahead.track
        return ahead.round
    }

    private fun dropAhead() {
        aheadJob?.cancel()
        ahead?.track?.close()
        ahead = null
        aheadSince = 0
    }

    /**
     * What one look at the copies came to. [wire]: one failed by its connection, not by what's in it. Where they're compared: [fit] says
     * how [found] ([copy]'s sound) or [unsure] goes with the video, [spares] weren't compared yet, and with [others] each one was something else.
     */
    private class Round(
        val copies: List<BorrowCopySpec>, val outcome: BorrowOpenOutcome, val chosen: BorrowOpened?, val spare: BorrowSpare?,
        val found: BorrowTrack?, val link: String, val wire: Boolean, val primeWallMs: Long,
        val fit: BorrowFit? = null, val spares: List<BorrowSpare> = emptyList(), val unsure: BorrowUnsure? = null, val others: Boolean = false,
        val copy: BorrowSpare? = null,
    )

    /** The copy that may not fit, with enough loaded to turn to it; null when it's gone */
    private suspend fun anyway(of: BorrowUnsure, language: BorrowLanguage, left: () -> Long): Round? {
        val exo = exo ?: return null
        val copy = of.copy
        fun round(opened: BorrowOpened, found: BorrowTrack) =
            Round(listOf(copy.copy), BorrowOpenOutcome(null, null, 0, 0, 0, 1, 0, false), opened, null, found, "", false, 0, fit = copy.fit, copy = copy)
        if (copy.fit === BorrowFit.Moves) {
            inPieces(compare ?: return null, copy, language, LinkedHashSet(), left)?.let { (opened, sound) -> return round(opened, sound) }
            // (it isn't known where the viewer is: only when they said so it plays by a guess)
            if (of.fit === BorrowFit.Moves) return null
        }
        val opened = promoteSpareLink(copy, LinkedHashSet()) ?: return null
        val made = startTrackFor(opened, language, way(copy) ?: BorrowMap.shift(of.fit.laterUs)) ?: run { opened.closeLink(); return null }
        val found = waitUntilReady(made, left()) ?: return null
        if (copy.fit !is BorrowFit.Fits) {
            copy.anyway = true
            copy.fit = of.fit
            compare?.accept(of, exo.duration)
        }
        return round(opened, found)
    }

    /**
     * Compares the copies with the video, in this order, until one fits (`outcome` in `BorrowSyncSpec.lean`). Its sound begins to
     * load once the first place agrees: that takes dozens of requests, and all the copies can be on one host. When none fits as it
     * is, one that was cut differently or runs at another speed is looked at further ([inPieces]).
     */
    private suspend fun compared(
        compare: BorrowCompare, first: BorrowOpened, others: List<BorrowSpare>, language: BorrowLanguage,
        without: MutableSet<String>, left: () -> Long, goesOn: () -> Boolean, onWire: () -> Unit, manual: Boolean,
        done: (BorrowSpare?, BorrowOpened?, BorrowTrack?, BorrowFit?, List<BorrowSpare>, BorrowUnsure?, Boolean) -> Round,
    ): Round {
        val queue = ArrayDeque(others)
        var next: BorrowOpened? = first
        val maybe = ArrayList<BorrowSpare>()
        var known = true
        val moving = ArrayList<BorrowSpare>()
        while (true) {
            val opened = next ?: break
            val index = opened.index()
            var made: BorrowTrack? = null
            val fit: BorrowFit
            val map: BorrowMap?
            var asking = true
            var handed = false
            try {
                val turn = turns.turn
                val player = exo
                // An extra read of both files is for an unmetered connection with enough
                // video loaded and requests left on both hosts. Check again before reading.
                fun room() = freeLine() && filmBufMs >= BorrowRules.FRONT_MS && paceLeft(index) >= BorrowPace.RESERVE + 3 * LOOK_TAKES
                val preview = if (!manual || player == null || track != null || !canMix(player, opened.format) || !room()) null
                else BorrowPreview(player.currentPosition, ::room) { window, shift ->
                    scope.launch {
                        val sound = made ?: return@launch
                        while (asking && sound === trying && !sound.over && window.canStart(player.currentPosition) &&
                            sound.aheadUs(player.currentPosition * 1000) < READY_US) {
                            sound.follow(player.currentPosition * 1000, buffered(player))
                            delay(WAIT_STEP_MS)
                        }
                        if (!asking || turn != turns.turn || sound !== trying || sound.over || track != null || sound.viewerUs != 0L) return@launch
                        if (!window.canStart(player.currentPosition)) {
                            Log.i(TAG, "local audio skipped, ${window.untilMs - player.currentPosition} ms left")
                            return@launch
                        }
                        if (!canMix(player, opened.format) || !stillAllowed()) return@launch
                        sound.fit(-shift * 1000)
                        sound.prime(player.currentPosition * 1000, buffered(player))
                        previewing = sound
                        mix?.preview(sound, window)
                        previewJob = scope.launch { followPreview(player, sound, window, turn) }
                        Log.i(TAG, "local audio checked, ${window.untilMs - player.currentPosition} ms left")
                    }
                }
                fit = compare.fit(index, player?.duration ?: 0, left(), free = freeLine(), preview = preview) { laterUs ->
                    scope.launch {
                        if (asking && turn == turns.turn && made == null) made = startTrackFor(opened, language, BorrowMap.shift(laterUs))?.also { trying = it }
                    }
                }
                asking = false
                // The verdict can change the time map. Discard any look made with the old one.
                if (made != null && previewing === made) {
                    previewJob?.cancel()
                    previewJob = null
                }
                map = way(index)
                if (map != null) {
                    val sound = made ?: startTrackFor(opened, language, map)
                    made = sound
                    sound?.fit(map)
                    handed = sound != null // (it closes it itself)
                    sound?.let { waitUntilReady(it, left()) }?.let { return done(index, opened, it, fit, queue.toList(), null, false) }
                }
            } finally {
                asking = false
                if (previewing === made && (!handed || made?.over == true)) stopPreview()
                if (!handed) {
                    if (trying === made) trying = null
                    made?.close() ?: opened.closeLink()
                }
            }
            // (it couldn't be loaded)
            if (map != null) onWire()
            // (one that couldn't be told is listened to first: most only need a shift, and [hearOut] asks for the pieces when it's time)
            else if (fit === BorrowFit.Moves && looksOn(index)) moving += index
            if (!fit.knownNot) known = false
            if (fit === BorrowFit.Another) without += opened.copy.url
            if (fit is BorrowFit.Unsure) maybe += index
            next = null
            while (next == null && queue.isNotEmpty() && goesOn() && left() > (if (moving.isEmpty()) LEAST_MS else PIECES_MS) && stillAllowed()) next = promoteSpareLink(queue.removeFirst(), without)
        }
        for (index in moving) {
            if (left() <= LEAST_MS || !stillAllowed() || !goesOn()) break
            val (opened, sound) = inPieces(compare, index, language, without, left) ?: continue
            return done(index, opened, sound, sound.map.let { if (it.simple) BorrowFit.Fits(-it.laterAt(0) / 1000) else BorrowFit.Moves }, queue.toList() + (moving - index), null, false)
        }
        // (the one with the most alike so far is listened to first: another episode's would take all its places before it's left)
        maybe.sortByDescending { compare.found(it).size }
        val unsure = maybe.firstOrNull()?.let { BorrowUnsure(language, it, it.fit!!, maybe) }
        return done(null, null, null, unsure?.fit, emptyList(), unsure, known && queue.isEmpty())
    }

    /**
     * Where a copy that was compared is heard at which place of the video; null: it isn't, or not where the viewer is. One in pieces, or
     * at another speed, can only be mixed: the player itself takes a sound as it is.
     */
    private fun way(copy: BorrowSpare): BorrowMap? {
        val exo = exo ?: return null
        val fit = copy.fit
        val pieces = copy.pieces
        val map = pieces?.map
        return when {
            map != null && !map.simple -> map.takeIf { pieces.begun && canMix(exo, copy.format) && it.known(exo.currentPosition * 1000) }
            fit is BorrowFit.Fits -> BorrowMap.shift(fit.laterUs)
            fit === BorrowFit.Moves -> map?.takeIf { pieces.begun }
            fit is BorrowFit.Unsure && copy.anyway -> BorrowMap.shift(fit.laterUs)
            else -> null
        }
    }

    /** Whether it's worth it to find out more of one that [way] has no answer for: it takes a few dozen looks, and each one data */
    private fun looksOn(copy: BorrowSpare): Boolean =
        copy.pieces != null && freeLine() && exo?.let { canMix(it, copy.format) } == true

    /** Finds out how [index] goes with the video around the viewer, and loads its sound as soon as it's known where that is */
    private suspend fun inPieces(compare: BorrowCompare, index: BorrowSpare, language: BorrowLanguage, without: MutableSet<String>, left: () -> Long): Pair<BorrowOpened, BorrowTrack>? {
        val exo = exo ?: return null
        var opened: BorrowOpened? = null
        var made: BorrowTrack? = null
        var handed = false
        fun begin(map: BorrowMap) {
            if (made != null) return
            val copy = promoteSpareLink(index, without) ?: return
            opened = copy
            made = startTrackFor(copy, language, map)?.also { trying = it }
        }
        val soon = scope.launch {
            // (it's only said to be in pieces once the looking is over)
            while (index.pieces?.let { it.begun && it.map.known(exo.currentPosition * 1000) } != true) delay(WAIT_STEP_MS)
            index.pieces?.map?.let(::begin)
        }
        try {
            val at = exo.currentPosition
            if (!compare.pieces(index, exo.duration, at, at + PIECES_AHEAD_MS, left())) return null
            soon.cancel()
            val map = way(index) ?: return null
            begin(map)
            val sound = made ?: return null
            sound.fit(map)
            handed = true
            return waitUntilReady(sound, left())?.let { opened!! to it }
        } finally {
            soon.cancel()
            if (!handed) {
                if (trying === made) trying = null
                made?.close() ?: opened?.closeLink()
            }
        }
    }

    /**
     * What was compared before it plays says enough to begin with. The rest of the video is looked at while it plays, well before the
     * viewer gets there: a cut can be anywhere, and two of them can cancel each other out.
     */
    private fun keep(which: BorrowTrack, copy: BorrowSpare) {
        val compare = compare ?: return
        keepJob = scope.launch {
            var looked = false
            while (track === which && !which.over) {
                delay(2 * TICK_MS)
                val exo = exo ?: break
                val pieces = copy.pieces ?: break
                val at = exo.currentPosition
                val till = at + KEEP_AHEAD_MS
                if (asking?.isActive == true || failoverJob?.isActive == true) continue
                if (!pieces.asks(at, till)) {
                    if (looked && spareJob?.isActive != true) compare.done()
                    looked = false
                    continue
                }
                // (what plays goes first, and the film before that)
                val short = which.map.known(at * 1000) && which.aheadUs / 1000 < BorrowRules.FRONT_MS
                if (!mixed || !freeLine() || !stillAllowed() || filmBufMs < BorrowRules.FILM_LOW_MS || short || paceLeft(copy) < LOOK_NEEDS) continue
                looked = true
                val before = pieces.save()
                compare.more(copy, exo.duration, at, till, PRIME_MS)
                if (track !== which) break
                if (!pieces.map.same(which.map, 0, exo.duration * 1000)) which.fit(pieces.map)
                // (the connection: it's tried again in a while)
                if (pieces.save() == before) delay(SPARE_LATER_MS)
            }
        }
    }

    /** What comparing [copy] can ask of both hosts: what plays asks one of them, too */
    private fun paceLeft(copy: BorrowSpare) = minOf(BorrowPace.of(copy.host).left(), BorrowPace.of(videoHost()).left())

    /** Which of [all] can take over from the sound that plays. That one loads first. */
    private fun proveSpare(all: List<BorrowSpare>) {
        val compare = compare ?: return
        val which = track ?: return
        spareJob?.cancel()
        spares = all
        fun settled() {
            compare.done()
            spareJob = null
            lostMeanwhile?.let { (e, code) -> lostMeanwhile = null; lost(which, e, code) }
        }
        if (all.isEmpty()) return settled()
        spareJob = scope.launch {
            val began = now()
            while (!which.over && which.aheadUs / 1000 < BorrowRules.FRONT_MS && now() - began < SPARE_LATER_MS) delay(TICK_MS)
            for (copy in all.take(MOST_SPARES)) {
                val asked = now()
                while (!which.over && paceLeft(copy) < SPARE_NEEDS && now() - asked < SPARE_MOST_MS) delay(SPARE_LATER_MS / 5)
                if (track !== which || !stillAllowed()) break
                compare.fit(copy, exo?.duration ?: 0, PRIME_MS, BorrowPace.LOW)
                if (track !== which) break
                if (way(copy) == null) {
                    val at = exo?.currentPosition ?: 0
                    if (!looksOn(copy) || !compare.pieces(copy, exo?.duration ?: 0, at, at + PIECES_AHEAD_MS, PRIME_MS, BorrowPace.LOW)) continue
                    if (track !== which) break
                }
                spare = copy
                lastLog = lastLog?.copy(sparePresent = true)
                break
            }
            settled()
        }
    }

    /** Asks the page for the copies that have [language], opens them and loads the best one's sound */
    private suspend fun look(language: BorrowLanguage, byItself: Boolean, left: () -> Long, early: Boolean = false, goesOn: () -> Boolean = { true }): Round {
        lengthMismatch = false
        val wire = java.util.concurrent.atomic.AtomicBoolean(false)
        val from = page("phone.veraAudioFrom", language.name, early = early) as? JSONObject
        val copies = from?.optJSONArray("copies")?.let { l -> (0 until l.length()).map { l.getJSONObject(it) } }.orEmpty().map { c ->
            val headers = c.optJSONObject("headers")
            BorrowCopySpec(
                url = c.getString("url"),
                headers = headers?.keys()?.asSequence()?.associateWith(headers::getString).orEmpty(),
            )
        }
        var link = from?.optString("link").orEmpty()
        val without = Collections.synchronizedSet(LinkedHashSet<String>())
        val exoNow = exo
        val vHost = videoHost()
        val openOutcome =
            if (exoNow == null) BorrowOpenOutcome(null, null, 0L, 0, 0L, 0, 0, false)
            else BorrowPool.openParallel(
                copies = copies,
                videoHost = vHost,
                stillAllowed = ::stillAllowed,
                openOne = { copy, registerCancel, addStats -> openCandidate(copy, exoNow.duration, language, without, { wire.set(true) }, registerCancel, addStats) },
                atOnce = limits.copiesAtOnce,
                videoMs = if (compare != null) exoNow.duration else 0,
                keepOthers = compare != null,
            )
        if (compare != null && openOutcome.winner != null) {
            val began = now()
            val queue = listOfNotNull(openOutcome.others.firstOrNull { it.copy === openOutcome.spare?.copy }).let { it + (openOutcome.others - it.toSet()) }
            val round = compared(compare, openOutcome.winner, queue, language, without, left, goesOn, { wire.set(true) }, manual = !byItself && !early) { copy, opened, sound, fit, spares, unsure, others ->
                Round(copies, openOutcome, opened, null, sound, link, wire.get(), now() - began, fit, spares, unsure, others, copy)
            }
            if (round.found != null || round.unsure != null || link.isEmpty() || without.isEmpty() || byItself) return round
            link = (page("phone.veraAudioFrom", language.name, JSONArray(without.toList())) as? JSONObject)?.optString("link").orEmpty()
            return Round(copies, openOutcome, null, null, null, link, round.wire, round.primeWallMs, others = round.others)
        }
        var chosen = openOutcome.winner
        var keptSpare = openOutcome.spare
        var found: BorrowTrack? = null
        val primeStartMs = now()
        if (chosen != null) {
            found = primeOpened(chosen, language, left())
            if (found == null && keptSpare != null) {
                val promoted = promoteSpareLink(keptSpare, without)
                keptSpare = null
                if (promoted != null) {
                    chosen = promoted
                    found = primeOpened(promoted, language, left())
                }
            }
        }
        val primeWallMs = now() - primeStartMs
        // A copy refused at a redirect or found to lack the language cannot be the video fallback, nor one that's gone.
        if (found == null && link.isNotEmpty() && without.isNotEmpty() && !byItself) {
            link = (page("phone.veraAudioFrom", language.name, JSONArray(without.toList())) as? JSONObject)?.optString("link").orEmpty()
        }
        // (opened well, and its sound never came)
        if (chosen != null && found == null) wire.set(true)
        return Round(copies, openOutcome, chosen, keptSpare, found, link, wire.get(), primeWallMs)
    }

    private fun wholeBps(of: BorrowOpened?): Long =
        if (of?.sequentialOnly == true) BorrowRules.totalBitrateBps(of.link?.size ?: 0L, of.file.durationMs) else 0L

    /** Room for the film, what plays beside it now, and a file of [bps] read whole */
    private fun roomFor(bps: Long): Boolean = filmBps().let { it > 0 && BorrowRules.hasSequentialHeadroom(lineBps(), it + wholeBps, bps) }

    /** Opens one copy's header and multipart probe off the main thread; returns null if it cannot be used. */
    private suspend fun openCandidate(
        copy: BorrowCopySpec,
        videoMs: Long,
        language: BorrowLanguage,
        without: MutableSet<String>,
        onWire: () -> Unit,
        registerCancel: (() -> Unit) -> Unit,
        addStats: (Int, Long) -> Unit,
    ): BorrowOpened? {
        if (!stillAllowed()) return null
        val link = makeLink(copy, without) ?: return null
        registerCancel { link.close() }
        var kept = false
        return try {
            val opened = suspendCancellableCoroutine<BorrowOpened?> { wait ->
                wait.invokeOnCancellation { link.close() }
                Dispatchers.IO.asExecutor().execute {
                    wait.resumeWith(runCatching { open(copy, link, videoMs, language) { without += copy.url } })
                }
            }
            if (opened != null) kept = true
            opened
        } catch (e: IOException) {
            Log.i(TAG, "not this copy: ${BorrowLog.words(e)}, answer ${link.lastHttpCode}")
            if (BorrowRules.gone(e, link.lastHttpCode)) without += copy.url
            // (the 18+ check's no and a server that sends one piece are answers too)
            if (link.lastHttpCode !in 200..299 || e !is BorrowRefused) onWire()
            null
        } catch (e: RuntimeException) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            Log.w(TAG, "not this copy: ${BorrowLog.words(e)}")
            null
        } catch (e: OutOfMemoryError) { // (an index too large for this phone: another copy's can be smaller)
            Log.w(TAG, "not this copy: ${BorrowLog.words(e)}")
            null
        } finally {
            addStats(link.requestCount, link.byteCount)
            if (!kept) link.close()
        }
    }

    private fun makeSubtitles(opened: BorrowOpened, language: BorrowLanguage): Pair<Int, BorrowSpokenText?> {
        if (!borrowSubtitles) return -1 to null
        val subAt = BorrowRules.subtitleTrack(opened.file.texts.map(::subInfo), language)
        if (subAt < 0) return -1 to null
        val subs = BorrowSpokenText(
            opened.file.texts[subAt],
            VeraSubtitleClean.parserFactory(signs = true, lines = host.borrowSignLines()),
            fallbackLanguage = language.code,
            sourceUrl = opened.copy.url,
            sourceTrackNumber = opened.file.textTrackNumber(subAt),
        )
        return subAt to subs
    }

    private fun subInfo(f: Format) = BorrowTextChoice(
        lang = f.language,
        label = f.label,
        supported = BorrowSpokenText.supports(f.sampleMimeType),
        forced = f.selectionFlags and C.SELECTION_FLAG_FORCED != 0,
        caption = f.roleFlags and (
            C.ROLE_FLAG_CAPTION or
                C.ROLE_FLAG_DESCRIBES_MUSIC_AND_SOUND or
                C.ROLE_FLAG_TRANSCRIBES_DIALOG
            ) != 0,
        commentary = PlayerTrackController.isCommentaryLabel(f.label) || f.roleFlags and C.ROLE_FLAG_COMMENTARY != 0,
    )

    /** Starts a [BorrowTrack] priming in the background for [opened]; returns null if it cannot start. */
    private fun startTrackFor(opened: BorrowOpened, language: BorrowLanguage, map: BorrowMap = BorrowMap.NONE): BorrowTrack? {
        val exo = exo ?: return null
        val link = opened.link ?: return null
        if (!stillAllowed()) return null
        var subs: BorrowSpokenText? = null
        return try {
            val (subAt, createdSubs) = makeSubtitles(opened, language)
            subs = createdSubs
            val onSub = createdSubs?.let { s -> { sample: BorrowSubSample -> s.add(sample) } }
            val reader = if (opened.sequentialOnly) {
                opened.file.sequentialReader(opened.trackIndex, link, limits.lotBytes, subAt, onSub) ?: run { subs?.close(); return null }
            } else {
                opened.file.reader(opened.trackIndex, link, limits.lotBytes, subAt, onSub, lineBps, mobileData)
            }
            var made: BorrowTrack? = null
            val created = BorrowTrack(
                reader, opened.format, listener, link, files = BorrowTiming.files(link.size, opened.trackIndex, exo.duration),
                subtitles = createdSubs,
                lost = { e -> host.activity.runOnUiThread { made?.let { lost(it, e, link.lastHttpCode) } } },
                maxBehindBytes = limits.behindBytes,
            )
            made = created
            created.move(timing.begin(language, created.files) * 1000)
            created.fit(map)
            created.start()
            created.prime(exo.currentPosition * 1000, buffered(exo))
            created
        } catch (e: IOException) {
            subs?.close()
            Log.i(TAG, "prime start failed: ${BorrowLog.words(e)}")
            null
        } catch (e: RuntimeException) {
            subs?.close()
            if (e is kotlinx.coroutines.CancellationException) throw e
            Log.w(TAG, "prime start failed: ${BorrowLog.words(e)}")
            null
        } catch (e: OutOfMemoryError) {
            subs?.close()
            Log.w(TAG, "prime start failed: ${BorrowLog.words(e)}")
            null
        }
    }

    /** Waits until an already-started [created] track reaches [READY_US], closing it on failure or timeout. */
    private suspend fun waitUntilReady(created: BorrowTrack, mostMs: Long): BorrowTrack? {
        val exo = exo ?: run { created.close(); return null }
        var kept = false
        trying = created
        try {
            val ok = withTimeoutOrNull(mostMs) {
                var at = exo.currentPosition
                // prime() is a no-op when already at `at`, and re-aims immediately if the user sought while it was compared.
                if (previewing !== created) created.prime(at * 1000, buffered(exo))
                while (created.aheadUs(at * 1000) < READY_US) {
                    if (created.over) return@withTimeoutOrNull false
                    delay(50)
                    at = exo.currentPosition
                    created.follow(at * 1000, buffered(exo))
                }
                true
            } ?: false
            if (!ok || !stillAllowed()) return null
            kept = true
            return created
        } finally {
            if (!kept) {
                if (previewing === created) stopPreview()
                if (trying === created) trying = null
                created.close()
            }
        }
    }

    /** Primes an already-opened winner to [READY_US]; returns null if it fails or times out. */
    private suspend fun primeOpened(opened: BorrowOpened, language: BorrowLanguage, mostMs: Long): BorrowTrack? {
        val created = startTrackFor(opened, language) ?: run { opened.closeLink(); return null }
        return waitUntilReady(created, mostMs)
    }

    private fun promoteSpareLink(spareItem: BorrowSpare, without: MutableSet<String>): BorrowOpened? {
        val guard = guardFor()
        val hopOk = guard.permits(spareItem.copy.url) &&
            guard.permits(spareItem.ledUrl) &&
            spareItem.lastDispositions.all(guard::permitsDisposition)
        if (!BorrowRules.promoteSpare(stillAllowed(), viewerMatches(), hopOk)) return null
        if (spareItem.sequentialOnly) {
            val totalBps = BorrowRules.totalBitrateBps(spareItem.size, spareItem.file.durationMs)
            // (it takes the lost one's place, so that one doesn't count)
            if (!BorrowRules.hasSequentialHeadroom(lineBps(), filmBps(), totalBps)) return null
        }
        val link = makeLink(spareItem.copy, without, expects = spareItem.size) ?: return null
        return BorrowOpened(
            copy = spareItem.copy,
            file = spareItem.file,
            trackIndex = spareItem.trackIndex,
            format = spareItem.format,
            cost = spareItem.file.cost(spareItem.trackIndex, limits.lotBytes),
            host = spareItem.host,
            ledUrl = spareItem.ledUrl,
            lastDispositions = spareItem.lastDispositions,
            requests = 0,
            bytes = 0L,
            link = link,
            sequentialOnly = spareItem.sequentialOnly,
        )
    }

    /** Off the main thread */
    private fun open(
        copy: BorrowCopySpec,
        link: BorrowLink,
        videoMs: Long,
        language: BorrowLanguage,
        lacks: () -> Unit,
    ): BorrowOpened? {
        val file = BorrowFile.open(link, limits, if (limits.lotBytes == null) null else { of -> BorrowRules.track(of.map { spoken(it, plays(it)) }, language) })
        file.subtitles?.let { if (stillAllowed()) onSubtitles(copy, it, link) }
        val spoken = file.sounds.map { spoken(it, plays(it)) }
        val at = BorrowRules.track(spoken, language)
        if (file.all && BorrowRules.lacks(file.sounds.map { spoken(it, it.sampleMimeType in NOT_ALONE || decodes(it.sampleMimeType)) }, language)) lacks()
        val same = BorrowRules.lengthFits(compare != null, videoMs, file.durationMs)
        if (at >= 0 && videoMs > 0L && file.durationMs > 0L && !same) lengthMismatch = true
        val isMkv = file is BorrowMkv
        val totalBps = BorrowRules.totalBitrateBps(link.size, file.durationMs)
        val canSequential = isMkv && totalBps in 1L..BorrowRules.SMALL_MKV_MAX_BPS &&
            roomFor(totalBps)
        val server = (link.ledUrl ?: copy.url).toHttpUrlOrNull()?.host.orEmpty()
        // (whether it sends several pieces at once; a single-piece server may still lend a small MKV sequentially)
        var pieces = false
        var sequentialOnly = false
        if (at >= 0 && same) {
            if (link.confirmedMultipart) {
                pieces = true
            } else {
                try {
                    pieces = link.read(listOf(BorrowPiece(0, 16), BorrowPiece(4096, 16))).size == 2
                } catch (_: BorrowSinglePiece) {
                    if (!canSequential) return null
                    sequentialOnly = true
                }
            }
        }
        val found = BorrowFound(
            opened = true,
            spoken = at >= 0,
            lengthMs = file.durationMs,
            pieces = pieces,
            isMkv = isMkv,
            sequentialOnly = sequentialOnly,
            totalBps = totalBps,
        )
        if (!BorrowRules.fits(videoMs, found, compares = compare != null)) return null
        val cost = file.cost(at, limits.lotBytes)
        return BorrowOpened(
            copy = copy,
            file = file,
            trackIndex = at,
            format = file.sounds[at],
            cost = cost,
            host = server,
            ledUrl = link.ledUrl,
            lastDispositions = link.lastDispositions,
            requests = link.requestCount,
            bytes = link.byteCount,
            link = link,
            region = BorrowRules.regionRank(spoken[at], language),
            sequentialOnly = sequentialOnly,
        )
    }

    private fun plays(f: Format): Boolean = BorrowRules.opens(
        compiled = decodes(f.sampleMimeType),
        needsSetup = f.sampleMimeType in NEED_SETUP,
        setup = f.initializationData.isNotEmpty(),
        output = outputTakes(f.channelCount, f.sampleRate),
    )

    private fun decodes(mime: String?): Boolean = mime in PHONES_PLAY || mime != null && mime in FFMPEG_COMPILED && FfmpegLibrary.supportsFormat(mime)

    /** The question the player's own sound output asks of the phone before it opens, and fails on a no */
    private fun outputTakes(channels: Int, rate: Int): Boolean {
        if (channels == Format.NO_VALUE || rate == Format.NO_VALUE) return true
        val layout = Util.getAudioTrackChannelConfig(channels)
        return layout != 0 && AudioTrack.getMinBufferSize(rate, layout, AudioFormat.ENCODING_PCM_16BIT) != AudioTrack.ERROR_BAD_VALUE
    }

    // ---- Playing it

    private fun activateBorrowSub(subs: BorrowSpokenText?): androidx.media3.common.TrackGroup? {
        val group = sources?.activateSubtitle(subs)
        activeSubtitleKey = if (group != null && subs != null && subs.sourceUrl.isNotEmpty() && subs.sourceTrackNumber >= 0L) {
            subs.sourceUrl to subs.sourceTrackNumber
        } else null
        return group
    }

    private fun isBorrowSubSelected(exo: ExoPlayer): Boolean =
        exo.trackSelectionParameters.overrides.keys.any { VeraStandbySlots.isBorrowTextSlot(it.id) } ||
            exo.currentTracks.groups.any { it.type == C.TRACK_TYPE_TEXT && it.isSelected && VeraStandbySlots.isBorrowTextSlot(it.mediaTrackGroup.id) }

    /** Leaves an active borrowed subtitle selection when switching away from its borrowed audio track,
     *  preferring the best non-borrowed subtitle in [language] before disabling text (`BorrowAudioSpec.lean` §10). */
    private fun leaveBorrowSub(exo: ExoPlayer, language: String?) {
        if (!isBorrowSubSelected(exo)) return
        if (host.fallbackBorrowedSubtitle(language)) return
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .build()
    }

    /** Whether [which] can go into the video's own sound now, rather than take its place in the player */
    private fun canMix(exo: ExoPlayer, format: Format): Boolean = BorrowMixRules.mixes(
        mix != null, mix?.plain == true,
        exo.currentTracks.groups.any { it.type == C.TRACK_TYPE_AUDIO && it.isSelected && !VeraStandbySlots.isBorrowSlot(it.mediaTrackGroup.id) },
        mix?.plays(format) == true,
    )

    private fun mixed(now: Boolean) {
        mixed = now
        scope.launch { onMixed?.invoke() }
    }

    private fun mixIn(exo: ExoPlayer, which: BorrowTrack): Boolean {
        warmSince = 0
        val can = canMix(exo, which.format)
        // (the player reads it itself then, and there's only ever one reader: `never_both`)
        if (can) mix?.play(which) else mix?.close()
        if (can || mixed) mixed(can)
        return can
    }

    /** What the player reads can't be mixed any more (a receiver decodes it now, say), so it changes to the track itself */
    private fun unmix(exo: ExoPlayer, which: BorrowTrack) {
        // (turning to the track is a choice of its own: another viewer, or 18+ off since then)
        if (!stillAllowed()) {
            if (asking?.isActive != true) stop()
            drop()
            return
        }
        if (!which.map.simple) return finishLost(exo, which, has, "unmixed")
        val group = sources?.activeSlotId?.let { id -> exo.currentTracks.groups.firstOrNull { it.mediaTrackGroup.id == id } } ?: return
        Log.i(TAG, "no longer mixed")
        mix?.close()
        mixed = false
        choose(exo, TrackSelectionOverride(group.mediaTrackGroup, 0))
    }

    /** [of]: the copy it's from, when that was compared. [next]: its spare. [whole]: what its file takes of the line when it's read whole, else 0. [quiet]: the viewer heard no break, so there's nothing to say. */
    private fun play(new: BorrowTrack, language: BorrowLanguage, turn: Int, next: BorrowSpare?, whole: Long, quiet: Boolean = false, failover: Boolean = false, of: BorrowSpare? = null) {
        val sources = sources ?: return new.close()
        val exo = exo ?: return new.close()
        val borrowSubSelected = isBorrowSubSelected(exo)
        val prevSubLang = track?.subtitles?.format?.language ?: has?.code
        val old = track
        track = new
        spare = next
        lostMeanwhile = null
        trying = null
        trackTurn = turn
        wholeBps = whole
        filmWatch.reset()
        thin.reset()
        fallsTold = 0
        holesTold = false
        outSince = 0
        outTold = false
        starvedMs = 0
        has = language
        stateChanged()
        remember(language)
        prefs.borrowedSince = System.currentTimeMillis()
        if (exo.duration > 0) new.filmUs = exo.duration * 1000
        timing.plays(new, language)
        val useFfmpeg = sources.hasFfmpeg && new.format.sampleMimeType in FFMPEG_COMPILED
        // (a pick can take a while, and a mixer reads on from here)
        if (previewing === new && canMix(exo, new.format)) {
            previewing = null // play() lifts the bounds on the same decoder, without a seek
        } else {
            stopPreview()
            if (mix != null) new.prime(exo.currentPosition * 1000, buffered(exo))
        }
        val slotGroup = sources.activate(new, useFfmpeg)
        val mixes = mixIn(exo, new)
        val subGroup = activateBorrowSub(new.subtitles)
        val textAction = BorrowRules.playTextAction(borrowSubSelected, failover, subGroup != null)
        // Standby slot TrackGroups are constant across the period; select slotGroup directly when currentTracks is empty.
        val audioTarget = exo.currentTracks.groups
            .firstOrNull { it.type == C.TRACK_TYPE_AUDIO && it.mediaTrackGroup.id == slotGroup.id }
            ?.mediaTrackGroup ?: slotGroup
        val subTarget = if (textAction == BorrowRules.PlayTextAction.KEEP_SPARE && subGroup != null) {
            exo.currentTracks.groups
                .firstOrNull { it.type == C.TRACK_TYPE_TEXT && it.mediaTrackGroup.id == subGroup.id }
                ?.mediaTrackGroup ?: subGroup
        } else null
        val fallbackApplied = textAction == BorrowRules.PlayTextAction.FALLBACK_SAME_LANG && host.fallbackBorrowedSubtitle(prevSubLang)
        choose(
            exo,
            TrackSelectionOverride(audioTarget, 0),
            if (fallbackApplied) BorrowRules.PlayTextAction.LEAVE_ALONE else textAction,
            subTarget?.let { TrackSelectionOverride(it, 0) },
            // (the player goes on with the video's own, and the other is laid over it)
            leaveSound = mixes,
        )
        old?.close()
        if (!quiet) host.flash("${language.name} audio", 2000)
        // (it was lost in between, when it wasn't the one that plays yet)
        if (new.over) return lost(new, IOException("lost at once"))
        if (!mixes && !new.map.simple) return finishLost(exo, new, language, "unmixed")
        keepJob?.cancel()
        playing = of
        sync = if (of == null) BorrowSync.NONE else BorrowSync.SYNCED
        of?.let { if (it.fit is BorrowFit.Unsure) listenOn(new, it) else keep(new, it) }
    }

    private fun choose(
        exo: ExoPlayer,
        sound: TrackSelectionOverride?,
        textAction: BorrowRules.PlayTextAction = BorrowRules.PlayTextAction.LEAVE_ALONE,
        text: TrackSelectionOverride? = null,
        leaveSound: Boolean = false,
    ) {
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .apply {
                if (!leaveSound) {
                    setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
                    clearOverridesOfType(C.TRACK_TYPE_AUDIO)
                    if (sound != null) addOverride(sound)
                }
                when (textAction) {
                    BorrowRules.PlayTextAction.KEEP_SPARE -> {
                        setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
                        clearOverridesOfType(C.TRACK_TYPE_TEXT)
                        if (text != null) addOverride(text)
                    }
                    BorrowRules.PlayTextAction.FALLBACK_SAME_LANG -> {
                        clearOverridesOfType(C.TRACK_TYPE_TEXT)
                        setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
                    }
                    BorrowRules.PlayTextAction.LEAVE_ALONE -> Unit
                }
            }
            .build()
    }

    /** How much video there is, in milliseconds. One that isn't loading (all of it is there, or its memory is full) needs no line. */
    private fun buffered(exo: ExoPlayer) = if (exo.isLoading) exo.totalBufferedDuration else Long.MAX_VALUE

    /** The picture has enough and the sound hasn't: for a while that's a wait, then the video goes on with its own */
    private fun watch() {
        val exo = exo ?: return
        filmBufMs = buffered(exo)
        previewing?.let {
            if (it.over || !stillAllowed() || !canMix(exo, it.format)) stopPreview()
            else it.follow(exo.currentPosition * 1000, filmBufMs)
        }
        track?.follow(exo.currentPosition * 1000, filmBufMs)
        if (exo.isPlaying) playedMs += TICK_MS
        idle(exo)
        if (!started) {
            val at = exo.currentPosition
            // (a length not known yet is below 0)
            if (BorrowRules.mayResume(exo.duration, exo.bufferedPosition - at, exo.duration - at, exo.isLoading, exo.isPlaying, playedMs)) {
                started = true
                again()
            }
        }
        early(exo)
        // (while the spare is on its way it has a time of its own)
        val which = track ?: return
        if (mixed && !canMix(exo, which.format)) unmix(exo, which)
        if (turns.sound == BorrowTurns.Sound.BORROWED) check?.tick(exo, which, ownTrackId(), timing.laterMs, TICK_MS)
        else if (checks.isInitialized()) check?.over()
        if (failoverJob?.isActive == true || returning) return
        // (a file read whole takes much of the line, which can have become slower since it was measured: the film comes first)
        if (wholeBps == 0L || !exo.playWhenReady || turns.sound != BorrowTurns.Sound.BORROWED) filmWatch.reset()
        else if (filmWatch.loses(now(), buffered(exo))) return lost(which, IOException("the line isn't enough for both"))
        // (the player goes back and forth between waiting and ready while its sound has run out, so READY says nothing here)
        val state = exo.playbackState
        val waits = turns.sound == BorrowTurns.Sound.BORROWED && silent(which) && (state == Player.STATE_BUFFERING || state == Player.STATE_READY) && exo.playWhenReady && exo.totalBufferedDuration >= 2000
        // (not the video's connection)
        if (!waits) waitTold = false
        else if (state == Player.STATE_BUFFERING && !waitTold && !mixed) { waitTold = true; onWait() }
        starvedMs = if (waits) starvedMs + TICK_MS else 0
        val unreachable = which.unreachableMs
        val aheadMs = which.aheadUs(exo.currentPosition * 1000) / 1000
        if (mixed && turns.sound == BorrowTurns.Sound.BORROWED) {
            thin.look(aheadMs, buffered(exo), TICK_MS)
            told()
        } else thin.reset()
        val over = BorrowRules.givenUp(starvedMs, unreachable, aheadMs, spare != null, mixed)
        if (!over && !BorrowRules.triesSpare(spare != null, mixed, mix?.falls ?: 0, thin.ms, if (mix?.out == true) starvedMs else 0)) return
        lost(which, IOException(if (unreachable > 0) "its connection failed" else "its sound doesn't keep up"), mayStay = !over)
    }

    /** Nothing of it is heard for want of sound. Mixed in, what's decoded can still play while the track has nothing more. */
    private fun silent(which: BorrowTrack): Boolean = if (mixed) mix?.out == true || which.starving && mix?.heard != true else which.starving

    /** Each time the video's own sound comes in, and why, for the local log. A viewer who hears it for a while is told once. */
    private fun told() {
        val mix = mix ?: return
        val falls = mix.falls
        if (falls > fallsTold) {
            if (outSince == 0L) outSince = now()
            lastLog?.copy(failoverReason = "ran-out", outcome = "own", falls = falls, holes = mix.holes)?.let { BorrowLog.record(it) }
        } else if (outSince > 0 && !mix.out) {
            lastLog?.copy(failoverReason = "ran-out", outcome = if (mix.heard) "back" else "jump", falls = falls, ownMs = now() - outSince, holes = mix.holes)?.let { BorrowLog.record(it) }
            outSince = 0
        }
        fallsTold = falls
        if (!holesTold && mix.holes > 0) {
            holesTold = true
            lastLog?.copy(failoverReason = "hole", outcome = "own", falls = falls, holes = mix.holes)?.let { BorrowLog.record(it) }
        }
        if (!mix.out) outTold = false
        else if (!outTold && starvedMs >= TELL_MS && spare == null) {
            outTold = true
            host.flash("The ${has?.name ?: "other"} audio is still loading. It comes back by itself", 4000)
        }
    }

    /**
     * The sound that plays can't go on. What's loaded of it plays while the spare gets ready, so mostly nothing is heard of it. When
     * that runs out first, the video goes on with its own sound until the spare is there. [mayStay]: it could still go on, so it goes on
     * loading, and stays when the spare can't be had.
     */
    private fun lost(which: BorrowTrack, e: IOException, httpCode: Int = 0, mayStay: Boolean = false) {
        val exo = exo ?: return
        if (which !== track || failoverJob?.isActive == true || mayStay && asking?.isActive == true) return
        val reason = BorrowLog.reasonOf(httpCode, e.message)
        val language = has
        val next = spare
        // (mixed in, the video's own is heard until it's known whether there's a spare)
        if (next == null && which.over && mixed && spareJob?.isActive == true && turns.sound == BorrowTurns.Sound.BORROWED && asking?.isActive != true) {
            lostMeanwhile = e to httpCode
            return
        }
        spare = null
        // (another language is being looked for: that one comes, or the video's own)
        val promoted = if (next == null || language == null || turns.sound != BorrowTurns.Sound.BORROWED || asking?.isActive == true) null
            else promoteSpareLink(next, LinkedHashSet())
        // (a TV compares nothing)
        val map = if (compare == null) BorrowMap.NONE else next?.let { way(it) ?: it.pieces?.map?.takeIf { _ -> mixed } }
        if (map == null) promoted?.closeLink()
        if (promoted == null || language == null || map == null) return if (mayStay) stays(reason) else finishLost(exo, which, language, reason)
        if (!mayStay) which.stop()
        starvedMs = 0
        failoverJob = scope.launch {
            val began = now()
            var brief = false
            val created = failover(exo, which, language, promoted, map) { if (!mixed) choose(exo, own); brief = true }
            if (created == null) {
                failoverJob = null
                // (while the spare was tried nobody heard it say that it can't go on)
                return@launch if (mayStay && !which.over) stays(reason) else finishLost(exo, which, language, reason)
            }
            lastLog?.copy(failoverReason = reason, outcome = "failover", primeWallMs = now() - began, sparePresent = false)?.let {
                lastLog = it
                BorrowLog.record(it)
            }
            failoverJob = null
            play(created, language, trackTurn, next = null, whole = wholeBps(promoted), quiet = !brief, failover = true, of = next)
        }
        failoverJob?.invokeOnCompletion { host.activity.runOnUiThread(onWorking) }
        onWorking()
    }

    /** The spare couldn't be had, and the one that plays may still go on */
    private fun stays(reason: String) {
        thin.reset()
        lastLog?.copy(failoverReason = reason, outcome = "kept", sparePresent = false)?.let { lastLog = it; BorrowLog.record(it) }
    }

    private fun now() = System.nanoTime() / 1_000_000

    /** What isn't heard doesn't load for ever */
    private fun idle(exo: ExoPlayer) {
        // (a pick waits for it when it's the same language, and stops it otherwise)
        if (aheadJob?.isActive == true && (!stillAllowed() || !BorrowMixRules.goesOn(freeLine(), asked = asking?.isActive == true))) dropAhead()
        val which = track
        if (warmSince > 0 && (which == null || mixed || !BorrowMixRules.warm(freeLine(), now() - warmSince))) {
            warmSince = 0
            if (which != null && !mixed && !returning && turns.sound != BorrowTurns.Sound.BORROWED) {
                which.rest()
                mix?.rest(which)
            }
        }
        val early = ahead ?: return
        if (!stillAllowed() || early.track.over) return dropAhead()
        if (aheadSince == 0L) return
        early.track.follow(exo.currentPosition * 1000, buffered(exo))
        if (!BorrowMixRules.goesOn(freeLine(), asked = false) || !BorrowMixRules.warm(freeLine(), now() - aheadSince)) {
            aheadSince = 0
            early.track.rest()
        }
    }

    /** The spare, with enough loaded to turn to it; null when it can't. [own]: the video's own sound plays until then. */
    private suspend fun failover(exo: ExoPlayer, which: BorrowTrack, language: BorrowLanguage, promoted: BorrowOpened, map: BorrowMap, own: () -> Unit): BorrowTrack? {
        val link = promoted.link ?: return null
        val began = now()
        var silentAt = 0L
        var swapped = false
        var made: BorrowTrack? = null
        var subs: BorrowSpokenText? = null
        var kept = false
        try {
            val (subAt, createdSubs) = makeSubtitles(promoted, language)
            subs = createdSubs
            val onSub = createdSubs?.let { s -> { sample: BorrowSubSample -> s.add(sample) } }
            val reader = if (promoted.sequentialOnly) {
                promoted.file.sequentialReader(promoted.trackIndex, link, limits.lotBytes, subAt, onSub) ?: return null
            } else {
                promoted.file.reader(promoted.trackIndex, link, limits.lotBytes, subAt, onSub, lineBps, mobileData)
            }
            val created = BorrowTrack(
                reader, promoted.format, listener, link, files = BorrowTiming.files(link.size, promoted.trackIndex, exo.duration),
                subtitles = createdSubs,
                lost = { e -> host.activity.runOnUiThread { made?.let { lost(it, e, link.lastHttpCode) } } },
                maxBehindBytes = limits.behindBytes,
            )
            made = created
            trying = created
            // (the same file on another host is off by as much. Another file isn't.)
            created.fit(map)
            created.move(if (which.files.isNotEmpty() && which.files == created.files) which.viewerUs else timing.begin(language, created.files) * 1000)
            created.start()
            var at = exo.currentPosition
            created.prime(at * 1000, buffered(exo))
            while (created.aheadUs(at * 1000) < READY_US) {
                if (created.over || !stillAllowed() || now() - began >= PRIME_MS) return null
                if (!swapped && silent(which)) {
                    if (silentAt == 0L) silentAt = now()
                    val silent = now() - silentAt
                    if (silent >= FAILOVER_SILENT_MS && this.own != null) {
                        own()
                        swapped = true
                    } else if (silent >= FAILOVER_WAIT_MS) return null
                }
                delay(150)
                at = exo.currentPosition
                created.follow(at * 1000, buffered(exo))
            }
            if (!stillAllowed()) return null
            kept = true
            return created
        } finally {
            if (!kept) {
                if (trying === made) trying = null
                if (made != null) made.close() else { subs?.close(); promoted.closeLink() }
            }
        }
    }

    /** There's no borrowed sound any more: the video goes on with its own */
    private fun drop(): Boolean {
        val which = track ?: return false
        spareJob?.cancel()
        spareJob = null
        keepJob?.cancel()
        spares = emptyList()
        lostMeanwhile = null
        val prevSubLang = which.subtitles?.format?.language ?: has?.code
        val wasMixed = mixed
        if (mixed) mixed(false)
        warmSince = 0
        mix?.rest(which)
        track = null
        spare = null
        playing = null
        if (sync == BorrowSync.SYNCING) { listenJob?.cancel(); listenJob = null }
        sync = BorrowSync.NONE
        which.close()
        prefs.borrowedSince = null
        wholeBps = 0
        if (checks.isInitialized()) check?.over()
        timing.over()
        sources?.clear()
        activeSubtitleKey = null
        exo?.let { leaveBorrowSub(it, prevSubLang) }
        has = null
        stateChanged()
        starvedMs = 0
        if (!turns.lost(trackTurn)) return false
        // With VeraTrackSelector masking standby slots, clearing the override cleanly falls back to the video's own without a reload.
        if (!wasMixed) exo?.let { choose(it, own) }
        return true
    }

    private fun finishLost(exo: ExoPlayer, which: BorrowTrack, language: BorrowLanguage?, reason: String) {
        if (which !== track) return
        lastLog?.copy(failoverReason = reason, outcome = "stay", sparePresent = false)?.let { BorrowLog.record(it) }
        if (!drop()) return
        host.flash("${language?.name ?: "The"} audio stopped loading" + if (own != null) ". Back to the video's own" else "", 4000)
    }

    internal companion object {
        const val TAG = BorrowLog.TAG
        const val TICK_MS = 500L
        /** The video's own sound is heard for this long because the other ran out: the viewer is told why */
        const val TELL_MS = 3_000L
        /** For one copy's first sound: a host that answers in 140 ms can take 15 s */
        const val PRIME_MS = 20_000L
        /** For all of them */
        const val ALL_MS = 45_000L
        /** Between a round in which none could be had and the second one */
        const val AGAIN_MS = 1_000L
        const val OFFER_MS = 30_000L
        /** So long at the most what can't be told is listened to, all of them together, and so many of them */
        const val LISTEN_MS = 180_000L
        const val LISTEN_COPIES = 3
        /** With less time than this left another copy isn't begun with */
        const val LEAST_MS = 3_000L
        /** ... nor with so little when one was found that's only cut differently: that one takes this long */
        const val PIECES_MS = 12_000L
        /** This far ahead it's looked at before it plays, if that's needed at all, and while it does */
        const val PIECES_AHEAD_MS = 60_000L
        const val KEEP_AHEAD_MS = 600_000L
        /** A spare is compared once the sound that plays has enough loaded, or after this long */
        const val SPARE_LATER_MS = 15_000L
        const val MOST_SPARES = 2
        /** What comparing a spare mostly takes of a host, and one look at a copy that plays */
        const val SPARE_NEEDS = BorrowPace.LOW + 12 * BorrowPace.ONE
        const val LOOK_TAKES = 4 * BorrowPace.ONE
        const val LOOK_NEEDS = BorrowPace.LOW + LOOK_TAKES
        const val SPARE_MOST_MS = 300_000L
        const val FILM_WAIT_MS = 2_000L
        const val WAIT_STEP_MS = 100L
        /** For one that was got ready early: its link can have gone since */
        const val AHEAD_MS = 8_000L
        /** The spare isn't there and what was loaded ran out: after this the video's own sound plays meanwhile */
        const val FAILOVER_SILENT_MS = 1_500L
        /** A video without sound of its own waits this long */
        const val FAILOVER_WAIT_MS = 6_000L
        /** The player turns to it with this much there: 1.5 s more than it starts with, as the video goes on until then */
        const val READY_US = BorrowRules.READY_MS * 1000
        /** Every Android phone and TV has these */
        val PHONES_PLAY = setOf(MimeTypes.AUDIO_AAC, MimeTypes.AUDIO_MPEG, MimeTypes.AUDIO_FLAC, MimeTypes.AUDIO_OPUS, MimeTypes.AUDIO_VORBIS)
        /** Decoders compiled into Jellyfin's `media3-ffmpeg-decoder` (`libffmpegJNI.so`); Opus & Vorbis use MediaCodec slots. */
        val FFMPEG_COMPILED = setOf(
            MimeTypes.AUDIO_AAC, MimeTypes.AUDIO_MPEG, MimeTypes.AUDIO_MPEG_L1, MimeTypes.AUDIO_MPEG_L2,
            MimeTypes.AUDIO_AC3, MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC,
            MimeTypes.AUDIO_DTS, MimeTypes.AUDIO_DTS_HD, MimeTypes.AUDIO_FLAC, MimeTypes.AUDIO_ALAC,
        )
        /** Too large to be worth it, or cut differently in a file than a decoder takes it */
        val NOT_ALONE = setOf(MimeTypes.AUDIO_TRUEHD, MimeTypes.AUDIO_RAW, MimeTypes.AUDIO_AC4)
        /** Their decoders read a setup from the file's header, and FFmpeg's brings the player down without one */
        val NEED_SETUP = setOf(MimeTypes.AUDIO_AAC, MimeTypes.AUDIO_ALAC, MimeTypes.AUDIO_OPUS, MimeTypes.AUDIO_VORBIS)
    }
}
