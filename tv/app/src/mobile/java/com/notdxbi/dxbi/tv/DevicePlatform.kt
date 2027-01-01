package com.notdxbi.dxbi.tv

import android.content.Context
import android.os.Handler
import android.os.Looper
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.StreamOption
import com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraAppIcon
import com.notdxbi.dxbi.tv.playback.BorrowSubtitleMkv
import com.notdxbi.dxbi.tv.playback.BorrowSyncLog
import com.notdxbi.dxbi.tv.playback.EndingEar
import com.notdxbi.dxbi.tv.playback.BorrowTextIndex
import com.notdxbi.dxbi.tv.playback.CastMediaSpec
import com.notdxbi.dxbi.tv.playback.SeekPreviewCache
import org.json.JSONObject

/** The phone's and tablet's [VeraPlatform] */
internal object DevicePlatform : VeraPlatform {
    override fun castConnected(context: Context) = Cast.connected(context)

    override fun castRefusal(stream: StreamOption) = when {
        stream.torrent -> CastMediaSpec.REFUSE_TORRENT
        !stream.castable -> "The TV can't play this stream. Play it on your phone or pick another one."
        else -> null
    }

    override fun casting() = Cast.busy
    override fun saveCast() = Cast.save()
    override fun viewerSwitched() { Handler(Looper.getMainLooper()).post { Cast.viewerSwitched() } }

    override fun addDownload(context: Context, json: String) {
        Downloads.add(context, json)
    }

    override fun downloadFailed(context: Context, reason: String) = Downloads.toast(context, reason, long = true)

    override fun playSaved(context: Context, titleId: String, videoId: String?): Boolean {
        VeraSaved.play(context, VeraSaved.of(titleId, videoId) ?: return false)
        return true
    }

    override fun noteAccount(context: Context, account: String) = VeraSaved.noteAccount(context, account)

    override fun noteProfiles(context: Context, profiles: JSONObject?) = VeraSaved.noteProfiles(context, profiles, fresh = true)

    override fun appIcon(context: Context) = VeraAppIcon.currentId(context)

    override fun signedOut(context: Context) {
        VeraSaved.onSignOut(context)
        SeekPreviewCache.clearAll(context.cacheDir)
        BorrowSyncLog.clear(BorrowSyncLog.file(context))
        EndingEar.clear(context)
        Handler(Looper.getMainLooper()).post { Cast.forget(context) }
    }

    override fun stremio(): Stremio? = VeraSaved.stremio

    override fun indexBorrowSubtitles(
        body: Long, first: Long, fileSize: Long, scale: Long,
        tracks: ByteArray, cues: ByteArray, durationMs: Long, attachmentsAt: Long,
    ): BorrowTextIndex? = BorrowSubtitleMkv.indexOrNull(body, first, fileSize, scale, tracks, cues, durationMs, attachmentsAt)
}
