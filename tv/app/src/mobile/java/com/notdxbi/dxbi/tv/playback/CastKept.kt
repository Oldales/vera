package com.notdxbi.dxbi.tv.playback

import org.json.JSONArray
import org.json.JSONObject

/**
 * A cast as it's kept on the phone, to go on with it after Vera was closed (`CastSessionSpec.lean`, "Picking the cast up
 * after a restart"). Where it is, and whether it plays, the TV says itself.
 */
data class CastKept(
    val playback: String,
    /** The video's own link, and its kind */
    val url: String,
    val contentType: String?,
    /** The number of its newest load, and what that was */
    val load: Int,
    val newest: Sent,
    /** That load, or one before it, was seen playing */
    val played: Boolean,
    /** The sound the phone sent, when the video comes through it */
    val sound: String?,
    val look: CastSubtitleLook,
    /** [CastSessionState.picked] */
    val picked: Boolean = true,
    /** The viewer moved the lines, and Vera leaves them alone ([SyncSays.HELD]) */
    val held: Boolean = false,
    /** How often Vera may still load the video anew by itself for this subtitle */
    val reloads: Int = CastRun.VERAS_RELOADS,
    /** What a reload that wasn't seen playing goes back to */
    val back: Sent? = null,
) {
    /** [track]: the subtitle that shows, as the TV knows it */
    data class Sent(val how: CastLoad.Working, val choice: CastChoice, val track: Long?) {
        internal fun json(): JSONObject = JSONObject()
            .put("subtitles", how.subtitles).put("converted", how.converted).put("own", how.own.name)
            .put("subtitle", choice.subtitle).put("offsetMs", choice.offsetMs).put("linePercent", choice.linePercent)
            .put("fit", choice.fit?.let { JSONObject().put("file", it.file).put("speed", it.timing.speed).put("shift", it.timing.shift) })
            .put("track", track)

        companion object {
            internal fun of(json: JSONObject) = Sent(
                CastLoad.Working(json.getBoolean("subtitles"), json.getBoolean("converted"), CastLoad.Own.valueOf(json.getString("own"))),
                CastChoice(json.text("subtitle"), json.getLong("offsetMs"), json.number("linePercent")?.toInt(),
                    json.optJSONObject("fit")?.let { CastFit(it.getString("file"), SyncTiming(it.getDouble("speed"), it.getDouble("shift"))) }),
                json.number("track"),
            )
        }
    }

    fun json(): JSONObject = JSONObject()
        .put("playback", playback).put("url", url).put("contentType", contentType).put("load", load).put("newest", newest.json())
        .put("played", played).put("sound", sound).put("picked", picked).put("held", held).put("reloads", reloads).put("back", back?.json())
        .put("size", look.size.toDouble()).put("color", look.color).put("background", look.background)

    companion object {
        fun of(json: JSONObject) = CastKept(
            json.getString("playback"), json.getString("url"), json.text("contentType"), json.getInt("load"), Sent.of(json.getJSONObject("newest")),
            json.getBoolean("played"), json.text("sound"),
            CastSubtitleLook(json.getDouble("size").toFloat(), json.number("color")?.toInt(), json.number("background")?.toInt()),
            // (a cast from before this was kept: as if they had, so nothing is swapped)
            json.optBoolean("picked", true), json.optBoolean("held"), json.optInt("reloads", CastRun.VERAS_RELOADS),
            json.optJSONObject("back")?.let(Sent::of),
        )

        private fun JSONObject.text(name: String) = if (isNull(name)) null else getString(name)
        private fun JSONObject.number(name: String) = if (isNull(name)) null else getLong(name)
    }
}

/**
 * What the phone keeps of its casts while Vera can be closed any time: the one on the TV, and the places no page was there for
 * (`CastSessionSpec.lean`, "A place no page was there for"). Each is some viewer's, and only told to a page of theirs.
 */
class CastKeeper(private val store: Store) {
    /** The phone's own storage. A value that is null goes. */
    interface Store {
        fun read(name: String): String?
        fun write(values: Map<String, String?>)
    }

    data class Owner(val viewer: String, val account: String)

    /** [stream]: what the page handed over for it */
    class Cast(val owner: Owner, val kept: CastKept, val stream: JSONObject)

    data class Place(val playback: String, val placeMs: Long, val durationMs: Long, val ended: Boolean = false, val creditsAtSec: Double = 0.0)

    /** A playback that is over, or isn't on the TV any more, and where it got to */
    class Left(val owner: Owner, val stream: JSONObject, val place: Place)

    fun keep(account: String, kept: CastKept, stream: JSONObject) {
        if (cast()?.kept?.playback?.let { it != kept.playback } == true) over()
        store.write(mapOf(CAST to JSONObject().put("account", account).put("kept", kept.json()).put("stream", stream).toString()))
    }

    fun cast(): Cast? = store.read(CAST)?.let {
        val json = JSONObject(it)
        val stream = json.getJSONObject("stream")
        Cast(ownerOf(stream, json.getString("account")), CastKept.of(json.getJSONObject("kept")), stream)
    }

    /** The TV says where the video is. [toPage]: a page is there and writes it; without one it's kept. */
    fun heard(place: Place, toPage: Boolean) {
        if (!toPage && place.placeMs > 0) store.write(mapOf(PLACE to json(place).toString()))
        else if (store.read(PLACE) != null) store.write(mapOf(PLACE to null))
    }

    /** The cast kept isn't on the TV any more */
    fun over() {
        isLeft()
        store.write(mapOf(CAST to null, PLACE to null))
    }

