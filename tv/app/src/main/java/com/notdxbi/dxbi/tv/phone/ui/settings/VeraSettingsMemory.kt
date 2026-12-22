package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.Setting

internal object VeraSettingsMemory {
    /** dx.bi's settings as last read, and for which profile (each profile has its own) */
    var list: List<Setting>? = null
    var viewer: String? = null
    var vaultConfigured: Boolean = false
    fun clear() {
        list = null
        viewer = null
        vaultConfigured = false
    }
}
