package com.notdxbi.dxbi.tv.phone.ui.shared

import android.content.Context
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.size
import androidx.compose.material3.ripple
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.remember
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import androidx.lifecycle.Lifecycle
import androidx.navigation.NavBackStackEntry
import com.notdxbi.dxbi.tv.phone.veraHoldBackTip
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withContext

/*
 * Back held on a title page: out of every title opened from another one, to the screen the first was opened from
 * (HoldBackSpec.lean; the rules are in VeraNav.kt, the steps in VeraTitleMotion.leaveAll).
 */

/** What holding Back does on this title page; null on the first one, where it does no more than a tap */
internal val LocalVeraHoldBack = staticCompositionLocalOf<(() -> Unit)?> { null }

/** A title page's Back button: a 48 dp target like an IconButton's, that can also be held */
@OptIn(ExperimentalFoundationApi::class)
@Composable
internal fun VeraBackButton(onBack: () -> Unit, content: @Composable BoxScope.() -> Unit) {
    val hold = LocalVeraHoldBack.current
    val context = LocalContext.current
    val view = LocalView.current
    val all = hold?.let { go ->
        {
            VeraHoldBackSeen.mark(context)
            go()
        }
    }
    Box(
        Modifier
            .veraPress(0.92f)
            .size(48.dp)
            .combinedClickable(
                interactionSource = remember { MutableInteractionSource() },
                indication = ripple(bounded = false, radius = 20.dp),
                role = Role.Button,
                onLongClickLabel = LABEL.takeIf { all != null },
                onLongClick = all?.let { { VeraHaptics.hold(view); it() } },
                onClick = onBack,
            )
            .semantics { if (all != null) customActions = listOf(CustomAccessibilityAction(LABEL) { all(); true }) },
        contentAlignment = Alignment.Center,
        content = content,
    )
}

/** Says once that Back can be held, on the page of [entry], once it has come to rest with [routes] on the back stack */
@Composable
internal fun VeraHoldBackTip(entry: NavBackStackEntry, routes: List<String?>) {
    if (!veraHoldBackTip(routes, seen = false)) return
    val context = LocalContext.current
    LaunchedEffect(entry.id) {
        if (!veraHoldBackTip(routes, withContext(Dispatchers.IO) { VeraHoldBackSeen.get(context) })) return@LaunchedEffect
        // (RESUMED: the page is in place, on top, and no player is over it)
        entry.lifecycle.currentStateFlow.first { it.isAtLeast(Lifecycle.State.RESUMED) }
        VeraHoldBackSeen.mark(context)
        VeraNotice.say(context, "Hold Back to return to where you started")
    }
}

/** Whether the tip was said, or Back held, on this device */
private object VeraHoldBackSeen {
    private fun prefs(context: Context) = context.applicationContext.getSharedPreferences("vera-tips", Context.MODE_PRIVATE)
    fun get(context: Context) = prefs(context).getBoolean("hold-back", false)
    fun mark(context: Context) = prefs(context).edit().putBoolean("hold-back", true).apply()
}

private const val LABEL = "Go back to where you started"
