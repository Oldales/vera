package com.notdxbi.dxbi.tv.tvui.title

import androidx.compose.runtime.Composable
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvOver
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.parts.TvDrawer
import com.notdxbi.dxbi.tv.tvui.parts.TvLine
import com.notdxbi.dxbi.tv.tvui.TvPlay

/** The streams of a film or an episode, to choose one */
internal data class TvStreams(val of: TvPlay) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) {
        val host = LocalTvHost.current
        TvPlace(key, start = "s-x") {
            TvDrawer(leaving, host::close, "Streams", "Choosing a stream isn't in the new TV app yet.") {
                TvCluster("s", TvAxis.Y) { TvLine("s-x", "Close", host::close) }
            }
        }
    }
}
