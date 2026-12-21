package com.notdxbi.dxbi.tv.phone.ui.shared

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager

/**
 * Vera (phone): switches the home-screen launcher icon by toggling `<activity-alias>` components
 * targeting `MainActivity` (declared in `src/mobile/AndroidManifest.xml`).
 *
 * The target alias is always enabled before any other alias is disabled so the app is never left
 * without an enabled launcher entry.
 */
object VeraAppIcon {
    data class Option(
        val id: String,
        val label: String,
        /** Manifest-resolved component class name (lives under namespace `com.notdxbi.dxbi.tv`). */
        val aliasClassName: String,
    )

    const val DEFAULT_ID = "default"
    private const val NAMESPACE = "com.notdxbi.dxbi.tv"

    val OPTIONS: List<Option> = listOf(
        Option(DEFAULT_ID, "Default", "$NAMESPACE.MainActivityDefault"),
        Option("alt1", "Alternate 1", "$NAMESPACE.MainActivityAlt1"),
        Option("alt2", "Alternate 2", "$NAMESPACE.MainActivityAlt2"),
    )

    /** Resolves an unknown or null id to [DEFAULT_ID]. */
    fun resolveId(raw: String?): String =
        OPTIONS.firstOrNull { it.id == raw }?.id ?: DEFAULT_ID

    /**
     * Ordered `(aliasClassName, enabled)` updates for switching to [targetId]:
     * the chosen alias is enabled first, then every other alias is disabled.
     */
    fun transitionPlan(targetId: String): List<Pair<String, Boolean>> {
        val resolved = resolveId(targetId)
        val target = OPTIONS.first { it.id == resolved }
        val others = OPTIONS.filter { it.id != resolved }
        return buildList(OPTIONS.size) {
            add(target.aliasClassName to true)
            for (o in others) add(o.aliasClassName to false)
        }
    }

    /**
     * Resolves the active icon id from PackageManager component states.
     * Any explicitly enabled alias wins; otherwise the manifest default ([DEFAULT_ID]) is active.
     */
    internal fun resolveActiveId(states: Map<String, Int>): String =
        OPTIONS.firstOrNull {
            states[it.aliasClassName] == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
        }?.id ?: DEFAULT_ID

    /** Reads the currently active app logo id on this device. */
    fun currentId(context: Context): String {
        val pm = context.packageManager
        val pkg = context.packageName
        val states = OPTIONS.associate { opt ->
            val state = runCatching {
                pm.getComponentEnabledSetting(ComponentName(pkg, opt.aliasClassName))
            }.getOrDefault(PackageManager.COMPONENT_ENABLED_STATE_DEFAULT)
            opt.aliasClassName to state
        }
        return resolveActiveId(states)
    }

    /**
     * Switches the launcher icon to [id]. Returns `true` if PackageManager accepted all updates.
     */
    fun apply(context: Context, id: String): Boolean {
        val pm = context.packageManager
        val pkg = context.packageName
        val plan = transitionPlan(id)
        return runCatching {
            for ((aliasClassName, enable) in plan) {
                val component = ComponentName(pkg, aliasClassName)
                val desired = if (enable) {
                    PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                } else {
                    PackageManager.COMPONENT_ENABLED_STATE_DISABLED
                }
                if (pm.getComponentEnabledSetting(component) != desired) {
                    pm.setComponentEnabledSetting(component, desired, PackageManager.DONT_KILL_APP)
                }
            }
            true
        }.getOrDefault(false)
    }
}