    /** The place kept is told without waiting for the TV any longer. (It can still come back.) */
    fun isLeft() {
        val place = store.read(PLACE)?.let { place(JSONObject(it)) } ?: return
        val cast = cast()
        if (cast?.kept?.playback == place.playback) leave(cast.owner.account, cast.stream, place)
        store.write(mapOf(PLACE to null))
    }

    /** A cast ended at [place] without a page there */
    fun leave(account: String, stream: JSONObject, place: Place) {
        if (place.placeMs <= 0 && !place.ended) return
        val others = lefts().filter { it.place.playback != place.playback }
        writeLefts(others + Left(ownerOf(stream, account), stream, place))
    }

    /** The oldest there is for the viewer now */
    fun left(mine: (Owner) -> Boolean): Left? = lefts().firstOrNull { mine(it.owner) }
    fun told(left: Left) = writeLefts(lefts().filter { it.place.playback != left.place.playback })

    val empty get() = store.read(CAST) == null && store.read(LEFT) == null

    /** Signed out */
    fun forget() = store.write(mapOf(CAST to null, PLACE to null, LEFT to null))

    private fun lefts(): List<Left> = store.read(LEFT)?.let { JSONArray(it) }?.let { all -> (0 until all.length()).map(all::getJSONObject) }.orEmpty().map {
        val stream = it.getJSONObject("stream")
        Left(ownerOf(stream, it.getString("account")), stream, place(it.getJSONObject("place")))
    }

    private fun writeLefts(all: List<Left>) = store.write(
        mapOf(
            LEFT to all.takeIf { it.isNotEmpty() }
                ?.fold(JSONArray()) { list, it -> list.put(JSONObject().put("account", it.owner.account).put("stream", it.stream).put("place", json(it.place))) }
                ?.toString(),
        ),
    )

    private fun ownerOf(stream: JSONObject, account: String) = Owner(stream.optString("viewer"), account)

    private fun json(place: Place) = JSONObject().put("playback", place.playback).put("placeMs", place.placeMs).put("durationMs", place.durationMs)
        .put("ended", place.ended).put("creditsAtSec", place.creditsAtSec)
    private fun place(json: JSONObject) =
        Place(json.getString("playback"), json.getLong("placeMs"), json.getLong("durationMs"), json.getBoolean("ended"), json.getDouble("creditsAtSec"))

    private companion object {
        const val CAST = "cast"
        const val PLACE = "place"
        const val LEFT = "left"
    }
}

/** What becomes of what the TV plays when Vera didn't send it since it was opened (`pickup`) */
enum class CastPickup {
    WAIT,
    /** It's the cast that was kept, and goes on */
    USE,
    /** Another viewer's: nothing about it is shown */
    DISCONNECT_ONLY,
    /** A video there's nothing kept of: its place isn't saved ([CastFound]) */
    CONTROLS_ONLY,
    /** Something else plays */
    LEAVE;

    /** What is there so far: in any order, and each may never come */
    class Ready(
        val page: Boolean,
        /** Whether a cast is the viewer's; null until they're confirmed, past the profile picker */
        val mine: ((CastKeeper.Owner) -> Boolean)?,
        val session: Boolean,
        /** Something plays already, here or on the TV */
        val playing: Boolean,
        /** The playback the TV names as its own video's, if it plays one of Vera's */
        val onTv: String?,
    )

    companion object {
        fun of(ready: Ready, kept: CastKeeper.Cast?): CastPickup = when {
            ready.playing -> LEAVE
            !ready.page || ready.mine == null || !ready.session -> WAIT
            kept == null -> CONTROLS_ONLY
            !ready.mine.invoke(kept.owner) -> DISCONNECT_ONLY
            ready.onTv == kept.kept.playback -> USE
            else -> CONTROLS_ONLY
        }
    }
}

/** A video on the TV that Vera has no record of. It can be steered, it goes by the title the TV has for it, and nothing is saved (`unlabelledIsNeverSaved`). */
class CastFound(private val tv: CastTv, private val nowMs: () -> Long, private val changed: () -> Unit) {
    init {
        tv.listen(object : CastTv.Ear {
            override fun status() = changed()
            override fun tick() = changed()
        })
    }

    /** Null once the TV plays nothing any more */
    fun ui(deviceName: String?): CastUiState? {
        val told = tv.told?.takeIf { it.says != CastTv.Says.IDLE } ?: return null
        return CastUiState(
            connection = CastUiState.Connection.CONNECTED, deviceName = deviceName,
            playback = when (told.says) {
                CastTv.Says.PLAYING -> CastUiState.Playback.PLAYING
                CastTv.Says.PAUSED -> CastUiState.Playback.PAUSED
                else -> CastUiState.Playback.BUFFERING
            },
            title = told.title,
            positionMs = tv.placeMs, positionAtMs = nowMs(), durationMs = tv.durationMs.coerceAtLeast(0),
            speed = told.speed.takeIf { it > 0 } ?: 1.0, speedSupported = told.speedSupported, controlsOnly = true,
        )
    }

    fun setPlaying(on: Boolean) = tv.setPlaying(on) { changed() }
    fun seek(placeMs: Long) = tv.seek(placeMs.coerceAtLeast(0)) { changed() }
    fun setSpeed(speed: Double) = tv.setSpeed(speed) { changed() }
    fun stop() = tv.stop()

    /** Vera sends the TV something of its own, or the connection is gone */
    fun over() = tv.listen(null)
}
