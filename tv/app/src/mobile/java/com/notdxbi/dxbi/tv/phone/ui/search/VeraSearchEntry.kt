package com.notdxbi.dxbi.tv.phone.ui.search

import android.view.View
import android.view.accessibility.AccessibilityManager
import android.view.accessibility.AccessibilityNodeInfo
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.node.RootForTest
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getAllSemanticsNodes
import androidx.compose.ui.semantics.getOrNull
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import kotlinx.coroutines.delay

/**
 * TalkBack's first stop on Search: the box.
 *
 * Search sets no entry point of its own, so when the screen before it goes away TalkBack puts its cursor on
 * whatever Search node sits nearest to where the old one was. Library's last stop is near the top, so that was
 * the box; Home's is a big card in the middle of the screen, so it was the "Series" type tab under the box.
 * Search now puts TalkBack on the box itself as it opens, and again once the tab change has finished, so where
 * the user came from no longer matters. Only TalkBack's cursor moves: the box doesn't take the keyboard focus,
 * so no keyboard opens.
 */
internal object VeraSearchEntry {
    /** The box's tag, so it can be found among the screen's semantics nodes */
    const val TAG = "vera-search-box"

    /** A node on screen: its id, its tag, and whether it's a text field */
    data class Node(val id: Int, val tag: String?, val editable: Boolean)

    /**
     * Whether Search moves TalkBack to its box as it opens. Not without a screen reader, and not when the box takes
     * the keyboard focus itself (the Search tab tapped to type, with nothing typed yet): TalkBack already follows that.
     */
    fun wanted(screenReader: Boolean, focus: Boolean, initial: String): Boolean =
        screenReader && !(focus && initial.isEmpty())

    /** The box's node: the tagged text field, or failing that any tagged node; null when the box isn't on screen */
    fun pick(nodes: List<Node>): Int? {
        val tagged = nodes.filter { it.tag == TAG }
        return (tagged.firstOrNull { it.editable } ?: tagged.firstOrNull())?.id
    }
}

/** Puts TalkBack on Search's box as the screen opens (see [VeraSearchEntry]) */
@Composable
internal fun VeraSearchEntryFocus(focus: Boolean, initial: String) {
    val view = LocalView.current
    LaunchedEffect(Unit) {
        val reader = view.context.getSystemService(AccessibilityManager::class.java)?.isTouchExplorationEnabled == true
        if (!VeraSearchEntry.wanted(reader, focus, initial)) return@LaunchedEffect
        // (once laid out, before the old screen goes, so TalkBack's cursor is never left without a node; then again
        // once the tab change is over, in case the old screen's going moved it anyway)
        withFrameNanos {}
        withFrameNanos {}
        veraFocusSearchBox(view)
        delay(VeraMotion.Dur.Ui + 100L)
        veraFocusSearchBox(view)
    }
}

private fun veraFocusSearchBox(view: View) {
    val owner = (view as? RootForTest)?.semanticsOwner ?: return
    val nodes = owner.getAllSemanticsNodes(mergingEnabled = true).map {
        VeraSearchEntry.Node(it.id, it.config.getOrNull(SemanticsProperties.TestTag), it.config.contains(SemanticsProperties.EditableText))
    }
    val id = VeraSearchEntry.pick(nodes) ?: return
    // (Compose's own accessibility action: it moves its cursor to the node and tells TalkBack; a no-op when the
    // cursor is already there)
    view.accessibilityNodeProvider?.performAction(id, AccessibilityNodeInfo.ACTION_ACCESSIBILITY_FOCUS, null)
}
