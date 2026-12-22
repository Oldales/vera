package com.notdxbi.dxbi.tv.phone.ui.shared

import android.content.ComponentName
import android.content.Context
import android.content.pm.PackageManager
import android.util.Log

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
    private const val TAG = "VeraAppIcon"

    val OPTIONS: List<Option> = listOf(
        Option(DEFAULT_ID, "Default (Ticket · Amber / Charcoal)", "$NAMESPACE.MainActivityDefault"),
        Option("luminous_lumi", "Luminous Lumi", "$NAMESPACE.MainActivityLuminousLumi"),
        Option("lumi", "Lumi", "$NAMESPACE.MainActivityLumi"),
        Option("alt1", "Ticket · Red / Charcoal", "$NAMESPACE.MainActivityAlt1"),
        Option("ticket_red_cream", "Ticket · Red / Cream", "$NAMESPACE.MainActivityTicketRedCream"),
        Option("ticket_amber_navy", "Ticket · Amber / Navy", "$NAMESPACE.MainActivityTicketAmberNavy"),
        Option("ticket_mint_pine", "Ticket · Mint / Pine", "$NAMESPACE.MainActivityTicketMintPine"),
        Option("ticket_pink_plum", "Ticket · Pink / Plum", "$NAMESPACE.MainActivityTicketPinkPlum"),
        Option("alt2", "Roll · Red / Charcoal", "$NAMESPACE.MainActivityAlt2"),
        Option("roll_red_cream", "Roll · Red / Cream", "$NAMESPACE.MainActivityRollRedCream"),
        Option("roll_amber_navy", "Roll · Amber / Navy", "$NAMESPACE.MainActivityRollAmberNavy"),
        Option("roll_mint_pine", "Roll · Mint / Pine", "$NAMESPACE.MainActivityRollMintPine"),
        Option("roll_pink_plum", "Roll · Pink / Plum", "$NAMESPACE.MainActivityRollPinkPlum"),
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
            }.onFailure { e ->
                Log.w(TAG, "Failed to read component state for ${opt.aliasClassName}", e)
            }.getOrDefault(PackageManager.COMPONENT_ENABLED_STATE_DEFAULT)
            opt.aliasClassName to state
        }
        return resolveActiveId(states)
    }

    /** Settings' App logo: switches to [id] and shows it as chosen; false when the phone refused */
    fun choose(context: Context, id: String): Boolean {
        val resolved = resolveId(id)
        if (!apply(context, resolved)) return false
        VeraLook.appIcon.value = resolved
        return true
    }

    /**
     * Applies [transitionPlan] through [getState]/[setState]. If any update fails, logs via
     * [onError] and restores every component changed so far in reverse order.
     *
     * The plan enables the target first, so its restore (back to disabled) is the last rollback
     * step. Rollback stops at the first restore that fails: the target then stays enabled and
     * the app keeps a launcher entry, even if it isn't the one the user had before.
     */
    internal fun applyPlan(
        targetId: String,
        getState: (String) -> Int,
        setState: (String, Int) -> Unit,
        onError: (String, Throwable) -> Unit = { _, _ -> },
    ): Boolean {
        val plan = transitionPlan(targetId)
        val changed = mutableListOf<Pair<String, Int>>()
        return runCatching {
            for ((aliasClassName, enable) in plan) {
                val desired = if (enable) {
                    PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                } else {
                    PackageManager.COMPONENT_ENABLED_STATE_DISABLED
                }
                val previous = getState(aliasClassName)
                if (previous != desired) {
                    setState(aliasClassName, desired)
                    changed += aliasClassName to previous
                }
            }
            true
        }.onFailure { e ->
            onError("Failed to switch app icon to $targetId", e)
            for ((aliasClassName, previous) in changed.asReversed()) {
                val restored = runCatching { setState(aliasClassName, previous) }.onFailure { rollbackError ->
                    onError("Failed to roll back $aliasClassName to state $previous; stopping rollback", rollbackError)
                }.isSuccess
                if (!restored) break
            }
        }.getOrDefault(false)
    }

    /**
     * Switches the launcher icon to [id]. Returns `true` if PackageManager accepted all updates.
     */
    fun apply(context: Context, id: String): Boolean {
        val pm = context.packageManager
        val pkg = context.packageName
        return applyPlan(
            targetId = id,
            getState = { alias -> pm.getComponentEnabledSetting(ComponentName(pkg, alias)) },
            setState = { alias, state ->
                pm.setComponentEnabledSetting(ComponentName(pkg, alias), state, PackageManager.DONT_KILL_APP)
            },
            onError = { msg, e -> Log.w(TAG, msg, e) },
        )
    }
}
