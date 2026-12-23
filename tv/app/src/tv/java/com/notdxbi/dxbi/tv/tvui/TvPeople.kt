package com.notdxbi.dxbi.tv.tvui

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.settings.Profile
import com.notdxbi.dxbi.tv.phone.ui.settings.Profiles
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraWelcome
import com.notdxbi.dxbi.tv.phone.ui.settings.veraCanEditProfiles
import com.notdxbi.dxbi.tv.phone.ui.settings.veraCanShowAddProfile
import com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage
import com.notdxbi.dxbi.tv.tvui.focus.TvHost
import com.notdxbi.dxbi.tv.tvui.me.TvMeMenu
import com.notdxbi.dxbi.tv.tvui.parts.TvOnPhone
import com.notdxbi.dxbi.tv.tvui.screens.TvPin
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.json.JSONObject

/**
 * The viewers, and going from one to another: Who's watching, its PIN and the picture's menu share it. Main thread only.
 * [chosen]: a viewer was opened.
 */
@Stable
internal class TvPeople(
    private val stremio: Stremio,
    private val host: TvHost,
    private val scope: CoroutineScope,
    private val toast: (String) -> Unit,
    private val chosen: () -> Unit,
) {
    var data by mutableStateOf<Profiles?>(null)
        private set

    /** The one being opened */
    var opening by mutableStateOf<String?>(null)
        private set
    var problem by mutableStateOf<String?>(null)

    /** Browsing without an account: what's done to profiles on a phone never comes here */
    var guest by mutableStateOf(stremio.guest.value)

    val now: Profile? get() = data?.let { all -> all.list.firstOrNull { it.id == all.current } }
    val mustChoose: Boolean get() = data?.mustChoose == true
    val canAdd: Boolean
        get() = !guest && data?.let { veraCanShowAddProfile(it.mustChoose, inKids, it.canAdd, it.canManage, pinVerified = false) } == true

    val inKids: Boolean get() = (now?.kids ?: 0) > 0 || stremio.viewer.value?.kids == true

    /** (none: signed out, and nothing of that account stays) */
    fun show(profiles: JSONObject?) {
        data = profiles?.let(::Profiles)
    }

    /** (an answer that didn't come leaves what is shown) */
    suspend fun reload() {
        (stremio.veraCall("phone.veraProfiles") as? JSONObject)?.let(::show)
    }

    /** What else goes with the pages of the one before ([TvShell]) */
    var forget: () -> Unit = {}

    /** The one place where somebody begins: nothing stays of who was here. */
    private val whose = TvWhose { other ->
        problem = null
        if (other) forget()
        host.update(host.nav.enterViewer())
    }

    /** Stremio's own word of who is watching */
    fun changed(viewer: String) = whose.seen(viewer)

    /** Signed out, or another account */
    fun left() = whose.left(stremio.viewer.value?.id)

    fun choose(who: Profile, pin: String? = null) {
        if (opening != null) return
        opening = who.id
        problem = null
        val from = host.nav
        val at = whose.now()
        scope.launch {
            val answer = try {
                stremio.veraChooseViewer(who.id, pin)
            } finally {
                opening = null
            }
            when {
                answer == null -> refused("Couldn't switch right now. Try again in a moment.")
                answer.optBoolean("ok") -> {
                    VeraWelcome.picked(who.name)
                    whose.picked(who.id, at)
                    // (its PIN)
                    host.update(host.nav.copy(layers = emptyList()))
                    chosen()
                    reload()
                }
                answer.optBoolean("needPin") -> {
                    // (the viewer went somewhere else meanwhile: nothing opens over that)
                    if (host.nav.page == from.page && host.nav.top?.key == from.top?.key) host.open(TvPin(who, answer.optString("why"), answer.optBoolean("stremioPin")))
                }
                answer.optBoolean("wrongPin") -> refused(
                    veraPinLockoutMessage(answer)
                        ?: if (answer.optBoolean("stremioPin")) "That isn't ${who.name}'s PIN." else "That isn't the parental PIN.",
                )
                else -> refused(answer.optString("error").ifEmpty { "Couldn't switch." })
            }
        }
    }

    /** On the PIN or Who's watching, where there's room for it; else at the bottom of the screen. */
    private fun refused(why: String) {
        problem = why
        if (host.nav.top?.what is TvMeMenu) toast(why)
    }

    /** Names, pictures and PINs are typed, and pictures picked: on a phone. */
    fun edit(who: Profile) {
        problem = when {
            guest -> "Sign in first to edit profiles."
            !veraCanEditProfiles(mustChoose) -> "Choose a profile first to edit profiles."
            data?.canManage == false && who.id != data?.current -> "Only the main profile can change other profiles, as in Stremio."
            else -> {
                host.open(TvOnPhone("Edit ${who.name}", "In Vera on your phone, open Profile, touch your picture, then Manage and Edit. This TV has it when you're done."))
                null
            }
        }
    }

    fun add() {
        problem = null
        host.open(TvOnPhone("Add a profile", "In Vera on your phone, open Profile, touch your picture, then Manage and Add profile. This TV has it when you're done."))
    }
}
