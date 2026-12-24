package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.compose.runtime.Immutable
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp

/**
 * The cast screen's measures, one set for each size the design draws: upright, a short phone, large text, a phone and a
 * tablet on its side. The picture takes the height that is left, up to [stillMax].
 */
@Immutable
internal data class CastSizes(
    /** The picture beside the controls rather than over them */
    val beside: Boolean,
    /** The two times have a line of their own, and the four buttons are two by two */
    val roomy: Boolean = false,
    /** Kept free over the buttons at the top, or more where the camera needs it */
    val top: Dp = 36.dp,
    val bar: Dp = 52.dp,
    val barPad: Dp = 16.dp,
    val dest: Float = 14f,
    val pad: Dp = 20.dp,
    val stillTop: Dp = 8.dp,
    val bottom: Dp = 28.dp,
    val stillMin: Dp = 240.dp,
    val stillMax: Dp = Dp.Infinity,
    /** Beside the controls: the picture's width, and the room between the two */
    val stillWidth: Dp = Dp.Unspecified,
    val between: Dp = 0.dp,
    val controlsMax: Dp = 560.dp,
    val title: Float = 26f,
    val line: Float = 14f,
    val lineGap: Dp = 4.dp,
    val wordsBottom: Dp = 12.dp,
    val seekGap: Dp = 12.dp,
    val seekHit: Dp = 30.dp,
    val playGap: Dp = 20.dp,
    val play: Dp = 64.dp,
    val jumpGap: Dp = 36.dp,
    val volumeGap: Dp = 20.dp,
    val actionsGap: Dp = 24.dp,
) {
    companion object {
        /** The still's width for its height, as upright on a 412 dp phone */
        const val STILL_RATIO = 372f / 483f
        /** From here text needs the roomy layout */
        const val LARGE_TEXT = 1.5f

        private val UPRIGHT = CastSizes(beside = false)
        private val SHORT = UPRIGHT.copy(
            top = 28.dp, bar = 48.dp, stillTop = 4.dp, bottom = 24.dp, stillMin = 200.dp, title = 22f, line = 13f, wordsBottom = 8.dp,
            seekGap = 8.dp, seekHit = 26.dp, playGap = 12.dp, play = 56.dp, jumpGap = 32.dp, volumeGap = 12.dp, actionsGap = 16.dp,
        )
        private val LARGE = UPRIGHT.copy(
            roomy = true, top = 32.dp, bar = 68.dp, stillTop = 4.dp, bottom = 20.dp, stillMin = 240.dp, stillMax = 278.dp, wordsBottom = 8.dp,
            playGap = 12.dp, volumeGap = 12.dp, actionsGap = 16.dp,
        )
        private val PHONE_ON_SIDE = CastSizes(
            beside = true, top = 26.dp, bar = 48.dp, barPad = 24.dp, pad = 28.dp, stillTop = 4.dp, bottom = 22.dp, stillMin = 180.dp, stillMax = 306.dp,
            stillWidth = 236.dp, between = 44.dp, controlsMax = Dp.Infinity, title = 20f, line = 12.5f,
            seekGap = 0.dp, playGap = 12.dp, play = 58.dp, volumeGap = 12.dp, actionsGap = 16.dp,
        )
        private val TABLET_ON_SIDE = CastSizes(
            beside = true, bar = 56.dp, barPad = 28.dp, dest = 15f, pad = 72.dp, stillTop = 12.dp, bottom = 44.dp, stillMin = 240.dp, stillMax = 582.dp,
            stillWidth = 448.dp, between = 84.dp, controlsMax = 480.dp, title = 30f, line = 15f, lineGap = 6.dp,
            seekGap = 0.dp, playGap = 24.dp, play = 68.dp, jumpGap = 44.dp, volumeGap = 24.dp, actionsGap = 28.dp,
        )

        fun of(width: Dp, height: Dp, fontScale: Float): CastSizes {
            val large = fontScale >= LARGE_TEXT
            return when {
                width > height && height >= 560.dp -> TABLET_ON_SIDE.copy(roomy = large)
                width > height -> PHONE_ON_SIDE.copy(roomy = large)
                large -> LARGE
                height < 720.dp -> SHORT
                else -> UPRIGHT
            }
        }
    }
}
