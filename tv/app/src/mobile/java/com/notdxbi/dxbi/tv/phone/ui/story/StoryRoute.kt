package com.notdxbi.dxbi.tv.phone.ui.story

import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import com.notdxbi.dxbi.tv.phone.Stremio

/** Vera: the December story. Stub: there is nothing to show yet, so opening it goes straight back. */
@Composable
fun StoryRoute(@Suppress("UNUSED_PARAMETER") stremio: Stremio, onBack: () -> Unit) {
    LaunchedEffect(Unit) { onBack() }
}
