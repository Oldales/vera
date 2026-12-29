package com.notdxbi.dxbi.tv.playback

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.scaleIn
import androidx.compose.animation.scaleOut
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.requiredHeight
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.requiredWidth
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.layout.layout
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion

/**
 * The picture above the finger, the time (and the chapter or part) under it. [bottomY]: where it ends, over the thumb; it grows upwards from there with large text.
 * It never sits on the seek bar's own height, so the bar is laid out as it is without it.
 */
@Composable
fun SeekPreviewCard(
    frame: SeekPreviewFrame,
    timeText: String,
    partOrChapter: String,
    containerWidth: Dp,
    fraction: Float,
    aspect: Float,
    sideways: Boolean,
    bottomY: Dp,
    visible: Boolean,
) {
    val calm = VeraCalm.current()
    // (a split screen can be lower than the card, the time and the bar under it)
    val room = LocalConfiguration.current.screenHeightDp - 150f
    val (rawW, rawH) = SeekPreviewRules.cardSizeDp(aspect, sideways, mostW = containerWidth.value, mostH = room.coerceAtLeast(48f))
    val cardW = rawW.dp
    val cardH = rawH.dp
    val leftDp = SeekPreviewRules.cardLeftDp(containerWidth.value, fraction, cardW.value).dp

    val enter = if (calm) fadeIn(tween(VeraMotion.Dur.Calm))
    else fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)) +
        scaleIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut), initialScale = 0.98f)
    val exit = if (calm) fadeOut(tween(VeraMotion.Dur.Calm))
    else fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)) +
        scaleOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate), targetScale = 0.98f)

    AnimatedVisibility(
        visible = visible,
        enter = enter,
        exit = exit,
        modifier = Modifier.layout { card, _ ->
            val placed = card.measure(Constraints())
            layout(0, 0) { placed.placeRelative(leftDp.roundToPx(), bottomY.roundToPx() - placed.height) }
        },
    ) {
        val shape = RoundedCornerShape(8.dp)
        Column(
            modifier = Modifier.requiredWidth(cardW),
            horizontalAlignment = Alignment.CenterHorizontally,
        ) {
            Box(
                modifier = Modifier
                    .requiredSize(width = cardW, height = cardH)
                    .shadow(elevation = 14.dp, shape = shape, ambientColor = Color.Black, spotColor = Color.Black)
                    .clip(shape)
                    .background(Color(0xFF121215))
                    .border(1.dp, Color.White.copy(alpha = 0.14f), shape),
                contentAlignment = Alignment.Center,
            ) {
                val bmp = when (frame) {
                    is SeekPreviewFrame.Exact -> frame.bitmap
                    is SeekPreviewFrame.Nearest -> frame.bitmap
                    else -> null
                }
                if (bmp != null) {
                    Image(
                        bitmap = bmp.asImageBitmap(),
                        contentDescription = null,
                        contentScale = ContentScale.Crop,
                        modifier = Modifier.fillMaxSize(),
                    )
                    // Subtle bottom vignette matching the mockup
                    Box(
                        modifier = Modifier
                            .align(Alignment.BottomCenter)
                            .requiredSize(width = cardW, height = 28.dp)
                            .background(Brush.verticalGradient(0f to Color.Transparent, 1f to Color.Black.copy(alpha = 0.52f))),
                    )
                } else {
                    Box(modifier = Modifier.fillMaxSize().background(Color(0xFF16161B)))
                }
            }
            Spacer(Modifier.requiredHeight(6.dp))
            val pillShape = RoundedCornerShape(6.dp)
            Box(
                modifier = Modifier
                    .heightIn(min = 24.dp)
                    .widthIn(max = cardW)
                    .clip(pillShape)
                    .background(Color(0xE0121216))
                    .border(1.dp, Color.White.copy(alpha = 0.10f), pillShape)
                    .padding(horizontal = 10.dp, vertical = 3.dp),
                contentAlignment = Alignment.Center,
            ) {
                Text(
                    text = buildAnnotatedString {
                        withStyle(SpanStyle(color = Color(0xFFF4F4F6), fontWeight = FontWeight.SemiBold)) {
                            append(timeText)
                        }
                        if (partOrChapter.isNotEmpty()) {
                            withStyle(SpanStyle(color = Color(0xFFC8C8D0), fontWeight = FontWeight.Medium)) {
                                append(" · ")
                                append(partOrChapter)
                            }
                        }
                    },
                    fontSize = 13.sp,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis,
                    style = TextStyle(fontFeatureSettings = "tnum"),
                )
            }
        }
    }
}
