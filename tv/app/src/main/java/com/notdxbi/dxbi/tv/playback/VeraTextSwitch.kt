package com.notdxbi.dxbi.tv.playback

import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.TrackSelectionOverride
import androidx.media3.common.util.UnstableApi
import com.notdxbi.dxbi.tv.LateSubtitle
import java.util.concurrent.Executor

/**
 * Vera: changes the subtitles of a video that plays without a seek or a reload: turns on a file next to it ([show]), and has
 * another timing show ([shifted]). For a video whose subtitles come from [VeraOwnText] (rules: `SubtitleKeptSpec.lean`).
 *
 * [read] gets a file and may block, so it runs on [background]; all else is on the main thread, which [main] goes back to.
 * [drawNow] has the player draw at once, also a stopped one, which by itself does so about once a second.
 * [failed]: this file couldn't be had, and what showed before stays.
 */
@OptIn(UnstableApi::class)
class VeraTextSwitch(
    private val player: Player,
    private val slots: VeraLateSubs,
    private val read: (LateSubtitle) -> VeraSubtitleFile?,
    private val background: Executor,
    private val main: Executor,
    private val drawNow: () -> Unit,
    private val waitMs: Long = 1_000L,
    private val failed: (LateSubtitle) -> Unit,
) {
    /** Counts what was asked for, so that an answer to something older is dropped */
    @Volatile private var turn = 0

    var loading = false
        private set

    /** A replay supplies a check at delivery and can let a failed request pass silently. */
    fun show(sub: LateSubtitle, mayShow: (() -> Boolean)? = null) {
        if (mayShow?.invoke() == false) return
        val mine = ++turn
        loading = false
        slots.cuesOf(sub)?.let { return turnOn(sub, it) }
        loading = mayShow == null
        val before = chosen()
        background.execute {
            val cues = get(sub, mine)
            main.execute {
                // (another subtitle was turned on meanwhile, or all of them off)
                if (mine != turn) return@execute
                loading = false
                if (chosen() != before || mayShow?.invoke() == false) return@execute
                if (cues != null) turnOn(sub, cues) else if (mayShow == null) failed(sub)
            }
        }
    }

    /** What is on its way is no longer wanted */
    fun cancel() {
        turn++
        loading = false
    }

    /** The viewer's timing changed, which the renderer sees by itself when it draws ([com.notdxbi.dxbi.tv.DelayedText]) */
    fun shifted() = drawNow()

    /** Tried twice, as addons' servers often fail once */
    private fun get(sub: LateSubtitle, mine: Int): List<VeraSubtitleFile.EncodedCue>? {
        for (attempt in 0..1) {
            if (attempt > 0) Thread.sleep(waitMs)
            if (mine != turn) return null
            val file = try {
                read(sub)
            } catch (e: RuntimeException) { // (a file nobody has tried before: it counts as one that can't be had)
                android.util.Log.w("VeraText", "subtitles make no sense", e)
                return null
            }
            if (file != null) return file.encodedCues()
        }
        return null
    }

    private fun turnOn(sub: LateSubtitle, cues: List<VeraSubtitleFile.EncodedCue>) {
        player.trackSelectionParameters = player.trackSelectionParameters.buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_TEXT, false)
            .setOverrideForType(TrackSelectionOverride(slots.activate(sub, cues), 0))
            .build()
        drawNow()
    }

    /** Which subtitle was asked of the player, and whether they're on at all */
    private fun chosen(): Pair<Boolean, Set<TrackSelectionOverride>> = player.trackSelectionParameters.let { now ->
        (C.TRACK_TYPE_TEXT in now.disabledTrackTypes) to now.overrides.values.filterTo(HashSet()) { it.type == C.TRACK_TYPE_TEXT }
    }
}
