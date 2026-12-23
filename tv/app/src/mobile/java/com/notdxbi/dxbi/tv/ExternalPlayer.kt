package com.notdxbi.dxbi.tv

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.os.Parcelable
import android.widget.Toast
import androidx.activity.result.ActivityResultLauncher
import androidx.activity.result.contract.ActivityResultContracts
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import org.json.JSONObject
import java.util.Locale

/**
 * Plays a stream in another app (VLC, mpv, MX Player, Just Player…), with what they understand of
 * its title, headers, start position and subtitles. When it closes, the position it reports goes
 * back to Stremio like the built-in player's does, so Continue Watching stays right, also when Android
 * closed Vera meanwhile: what was playing is saved with the screen that waits for the answer.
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

    private data class Launch(val playbackId: String, val torrent: Boolean, val json: String)
    private var pending: Launch? = null
    // What another app was playing when Android closed Vera, until that app answers
    private var before: String? = null
    private const val SAVED = "vera.elsewhere"

    /** The main screen, as it's made: saved with it is what another app plays, and it's there again after Android closed Vera */
    fun attach(activity: MainActivity) {
        val saved = activity.savedStateRegistry
        if (pending == null) before = saved.consumeRestoredStateForKey(SAVED)?.getString("stream")
        saved.registerSavedStateProvider(SAVED) {
            Bundle().apply { (pending?.json?.let(::forLater) ?: before)?.let { putString("stream", it) } }
        }
    }

    /** What a close needs of [json] (PlaybackBus.closed): not its address, headers or long lists of subtitles */
    internal fun forLater(json: String): String = JSONObject(json).apply {
        for (key in listOf("url", "resolvedUrl", "headers", "subtitles", "subtitleStyle", "skips", "background", "poster")) remove(key)
    }.toString()

    /**
     * Another app closed at [r] after Android had closed Vera while it played [json]: kept as this playback's close, which
     * the page takes once as it starts, on that episode's own route and only for the viewer who was watching (dxbi-tv.js
     * resumePlayback). False with nothing to keep: no place, not a page's playback, or something else plays by now.
     */
    internal fun closedAfterRestart(json: String?, r: Result): Boolean {
        val stream = json?.let { runCatching { JSONObject(it) }.getOrNull() } ?: return false
        if (r.positionMs <= 0 && !r.ended) return false
        if (!stream.optString("hash").startsWith("#/player/") || PlaybackBus.activePlayback != null) return false
        PlaybackBus.started(json)
        return PlaybackBus.closed(r.positionMs.coerceAtLeast(0), r.durationMs.coerceAtLeast(0), r.ended, error = null, playbackId = stream.optString("playbackId"))
    }

    /** The player's Play in another app: one name for its answer, so a player made again after a restart gets it too */
    fun launcher(activity: PlayerActivity, done: (Result) -> Unit): ActivityResultLauncher<Intent> =
        activity.activityResultRegistry.register(SAVED, activity, ActivityResultContracts.StartActivityForResult()) { done(result(it.data)) }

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
        before = null
        pending = Launch(playbackId, stream.optBoolean("torrent"), json)
        try {
            launcher.launch(intent)
        } catch (_: Exception) {
            noApp(activity)
            finished(null)
        }
    }

    fun finished(data: Intent?) {
        val launch = pending
        if (launch == null) {
            val json = before
            before = null
            closedAfterRestart(json, result(data))
            return
        }
        pending = null
        if (!PlaybackBus.ownsPlayback(launch.playbackId)) return
        val r = result(data)
        if (launch.torrent) TorrentEngine.close()
        PlaybackBus.closed(r.positionMs, r.durationMs, r.ended, error = null, playbackId = launch.playbackId)
    }
}
