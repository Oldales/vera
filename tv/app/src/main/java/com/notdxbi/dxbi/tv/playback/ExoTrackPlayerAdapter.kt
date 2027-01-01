package com.notdxbi.dxbi.tv.playback

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Format
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import org.json.JSONObject
import com.notdxbi.dxbi.tv.LateSubtitle

/**
 * Shared Media3 / ExoPlayer adapter backing [PlayerTrackController] for both TV ([PlayerControls])
 * and Phone ([PhoneControls]). Kept free of Compose and mobile-only imports so `src/main` stays clean.
 */
@OptIn(UnstableApi::class)
class ExoTrackPlayerAdapter(
    private val exo: Player,
    private val onAttachLateSubtitle: (LateSubtitle, List<LateSubtitle>) -> Unit,
    private val onUserSubtitleActionCallback: () -> Unit = {},
    private val onStateChangedCallback: () -> Unit = {},
    private val onNoSubtitlesCallback: (String) -> Unit = {},
    private val standbyFormat: (String) -> Format? = { null },
    /** Borrowed sound is laid over the video's own ([BorrowedAudio.mixed]): it's what plays, though the player says the other */
    private val mixed: () -> Boolean = { false },
) : TrackPlayerPort {

    private fun resolveFormat(raw: Format): Format? =
        if (VeraStandbySlots.isStandbyId(raw.id)) standbyFormat(raw.id!!) else raw

    private fun subtitlesOn(): Boolean =
        exo.currentTracks.groups.any { it.type == C.TRACK_TYPE_TEXT && it.isSelected } &&
            !exo.trackSelectionParameters.disabledTrackTypes.contains(C.TRACK_TYPE_TEXT)

    override fun snapshot(): TrackSnapshot {
        val groups = exo.currentTracks.groups
        val on = subtitlesOn()
        val audio = ArrayList<AudioTrackOption>()
        val mixed = mixed()
        val subtitles = ArrayList<SubtitleChoice>()
        for (gIndex in groups.indices) {
            val g = groups[gIndex]
            when (g.type) {
                C.TRACK_TYPE_AUDIO -> {
                    for (i in 0 until g.length) {
                        val f = resolveFormat(g.getTrackFormat(i)) ?: continue
                        val supported = g.isTrackSupported(i)
                        val commentary = PlayerTrackController.isCommentaryLabel(f.label) ||
                            (f.roleFlags and C.ROLE_FLAG_COMMENTARY != 0)
                        audio += AudioTrackOption(
                            id = f.id,
                            groupIndex = gIndex,
                            trackIndex = i,
                            lang = f.language,
                            label = f.label,
                            channels = f.channelCount,
                            mimeType = f.sampleMimeType,
                            bitrate = f.bitrate,
                            isCommentary = commentary,
                            isSelected = if (mixed) f.id == VeraStandbySlots.BORROWED_AUDIO_ID else g.isTrackSelected(i),
                            detail = PlayerTrackController.audioDetail(f.channelCount, f.sampleMimeType, supported),
                            isSupported = supported,
                        )
                    }
                }
                C.TRACK_TYPE_TEXT -> {
                    for (i in 0 until g.length) {
                        if (!g.isTrackSupported(i)) continue
                        val f = resolveFormat(g.getTrackFormat(i)) ?: continue
                        val caption = f.roleFlags and (
                            C.ROLE_FLAG_CAPTION or
                                C.ROLE_FLAG_DESCRIBES_MUSIC_AND_SOUND or
                                C.ROLE_FLAG_TRANSCRIBES_DIALOG
                            ) != 0
                        subtitles += SubtitleChoice(
                            id = f.id,
                            groupIndex = gIndex,
                            trackIndex = i,
                            lang = f.language,
                            label = f.label,
                            url = null,
                            isForced = f.selectionFlags and C.SELECTION_FLAG_FORCED != 0,
                            isLate = false,
                            isSelected = on && g.isTrackSelected(i),
                            source = VeraSubtitles.sourceOf(f.id),
                            late = null,
                            isDefault = f.selectionFlags and C.SELECTION_FLAG_DEFAULT != 0,
                            isCommentary = PlayerTrackController.isCommentaryLabel(f.label) || f.roleFlags and C.ROLE_FLAG_COMMENTARY != 0,
                            isCaption = caption,
                            isBorrowed = f.id == VeraStandbySlots.BORROWED_SUBTITLE_ID,
                        )
                    }
                }
            }
        }
        return TrackSnapshot(
            audio = audio,
            subtitles = subtitles,
            subtitlesOn = on,
            hasAnyTracks = groups.isNotEmpty(),
        )
    }

    override fun selectAudio(option: AudioTrackOption) {
        // (the player stays with the video's own)
        if (option.id == VeraStandbySlots.BORROWED_AUDIO_ID && mixed()) return
        selectByPositionOrId(C.TRACK_TYPE_AUDIO, option.groupIndex, option.trackIndex, option.id)
    }

    override fun selectSubtitle(choice: SubtitleChoice) {
        selectByPositionOrId(C.TRACK_TYPE_TEXT, choice.groupIndex, choice.trackIndex, choice.id)
    }

    override fun disableSubtitles() {
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .clearOverridesOfType(C.TRACK_TYPE_TEXT)
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true)
            .build()
    }

    override fun subtitlesAllowed(): Boolean = C.TRACK_TYPE_TEXT !in exo.trackSelectionParameters.disabledTrackTypes

    override fun allowSubtitles(): Boolean {
        // (one turned off is still selected for a moment, and would look like one that is on)
        if (exo.currentTracks.groups.any { it.type == C.TRACK_TYPE_TEXT && it.isSelected }) return false
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false).build()
        return true
    }

    override fun attachLateSubtitle(choice: SubtitleChoice, allLate: List<LateSubtitle>) {
        val sub = choice.late ?: choice.url?.let {
            LateSubtitle(
                url = it,
                lang = choice.lang.orEmpty(),
                label = choice.label ?: choice.lang.orEmpty(),
                source = if (choice.source == VeraSubtitles.WITH_STREAM) "stream" else "addon",
            )
        } ?: return
        onAttachLateSubtitle(sub, allLate)
    }

    override fun onUserSubtitleAction() {
        onUserSubtitleActionCallback()
    }

    override fun onStateChanged() {
        onStateChangedCallback()
    }

    override fun onNoSubtitles(language: String) {
        onNoSubtitlesCallback(language)
    }

    private fun selectByPositionOrId(trackType: Int, groupIndex: Int, trackIndex: Int, id: String?) {
        val groups = exo.currentTracks.groups
        val direct = groups.getOrNull(groupIndex)?.takeIf { it.type == trackType && trackIndex in 0 until it.length }
        val there = direct?.getTrackFormat(trackIndex)?.let(::resolveFormat)
        if (direct != null && there != null && (id == null || there.id == id)) {
            selectTrack(direct, trackIndex)
            return
        }
        if (id != null) {
            for (g in groups) {
                if (g.type != trackType) continue
                for (i in 0 until g.length) {
                    if (resolveFormat(g.getTrackFormat(i))?.id == id) {
                        selectTrack(g, i)
                        return
                    }
                }
            }
        }
        // (never a slot by its place alone: it's empty, or has something else by now)
        if (direct != null && !VeraStandbySlots.isStandbyId(direct.getTrackFormat(trackIndex).id)) selectTrack(direct, trackIndex)
    }

    private fun selectTrack(group: Tracks.Group, index: Int) {
        exo.trackSelectionParameters = exo.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(group.type, false)
            .setOverrideForType(TrackSelectionOverride(group.mediaTrackGroup, index))
            .build()
    }
}

