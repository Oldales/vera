package com.notdxbi.dxbi.tv

import android.app.Activity
import android.content.Context
import android.content.Intent
import android.os.Bundle
import com.notdxbi.dxbi.tv.phone.ui.cast.CastScreens

/**
 * The way to Vera's cast screen from outside the app: the cast's notification opens this ([CastService]), and it has no
 * screen of its own. The cast screen is a layer over the app's screens (phone/ui/cast/CastHost.kt), so this only asks for
 * it and brings the app forward, the way its icon does (see [VeraLink]). Back from the cast screen is the app, as it was.
 */
class CastControls : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        // (the app may only be starting: it takes a while to hear from the TV again)
        CastScreens.show(waitMs = STARTING_MS)
        packageManager.getLaunchIntentForPackage(packageName)?.component?.let { main ->
            // (a player open over the app stays as it is)
            startActivity(if (PlaybackBus.player == null) VeraLink.toMain(main) else Intent.makeMainActivity(main).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        }
        finish()
    }

    companion object {
        private const val STARTING_MS = 15_000L

        /** The TV plays: the cast's screen comes up in the app, if it isn't there yet. ([context]: nothing has to be started for it) */
        fun open(@Suppress("UNUSED_PARAMETER") context: Context) = CastScreens.begins()

        /**
         * A cast is over, or its next load is about to be sent. The screen goes by itself when there's nothing left to show,
         * a moment later, so it stays up from one load to the next.
         */
        fun close() = Unit
    }
}
