package com.notdxbi.dxbi.tv.playback

import android.graphics.Paint
import android.text.SpannableString
import android.text.Spanned
import android.text.TextPaint
import android.text.style.CharacterStyle
import android.text.style.UpdateAppearance
import androidx.annotation.OptIn
import androidx.media3.common.text.LanguageFeatureSpan
import androidx.media3.common.util.UnstableApi

/**
 * Vera: what sets the words people say apart from the picture. Media3 has a hard outline of 2dp whatever the text's size,
 * which fills the letters' gaps on a small screen and is lost on a big one. This is a hairline with a soft shade around it,
 * both a part of the text's size: enough to read over a bright picture without the letters growing. The viewer's outline
 * colour stays, and so does none at all.
 *
 * (Media3 takes a file's styling off the text, but leaves a [LanguageFeatureSpan]: that's the only reason it is one.)
 */
@OptIn(UnstableApi::class)
object VeraSubtitleEdge : CharacterStyle(), UpdateAppearance, LanguageFeatureSpan {
    /** How far it comes out from the letters, as a part of the text's size */
    private const val WIDTH = .028f
    /** How far the shade fades out, and how much lower it lies than the letters */
    private const val SHADE = .15f
    private const val LOWER = .03f
    private const val SHADE_ALPHA = .95f

    override fun updateDrawState(paint: TextPaint) {
        // (the letters themselves are only filled)
        if (paint.style == Paint.Style.FILL) return
        paint.strokeWidth = 2 * WIDTH * paint.textSize
        val shade = (paint.color ushr 24) * SHADE_ALPHA
        paint.setShadowLayer(SHADE * paint.textSize, 0f, LOWER * paint.textSize, shade.toInt() shl 24 or (paint.color and 0xFFFFFF))
    }

    fun around(text: CharSequence): CharSequence =
        SpannableString(text).apply { setSpan(this@VeraSubtitleEdge, 0, length, Spanned.SPAN_INCLUSIVE_INCLUSIVE) }
}
