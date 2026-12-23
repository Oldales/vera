package com.notdxbi.dxbi.tv.phone.ui.settings

import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.notdxbi.dxbi.tv.phone.Setting
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.search.SearchGridKept
import com.notdxbi.dxbi.tv.phone.ui.search.VeraFirstSeen
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import org.json.JSONObject

/** One viewer's settings as a settings page reads and changes them, on the phone and the TV: a new one for each viewer. */
@Stable
internal class VeraSettingsState(private val stremio: Stremio, val viewer: String?, private val scope: CoroutineScope) {

    // ---- Vera's and dx.bi's own ----

    /** Last time's list at once, if it was this viewer's; then the page's. Null until there is one. */
    var list by mutableStateOf(VeraSettingsMemory.list.takeIf { VeraSettingsMemory.viewer == viewer })
        private set

    /** [leaveOut]: keys this device has no use for */
    suspend fun read(leaveOut: Set<String>) {
        if (!stremio.ready.value) stremio.ready.first { it }
        val fresh = stremio.settings().filter { it.key !in leaveOut }
        if (fresh.isNotEmpty()) {
            list = fresh
            VeraSettingsMemory.list = fresh
            VeraSettingsMemory.viewer = viewer
        } else if (list == null) {
            list = emptyList()
        }
    }

    fun save(s: Setting, value: Any?) {
        list = list?.map { if (it.key == s.key) it.copy(value = value) else it }
        VeraSettingsMemory.list = list
        scope.launch { stremio.saveSetting(s.key, value) }
    }

    // ---- Stremio's: shown as chosen at once, until Stremio's own answer says the same (or, when it doesn't within
    // 5 s, what Stremio has: a change that didn't go through doesn't look as if it had) ----

    private var chosen by mutableStateOf(mapOf<String, Any?>())
    private var asked = 0
    private val askedFor = HashMap<String, Int>()

    /** Stremio's settings came again ([now]) */
    fun answered(now: JSONObject) {
        chosen = chosen.filterNot { (k, v) -> now.opt(k).let { it == v || (it == JSONObject.NULL && v == null) || (it is Number && v is Number && it.toLong() == v.toLong()) } }
    }

    /** [now]: Stremio's settings as last answered */
    fun stremioValue(key: String, now: JSONObject): Any? = if (key in chosen) chosen[key] else now.opt(key).takeUnless { it == JSONObject.NULL }

    fun setStremio(key: String, value: Any?) {
        val n = ++asked
        askedFor[key] = n
        chosen = chosen + (key to value)
        stremio.updateSettings(JSONObject().put(key, value ?: JSONObject.NULL))
        scope.launch {
            delay(5000)
            if (askedFor[key] == n) chosen = chosen - key
        }
    }

    // ---- Include adult (18+) ----

    /** This viewer's 18+ opt-in: null while unknown, and for kids, who can't turn it on */
    var adultOn by mutableStateOf<Boolean?>(null)
        private set
    private var adultSaving = false

    suspend fun readAdult(kids: Boolean) {
        adultOn = null
        if (kids || stremio.viewer.value?.kids == true) return
        val who = viewer ?: return
        if (!stremio.ready.value) stremio.ready.first { it }
        val state = ask(who, "phone.veraMoodsState")
        if (stremio.viewer.value?.id != who) return
        adultOn = adultOf(state)
    }

    fun saveAdult(on: Boolean, failed: () -> Unit) {
        val who = viewer ?: return
        if (adultSaving || adultOn == null) return
        adultSaving = true
        val was = adultOn
        adultOn = on
        // (Home's saved rows were made with the old choice too: gone even if the app closes before the answer)
        stremio.veraForgetHomeRows()
        scope.launch {
            val state = ask(who, "phone.veraAdultContent", on)
            adultSaving = false
            if (stremio.viewer.value?.id != who) return@launch
            if (state != null) VeraFirstSeen.moods(who, state)
            // (Search's kept grids were made with the old choice)
            SearchGridKept.clear()
            val now = adultOf(state)
            if (now != on) {
                adultOn = if (state?.optJSONObject("adultContent") == null) was else now
                failed()
            }
        }
    }

    private fun adultOf(state: JSONObject?): Boolean? = state?.optJSONObject("adultContent")?.takeIf { it.optBoolean("available") }?.optBoolean("on")

    private suspend fun ask(who: String, method: String, vararg args: Any?): JSONObject? = try {
        stremio.veraCallForViewer(who, method, *args) as? JSONObject
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    }
}
