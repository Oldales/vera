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
 * Vera: the outline around what people say. Media3's is 2dp whatever the text's size, half of it hidden under the letters,
 * which is hard to read over a bright picture. This one is a part of the text's size. The viewer's outline colour stays, and
 * so does none at all.
 *
 * (Media3 takes a file's styling off the text, but leaves a [LanguageFeatureSpan]: that's the only reason it is one.)
 */
@OptIn(UnstableApi::class)
object VeraSubtitleEdge : CharacterStyle(), UpdateAppearance, LanguageFeatureSpan {
    /** How far it comes out from the letters, as a part of the text's size */
    private const val WIDTH = .06f

    override fun updateDrawState(paint: TextPaint) {
        // (the letters themselves are only filled)
        if (paint.style != Paint.Style.FILL) paint.strokeWidth = maxOf(paint.strokeWidth, 2 * WIDTH * paint.textSize)
    }

    fun around(text: CharSequence): CharSequence =
        SpannableString(text).apply { setSpan(this@VeraSubtitleEdge, 0, length, Spanned.SPAN_INCLUSIVE_INCLUSIVE) }
}
