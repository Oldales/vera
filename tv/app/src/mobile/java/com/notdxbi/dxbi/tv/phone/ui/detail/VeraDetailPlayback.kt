package com.notdxbi.dxbi.tv.phone.ui.detail

import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.notdxbi.dxbi.tv.phone.StreamChoices
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
import kotlinx.coroutines.delay

/**
 * Indirection for [VeraStarting.onTimeoutRetry] so the global curtain always invokes the current
 * composition's retry logic and becomes a no-op once DetailScreen leaves composition.
 */
internal class DetailTimeoutRetry {
    @Volatile
    private var handler: ((String?, Boolean) -> Unit)? = null

    fun bind(next: (String?, Boolean) -> Unit) {
        handler = next
    }

    fun clear() {
        handler = null
    }

    fun trigger(videoId: String?, fromStart: Boolean) {
        handler?.invoke(videoId, fromStart)
    }
}

/**
 * Houses DetailScreen's auto-play timer, stream-picker handoff, curtain-cancel handling, and
 * timeout-retry binding outside DetailScreen to keep DetailScreen below the R8 register cliff.
 */
@Composable
internal fun DetailWaitingEffects(
    waitingFor: String?,
    waitingCover: Int,
    waitingFromStart: Boolean,
    current: StreamChoices?,
    choicesFromStart: Boolean?,
    wide: Boolean,
    allowed: Boolean,
    waitingMatches: (StreamChoices?) -> Boolean,
    onPlay: (StreamOption, Boolean, Boolean) -> Unit,
    onOpenSheet: () -> Unit,
    onCancelled: () -> Unit,
    retry: DetailTimeoutRetry,
    onTimeoutRetry: (String?, Boolean) -> Unit,
) {
    val gate = remember { DetailPlayGate() }
    remember(waitingCover) { waitingCover.also(gate::begin) }
    SideEffect { retry.bind(onTimeoutRetry) }
    DisposableEffect(retry) {
        onDispose {
            retry.clear()
            gate.cancel()
        }
    }

    // Just press Play: dx.bi's pick plays as soon as it's sure (the stream chosen last time at once,
    // anything else once every addon has answered, or after 4 seconds: Vera)
    var veraLate by remember(waitingFor, waitingFromStart, waitingCover) { mutableStateOf(false) }
    LaunchedEffect(waitingFor, waitingFromStart, waitingCover) {
        if (waitingFor == null || waitingCover == 0) return@LaunchedEffect
        delay(4000)
        veraLate = true
    }
    // ([allowed]: the profile and its age check are known. A pick before that waits for them, and isn't used up)
    LaunchedEffect(waitingFor, current, veraLate, choicesFromStart, waitingFromStart, waitingCover, allowed) {
        val c = current ?: return@LaunchedEffect
        if (!allowed) return@LaunchedEffect
        if (!waitingMatches(c) || !c.justPlay || choicesFromStart != waitingFromStart) return@LaunchedEffect
        if (!VeraStarting.isCurrent(waitingCover)) return@LaunchedEffect
        val pick = c.picked ?: return@LaunchedEffect
        // (REV 143: started early only when the answer's early start, not last time's stream or the 4 s wait, is why)
        if ((c.sameAsLastTime || c.settled || veraLate) && gate.claim(waitingCover)) {
            onPlay(pick, waitingFromStart, c.early && !c.sameAsLastTime && !veraLate)
        }
    }

    // Vera: the screen between Play and the player goes when the viewer is to pick (Just press Play
    // off) or there's nothing to pick; Back there stops waiting for the pick
    LaunchedEffect(waitingFor, current?.justPlay, current?.settled, current?.picked, choicesFromStart, waitingFromStart, waitingCover) {
        val c = current ?: return@LaunchedEffect
        if (waitingFor != null && waitingMatches(c) && choicesFromStart == waitingFromStart &&
            (!c.justPlay || (c.settled && c.picked == null)) && VeraStarting.isCurrent(waitingCover)
        ) {
            VeraStarting.end()
            if (!wide) onOpenSheet()
        }
    }
    val veraCancels by VeraStarting.cancels.collectAsState()
    val veraCancelsAtOpen = remember { veraCancels }
    LaunchedEffect(veraCancels) {
        if (veraCancels != veraCancelsAtOpen) {
            gate.cancel()
            onCancelled()
        }
    }
}
