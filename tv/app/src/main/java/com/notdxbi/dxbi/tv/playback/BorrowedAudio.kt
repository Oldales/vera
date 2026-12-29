package com.notdxbi.dxbi.tv.playback

import android.util.Log
import androidx.annotation.OptIn
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.MimeTypes
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.util.UnstableApi
import androidx.media3.decoder.ffmpeg.FfmpegLibrary
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.MediaSource
import com.notdxbi.dxbi.tv.BuildConfigVersion
import com.notdxbi.dxbi.tv.DevicePlatform
import com.notdxbi.dxbi.tv.PlaybackBus
import com.notdxbi.dxbi.tv.PlayerHost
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
    private val onSubtitles: (BorrowCopySpec, Any, BorrowLink) -> Unit = { _, _, _ -> },
    /** [working] changed */
    private val onWorking: () -> Unit = {},
    /** Device-class memory and concurrency limits (`BorrowRules.limits`). */
    private val limits: BorrowLimits = BorrowLimits(),
) {
    /** Called on the main thread when [languages], [looking], [getting], [failed], or [has] changes (for View menus like TV's `PlayerControls`). */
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
    /** Those that couldn't be had: the open menu lies over the message that says so */
    var failed by mutableStateOf<Set<BorrowLanguage>>(emptySet())
        private set
    /** The one there is */
    var has by mutableStateOf<BorrowLanguage?>(null)
        private set

    private val scope = MainScope()
    private val turns = BorrowTurns()
    private var sources: BorrowSource? = null
    private var exo: ExoPlayer? = null
    private var asking: Job? = null
    private var failoverJob: Job? = null
    private var track: BorrowTrack? = null
    private var trackTurn = 0
    /** Belongs to [track]: takes over when that one is lost, once. Only an index: no thread, nothing open. */
    private var spare: BorrowSpare? = null
    /** Loading, and not played yet */
    private var trying: BorrowTrack? = null
    /** The video's own sound that played last: it's back when the other is lost */
    private var own: TrackSelectionOverride? = null
    private var starvedMs = 0L
    /** The last episode's sound was looked for, or the viewer has chosen since */
    private var started = false
    private var playedMs = 0L
    @Volatile
    private var lengthMismatch = false
    /** The player's wait for it was reported */
    private var waitTold = false
    private var lastLog: BorrowLog.Entry? = null

    private fun stateChanged() { onStateChanged?.invoke() }

    fun sources(all: MediaSource.Factory): MediaSource.Factory = if (possible) BorrowSource(all).also { sources = it } else all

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
            if (BorrowRules.isJump(old.positionMs, new.positionMs, seek)) trying?.seek(new.positionMs * 1000)
        }
    }

    fun start(player: ExoPlayer) {
        if (!possible) return
        exo = player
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
        track?.close()
        track = null
        spare = null
    }

    /** The language heard now, when it's another copy's: what the series goes on in ([BorrowTurns.heard]) */
    val heard: String?
        get() {
            val player = exo ?: return null
            val current = track ?: return null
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
    fun others(): List<BorrowLanguage> = (spoken() + listOfNotNull(has?.let { track }?.let { spoken(it.group.getFormat(0), plays = true) })).let { mine -> languages.orEmpty().filter { it != has && !BorrowRules.has(mine, it, stream.optString("originalLanguage")) } }

    // ---- What there is

    private suspend fun page(method: String, vararg more: Any): Any? {
        val what = JSONObject().put("type", stream.optString("metaType")).put("metaId", stream.optString("veraTitle"))
            .put("videoId", stream.optString("videoId")).put("hash", stream.optString("hash"))
        val app = DevicePlatform.stremio() ?: return null
        val who = stream.optString("viewer")
        return if (who.isEmpty()) app.veraCall(method, what, *more) else app.veraCallForViewer(who, method, what, *more)
    }

    /** Once: the Audio menu opened */
    fun look() {
        if (!possible || looking || languages != null) return
        looking = true
        stateChanged()
        scope.launch {
            val list = page("phone.veraAudioElsewhere") as? JSONArray
            languages = list?.let { l -> (0 until l.length()).map { l.getJSONObject(it) }.map { BorrowLanguage(it.getString("name"), it.getString("code"), it.optString("region")) } }
            looking = false
            stateChanged()
        }
    }

    // ---- Choosing

    /** The viewer chose one of the video's own */
    fun pickOwn() {
        started = true
        turns.pickOwn()
        stop()
        prefs.borrowed = null
    }

    /** The viewer chose the borrowed one in the list again */
    fun pickAgain() {
        if (!stillAllowed()) return
        val language = has ?: return
        // (it was just lost, and the spare is on its way)
        if (failoverJob?.isActive == true) return
        stop()
        trackTurn = turns.pick()
        turns.found(trackTurn, BorrowTurns.Answer.BORROW)
        remember(language)
    }

    private fun stop() {
        asking?.cancel()
        asking = null
        val failing = failoverJob?.isActive == true
        failoverJob?.cancel()
        failoverJob = null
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
        if (!BorrowRules.has(spoken(), language, stream.optString("originalLanguage"))) pick(language, byItself = true)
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

    /** The video goes on as it is until the other sound is there */
    fun pick(language: BorrowLanguage, byItself: Boolean = false) {
        if (!possible || getting == language || !stillAllowed()) return
        started = true
        stop()
        val turn = turns.pick()
        getting = language
        onWorking()
        failed -= language
        stateChanged()
        asking = scope.launch {
            lengthMismatch = false
            val from = page("phone.veraAudioFrom", language.name) as? JSONObject
            val copies = from?.optJSONArray("copies")?.let { l -> (0 until l.length()).map { l.getJSONObject(it) } }.orEmpty().map { c ->
                val headers = c.optJSONObject("headers")
                BorrowCopySpec(c.getString("url"), headers?.keys()?.asSequence()?.associateWith(headers::getString).orEmpty())
            }
            var link = from?.optString("link").orEmpty()
            val without = Collections.synchronizedSet(LinkedHashSet<String>())
            val exoNow = exo
            val vHost = videoHost()
            val openOutcome = if (exoNow != null) {
                BorrowPool.openParallel(
                    copies = copies,
                    videoHost = vHost,
                    stillAllowed = ::stillAllowed,
                    openOne = { copy, registerCancel, addStats -> openCandidate(copy, exoNow.duration, language, without, registerCancel, addStats) },
                    maxCopies = limits.maxParallelOpens,
                )
            } else {
                BorrowOpenOutcome(null, null, 0L, 0, 0L, 0, 0, false)
            }
            var chosen = openOutcome.winner
            var keptSpare = openOutcome.spare
            var found: BorrowTrack? = null
            val primeStartMs = now()
            // (the last copy has what's left of [ALL_MS])
            fun left() = minOf(PRIME_MS, ALL_MS - openOutcome.openWallMs - (now() - primeStartMs))
            if (chosen != null) {
                found = primeOpened(chosen, left())
                if (found == null && keptSpare != null) {
                    val promoted = promoteSpareLink(keptSpare, without)
                    keptSpare = null
                    if (promoted != null) {
                        chosen = promoted
                        found = primeOpened(promoted, left())
                    }
                }
            }
            val primeWallMs = now() - primeStartMs
            val mismatch = found == null && byItself && lengthMismatch
            // A copy refused at a redirect or found to lack the language cannot be the video fallback.
            if (found == null && link.isNotEmpty() && without.isNotEmpty() && !byItself) {
                link = (page("phone.veraAudioFrom", language.name, JSONArray(without.toList())) as? JSONObject)?.optString("link").orEmpty()
            }
            val allowed = stillAllowed()
            if (!allowed) {
                found?.close()
                found = null
                keptSpare = null
            }
            val answer = (if (!allowed) BorrowTurns.Answer.STAY else if (found != null) BorrowTurns.Answer.BORROW else if (link.isNotEmpty()) BorrowTurns.Answer.SWITCH else BorrowTurns.Answer.STAY)
                .let { if (byItself) BorrowTurns.byItself(it) else it }
            if (!turns.found(turn, answer)) {
                found?.close()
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
                primeWallMs = primeWallMs,
                openRequests = openOutcome.openRequests,
                openBytes = openOutcome.openBytes,
                outcome = answer.name.lowercase(),
            )
            lastLog = logEntry
            BorrowLog.record(logEntry)
            getting = null
            onWorking()
            when (answer) {
                BorrowTurns.Answer.BORROW -> {
                    asking = null // (done with looking: from here on its spare may take over)
                    stateChanged()
                    play(found!!, language, turn, keptSpare)
                }
                BorrowTurns.Answer.SWITCH -> {
                    stateChanged()
                    remember(language)
                    PlaybackBus.veraSwitch = link
                    PlaybackBus.veraSwitchLabel = "${language.name} audio"
                    host.flash("Switching to a copy with ${language.name} audio…", 3000)
                    host.finishWith()
                }
                BorrowTurns.Answer.STAY -> {
                    failed += language
                    stateChanged()
                    host.flash(
                        if (mismatch) "${language.name} audio doesn't match this copy. Using its own."
                        else "Couldn't get ${language.name} audio for this one",
                        3500,
                    )
                }
            }
        }
    }

    /** Opens one copy's header and multipart probe off the main thread; returns null if it cannot be used. */
    private suspend fun openCandidate(
        copy: BorrowCopySpec,
        videoMs: Long,
        language: BorrowLanguage,
        without: MutableSet<String>,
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
            Log.i(TAG, "not this copy: ${BorrowLog.words(e)}")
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

    /** Primes an already-opened winner to [READY_US]; returns null if it fails or times out. */
    private suspend fun primeOpened(opened: BorrowOpened, mostMs: Long): BorrowTrack? {
        val exo = exo ?: run { opened.closeLink(); return null }
        val link = opened.link ?: return null
        if (!stillAllowed()) { opened.closeLink(); return null }
        var made: BorrowTrack? = null
        var kept = false
        try {
            val created = BorrowTrack(opened.file.reader(opened.trackIndex, link), opened.format, listener, link, maxBehindBytes = limits.maxBehindBytes) { e ->
                host.activity.runOnUiThread { made?.let { lost(it, e, link.lastHttpCode) } }
            }
            made = created
            trying = created
            created.start()
            val ok = withTimeoutOrNull(mostMs) {
                var at = exo.currentPosition
                created.prime(at * 1000, buffered(exo))
                while (created.aheadUs(at * 1000) < READY_US) {
                    if (created.over) return@withTimeoutOrNull false
                    delay(200)
                    at = exo.currentPosition
                    created.follow(at * 1000, buffered(exo))
                }
                true
            } ?: false
            if (!ok || !stillAllowed()) return null
            kept = true
            return created
        } catch (e: IOException) {
            Log.i(TAG, "prime failed: ${BorrowLog.words(e)}")
            return null
        } finally {
            if (!kept) {
                if (trying === made) trying = null
                made?.close() ?: opened.closeLink()
            }
        }
    }

    private fun promoteSpareLink(spareItem: BorrowSpare, without: MutableSet<String>): BorrowOpened? {
        val guard = guardFor()
        val hopOk = guard.permits(spareItem.copy.url) &&
            guard.permits(spareItem.ledUrl) &&
            spareItem.lastDispositions.all(guard::permitsDisposition)
        if (!BorrowRules.promoteSpare(stillAllowed(), viewerMatches(), hopOk)) return null
        val link = makeLink(spareItem.copy, without, expects = spareItem.size) ?: return null
        return BorrowOpened(
            copy = spareItem.copy,
            file = spareItem.file,
            trackIndex = spareItem.trackIndex,
            format = spareItem.format,
            cost = spareItem.file.cost(spareItem.trackIndex),
            host = spareItem.host,
            ledUrl = spareItem.ledUrl,
            lastDispositions = spareItem.lastDispositions,
            requests = 0,
            bytes = 0L,
            link = link,
        )
    }

    /** Off the main thread */
    private fun open(copy: BorrowCopySpec, link: BorrowLink, videoMs: Long, language: BorrowLanguage, lacks: () -> Unit): BorrowOpened? {
        val file = BorrowFile.open(link, maxMp4IndexBytes = limits.maxMp4IndexBytes, maxMkvPartBytes = limits.maxMkvPartBytes)
        file.subtitles?.let { if (stillAllowed()) onSubtitles(copy, it, link) }
        val spoken = file.sounds.map { spoken(it, plays(it)) }
        val at = BorrowRules.track(spoken, language)
        if (file.all && BorrowRules.lacks(file.sounds.map { spoken(it, it.sampleMimeType in NOT_ALONE || plays(it)) }, language)) lacks()
        val same = BorrowRules.sameLength(videoMs, file.durationMs)
        if (at >= 0 && videoMs > 0L && file.durationMs > 0L && !same) lengthMismatch = true
        // (whether it sends several pieces at once)
        val pieces = at >= 0 && same && link.read(listOf(BorrowPiece(0, 16), BorrowPiece(4096, 16))).size == 2
        if (!BorrowRules.fits(videoMs, BorrowFound(opened = true, spoken = at >= 0, lengthMs = file.durationMs, pieces = pieces))) return null
        val cost = file.cost(at)
        val host = (link.ledUrl ?: copy.url).toHttpUrlOrNull()?.host.orEmpty()
        return BorrowOpened(
            copy = copy,
            file = file,
            trackIndex = at,
            format = file.sounds[at],
            cost = cost,
            host = host,
            ledUrl = link.ledUrl,
            lastDispositions = link.lastDispositions,
            requests = link.requestCount,
            bytes = link.byteCount,
            link = link,
            region = BorrowRules.regionRank(spoken[at], language),
        )
    }

    private fun plays(f: Format): Boolean = f.sampleMimeType in PHONES_PLAY || f.sampleMimeType?.let { FfmpegLibrary.supportsFormat(it) && it !in NOT_ALONE } == true

    // ---- Playing it

    /** [next]: its spare. [quiet]: the viewer heard no break, so there's nothing to say. */
    private fun play(new: BorrowTrack, language: BorrowLanguage, turn: Int, next: BorrowSpare?, quiet: Boolean = false) {
        val sources = sources ?: return new.close()
        val exo = exo ?: return new.close()
        val old = track
        track = new
        spare = next
        trying = null
        trackTurn = turn
        starvedMs = 0
        has = language
        stateChanged()
        remember(language)
        val useFfmpeg = sources.hasFfmpeg && new.format.sampleMimeType in FFMPEG_COMPILED
        val slotGroup = sources.activate(new, useFfmpeg)
        val liveGroup = exo.currentTracks.groups
            .firstOrNull { it.type == C.TRACK_TYPE_AUDIO && it.mediaTrackGroup.id == slotGroup.id }
            ?.mediaTrackGroup
        if (liveGroup != null) {
            choose(exo, TrackSelectionOverride(liveGroup, 0))
        } else {
            host.reload { choose(it, TrackSelectionOverride(slotGroup, 0)) }
        }
        old?.close()
        if (!quiet) host.flash("${language.name} audio", 2000)
        // (it was lost in between, when it wasn't the one that plays yet)
        if (new.over) lost(new, IOException("lost at once"))
    }

    private fun choose(exo: ExoPlayer, sound: TrackSelectionOverride?) {
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
            .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
            .apply { if (sound != null) addOverride(sound) }
            .build()
    }

    /** How much video there is, in milliseconds. One that isn't loading (all of it is there, or its memory is full) needs no line. */
    private fun buffered(exo: ExoPlayer) = if (exo.isLoading) exo.totalBufferedDuration else Long.MAX_VALUE

    /** The picture has enough and the sound hasn't: for a while that's a wait, then the video goes on with its own */
    private fun watch() {
        val exo = exo ?: return
        track?.follow(exo.currentPosition * 1000, buffered(exo))
        if (!started) {
            if (exo.isPlaying) playedMs += TICK_MS
            val at = exo.currentPosition
            // (a length not known yet is below 0)
            if (BorrowRules.mayResume(exo.duration, exo.bufferedPosition - at, exo.duration - at, exo.isLoading, exo.isPlaying, playedMs)) {
                started = true
                again()
            }
        }
        // (while the spare is on its way it has a time of its own)
        val which = track ?: return
        if (failoverJob?.isActive == true) return
        // (the player goes back and forth between waiting and ready while its sound has run out, so READY says nothing here)
        val state = exo.playbackState
        val waits = which.starving && (state == Player.STATE_BUFFERING || state == Player.STATE_READY) && exo.playWhenReady && exo.totalBufferedDuration >= 2000
        // (not the video's connection)
        if (!waits) waitTold = false
        else if (state == Player.STATE_BUFFERING && !waitTold) { waitTold = true; onWait() }
        starvedMs = if (waits) starvedMs + TICK_MS else 0
        val unreachable = which.unreachableMs
        if (!BorrowRules.givenUp(starvedMs, unreachable, which.aheadUs(exo.currentPosition * 1000) / 1000, spare != null)) return
        lost(which, IOException(if (unreachable > 0) "its connection failed" else "its sound doesn't keep up"))
    }

    /**
     * The sound that plays can't go on. What's loaded of it plays while the spare gets ready, so mostly nothing is heard of it. When
     * that runs out first, the video goes on with its own sound until the spare is there.
     */
    private fun lost(which: BorrowTrack, e: IOException, httpCode: Int = 0) {
        val exo = exo ?: return
        if (which !== track || failoverJob?.isActive == true) return
        val reason = BorrowLog.reasonOf(httpCode, e.message)
        val language = has
        val next = spare
        spare = null
        // (another language is being looked for: that one comes, or the video's own)
        val promoted = if (next == null || language == null || turns.sound != BorrowTurns.Sound.BORROWED || asking?.isActive == true) null
            else promoteSpareLink(next, LinkedHashSet())
        if (promoted == null || language == null) return finishLost(exo, which, language, reason)
        which.stop()
        starvedMs = 0
        failoverJob = scope.launch {
            val began = now()
            var brief = false
            val created = failover(exo, which, promoted) { choose(exo, own); brief = true }
            if (created == null) {
                failoverJob = null
                return@launch finishLost(exo, which, language, reason)
            }
            lastLog?.copy(failoverReason = reason, outcome = "failover", primeWallMs = now() - began, sparePresent = false)?.let {
                lastLog = it
                BorrowLog.record(it)
            }
            failoverJob = null
            play(created, language, trackTurn, next = null, quiet = !brief)
        }
        failoverJob?.invokeOnCompletion { host.activity.runOnUiThread(onWorking) }
        onWorking()
    }

    private fun now() = System.nanoTime() / 1_000_000

    /** The spare, with enough loaded to turn to it; null when it can't. [own]: the video's own sound plays until then. */
    private suspend fun failover(exo: ExoPlayer, which: BorrowTrack, promoted: BorrowOpened, own: () -> Unit): BorrowTrack? {
        val link = promoted.link ?: return null
        val began = now()
        var silentAt = 0L
        var swapped = false
        var made: BorrowTrack? = null
        var kept = false
        try {
            val created = BorrowTrack(promoted.file.reader(promoted.trackIndex, link), promoted.format, listener, link, maxBehindBytes = limits.maxBehindBytes) { e ->
                host.activity.runOnUiThread { made?.let { lost(it, e, link.lastHttpCode) } }
            }
            made = created
            trying = created
            created.start()
            var at = exo.currentPosition
            created.prime(at * 1000, buffered(exo))
            while (created.aheadUs(at * 1000) < READY_US) {
                if (created.over || !stillAllowed() || now() - began >= PRIME_MS) return null
                if (!swapped && which.starving) {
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
                made?.close() ?: promoted.closeLink()
            }
        }
    }

    /** There's no borrowed sound any more: the video goes on with its own */
    private fun drop(): Boolean {
        val which = track ?: return false
        track = null
        spare = null
        which.close()
        sources?.clear()
        has = null
        stateChanged()
        starvedMs = 0
        if (!turns.lost(trackTurn)) return false
        // With VeraTrackSelector masking standby slots, clearing the override cleanly falls back to the video's own without a reload.
        exo?.let { choose(it, own) }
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
        /** For one copy's first sound: a host that answers in 140 ms can take 15 s */
        const val PRIME_MS = 20_000L
        /** For all of them */
        const val ALL_MS = 45_000L
        /** The spare isn't there and what was loaded ran out: after this the video's own sound plays meanwhile */
        const val FAILOVER_SILENT_MS = 1_500L
        /** A video without sound of its own waits this long */
        const val FAILOVER_WAIT_MS = 6_000L
        /** The player turns to it with this much there: 1.5 s more than it starts with, as the video goes on until then */
        const val READY_US = BorrowRules.READY_MS * 1000
        /** Every Android phone has these */
        val PHONES_PLAY = setOf(MimeTypes.AUDIO_AAC, MimeTypes.AUDIO_MPEG, MimeTypes.AUDIO_FLAC, MimeTypes.AUDIO_OPUS, MimeTypes.AUDIO_VORBIS)
        /** Decoders compiled into Jellyfin's `media3-ffmpeg-decoder` (`libffmpegJNI.so`); Opus & Vorbis use MediaCodec slots. */
        val FFMPEG_COMPILED = setOf(
            MimeTypes.AUDIO_AAC, MimeTypes.AUDIO_MPEG, MimeTypes.AUDIO_MPEG_L1, MimeTypes.AUDIO_MPEG_L2,
            MimeTypes.AUDIO_AC3, MimeTypes.AUDIO_E_AC3, MimeTypes.AUDIO_E_AC3_JOC,
            MimeTypes.AUDIO_DTS, MimeTypes.AUDIO_DTS_HD, MimeTypes.AUDIO_FLAC, MimeTypes.AUDIO_ALAC,
        )
        /** Too large to be worth it, or cut differently in a file than a decoder takes it */
        val NOT_ALONE = setOf(MimeTypes.AUDIO_TRUEHD, MimeTypes.AUDIO_RAW, MimeTypes.AUDIO_AC4)
    }
}
