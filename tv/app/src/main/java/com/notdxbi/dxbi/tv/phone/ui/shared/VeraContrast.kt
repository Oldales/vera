package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.ui.graphics.compositeOver
import androidx.compose.ui.graphics.luminance

/** WCAG 2 contrast, and inks moved just far enough to reach it (UX audit #5 and #18) */
object VeraContrast {
    const val AA = 4.5f
    private const val STEPS = 64

    fun ratio(a: androidx.compose.ui.graphics.Color, b: androidx.compose.ui.graphics.Color): Float {
        val la = a.compositeOver(b).luminance()
        val lb = b.luminance()
        return (maxOf(la, lb) + 0.05f) / (minOf(la, lb) + 0.05f)
    }

    /**
     * [ink] itself when it reaches [min] on every one of [grounds] (opaque: composite a tint over its ground first); else the least step of it toward white (dark
     * grounds) or black (light ones) that does. Keeps a colour's hue as long as it can (an accent name on a tint).
     */
    fun readable(
        ink: androidx.compose.ui.graphics.Color,
        grounds: List<androidx.compose.ui.graphics.Color>,
        min: Float = AA,
    ): androidx.compose.ui.graphics.Color {
        if (grounds.all { ratio(ink, it) >= min }) return ink
        val to = VeraTokens.wcagOnAccent(grounds.first())
        for (i in 1..STEPS) {
            val c = androidx.compose.ui.graphics.lerp(ink, to, i / STEPS.toFloat())
            if (grounds.all { ratio(c, it) >= min }) return c
        }
        return to
    }

    /** The quietest of [ink] faded toward [toward] (at most [most]) that still reaches [min] on [ground]: a theme's Faint */
    fun quietest(
        ink: androidx.compose.ui.graphics.Color,
        toward: androidx.compose.ui.graphics.Color,
        ground: androidx.compose.ui.graphics.Color,
        most: Float,
        min: Float = AA,
    ): androidx.compose.ui.graphics.Color {
        for (i in STEPS downTo 1) {
            val c = androidx.compose.ui.graphics.lerp(ink, toward, most * i / STEPS)
            if (ratio(c, ground) >= min) return c
        }
        return ink
    }
}
