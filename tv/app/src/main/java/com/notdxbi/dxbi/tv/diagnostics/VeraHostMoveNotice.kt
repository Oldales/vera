package com.notdxbi.dxbi.tv.diagnostics

import android.content.Context
import android.content.SharedPreferences
import android.os.Handler
import android.os.Looper
import androidx.appcompat.app.AlertDialog
import com.notdxbi.dxbi.tv.MainActivity

/**
 * Vera (REV 148): [VeraHostMove]'s state kept in a device's preferences, and the TV's one-time notice. The phone
 * keeps it in Stremio.kt's own cache and shows a line on its sign-in screen; the TV shows Stremio's own sign-in page,
 * so it gets a dialog once instead.
 */
object VeraHostMoveNotice {
    private const val HOST = "x.pageHost"
    private const val DUE = "x.signInAgain"

    /** Runs [VeraHostMove.atStart] on [prefs] and stores the result in one write. True when a notice is due. */
    fun atStart(prefs: SharedPreferences, signedInBefore: Boolean): Boolean {
        val next = VeraHostMove.atStart(prefs.getString(HOST, null), MainActivity.STREMIO_HOST, signedInBefore, prefs.getBoolean(DUE, false))
        prefs.edit().putString(HOST, next.host).putBoolean(DUE, next.notice).apply()
        return next.notice
    }

    fun due(prefs: SharedPreferences): Boolean = prefs.getBoolean(DUE, false)

    fun settle(prefs: SharedPreferences) {
        if (!prefs.getBoolean(DUE, false)) return
        val next = VeraHostMove.settled(VeraHostMove.State(MainActivity.STREMIO_HOST, true))
        prefs.edit().putBoolean(DUE, next.notice).apply()
    }

    private fun tvPrefs(context: Context) = context.getSharedPreferences("vera-host", Context.MODE_PRIVATE)

    /**
     * TV: decided now, before the page has loaded and told the problem log it's signed out (the account the last
     * launch's page reported is still in the log's file), and shown once the intro film is over. Marked done as it's
     * shown, so it's never shown twice.
     */
    fun offerOnTv(activity: MainActivity) {
        val prefs = tvPrefs(activity)
        val signedInBefore = VeraCrashLog.lastAccount(activity).isNotEmpty()
        if (!atStart(prefs, signedInBefore)) return
        val main = Handler(Looper.getMainLooper())
        val show = object : Runnable {
            override fun run() {
                if (activity.isFinishing || activity.isDestroyed) return
                if (!due(prefs)) return
                val dialog = AlertDialog.Builder(activity)
                    .setTitle("Please sign in once more")
                    .setMessage(TV_TEXT)
                    .setPositiveButton("OK", null)
                    .show()
                settle(prefs)
                dialog.getButton(AlertDialog.BUTTON_POSITIVE)?.requestFocus()
            }
        }
        main.postDelayed(show, 1500)
    }

    const val TV_TEXT = "Vera now runs its own copy of Stremio's web app, so you need to sign in to your Stremio account " +
        "once more. Your library, progress and addons come back with your account."
}
