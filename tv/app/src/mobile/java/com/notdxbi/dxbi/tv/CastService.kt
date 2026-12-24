package com.notdxbi.dxbi.tv

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.notdxbi.dxbi.tv.playback.CastSessionState

/**
 * The one notification of a cast. Google's own is off (CastSetup): this service has to have one anyway, from the first load to
 * the end, also while the next video is looked for or the connection is gone, which Google's isn't there for.
 *
 * Android stops an app that isn't on screen, and Vera then hears nothing from the TV: no place is saved, and the end comes
 * late. So this runs for as long as there is a cast, a lost connection being waited for included, with a notification that
 * says so. It keeps nothing awake: only a video that goes through the phone does ([CastKeepAwake]).
 */
class CastService : Service() {
    /** What the notification says. [playing]: null while there's nothing to pause or play. */
    data class Note(val device: String?, val title: String, val playing: Boolean?) {
        companion object {
            /** [onTv]: there's a video on the TV, and not one on its way there */
            fun of(state: CastSessionState, device: String?, onTv: Boolean) =
                Note(device, state.title.title, state.playing.takeIf { onTv && !state.reconnecting })
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            PLAY -> Cast.setPlaying(true)
            PAUSE -> Cast.setPlaying(false)
            STOP -> Cast.stop()
            else -> comesUp()
        }
        // (a button of a cast that was over by then)
        if (wanted == null) stopSelf()
        return START_NOT_STICKY
    }

    private fun comesUp() {
        if (Build.VERSION.SDK_INT >= 26) {
            getSystemService(NotificationManager::class.java)
                .createNotificationChannel(NotificationChannel(CHANNEL, "Casting", NotificationManager.IMPORTANCE_LOW))
        }
        val inFront = try {
            ServiceCompat.startForeground(
                this, NOTE, drawn(wanted ?: Note(null, "", null)), if (Build.VERSION.SDK_INT >= 29) ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK else 0,
            )
            true
        } catch (e: IllegalStateException) {
            refused(e)
            false
        }
        if (inFront && wanted != null) shown = this else stopSelf()
    }

    override fun onDestroy() {
        if (shown === this) shown = null
        super.onDestroy()
    }

    private fun drawn(note: Note): Notification = NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.ic_launcher_monochrome)
        .setContentTitle(if (note.device == null) "Casting" else "Casting to ${note.device}")
        .setContentText(note.title)
        // (the cast screen, by way of the app's own start: a plain start of MainActivity adds a second one under a player, and as
        // that one closes it takes the page's ear for the cast with it)
        .setContentIntent(PendingIntent.getActivity(this, 0, Intent(this, CastControls::class.java), PendingIntent.FLAG_IMMUTABLE))
        .apply {
            if (note.playing != null) addAction(button(if (note.playing) PAUSE else PLAY, if (note.playing) "Pause" else "Play"))
            addAction(button(STOP, "Stop"))
        }
        .setOngoing(true)
        .setOnlyAlertOnce(true)
        .build()

    /** (it comes back here, so it works with Vera in the background and the screen off; Android shows no icon with it) */
    private fun button(does: String, name: String) = NotificationCompat.Action(
        0, name, PendingIntent.getService(this, 0, Intent(this, CastService::class.java).setAction(does), PendingIntent.FLAG_IMMUTABLE),
    )

    /** Main thread only */
    companion object {
        private const val TAG = "VeraCast"
        private const val CHANNEL = "cast"
        private const val NOTE = 4107
        private const val PLAY = "vera.cast.play"
        private const val PAUSE = "vera.cast.pause"
        private const val STOP = "vera.cast.stop"
        /** Null: nothing is cast */
        private var wanted: Note? = null
        private var shown: CastService? = null

        /** Something is cast: runs from the first call until [hide], and says [note] */
        fun show(context: Context, note: Note) {
            if (note == wanted) return
            val first = wanted == null
            wanted = note
            val now = shown
            if (now != null) now.getSystemService(NotificationManager::class.java).notify(NOTE, now.drawn(note))
            else if (first) start(context)
        }

        /** Vera is in front, where Android lets one start that it refused before */
        fun again(context: Context) { if (wanted != null && shown == null) start(context) }

        /** (one still on its way stops itself once it's there: Android closes an app that stops it before that) */
        fun hide() {
            wanted = null
            shown?.stopSelf()
            shown = null
        }

        private fun start(context: Context) {
            try {
                ContextCompat.startForegroundService(context, Intent(context, CastService::class.java))
            } catch (e: IllegalStateException) {
                refused(e)
            }
        }

        /** (Android can refuse one started from the background: Vera then hears the TV as long as Android leaves it be) */
        private fun refused(e: IllegalStateException) { Log.w(TAG, "no service for the cast: ${e.javaClass.simpleName}") }
    }
}
