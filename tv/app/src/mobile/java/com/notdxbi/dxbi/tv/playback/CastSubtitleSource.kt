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

    /**
     * What a load lists. [active]: the address of the chosen subtitle as the addon gave it, null when they're off;
     * [offsetMs]: how much later they show; [linePercent]: how far down the picture, null where the file says. None of
     * them active although one was chosen: that one can't be shown on a TV.
     */
    fun tracks(active: String?, offsetMs: Long, linePercent: Int?): List<CastTrack>

    /** An addon brought these later: they can be chosen from now on */
    fun add(more: List<CastSubtitleEntry>)

    /** The subtitle at this address (as the addon gave it) is chosen again after it couldn't be had: it's fetched again then */
    fun forget(failed: String)

    /** The cast is over */
    fun stop()
}

/** A subtitle as the TV gets it. [id] stays the same for a subtitle as long as the playback lasts. */
data class CastTrack(val id: Long, val url: String, val name: String, val language: String?, val active: Boolean)

/** The addons' own links, sent straight to the TV: WebVTT files only, shown when and where the file says */
class CastSubtitleLinks(private val stream: JSONObject) : CastSubtitleSource {
    // (none while they're off either way: the addons' hosts can be without CORS headers too)
    override var directLink = true
    override val fromPhone get() = false

    override fun tracks(active: String?, offsetMs: Long, linePercent: Int?): List<CastTrack> {
        if (active == null) return emptyList()
        val spec = CastMediaSpec.build(stream, selectedSubtitle = SelectedSubtitle(active, null, null), hasExplicitSubtitleSelection = true)
        return spec.tracks.map { CastTrack(it.id, it.url, it.name, it.language, active = it.id in spec.activeTrackIds) }
    }

    // (they're in [stream] by then)
    override fun add(more: List<CastSubtitleEntry>) = Unit
    // (the TV fetches these itself, each time)
    override fun forget(failed: String) = Unit
    override fun stop() = Unit
}
