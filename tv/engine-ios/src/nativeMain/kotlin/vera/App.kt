package com.notdxbi.dxbi.tv

/** What Android's build writes; the app says which it is when it starts the engine */
object BuildConfig {
    var VERSION_NAME = "0"
        internal set
    var IS_BETA = false
        internal set
    const val DEBUG = false
    const val PHONE_UI = true
}

/** (Android's is in Bridge.kt) */
data class LateSubtitle(val url: String, val lang: String, val label: String, val source: String = "addon", val start: Boolean = false)
