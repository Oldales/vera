package com.notdxbi.dxbi.tv

import android.net.Uri
import android.os.Handler
import android.os.Looper
import com.google.android.gms.cast.CastStatusCodes
import com.google.android.gms.cast.HlsSegmentFormat
import com.google.android.gms.cast.HlsVideoSegmentFormat
import com.google.android.gms.cast.MediaInfo
import com.google.android.gms.cast.MediaLoadRequestData
import com.google.android.gms.cast.MediaMetadata
import com.google.android.gms.cast.MediaSeekOptions
import com.google.android.gms.cast.MediaStatus
import com.google.android.gms.cast.MediaTrack
import com.google.android.gms.cast.framework.CastSession
import com.google.android.gms.cast.framework.media.RemoteMediaClient
import com.google.android.gms.common.api.PendingResult
import com.google.android.gms.common.images.WebImage
import com.notdxbi.dxbi.tv.playback.CastLoad
import com.notdxbi.dxbi.tv.playback.CastSubtitleStyle
import com.notdxbi.dxbi.tv.playback.CastTitle
import com.notdxbi.dxbi.tv.playback.CastTrack
import com.notdxbi.dxbi.tv.playback.CastTv

/** The connected TV, through the Cast SDK. A new connection comes with a [remote] of its own. */
internal class CastSdkTv(private val session: CastSession, private val remote: RemoteMediaClient) : CastTv {
    private val handler = Handler(Looper.getMainLooper())
    private var ear: CastTv.Ear? = null

    private val statuses = object : RemoteMediaClient.Callback() {
        override fun onStatusUpdated() { ear?.status() }
    }
    private val ticks = RemoteMediaClient.ProgressListener { _, _ -> ear?.tick() }

    override fun listen(ear: CastTv.Ear?) {
        this.ear = ear
        remote.unregisterCallback(statuses)
        remote.removeProgressListener(ticks)
        if (ear == null) return
        remote.registerCallback(statuses)
        remote.addProgressListener(ticks, TICK_MS)
    }

    override val connected get() = session.isConnected
    override val placeMs get() = remote.approximateStreamPosition
    override val durationMs get() = remote.streamDuration

    override val told: CastTv.Told? get() = remote.mediaStatus?.let { status ->
        CastTv.Told(
            tag = CastLoad.Tag.of(status.mediaInfo?.customData),
            url = status.mediaInfo?.contentId,
            says = when (status.playerState) {
                MediaStatus.PLAYER_STATE_IDLE -> CastTv.Says.IDLE
                MediaStatus.PLAYER_STATE_PLAYING -> CastTv.Says.PLAYING
                MediaStatus.PLAYER_STATE_PAUSED -> CastTv.Says.PAUSED
                MediaStatus.PLAYER_STATE_BUFFERING -> CastTv.Says.BUFFERING
                else -> CastTv.Says.LOADING
            },
            why = when (status.idleReason) {
                MediaStatus.IDLE_REASON_ERROR -> CastLoad.Event.ERROR
                MediaStatus.IDLE_REASON_FINISHED -> CastLoad.Event.FINISHED
                MediaStatus.IDLE_REASON_CANCELED -> CastLoad.Event.CANCELED
                MediaStatus.IDLE_REASON_INTERRUPTED -> CastLoad.Event.INTERRUPTED
                else -> null
            },
            placeMs = status.streamPosition,
            speed = status.playbackRate,
            speedSupported = status.isMediaCommandSupported(MediaStatus.COMMAND_PLAYBACK_RATE),
            title = status.mediaInfo?.metadata?.let { about ->
                about.getString(MediaMetadata.KEY_TITLE)?.takeIf { it.isNotBlank() }?.let { title ->
                    CastTitle(title, about.getString(MediaMetadata.KEY_SUBTITLE).orEmpty(), about.images.firstOrNull()?.url?.toString())
                }
            },
        )
    }

