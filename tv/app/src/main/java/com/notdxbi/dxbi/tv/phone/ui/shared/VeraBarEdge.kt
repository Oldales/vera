package com.notdxbi.dxbi.tv.phone.ui.shared

/** Where the tab bar's pill starts, in the window (px; 0 while there's no bar): Home's card ends early enough for it (VeraBillboard.fit) */
object VeraBarEdge {
    val top = androidx.compose.runtime.mutableFloatStateOf(0f)
    /** How far the profile capsule is open, 0..1: PhoneApp dims the screen under it by this much */
    val dim = androidx.compose.runtime.mutableFloatStateOf(0f)
}
