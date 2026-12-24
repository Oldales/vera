package com.notdxbi.dxbi.tv

import android.app.Activity
import android.content.ComponentName
import android.content.Intent
import android.os.Bundle

/**
 * Vera (phone): stremio:// links (an addon's install link on a web page) come in here rather than to
 * MainActivity, and go on to it as the app's own start, the link in [EXTRA] (vera/mobile.mjs, "back to where
 * you left").
 *
 * A phone's MainActivity is singleTop (dx.bi's is singleTask). Android closes every screen above a singleTask
 * screen when the app's icon starts it again: coming back to the app by its icon closed a paused player and
 * left its title's page. singleTop brings the app back as it was left. Links still reach the one MainActivity
 * there is, through here with CLEAR_TOP as singleTask did (but an open player is left open: the link is handed
 * straight to the screens then), and the app's task always begins with its own start, never a link, so the icon matches it and doesn't
 * start a second MainActivity over the player (one that does, for a task begun some other way, closes at once:
 * MainActivity's onCreate in vera/mobile.mjs).
 */
class VeraLink : Activity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val link = intent?.data
        val main = packageManager.getLaunchIntentForPackage(packageName)?.component
        if (link != null && link.scheme == "stremio" && main != null) {
            // A player open over the app: the link goes straight to the app's screens (the Addons screen waits
            // under the player) and the app comes back as it was left, as its icon brings it: CLEAR_TOP would
            // close the player just for an addon link
            if (PlaybackBus.player != null && PlaybackBus.listener != null && Phone.addonLink(link)) {
                startActivity(Intent.makeMainActivity(main).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
                android.widget.Toast.makeText(applicationContext, "The addon is ready to install on the Addons screen once you close the player.", android.widget.Toast.LENGTH_LONG).show()
                finish()
                return
            }
            startActivity(toMain(main).putExtra(EXTRA, link.toString()))
        }
        finish()
    }

    companion object {
        const val EXTRA = "vera.link"

        /**
         * Brings Vera's own screens to the front, never a second copy of them.
         * (Exactly the start a launcher's icon makes, no package in it: Android 13 and older compare that too
         * when matching the icon to the task)
         */
        fun toMain(main: ComponentName): Intent = Intent.makeMainActivity(main)
            .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    }
}