    override fun load(load: CastTv.Load, answer: (CastTv.Answer) -> Unit) {
        val metadata = MediaMetadata(MediaMetadata.MEDIA_TYPE_MOVIE).apply {
            putString(MediaMetadata.KEY_TITLE, load.title.title)
            load.title.episode.takeIf { it.isNotEmpty() }?.let { putString(MediaMetadata.KEY_SUBTITLE, it) }
            load.title.art?.let { addImage(WebImage(Uri.parse(it))) }
        }
        val tracks = load.tracks.map { track ->
            MediaTrack.Builder(track.id, MediaTrack.TYPE_TEXT)
                .setSubtype(MediaTrack.SUBTYPE_SUBTITLES)
                .setContentId(track.url)
                .setContentType("text/vtt")
                .setName(track.name)
                .apply { track.language?.let { setLanguage(it) } }
                .build()
        }
        val info = MediaInfo.Builder(load.url)
            .setStreamType(MediaInfo.STREAM_TYPE_BUFFERED)
            .apply {
                if (load.throughPhone) {
                    setContentType("application/x-mpegurl")
                    setHlsSegmentFormat(HlsSegmentFormat.FMP4)
                    setHlsVideoSegmentFormat(HlsVideoSegmentFormat.FMP4)
                } else {
                    load.contentType?.let { setContentType(it) }
                }
            }
            .setMetadata(metadata)
            .setCustomData(load.tag.json())
            .apply { if (tracks.isNotEmpty()) setMediaTracks(tracks) }
            .setTextTrackStyle(load.style.toTextTrackStyle())
            .build()
        val request = MediaLoadRequestData.Builder()
            .setMediaInfo(info)
            .setAutoplay(load.playing)
            .setCurrentTime(load.placeMs)
            .apply { if (load.speed != 1.0) setPlaybackRate(load.speed) }
            .apply { load.tracks.filter { it.active }.let { on -> if (on.isNotEmpty()) setActiveTrackIds(on.ids()) } }
            .build()
        // (a refused load may only say so here, never in a status)
        val sent = try { remote.load(request) } catch (_: IllegalArgumentException) { null } // (too large to send)
        if (sent == null) {
            handler.post { answer(CastTv.Answer.NO) }
            return
        }
        sent.setResultCallback { result ->
            answer(
                when {
                    result.status.isSuccess -> CastTv.Answer.YES
                    result.status.statusCode in CALLED_OFF -> CastTv.Answer.CALLED_OFF
                    else -> CastTv.Answer.NO
                },
            )
        }
    }

    override fun setPlaying(on: Boolean, done: (Boolean) -> Unit) = (if (on) remote.play() else remote.pause()).tell(done)
    override fun seek(placeMs: Long, done: (Boolean) -> Unit) = remote.seek(MediaSeekOptions.Builder().setPosition(placeMs).build()).tell(done)
    override fun setSpeed(speed: Double, done: (Boolean) -> Unit) = remote.setPlaybackRate(speed).tell(done)
    override fun show(tracks: List<CastTrack>, done: (Boolean) -> Unit) = remote.setActiveMediaTracks(tracks.ids()).tell(done)
    override fun setStyle(style: CastSubtitleStyle, done: (Boolean) -> Unit) = remote.setTextTrackStyle(style.toTextTrackStyle()).tell(done)
    override fun ask(done: (Boolean) -> Unit) = remote.requestStatus().tell(done)
    override fun stop() { remote.stop() }

    private fun PendingResult<RemoteMediaClient.MediaChannelResult>.tell(done: (Boolean) -> Unit) =
        setResultCallback { done(it.status.isSuccess) }

    private fun List<CastTrack>.ids() = map { it.id }.toLongArray()

    private companion object {
        const val TICK_MS = 5_000L

        /**
         * Answers that mean a load was called off, not refused (2101: LOAD_CANCELLED, which the SDK names no constant for).
         * Any other, a timeout too, means the device refused it or it was never sent.
         */
        val CALLED_OFF = setOf(
            CastStatusCodes.CANCELED, 2101, CastStatusCodes.REPLACED, CastStatusCodes.DEVICE_CONNECTION_SUSPENDED,
        )
    }
}