class VeraTrackPrefsAdapter(private val prefs: VeraPlayerPrefs) : TrackPrefsPort {
    override fun read(): TrackPrefs = TrackPrefs(
        audioLanguage = prefs.audioLanguage,
        subtitles = prefs.subtitles,
    )

    override fun saveAudio(lang: String?) {
        prefs.audioLanguage = lang
        if (!lang.isNullOrEmpty()) prefs.lastAudio = lang
    }

    override fun saveSubtitles(value: String?) {
        prefs.subtitles = value
    }
}

object MonotonicTrackClock : TrackClock {
    override fun elapsedMs(): Long = SystemClock.elapsedRealtime()
}

class HandlerTrackScheduler(private val handler: Handler = Handler(Looper.getMainLooper())) : TrackScheduler {
    private var pending: Runnable? = null

    override fun scheduleOnce(delayMs: Long, action: () -> Unit) {
        cancel()
        val runnable = Runnable {
            pending = null
            action()
        }
        pending = runnable
        handler.postDelayed(runnable, delayMs)
    }

    override fun cancel() {
        pending?.let { handler.removeCallbacks(it) }
        pending = null
    }
}

@OptIn(UnstableApi::class)
fun createExoTrackController(
    exo: ExoPlayer,
    prefs: VeraPlayerPrefs,
    stream: JSONObject,
    handler: Handler = Handler(Looper.getMainLooper()),
    onAttachLateSubtitle: (LateSubtitle, List<LateSubtitle>) -> Unit,
    onUserSubtitleAction: () -> Unit = {},
    onStateChanged: () -> Unit = {},
    onNoSubtitles: (String) -> Unit = {},
    standbyFormat: (String) -> Format? = { null },
    mixed: () -> Boolean = { false },
): PlayerTrackController = PlayerTrackController(
    player = ExoTrackPlayerAdapter(
        exo = exo,
        onAttachLateSubtitle = onAttachLateSubtitle,
        onUserSubtitleActionCallback = onUserSubtitleAction,
        onStateChangedCallback = onStateChanged,
        onNoSubtitlesCallback = onNoSubtitles,
        standbyFormat = standbyFormat,
        mixed = mixed,
    ),
    prefs = VeraTrackPrefsAdapter(prefs),
    clock = MonotonicTrackClock,
    scheduler = HandlerTrackScheduler(handler),
    subtitleLanguage = stream.optString("subtitleLanguage"),
    subtitleLanguage2 = stream.optString("subtitleLanguage2"),
    audioLanguage = stream.optString("audioLanguage"),
    subtitleMenuLanguage = stream.optString("subtitleMenuLanguage"),
    subtitlesStartOff = stream.optBoolean("subtitlesStartOff", false),
    subtitlesForeign = stream.optBoolean("subtitlesForeign", false),
    originalLanguage = stream.optString("originalLanguage"),
    fromTv = subtitleFromTv(stream),
)

/** What `CastExtras.forPhone` wrote, as the id PlayerActivity gives that subtitle */
internal fun subtitleFromTv(stream: JSONObject): SubtitleFromTv? {
    if (stream.optBoolean("veraHandoffSubtitlesOff")) return SubtitleFromTv(null)
    val url = stream.optString("veraHandoffSubtitleUrl").ifEmpty { return null }
    val list = stream.optJSONArray("subtitles") ?: return null
    val at = (0 until list.length()).firstOrNull { list.optJSONObject(it)?.optString("url")?.trim() == url } ?: return null
    val source = list.getJSONObject(at).optString("source", "addon")
    return SubtitleFromTv("$source:$at", VeraSubtitles.lateId(LateSubtitle(url, "", "", source)))
}
