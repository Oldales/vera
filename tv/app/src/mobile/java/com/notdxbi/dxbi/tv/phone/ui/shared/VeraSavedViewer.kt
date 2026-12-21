package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.saveable.rememberSaveable

/**
 * The profile a screen's saved state belongs to: the one now on, or, while none is known yet, the one it was
 * saved for. A font-size change (or anything else that builds the Activity again) starts the app with no
 * profile for a moment, and state kept per profile (rememberSaveable(viewer)) came back for "no profile",
 * then started over when the profile arrived: Library lost its words and filters at 2.0× (UX audit #13).
 * Another profile still starts the screen over.
 */
internal fun veraSavedViewer(saved: String?, now: String?): String? = now ?: saved

/** [veraSavedViewer] for [viewerId], kept across the Activity being built again */
@Composable
fun rememberSavedViewer(viewerId: String?): String? {
    val saved = rememberSaveable { mutableStateOf<String?>(null) }
    val key = veraSavedViewer(saved.value, viewerId)
    SideEffect { saved.value = key }
    return key
}
