package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.Viewer
import kotlinx.coroutines.flow.MutableStateFlow

/**
 * Vera: who's watching, everywhere. Their picture is the Profile tab's icon (a tap there opens Who's
 * watching), and Profile shows it centered with their name: tapping the picture expands the other profiles
 * beside it in a horizontal row, with Manage at the end to open Who's watching.
 * Stremio.refreshExtras keeps [me] and [all] up to date (vera/mobile.mjs).
 */
object VeraMe {
    val me = MutableStateFlow<Viewer?>(null)
    val all = MutableStateFlow<List<Viewer>>(emptyList())

    /** Requests to open Who's watching: PhoneApp takes each once, so a rotation doesn't reopen it (UX audit #3) */
    val ask = com.notdxbi.dxbi.tv.phone.ui.shared.VeraOnce()
    fun openWho() { ask.send() }

    /** Who's watching opens straight on the profile in use's editor (Profile's "Edit profile") */
    val editSelf = MutableStateFlow(false)
    fun editMe() { editSelf.value = true; openWho() }

    /** Clears active profile identity on sign-out or account switch (REV 88). */
    fun clear() {
        me.value = null
        all.value = emptyList()
        editSelf.value = false
    }
}
