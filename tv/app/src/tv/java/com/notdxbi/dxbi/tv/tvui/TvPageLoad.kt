package com.notdxbi.dxbi.tv.tvui

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.withStarted
import kotlinx.coroutines.delay

/** Stremio's page under the screens: whether it could be loaded. [load]: loads it once more. */
@Stable
internal class TvPageLoad(private val load: () -> Unit) {

    /** It couldn't, or it took too long: said until the page runs, or the viewer tries again */
    var unreachable by mutableStateOf(false)
        private set
    private var failures by mutableIntStateOf(0)
    private var tries by mutableIntStateOf(0)

    fun failed() {
        failures++
        unreachable = true
    }

    /** The viewer's "Try again" */
    fun again() {
        unreachable = false
        // (not also the try that was on its way)
        failures = 0
        tries++
        load()
    }

    /**
     * Until the page is [ready]: one that failed is loaded again every few seconds, so it's there soon after the
     * connection is. One that neither fails nor starts is left to the viewer: on a slow TV it may still be loading.
     */
    @Composable
    fun Watch(ready: Boolean) {
        val lifecycle = LocalLifecycleOwner.current.lifecycle
        LaunchedEffect(ready, failures, tries) {
            if (ready) {
                unreachable = false
                failures = 0
            } else if (failures > 0) {
                delay(RETRY_MS)
                // (put away, Vera waits until it's back in front)
                lifecycle.withStarted { load() }
            }
        }
        LaunchedEffect(ready, tries) {
            if (ready) return@LaunchedEffect
            delay(LONG_MS)
            unreachable = true
        }
    }

    private companion object {
        const val RETRY_MS = 5_000L
        const val LONG_MS = 40_000L
    }
}
