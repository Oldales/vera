package com.notdxbi.dxbi.tv.playback

import android.content.Context
import android.util.Log
import com.notdxbi.dxbi.tv.phone.net.veraNet
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject

/**
 * The times to skip in one video, looked up by the phone once it plays, here or on a TV: TheIntroDB's or AniSkip's
 * (VeraSkipClient.kt), and Stremio's own for the parts those don't have (VeraSkipGaps.kt). [tell] gets them as the player's
 * "skips" command, on any thread.
 */
class VeraSkipTimes(
    private val context: Context,
    private val stream: JSONObject,
    private val tell: (String) -> Unit,
    onOsHash: ((String, Long) -> Unit)? = null,
) {
    private val gaps = VeraSkipGaps(stream, tell, { VeraSaved.stremio }, onOsHash)
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    private var started = false

    fun start() {
        if (started) return
        started = true
        gaps.start()
        val videoId = stream.optString("videoId")
        if (videoId.isEmpty()) return
        val client = veraNet(context).skip
        val playbackId = stream.optString("playbackId")
        val metaId = stream.optString("veraTitle").ifEmpty { videoId.substringBefore(':') }
        val metaType = stream.optString("metaType").ifEmpty {
            client.parseTypeFromRoute(stream.optString("hash")) ?: if (videoId.contains(':')) "series" else "movie"
        }
        scope.launch {
            try {
                client.fetchSegments(metaType, metaId, videoId) { list ->
                    if (list.isNotEmpty()) tell(JSONObject().put("cmd", "skips").put("playbackId", playbackId).put("list", JSONArray(list)).toString())
                }
            } catch (e: CancellationException) {
                throw e
            } catch (e: Exception) {
                Log.w("VeraSkip", "no skip times: ${e.javaClass.simpleName}")
            }
        }
    }

    fun stop() {
        gaps.stop()
        scope.cancel()
    }
}
