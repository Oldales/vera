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
import androidx.media3.decoder.ffmpeg.CastFfmpegDecoder
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.exoplayer.source.MediaSource
import com.notdxbi.dxbi.tv.BuildConfigVersion
import com.notdxbi.dxbi.tv.PlaybackBus
import com.notdxbi.dxbi.tv.PlayerHost
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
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
) {
    /** What the menu shows under More languages; null until it was looked up */
    var languages by mutableStateOf<List<BorrowLanguage>?>(null)
        private set
    var looking by mutableStateOf(false)
        private set
    /** The one on its way */
    var getting by mutableStateOf<BorrowLanguage?>(null)
        private set
    /** True while borrowed audio is priming or starving (C2 pauses while this is true). */
    val busy: Boolean get() = getting != null || starvedMs > 0L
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
    /** One spare index kept for failover (no thread, no open connection) */
    private var spare: BorrowSpare? = null
    /** Loading, and not played yet */
    private var trying: BorrowTrack? = null
    /** The video's own sound that played last: it's back when the other is lost */
    private var own: TrackSelectionOverride? = null
    private var starvedMs = 0L
    private var started = false
    private var lastLog: BorrowLog.Entry? = null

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

        override fun onPlaybackStateChanged(state: Int) {
            if (state == Player.STATE_READY && !started) {
                started = true
                again()
            }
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
        stop()
        scope.cancel()
        exo?.removeListener(moves)
        exo = null
        track?.close()
        track = null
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
        val app = VeraSaved.stremio ?: return null
        val who = stream.optString("viewer")
        return if (who.isEmpty()) app.veraCall(method, what, *more) else app.veraCallForViewer(who, method, what, *more)
    }

    /** Once: the Audio menu opened */
    fun look() {
        if (!possible || looking || languages != null) return
        looking = true
        scope.launch {
            val list = page("phone.veraAudioElsewhere") as? JSONArray
            languages = list?.let { l -> (0 until l.length()).map { l.getJSONObject(it) }.map { BorrowLanguage(it.getString("name"), it.getString("code"), it.optString("region")) } }
            looking = false
        }
    }

    // ---- Choosing

    /** The viewer chose one of the video's own */
    fun pickOwn() {
        turns.pickOwn()
        stop()
        prefs.borrowed = null
    }

    /** The viewer chose the borrowed one in the list again */
    fun pickAgain() {
        if (!stillAllowed()) return
        val language = has ?: return
        stop()
        trackTurn = turns.pick()
        turns.found(trackTurn, BorrowTurns.Answer.BORROW)
        remember(language)
    }

    private fun stop() {
        asking?.cancel()
        asking = null
        failoverJob?.cancel()
        failoverJob = null
        trying?.close()
        trying = null
        spare = null
        getting = null
        starvedMs = 0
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
        return who.isEmpty() || VeraSaved.stremio?.viewer?.value?.id == who
    }

    private fun stillAllowed(): Boolean = viewerMatches() && (!stream.optBoolean("veraAdultAllowed") ||
        VeraSaved.stremio?.veraAdultOn(stream.optString("viewer")) == true)

    private fun videoHost(): String =
        stream.optString("resolvedUrl").toHttpUrlOrNull()?.host
            ?: stream.optString("url").toHttpUrlOrNull()?.host
            ?: ""

    private fun guardFor(): VeraMediaGuard = VeraMediaGuard(stream, ::stillAllowed)

    private fun makeLink(copy: BorrowCopySpec, without: MutableSet<String>): BorrowLink? {
        val agent = "dxbi-tv/${BuildConfigVersion.name(host.activity)}"
        val place = copy.url.toHttpUrlOrNull() ?: return null
        val http = VeraHttp.streamClientBuilder().connectTimeout(8, TimeUnit.SECONDS).readTimeout(12, TimeUnit.SECONDS)
            .addNetworkInterceptor(VeraStreamHeaderInterceptor(place, copy.headers, agent))
        return BorrowLink(http, copy.url, agent, guardFor(), onBlocked = { without += copy.url })
    }

    /** The video goes on as it is until the other sound is there */
    fun pick(language: BorrowLanguage, byItself: Boolean = false) {
        if (!possible || getting == language || !stillAllowed()) return
        stop()
        val turn = turns.pick()
        getting = language
        failed -= language
        asking = scope.launch {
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
                )
            } else {
                BorrowOpenOutcome(null, null, 0L, 0, 0L, 0, 0, false)
            }
            var chosen = openOutcome.winner
            var keptSpare = openOutcome.spare
            var found: BorrowTrack? = null
            val primeStartMs = System.nanoTime() / 1_000_000
            if (chosen != null) {
                found = primeOpened(chosen)
                if (found == null && keptSpare != null) {
                    val s = keptSpare!!
                    keptSpare = null
                    val promoted = promoteSpareLink(s, without)
                    if (promoted != null) {
                        chosen = promoted
                        found = primeOpened(promoted)
                    }
                }
            }
            val primeWallMs = (System.nanoTime() / 1_000_000 - primeStartMs).coerceAtLeast(0L)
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
                spareSameHostAsWinner = keptSpare != null && chosen != null && BorrowRules.sameServiceKey(keptSpare!!.host) == BorrowRules.sameServiceKey(chosen.host),
                openWallMs = openOutcome.openWallMs,
                primeWallMs = primeWallMs,
                openRequests = openOutcome.openRequests,
                openBytes = openOutcome.openBytes,
                outcome = answer.name.lowercase(),
            )
            lastLog = logEntry
            BorrowLog.record(logEntry)
            getting = null
            when (answer) {
                BorrowTurns.Answer.BORROW -> {
                    spare = keptSpare
                    play(found!!, language, turn)
                }
                BorrowTurns.Answer.SWITCH -> {
                    remember(language)
                    PlaybackBus.veraSwitch = link
                    PlaybackBus.veraSwitchLabel = "${language.name} audio"
                    host.flash("Switching to a copy with ${language.name} audio…", 3000)
                    host.finishWith()
                }
                BorrowTurns.Answer.STAY -> {
                    failed += language
                    host.flash("Couldn't get ${language.name} audio for this one", 3500)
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
            Log.i(TAG, "not this copy: ${e.message}")
            null
        } catch (e: RuntimeException) {
            if (e is kotlinx.coroutines.CancellationException) throw e
            Log.w(TAG, "not this copy", e)
            null
        } finally {
            addStats(link.requestCount, link.byteCount)
            if (!kept) link.close()
        }
    }

    /** Primes an already-opened winner to [READY_US]; returns null if it fails or times out. */
    private suspend fun primeOpened(opened: BorrowOpened): BorrowTrack? {
        val exo = exo ?: run { opened.closeLink(); return null }
        val link = opened.link ?: return null
        if (!stillAllowed()) { opened.closeLink(); return null }
        var made: BorrowTrack? = null
        var kept = false
        try {
            val created = BorrowTrack(opened.file.reader(opened.trackIndex, link), opened.format, listener, link) { e ->
                host.activity.runOnUiThread { made?.let { lost(it, e, link.lastHttpCode) } }
            }
            made = created
            trying = created
            created.start()
            val ok = withTimeoutOrNull(PRIME_MS) {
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
            Log.i(TAG, "prime failed: ${e.message}")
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
        val link = makeLink(spareItem.copy, without) ?: return null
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
        val file = BorrowFile.open(link)
        val at = BorrowRules.track(file.sounds.map { spoken(it, plays(it)) }, language)
        if (file.all && BorrowRules.lacks(file.sounds.map { spoken(it, it.sampleMimeType in NOT_ALONE || plays(it)) }, language)) lacks()
        val same = BorrowRules.sameLength(videoMs, file.durationMs)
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
        )
    }

    private fun plays(f: Format): Boolean = f.sampleMimeType in PHONES_PLAY || CastFfmpegDecoder.plays(f.sampleMimeType) && f.sampleMimeType !in NOT_ALONE

    // ---- Playing it

    private fun play(new: BorrowTrack, language: BorrowLanguage, turn: Int) {
        val sources = sources ?: return new.close()
        val exo = exo ?: return new.close()
        val old = track
        track = new
        trying = null
        trackTurn = turn
        starvedMs = 0
        has = language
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
        host.flash("${language.name} audio", 2000)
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
        val waits = track?.starving == true && exo.playbackState == Player.STATE_BUFFERING && exo.playWhenReady && exo.totalBufferedDuration >= 2000
        // (not the video's connection)
        if (waits && starvedMs == 0L) onWait()
        starvedMs = if (waits) starvedMs + TICK_MS else 0
        if (starvedMs >= STARVED_MS) track?.let { lost(it, IOException("its sound doesn't keep up")) }
    }

    private fun lost(which: BorrowTrack, e: IOException, httpCode: Int = 0) {
        val exo = exo ?: return
        if (which !== track) return
        val reason = BorrowLog.reasonOf(httpCode, e.message)
        val language = has
        val keptSpare = spare
        spare = null
        if (keptSpare != null && language != null && turns.sound == BorrowTurns.Sound.BORROWED) {
            val without = Collections.synchronizedSet(LinkedHashSet<String>())
            val promoted = promoteSpareLink(keptSpare, without)
            if (promoted != null) {
                val activeTurn = trackTurn
                which.close()
                starvedMs = 0
                failoverJob?.cancel()
                failoverJob = scope.launch {
                    val began = System.nanoTime() / 1_000_000
                    val link = promoted.link ?: return@launch
                    var nextTrack: BorrowTrack? = null
                    var ok = false
                    var swappedOwn = false
                    try {
                        val created = BorrowTrack(promoted.file.reader(promoted.trackIndex, link), promoted.format, listener, link) { err ->
                            host.activity.runOnUiThread { nextTrack?.let { lost(it, err, link.lastHttpCode) } }
                        }
                        nextTrack = created
                        trying = created
                        created.start()
                        var at = exo.currentPosition
                        created.prime(at * 1000, buffered(exo))
                        while (created.aheadUs(at * 1000) < READY_US) {
                            val elapsed = System.nanoTime() / 1_000_000 - began
                            if (created.over || elapsed >= FAILOVER_WAIT_MS || !stillAllowed()) break
                            if (!swappedOwn && elapsed >= FAILOVER_SILENT_MS && own != null) {
                                choose(exo, own)
                                swappedOwn = true
                            }
                            delay(150)
                            at = exo.currentPosition
                            created.follow(at * 1000, buffered(exo))
                        }
                        ok = !created.over && created.aheadUs(exo.currentPosition * 1000) >= READY_US && stillAllowed()
                        if (ok && turns.sound == BorrowTurns.Sound.BORROWED && track === which && trackTurn == activeTurn) {
                            lastLog?.copy(failoverReason = reason, outcome = "failover")?.let {
                                lastLog = it
                                BorrowLog.record(it)
                            }
                            play(created, language, activeTurn)
                            return@launch
                        }
                    } finally {
                        if (!ok) {
                            if (trying === nextTrack) trying = null
                            nextTrack?.close() ?: promoted.closeLink()
                        }
                    }
                    // Spare couldn't take over: fall back to the video's own sound.
                    finishLost(exo, which, language, reason)
                }
                return
            }
        }
        which.close()
        finishLost(exo, which, language, reason)
    }

    private fun finishLost(exo: ExoPlayer, which: BorrowTrack, language: BorrowLanguage?, reason: String) {
        if (which !== track) return
        track = null
        sources?.clear()
        has = null
        starvedMs = 0
        lastLog?.copy(failoverReason = reason, outcome = "stay")?.let { BorrowLog.record(it) }
        if (!turns.lost(trackTurn)) return
        // With VeraTrackSelector masking standby slots, clearing the override cleanly falls back to the video's own without a reload.
        choose(exo, own)
        host.flash("${language?.name ?: "The"} audio stopped loading" + if (own != null) ". Back to the video's own" else "", 4000)
    }

    internal companion object {
        const val TAG = BorrowLog.TAG
        const val TICK_MS = 500L
        const val STARVED_MS = 10_000L
        const val PRIME_MS = 15_000L
        const val FAILOVER_SILENT_MS = 1_500L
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
