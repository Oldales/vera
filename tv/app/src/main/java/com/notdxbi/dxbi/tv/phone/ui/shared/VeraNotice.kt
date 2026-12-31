package com.notdxbi.dxbi.tv.phone.ui.shared

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch

/**
 * Vera: short notices from full screens (Settings, Addons, Profile...), shown as the app's one snackbar
 * above the tab bar (PhoneApp), so they look like every other notice in Vera. Close any dialog or sheet
 * before calling [say]: the snackbar would sit under its scrim.
 */
object VeraNotice {
    /**
     * A notice: its words, and an action the snackbar offers beside them ("Undo"), with what it does. [onGone]: it went
     * without that action (its time was up, another took its place, [close]): called once, and never after [onAction]
     */
    class Notice(val text: String, val action: String? = null, val onAction: (() -> Unit)? = null, val onGone: (() -> Unit)? = null) {
        private val closed = CompletableDeferred<Unit>()

        /** Take it off the screen: what it offers can't be done any more */
        fun close() { closed.complete(Unit) }

        /** Shows it with [show] (true: its action was tapped) until it goes or is closed with [dismiss] */
        suspend fun run(show: suspend () -> Boolean, dismiss: () -> Unit) {
            var acted = false
            try {
                coroutineScope {
                    val watch = launch { closed.await(); dismiss() }
                    acted = show()
                    watch.cancel()
                }
            } finally {
                if (acted) onAction?.invoke() else onGone?.invoke()
            }
        }
    }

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
    /**
     * A notice with an action ("Row hidden" with Undo); with no snackbar to offer it, only the words, as a toast.
     * [onGone]: what waits until the action can't be tapped any more. The one that shows, to [Notice.close] it
     */
    fun offer(context: android.content.Context, text: String, action: String, onGone: (() -> Unit)? = null, onAction: () -> Unit): Notice {
        val notice = Notice(text, action, onAction, onGone)
        if (notices.subscriptionCount.value == 0 || !notices.tryEmit(notice)) {
            android.widget.Toast.makeText(context.applicationContext, text, android.widget.Toast.LENGTH_SHORT).show()
            onGone?.invoke()
        }
        return notice
    }
}
