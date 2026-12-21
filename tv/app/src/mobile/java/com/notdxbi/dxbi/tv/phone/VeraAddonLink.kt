package com.notdxbi.dxbi.tv.phone

import kotlinx.coroutines.flow.MutableStateFlow

/**
 * Vera: a stremio:// addon link (an addon's install link on a web page, through VeraLink and MainActivity) on a
 * phone. The page is never shown there, so loading Stremio's own #/addons?addon=… into it did nothing: the
 * screens open the native Addons screen instead (PhoneApp), which asks whether to install it ([pending] is
 * cleared once it has).
 */
object VeraAddonLink {
    /** The manifest's address waiting for the Addons screen (https://, as Stremio installs it) */
    val pending = MutableStateFlow<String?>(null)

    fun offer(link: String) {
        val url = link.trim().replaceFirst(Regex("^stremio://", RegexOption.IGNORE_CASE), "https://")
        if (url.startsWith("https://") || url.startsWith("http://")) pending.value = url
    }
}
