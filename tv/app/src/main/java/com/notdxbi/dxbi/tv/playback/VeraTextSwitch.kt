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

    /** A file the viewer or the start asked for is on its way (one for a replay doesn't count) */
    var loading = false
        private set

    /** The one on its way was tapped, and what wanted to turn on by itself since: that shows when the tapped one can't be had */
    private var tapped = false
    private var instead: LateSubtitle? = null

    /** The file read last, also when it came too late to show: the next jump back has it at once */
    @Volatile private var lastRead: Pair<String, List<VeraSubtitleFile.EncodedCue>>? = null
    /** The file on its way for a replay, and whether it may still show */
    private var replay: Pair<String, () -> Boolean>? = null

    /** [byViewer]: they tapped it, so what turned on by itself meanwhile makes way (`showsOnceThere` in `BorrowSubtitleSpec.lean`).
     *  [mayShow]: for a replay, asked again when the file is there. One that can't be had is then left out without a word. */
    fun show(sub: LateSubtitle, byViewer: Boolean = false, mayShow: (() -> Boolean)? = null) {
        if (mayShow?.invoke() == false) return
        if (mayShow != null && replay?.first == sub.url) {
            // (the jump before this one asked for it)
            replay = sub.url to mayShow
            return
        }
        // (what turns on by itself doesn't end what they tapped: `shows` in the proof)
        if (tapped && loading && !byViewer && mayShow == null) {
            instead = sub
            return
        }
        cancel()
        tapped = byViewer
        val mine = turn
        (slots.cuesOf(sub) ?: lastRead?.takeIf { it.first == sub.url }?.second)?.let { return turnOn(sub, it) }
        loading = mayShow == null
        replay = mayShow?.let { sub.url to it }
        val before = chosen()
        background.execute {
            val cues = get(sub, mine)
            main.execute {
                // (another subtitle was turned on meanwhile, or all of them off)
                if (mine != turn) return@execute
                val may = replay?.second
                val other = instead
                loading = false
                replay = null
                instead = null
                if (!byViewer && chosen() != before || may?.invoke() == false) return@execute
                if (cues != null) turnOn(sub, cues) else if (may == null) {
                    failed(sub)
                    other?.let { show(it) }
                }
            }
        }
    }

    /** What is on its way is no longer wanted */
    fun cancel() {
        turn++
        loading = false
        replay = null
        instead = null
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
            if (file != null) return file.encodedCues().also { lastRead = sub.url to it }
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
