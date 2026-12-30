package com.notdxbi.dxbi.tv

import android.content.Context
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.playback.BorrowTextIndex
import org.json.JSONObject

/** Where a stream the page hands over goes. The screens set this on their own request; the page passes the name on. */
enum class PlayTarget { Player, External, Cast, Download }

/**
 * What the shared code (phone/Stremio.kt and the rest of phone/ in main) asks of the device it runs on: Chromecast and
 * downloads are the phone's. Each flavor has its own [DevicePlatform], as it has its own [Phone], so nothing has to be
 * registered before the first call.
 */
internal interface VeraPlatform {
    /** A Chromecast is connected, so Play goes there */
    fun castConnected(context: Context): Boolean

    /** Why a TV can't play this stream; null when it can. Asked before anything makes room for it. */
    fun castRefusal(stream: StreamOption): String?

    /** A TV plays something this phone sent, or is about to: that's the page's playback then. Main thread, as [saveCast]. */
    fun casting(): Boolean

    /** The page writes where the TV is, while what the TV plays is still the page's own playback */
    fun saveCast()

    /** The page is another profile's now: what a TV plays for the last one stops. On any thread. */
    fun viewerSwitched()

    /** Downloads the stream in [json] */
    fun addDownload(context: Context, json: String)

    /** Tells the viewer why a download didn't start */
    fun downloadFailed(context: Context, reason: String)

    /** Plays the finished download of this film or episode; false when there is none */
    fun playSaved(context: Context, titleId: String, videoId: String?): Boolean

    /** The account in use, and the profiles last read from Stremio: who the downloads are for */
    fun noteAccount(context: Context, account: String)
    fun noteProfiles(context: Context, profiles: JSONObject?)

    /** The home-screen icon in use: the phone's launcher aliases (VeraAppIcon) */
    fun appIcon(context: Context): String

    /** Signed out, or another account: what the downloads kept about the last one goes */
    fun signedOut(context: Context)

    /** The account the screens are on now, for the player over them; null without native screens, or when they're gone */
    fun stremio(): Stremio? = null

    /** An MKV's text subtitles, on a device that borrows those too: the phone */
    fun indexBorrowSubtitles(
        body: Long, first: Long, fileSize: Long, scale: Long,
        tracks: ByteArray, cues: ByteArray, durationMs: Long, attachmentsAt: Long,
    ): BorrowTextIndex? = null
}
