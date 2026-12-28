package com.notdxbi.dxbi.tv.phone.ui.settings

import android.content.Context
import android.content.SharedPreferences
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.nio.charset.StandardCharsets
import java.security.MessageDigest

internal data class SetupStoreSnapshot(
    val completedHashes: Set<String> = emptySet(),
    val justEntered: Boolean = false,
    val pendingAccountHash: String? = null,
    val pendingStep: SetupWizardStep? = null,
) {
    fun isCompleted(storageKey: String): Boolean =
        storageKey.isNotEmpty() && VeraSetupStore.hashKey(storageKey) in completedHashes

    fun pendingStepFor(storageKey: String): SetupWizardStep? =
        if (storageKey.isNotEmpty() && pendingAccountHash == VeraSetupStore.hashKey(storageKey)) pendingStep else null
}

/**
 * Local per-account persistence for the first-time Setup Wizard on Android phone.
 *
 * Privacy: account keys (which may fall back to an email address) are hashed with SHA-256 before
 * being written to SharedPreferences so no raw emails or account IDs remain on disk after sign-out.
 *
 * Concurrency: all state is exposed through a single reactive [StateFlow] ([stateFlow]) updated
 * atomically with SharedPreferences, so transitioning from `justEntered` to `pendingStep` never
 * produces a torn frame where both look empty.
 */
internal object VeraSetupStore {
    private const val PREFS = "vera-setup"
    private const val KEY_COMPLETED = "completedHashes"
    private const val KEY_LEGACY_COMPLETED = "completedAccounts"
    private const val KEY_JUST_ENTERED = "justEntered"
    private const val KEY_PENDING_ACCOUNT = "pendingAccountHash"
    private const val KEY_LEGACY_PENDING = "pendingAccount"
    private const val KEY_PENDING_STEP = "pendingStep"

    @Volatile private var hydrated = false
    private val snapshot = MutableStateFlow(SetupStoreSnapshot())

    private fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    private fun ensureHydrated(context: Context) {
        if (hydrated) return
        synchronized(this) {
            if (hydrated) return
            val p = prefs(context)
            // Drop any legacy plaintext keys if present from earlier dev builds.
            if (p.contains(KEY_LEGACY_COMPLETED) || p.contains(KEY_LEGACY_PENDING)) {
                p.edit().remove(KEY_LEGACY_COMPLETED).remove(KEY_LEGACY_PENDING).apply()
            }
            val stepName = p.getString(KEY_PENDING_STEP, null)
            snapshot.value = SetupStoreSnapshot(
                completedHashes = p.getStringSet(KEY_COMPLETED, emptySet()).orEmpty().toSet(),
                justEntered = p.getBoolean(KEY_JUST_ENTERED, false),
                pendingAccountHash = p.getString(KEY_PENDING_ACCOUNT, null),
                pendingStep = stepName?.let { runCatching { SetupWizardStep.valueOf(it) }.getOrNull() },
            )
            hydrated = true
        }
    }

    internal fun hashKey(storageKey: String): String {
        val digest = MessageDigest.getInstance("SHA-256")
            .digest(("vera-setup-v1|" + storageKey).toByteArray(StandardCharsets.UTF_8))
        val hex = StringBuilder(digest.size * 2)
        for (b in digest) {
            val v = b.toInt() and 0xFF
            hex.append("0123456789abcdef"[v ushr 4])
            hex.append("0123456789abcdef"[v and 0x0F])
        }
        return hex.toString()
    }

    fun stateFlow(context: Context): StateFlow<SetupStoreSnapshot> {
        ensureHydrated(context)
        return snapshot
    }

    fun isCompleted(context: Context, storageKey: String): Boolean {
        ensureHydrated(context)
        return snapshot.value.isCompleted(storageKey)
    }

    fun markCompleted(context: Context, storageKey: String) {
        if (storageKey.isEmpty()) return
        synchronized(this) {
            ensureHydrated(context)
            val hashed = hashKey(storageKey)
            val next = snapshot.value.completedHashes + hashed
            snapshot.value = SetupStoreSnapshot(
                completedHashes = next,
                justEntered = false,
                pendingAccountHash = null,
                pendingStep = null,
            )
            prefs(context).edit()
                .putStringSet(KEY_COMPLETED, HashSet(next))
                .putBoolean(KEY_JUST_ENTERED, false)
                .remove(KEY_PENDING_ACCOUNT)
                .remove(KEY_PENDING_STEP)
                .apply()
        }
    }

    /** Called immediately before sign-in or Continue without an account starts (cleared if the attempt fails). */
    fun noteEnteredFromSignIn(context: Context) {
        synchronized(this) {
            ensureHydrated(context)
            snapshot.value = snapshot.value.copy(justEntered = true)
            prefs(context).edit()
                .putBoolean(KEY_JUST_ENTERED, true)
                .apply()
        }
    }

    fun clearJustEntered(context: Context) {
        synchronized(this) {
            ensureHydrated(context)
            snapshot.value = snapshot.value.copy(justEntered = false)
            prefs(context).edit().putBoolean(KEY_JUST_ENTERED, false).apply()
        }
    }

    fun setPendingStep(context: Context, storageKey: String, step: SetupWizardStep) {
        if (storageKey.isEmpty()) return
        synchronized(this) {
            ensureHydrated(context)
            val hashed = hashKey(storageKey)
            snapshot.value = snapshot.value.copy(
                justEntered = false,
                pendingAccountHash = hashed,
                pendingStep = step,
            )
            prefs(context).edit()
                .putBoolean(KEY_JUST_ENTERED, false)
                .putString(KEY_PENDING_ACCOUNT, hashed)
                .putString(KEY_PENDING_STEP, step.name)
                .apply()
        }
    }

    fun clearPending(context: Context) {
        synchronized(this) {
            ensureHydrated(context)
            snapshot.value = snapshot.value.copy(
                justEntered = false,
                pendingAccountHash = null,
                pendingStep = null,
            )
            prefs(context).edit()
                .putBoolean(KEY_JUST_ENTERED, false)
                .remove(KEY_PENDING_ACCOUNT)
                .remove(KEY_PENDING_STEP)
                .apply()
        }
    }
}
