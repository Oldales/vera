package com.notdxbi.dxbi.tv.phone

import android.content.Context
import com.notdxbi.dxbi.tv.DevicePlatform
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraAboutCache
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraHeroPick
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraTitleInk
import com.notdxbi.dxbi.tv.phone.ui.detail.VeraTitlePrefetch
import com.notdxbi.dxbi.tv.phone.ui.home.VeraBillboard
import com.notdxbi.dxbi.tv.phone.ui.library.VeraLibraryPrefs
import com.notdxbi.dxbi.tv.phone.ui.search.SearchLaunchHint
import com.notdxbi.dxbi.tv.phone.ui.search.VeraRecent
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchMemory
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraLastArt
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraMe
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraSettingsMemory
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraWelcome
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

/**
 * Registers the 16 `phone.ui` singleton session cleanups with [SessionCleanupRegistry] so
 * [Stremio] does not import UI caches/stores directly. Registered by the app's first screen (`PhoneApp`, `TvApp`).
 */
internal object PhoneUiSessionAdapter {
    fun register(context: Context, scope: CoroutineScope, registry: SessionCleanupRegistry) {
        val app = context.applicationContext

        // Viewer-switch tier (6 UI singletons)
        registry.registerViewerCleanup("VeraStarting") {
            val token = VeraStarting.token
            scope.launch(Dispatchers.Main.immediate) {
                if (VeraStarting.isCurrent(token)) VeraStarting.cancel()
            }
        }
        registry.registerViewerCleanup("VeraAboutCache") { VeraAboutCache.clear() }
        registry.registerViewerCleanup("VeraTitlePrefetch") { VeraTitlePrefetch.clear() }
        registry.registerViewerCleanup("VeraHeroPick") { VeraHeroPick.clear(app) }
        registry.registerViewerCleanup("VeraBillboard") { VeraBillboard.onViewerSwitch() }
        registry.registerViewerCleanup("VeraSearchFocus") { VeraSearchFocus.clear() }
        registry.registerViewerCleanup("CoilCache") {
            runCatching {
                val loader = coil3.SingletonImageLoader.get(app)
                loader.memoryCache?.clear()
                scope.launch(Dispatchers.IO) { runCatching { loader.diskCache?.clear() } }
            }
        }

        // Account-switch / sign-out tier (10 UI singletons)
        registry.registerAccountCleanup("VeraMe") { VeraMe.clear() }
        registry.registerAccountCleanup("VeraWelcome") { VeraWelcome.reset() }
        registry.registerAccountCleanup("VeraSettingsMemory") { VeraSettingsMemory.clear() }
        registry.registerAccountCleanup("VeraLook") { VeraLook.onSignOut() }
        registry.registerAccountCleanup("Dx") { Dx.veraAccent("#E5A93C", true, "") }
        registry.registerAccountCleanup("VeraSaved") { DevicePlatform.signedOut(app) }
        registry.registerAccountCleanup("VeraSearchMemory") { VeraSearchMemory.clear() }
        registry.registerAccountCleanup("VeraRecent") { VeraRecent.clearAll(app) }
        registry.registerAccountCleanup("SearchLaunchHint") { SearchLaunchHint.clearAll(app) }
        registry.registerAccountCleanup("VeraLibraryPrefs") { VeraLibraryPrefs.clearAll(app) }
        registry.registerAccountCleanup("VeraLastArt") { VeraLastArt.clearAll(app) }

        // API key-change tier (5 UI singletons)
        registry.registerKeyChangeCleanup("VeraAboutCache") { VeraAboutCache.clear() }
        registry.registerKeyChangeCleanup("VeraTitlePrefetch") { VeraTitlePrefetch.clear() }
        registry.registerKeyChangeCleanup("VeraHeroPick") { VeraHeroPick.clear(app) }
        registry.registerKeyChangeCleanup("VeraBillboard") { VeraBillboard.clearLogoPicks() }
        registry.registerKeyChangeCleanup("VeraTitleInk") { VeraTitleInk.forget() }
        registry.registerAccountCleanup("VeraTitleInk") { VeraTitleInk.forget() }
    }
}
