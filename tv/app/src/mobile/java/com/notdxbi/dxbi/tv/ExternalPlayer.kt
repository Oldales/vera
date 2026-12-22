package com.notdxbi.dxbi.tv

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Parcelable
import android.widget.Toast
import androidx.activity.result.ActivityResultLauncher
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import java.util.Locale

/**
 * Plays a stream in another app (VLC, mpv, MX Player, Just Player…), with what they understand of
 * its title, headers, start position and subtitles. When it closes, the position it reports goes
 * back to Stremio like the built-in player's does, so Continue Watching stays right.
 */
object ExternalPlayer {

    private val ALLOWED_MEDIA_SCHEMES = setOf("http", "https", "file", "content")

    internal fun isAllowedMediaUrl(url: String?): Boolean {
        val trimmed = url?.trim().orEmpty()
        if (trimmed.isEmpty()) return false
        val colon = trimmed.indexOf(':')
        if (colon <= 0) return false
        val scheme = trimmed.substring(0, colon).lowercase(Locale.US)
        if (scheme !in ALLOWED_MEDIA_SCHEMES) return false
        return when (scheme) {
            "http", "https" -> {
                val rest = trimmed.substring(colon + 1)
                rest.startsWith("//") && !rest.startsWith("///") && trimmed.toHttpUrlOrNull() != null
            }
            "file", "content" -> trimmed.substring(colon + 1).startsWith("//")
            else -> false
        }
    }

    private data class Launch(val playbackId: String, val torrent: Boolean)
    private var pending: Launch? = null

    /** Where it got to when it closed: position, duration (ms) and whether it reached the end */
    class Result(val positionMs: Long, val durationMs: Long, val ended: Boolean)

    /** The "Play with" chooser for [stream] (the details the page hands the player), from [startMs]; null with no address */
    fun chooser(stream: JSONObject, startMs: Long = stream.optLong("startMs", 0L)): Intent? {
        val url = stream.optString("url").trim().takeIf(::isAllowedMediaUrl) ?: return null
        val title = listOf(stream.optString("title"), stream.optString("subtitle")).filter { it.isNotEmpty() }.joinToString(" · ")
        val headers = stream.optJSONObject("headers")?.let { h -> h.keys().asSequence().flatMap { sequenceOf(it, h.optString(it)) }.toList() } ?: emptyList()
        val subs = stream.optJSONArray("subtitles")?.let { list ->
            (0 until list.length()).mapNotNull { list.optJSONObject(it) }
                .filter { isAllowedMediaUrl(it.optString("url")) }
        } ?: emptyList()
        val view = Intent(Intent.ACTION_VIEW)
            .setDataAndType(Uri.parse(url), "video/*")
            // MX Player, mpv and Just Player
            .putExtra("title", title)
            .putExtra("position", startMs.toInt())
            .putExtra("return_result", true)
            .putExtra("secure_uri", true)
            // VLC
            .putExtra("from_start", startMs <= 0)
        if (headers.isNotEmpty()) view.putExtra("headers", headers.toTypedArray())
        if (subs.isNotEmpty()) {
            view.putExtra("subs", subs.map { Uri.parse(it.optString("url")) }.toTypedArray<Parcelable>())
            view.putExtra("subs.name", subs.map { it.optString("label") }.toTypedArray())
            view.putExtra("subtitles_location", subs.first().optString("url"))
        }
        return Intent.createChooser(view, "Play with")
    }

    /** Where the other app got to (each says it its own way) */
    fun result(data: Intent?): Result {
        val extras = data?.extras
        @Suppress("DEPRECATION")
        fun long(vararg keys: String): Long = keys.firstNotNullOfOrNull { k -> (extras?.get(k) as? Number)?.toLong() } ?: 0L
        val position = long("position", "extra_position")
        val duration = long("duration", "extra_duration")
        val ended = extras?.getString("end_by") == "playback_completion" || (duration > 0 && position >= duration - 1000)
        return Result(position, duration, ended)
    }

    fun noApp(context: Context) =
        Toast.makeText(context, "No app on this phone can play videos from a link. VLC or mpv can.", Toast.LENGTH_LONG).show()

    /** A stream the page handed over, straight to another app */
    fun open(activity: MainActivity, json: String, launcher: ActivityResultLauncher<Intent>) {
        val stream = JSONObject(json)
        val playbackId = stream.optString("playbackId")
        if (pending != null) {
            Toast.makeText(activity, "Close the other video app before opening another stream there.", Toast.LENGTH_SHORT).show()
            PlaybackBus.closed(0, 0, ended = false, error = null, playbackId = playbackId)
            return
        }
        val intent = chooser(stream)
        if (intent == null) {
            PlaybackBus.closed(0, 0, ended = false, error = null, playbackId = playbackId)
            return
        }
        pending = Launch(playbackId, stream.optBoolean("torrent"))
        try {
            launcher.launch(intent)
        } catch (_: Exception) {
            noApp(activity)
            finished(null)
        }
    }

    fun finished(data: Intent?) {
        val launch = pending ?: return
        pending = null
        if (!PlaybackBus.ownsPlayback(launch.playbackId)) return
        val r = result(data)
        if (launch.torrent) TorrentEngine.close()
        PlaybackBus.closed(r.positionMs, r.durationMs, r.ended, error = null, playbackId = launch.playbackId)
    }
}
