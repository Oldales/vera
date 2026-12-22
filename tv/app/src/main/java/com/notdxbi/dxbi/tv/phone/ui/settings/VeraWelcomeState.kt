package com.notdxbi.dxbi.tv.phone.ui.settings

import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion

object VeraWelcome {
    /** The welcome has played: Home's header is the small one */
    val small = mutableStateOf(false)

    /** How far the header has gone, 0 (the big VERA) to 1 (small): read while laying out, so Home isn't recomposed */
    val progress = mutableFloatStateOf(0f)

    /** Who was just picked (Who's watching); with no picker, the profile Stremio says is watching (VeraMe) */
    val name = mutableStateOf<String?>(null)

    /** Each pick: Home's welcome starts again from it */
    val round = mutableIntStateOf(0)

    /** A profile was picked: the next Home plays the welcome again, with its name */
    fun picked(who: String) {
        name.value = who.ifBlank { null }
        small.value = false
        progress.floatValue = 0f
        round.intValue++
    }

    /** Updates sticky welcome name if the active profile was renamed. */
    fun renamed(who: String) {
        if (name.value != null) name.value = who.ifBlank { null }
    }

    /** Clears sticky welcome name (e.g. active profile deleted) so VeraMe.me takes over cleanly. */
    fun clear() {
        name.value = null
    }

    /** Full reset on sign-out or account switch so the next account gets a fresh welcome header (REV 88). */
    fun reset() {
        name.value = null
        small.value = false
        progress.floatValue = 0f
        round.intValue++
    }

    val ROW_BIG = 56.dp
    val ROW_SMALL = 48.dp
    val PAD_BIG = 10.dp
    val PAD_SMALL = 4.dp

    /** Home's spacer over its card: the header (row, 36 dp chips, padding) and 4 dp, so the card starts 8 dp under the chips (main quest phase 1; was 12); small, 14 dp less */
    val SPACE_BIG = 106.dp
    val SPACE_SMALL = SPACE_BIG - (ROW_BIG - ROW_SMALL) - (PAD_BIG - PAD_SMALL)

    val EASE = VeraMotion.Standard
    const val MS = 550
    const val WAIT = 600L

    fun lerp(big: Dp, small: Dp, p: Float): Dp = big + (small - big) * p
}
