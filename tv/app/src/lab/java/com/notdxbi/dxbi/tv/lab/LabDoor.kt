package com.notdxbi.dxbi.tv.lab

import android.app.Activity
import android.os.Bundle

/**
 * An empty screen the app is opened from. Android slides an app up as it takes its own opening screen away, and on a slow
 * phone that can stop halfway: every picture was then up to 40 pixels too low. From a screen that's already there it does
 * neither.
 */
class LabDoor : Activity() {
    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        here = this
    }

    override fun onDestroy() {
        if (here === this) here = null
        super.onDestroy()
    }

    companion object {
        @Volatile var here: LabDoor? = null
            private set
    }
}
