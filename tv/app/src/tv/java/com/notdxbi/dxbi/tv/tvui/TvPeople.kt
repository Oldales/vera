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
import com.notdxbi.dxbi.tv.tvui.focus.TvOver
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch
import org.json.JSONObject

/** What can be open over a page. */
internal sealed interface TvOpen : TvOver {
    /** The menu of the viewer's picture in the top bar */
    data object Me : TvOpen
    /** [stremio]: the viewer's own PIN, four numbers; else the parental one, four to eight */
    data class Pin(val who: Profile, val why: String, val stremio: Boolean) : TvOpen
    data class OnPhone(val title: String, val text: String) : TvOpen
    data object SignOut : TvOpen
}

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

    fun choose(who: Profile, pin: String? = null) {
        if (opening != null) return
        opening = who.id
        problem = null
        val from = host.nav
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
                    host.update(host.nav.enterViewer())
                    chosen()
                    reload()
                }
                answer.optBoolean("needPin") -> {
                    // (the viewer went somewhere else meanwhile: nothing opens over that)
                    if (host.nav.page == from.page && host.nav.top?.key == from.top?.key) host.open(TvOpen.Pin(who, answer.optString("why"), answer.optBoolean("stremioPin")))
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
        if (host.nav.top?.what is TvOpen.Me) toast(why)
    }

    /** Names, pictures and PINs are typed, and pictures picked: on a phone. */
    fun edit(who: Profile) {
        problem = when {
            guest -> "Sign in first to edit profiles."
            !veraCanEditProfiles(mustChoose) -> "Choose a profile first to edit profiles."
            data?.canManage == false && who.id != data?.current -> "Only the main profile can change other profiles, as in Stremio."
            else -> {
                host.open(TvOpen.OnPhone("Edit ${who.name}", "In Vera on your phone, open Profile, touch your picture, then Manage and Edit. This TV has it when you're done."))
                null
            }
        }
    }

    fun add() {
        problem = null
        host.open(TvOpen.OnPhone("Add a profile", "In Vera on your phone, open Profile, touch your picture, then Manage and Add profile. This TV has it when you're done."))
    }
}

internal fun TvHost.open(what: TvOpen) = update(nav.open(what))
internal fun TvHost.close() = update(nav.close())
