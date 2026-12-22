package com.notdxbi.dxbi.tv.phone.ui.shared

/**
 * Vera: short notices from full screens (Settings, Addons, Profile...), shown as the app's one snackbar
 * above the tab bar (PhoneApp), so they look like every other notice in Vera. Close any dialog or sheet
 * before calling [say]: the snackbar would sit under its scrim.
 */
object VeraNotice {
    /** A notice: its words, and an action the snackbar offers beside them ("Undo"), with what it does */
    class Notice(val text: String, val action: String? = null, val onAction: (() -> Unit)? = null)

    private val notices = kotlinx.coroutines.flow.MutableSharedFlow<Notice>(
        extraBufferCapacity = 4,
        onBufferOverflow = kotlinx.coroutines.channels.BufferOverflow.DROP_OLDEST,
    )
    val flow: kotlinx.coroutines.flow.SharedFlow<Notice> = notices
    /** With no snackbar on screen to show it (the app's screens being rebuilt, the offline Downloads), a toast does */
    fun say(context: android.content.Context, text: String) {
        if (notices.subscriptionCount.value == 0 || !notices.tryEmit(Notice(text)))
            android.widget.Toast.makeText(context.applicationContext, text, android.widget.Toast.LENGTH_SHORT).show()
    }
    /** A notice with an action ("Row hidden" with Undo); with no snackbar to offer it, only the words, as a toast */
    fun offer(context: android.content.Context, text: String, action: String, onAction: () -> Unit) {
        if (notices.subscriptionCount.value == 0 || !notices.tryEmit(Notice(text, action, onAction)))
            android.widget.Toast.makeText(context.applicationContext, text, android.widget.Toast.LENGTH_SHORT).show()
    }
}
