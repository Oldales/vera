package com.notdxbi.dxbi.tv.phone.ui.detail

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title

internal enum class Thumb(val label: String, val signal: String, val undo: String) {
    Up("More like this", "like", "clearLike"),
    Down("Less like this", "dislike", "clearDislike"),
}

internal data class Rating(val choice: Thumb?, val ignored: Int)

private enum class Prompt { Waiting, Automatic, Pending, Manual, Closing, Closed }

// Only the automatic offer depends on watch history. See RatingBarSpec.lean.
internal class RatingVisit(
    private val request: (String, (Rating?) -> Unit) -> Unit,
) {
    var saved by mutableStateOf<Rating?>(null)
        private set
    private var prompt by mutableStateOf(Prompt.Waiting)
    val showing get() = prompt == Prompt.Automatic || prompt == Prompt.Manual
    val pending get() = prompt == Prompt.Pending
    val closing get() = prompt == Prompt.Closing
    val editorVisible get() = saved != null || failed
    var confirming by mutableStateOf<Thumb?>(null)
        private set
    var busy by mutableStateOf(false)
        private set
    var failed by mutableStateOf(false)
        private set
    private var interacted = false

    fun read() {
        if (busy) return
        busy = true
        request("rating") {
            busy = false
            failed = it == null
            saved = it
        }
    }

    fun offer(finished: Boolean) {
        val data = saved ?: return
        if (prompt == Prompt.Waiting && finished && data.choice == null && data.ignored < 3) prompt = Prompt.Automatic
    }

    fun markWatched(watched: Boolean) {
        confirming = null
        prompt = if (watched) Prompt.Pending else Prompt.Closed
        if (watched && failed && saved == null) read()
    }

    fun reveal() {
        if (pending && saved != null && !busy) prompt = Prompt.Manual
    }

    fun close() {
        val ignored = prompt == Prompt.Automatic && !interacted
        prompt = if (showing || closing) Prompt.Closing else Prompt.Closed
        confirming = null
        if (ignored) request("ratingIgnored") { }
    }

    fun finishClose() {
        if (closing) prompt = Prompt.Closed
    }

    fun choose(thumb: Thumb, fromBar: Boolean) {
        if (busy || saved == null) return
        if (fromBar && (!showing || (confirming != null && confirming != thumb))) return
        interacted = true
        if (!fromBar) close()
        val undo = saved?.choice == thumb
        busy = true
        request(if (undo) thumb.undo else thumb.signal) {
            busy = false
            failed = it == null
            if (it != null) {
                saved = it
                if (showing) confirming = it.choice
            }
        }
    }
}

/** Null for what can't be rated: nobody watching, or not a film or series IMDb numbers */
internal fun veraRatingVisit(stremio: Stremio, who: String?, title: Title): RatingVisit? {
    if (who.isNullOrBlank() || title.type !in listOf("movie", "series") || !title.id.matches(Regex("tt[0-9]+"))) return null
    return RatingVisit { kind, done ->
        stremio.titleRating(who, title, kind) { reply ->
            done(reply?.let { Rating(Thumb.entries.find { t -> t.signal == it.optString("rating") }, it.optInt("ignored")) })
        }
    }
}
