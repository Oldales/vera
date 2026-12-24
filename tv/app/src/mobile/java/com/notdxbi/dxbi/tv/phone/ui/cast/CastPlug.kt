package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.notdxbi.dxbi.tv.Cast
import com.notdxbi.dxbi.tv.playback.CastActions
import com.notdxbi.dxbi.tv.playback.CastPending
import com.notdxbi.dxbi.tv.playback.CastUiState
import kotlinx.coroutines.flow.StateFlow

/** Everything the cast screens draw from and ask of */
internal class CastSource(val state: StateFlow<CastUiState>, val pending: StateFlow<CastPending?>, val actions: CastActions)

/** The one place where the cast screens and [Cast] meet. The cast lab (src/castLab, never in a release) puts its own here. */
internal object CastPlug {
    private val real = CastSource(Cast.state, Cast.pending, Cast)

    var source by mutableStateOf(real)

    fun useReal() { source = real }
}
