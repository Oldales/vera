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
    private var track: BorrowTrack? = null
    private var trackTurn = 0
    /** Loading, and not played yet */
    private var trying: BorrowTrack? = null
    /** The video's own sound that played last: it's back when the other is lost */
    private var own: TrackSelectionOverride? = null
    private var starvedMs = 0L
    private var started = false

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
        f.language, f.label, plays, PlayerTrackController.isCommentaryLabel(f.label) || f.roleFlags and (C.ROLE_FLAG_COMMENTARY or C.ROLE_FLAG_DESCRIBES_VIDEO) != 0,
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
        sources?.clearSubtitle()
        exo?.let(::clearSelectedBorrowSub)
        prefs.borrowed = null
    }

    /** The viewer chose the borrowed one in the list again */
    fun pickAgain() {
        if (!stillAllowed()) return
        val language = has ?: return
        stop()
        trackTurn = turns.pick()
        turns.found(trackTurn, BorrowTurns.Answer.BORROW)
        sources?.activateSubtitle(track?.subtitles)
        remember(language)
    }

    private fun stop() {
        asking?.cancel()
        asking = null
        trying?.close()
        trying = null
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

    private class Copy(val url: String, val headers: Map<String, String>)

    private fun stillAllowed(): Boolean = !stream.optBoolean("veraAdultAllowed") ||
        VeraSaved.stremio?.veraAdultOn(stream.optString("viewer")) == true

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
                Copy(c.getString("url"), headers?.keys()?.asSequence()?.associateWith(headers::getString).orEmpty())
            }
            var link = from?.optString("link").orEmpty()
            val without = java.util.Collections.synchronizedSet(LinkedHashSet<String>())
            val found = withTimeoutOrNull(ALL_MS) { copies.firstNotNullOfOrNull { copy -> withTimeoutOrNull(COPY_MS) { borrow(copy, language, without) } } }
            // A copy refused at a redirect or found to lack the language cannot be the video fallback.
            if (found == null && link.isNotEmpty() && without.isNotEmpty() && !byItself) {
                link = (page("phone.veraAudioFrom", language.name, JSONArray(without.toList())) as? JSONObject)?.optString("link").orEmpty()
            }
            val allowed = stillAllowed()
            if (!allowed) found?.close()
            val answer = (if (!allowed) BorrowTurns.Answer.STAY else if (found != null) BorrowTurns.Answer.BORROW else if (link.isNotEmpty()) BorrowTurns.Answer.SWITCH else BorrowTurns.Answer.STAY)
                .let { if (byItself) BorrowTurns.byItself(it) else it }
            if (!turns.found(turn, answer)) return@launch
            getting = null
            Log.i(TAG, "${language.code}: ${copies.size} copies, $answer")
            when (answer) {
                BorrowTurns.Answer.BORROW -> play(found!!, language, turn)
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

    /** [copy]'s sound with some of it loaded from where the video is; null when it can't be used */
    private suspend fun borrow(copy: Copy, language: BorrowLanguage, without: MutableSet<String>): BorrowTrack? {
        val exo = exo ?: return null
        if (!stillAllowed()) return null
        val videoMs = exo.duration
        val agent = "dxbi-tv/${BuildConfigVersion.name(host.activity)}"
        val place = copy.url.toHttpUrlOrNull() ?: return null // (and no error later says the link in the log)
        val http = VeraHttp.streamClientBuilder().connectTimeout(8, TimeUnit.SECONDS).readTimeout(12, TimeUnit.SECONDS)
            .addNetworkInterceptor(VeraStreamHeaderInterceptor(place, copy.headers, agent))
        val link = BorrowLink(http, copy.url, agent, VeraMediaGuard(stream), onBlocked = { without += copy.url })
        var made: BorrowTrack? = null
        var kept = false
        try {
            made = suspendCancellableCoroutine { wait ->
                wait.invokeOnCancellation { link.close() }
                Dispatchers.IO.asExecutor().execute { wait.resumeWith(runCatching { open(link, videoMs, language) { without += copy.url } }) }
            } ?: return null
            trying = made
            made.start()
            var at = exo.currentPosition
            made.prime(at * 1000)
            while (made.aheadUs(at * 1000) < READY_US) {
                if (made.over) return null
                delay(200)
                val now = exo.currentPosition
                // (the viewer went somewhere else meanwhile)
                if (now < at - 500 || now > at + 5000) made.prime(now * 1000)
                at = now
            }
            kept = true
            return made
        } catch (e: IOException) {
            Log.i(TAG, "not this copy: ${e.message}")
            return null
        } catch (e: RuntimeException) { // (a file nobody has tried before)
            if (e is kotlinx.coroutines.CancellationException) throw e
            Log.w(TAG, "not this copy", e)
            return null
        } finally {
            if (!kept) made?.close() ?: link.close()
        }
    }

    /** Off the main thread */
    private fun open(link: BorrowLink, videoMs: Long, language: BorrowLanguage, lacks: () -> Unit): BorrowTrack? {
        val file = BorrowFile.open(link)
        val at = BorrowRules.track(file.sounds.map { spoken(it, plays(it)) }, language)
        if (file.all && BorrowRules.lacks(file.sounds.map { spoken(it, it.sampleMimeType in NOT_ALONE || plays(it)) }, language)) lacks()
        val same = BorrowRules.sameLength(videoMs, file.durationMs)
        // (whether it sends several pieces at once)
        val pieces = at >= 0 && same && link.read(listOf(BorrowPiece(0, 16), BorrowPiece(4096, 16))).size == 2
        Log.i(TAG, "a copy of ${file.durationMs} ms for $videoMs, sound $at of ${file.sounds.size}")
        if (!BorrowRules.fits(videoMs, BorrowFound(opened = true, spoken = at >= 0, lengthMs = file.durationMs, pieces = pieces))) return null
        val subAt = BorrowRules.subtitleTrack(file.subtitles.map { subInfo(it) }, language)
        val subs = if (subAt >= 0) {
            BorrowSubtitles(
                file.subtitles[subAt],
                VeraSubtitleClean.parserFactory(signs = true),
                fallbackLanguage = language.code,
            )
        } else null
        var made: BorrowTrack? = null
        made = BorrowTrack(
            file.reader(at, subAt, subs?.let { s -> { sample -> s.add(sample) } }),
            file.sounds[at],
            listener,
            link,
            subs,
        ) { e -> host.activity.runOnUiThread { made?.let { lost(it, e) } } }
        return made
    }

    private fun subInfo(f: Format) = BorrowSubtitleTrack(
        lang = f.language,
        label = f.label,
        supported = BorrowSubtitles.supports(f.sampleMimeType),
        forced = f.selectionFlags and C.SELECTION_FLAG_FORCED != 0,
        caption = f.roleFlags and (
            C.ROLE_FLAG_CAPTION or
                C.ROLE_FLAG_DESCRIBES_MUSIC_AND_SOUND or
                C.ROLE_FLAG_TRANSCRIBES_DIALOG
            ) != 0,
        commentary = PlayerTrackController.isCommentaryLabel(f.label) || f.roleFlags and C.ROLE_FLAG_COMMENTARY != 0,
    )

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
        clearSelectedBorrowSub(exo)
        val slotGroup = sources.activate(new, useFfmpeg)
        sources.activateSubtitle(new.subtitles)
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

    /** Clears an active borrowed subtitle selection when switching away from its borrowed audio track. */
    private fun clearSelectedBorrowSub(exo: ExoPlayer) {
        val borrowSubActive = exo.trackSelectionParameters.overrides.keys.any { VeraStandbySlots.isBorrowTextSlot(it.id) } ||
            exo.currentTracks.groups.any { it.type == C.TRACK_TYPE_TEXT && it.isSelected && VeraStandbySlots.isBorrowTextSlot(it.mediaTrackGroup.id) }
        if (!borrowSubActive) return
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .build()
    }

    private fun choose(exo: ExoPlayer, sound: TrackSelectionOverride?) {
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, false)
            .clearOverridesOfType(C.TRACK_TYPE_AUDIO)
            .apply { if (sound != null) addOverride(sound) }
            .build()
    }

    /** The picture has enough and the sound hasn't: for a while that's a wait, then the video goes on with its own */
    private fun watch() {
        val exo = exo ?: return
        val waits = track?.starving == true && exo.playbackState == Player.STATE_BUFFERING && exo.playWhenReady && exo.totalBufferedDuration >= 2000
        // (not the video's connection)
        if (waits && starvedMs == 0L) onWait()
        starvedMs = if (waits) starvedMs + TICK_MS else 0
        if (starvedMs >= STARVED_MS) track?.let { lost(it, IOException("its sound doesn't keep up")) }
    }

    private fun lost(which: BorrowTrack, e: IOException) {
        val exo = exo ?: return
        if (which !== track) return
        Log.w(TAG, "lost: ${e.message}")
        val language = has
        which.close()
        track = null
        sources?.clear()
        clearSelectedBorrowSub(exo)
        has = null
        starvedMs = 0
        if (!turns.lost(trackTurn)) return
        // With VeraTrackSelector masking standby slots, clearing the override cleanly falls back to the video's own without a reload.
        choose(exo, own)
        host.flash("${language?.name ?: "The"} audio stopped loading" + if (own != null) ". Back to the video's own" else "", 4000)
    }

    internal companion object {
        const val TAG = "VeraBorrow"
        const val TICK_MS = 500L
        const val STARVED_MS = 10_000L
        const val COPY_MS = 20_000L
        const val ALL_MS = 45_000L
        /** The player turns to it with this much there: 1.5 s more than it starts with, as the video goes on until then */
        const val READY_US = BorrowTrack.START_US + 1_500_000L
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
