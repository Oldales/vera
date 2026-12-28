package com.notdxbi.dxbi.tv.playback

import com.notdxbi.dxbi.tv.SelectedSubtitle
import org.json.JSONObject

/** Where a cast gets the subtitles it hands the TV: this phone (CastSubtitleServer.kt), or the addons. Each playback has its own. */
interface CastSubtitleSource {
    /**
     * The video comes from its own link, not through this phone. Any subtitle listed makes the TV ask the video's host for
     * CORS headers, and many send none, so then [tracks] lists none while they're off.
     */
    var directLink: Boolean

    /** The TV gets them from this phone, which hears it ask for them */
    val fromPhone: Boolean

    /** What a load lists when it's [made] for this. None of them active although it has a file: that one can't be shown on a TV. */
    fun tracks(made: CastMade): List<CastTrack>

    /** What the subtitle at this address says, for this phone to compare with the voices. Null when it can't be had. Blocks. */
    fun read(file: String): List<CastCue>? = null

    /** An addon brought these later: they can be chosen from now on */
    fun add(more: List<CastSubtitleEntry>)

    /** The subtitle at this address (as the addon gave it) is chosen again after it couldn't be had: it's fetched again then */
    fun forget(failed: String)

    /** The cast is over */
    fun stop()
}

/**
 * A subtitle as the TV gets it. [id] is its own among all of a load. [file]: which subtitle of this phone's server it is a copy of
 * ([CastCopies]), the same as long as the playback lasts; [from]: that one's address as the addon gave it. [timing]: where its
 * lines are; null: where the file says, and nothing changes that.
 */
data class CastTrack(
    val id: Long, val url: String, val name: String, val language: String?, val active: Boolean,
    val file: Long = id, val from: String = url, val timing: CastTiming? = null,
)

/** The addons' own links, sent straight to the TV: WebVTT files only, shown when and where the file says */
class CastSubtitleLinks(private val stream: JSONObject) : CastSubtitleSource {
    // (none while they're off either way: the addons' hosts can be without CORS headers too)
    override var directLink = true
    override val fromPhone get() = false

    override fun tracks(made: CastMade): List<CastTrack> {
        val active = made.file ?: return emptyList()
        val spec = CastMediaSpec.build(stream, selectedSubtitle = SelectedSubtitle(active, null, null), hasExplicitSubtitleSelection = true)
        return spec.tracks.map { CastTrack(it.id, it.url, it.name, it.language, active = it.id in spec.activeTrackIds, from = if (it.id in spec.activeTrackIds) active else it.url) }
    }

    // (they're in [stream] by then)
    override fun add(more: List<CastSubtitleEntry>) = Unit
    // (the TV fetches these itself, each time)
    override fun forget(failed: String) = Unit
    override fun stop() = Unit
}
