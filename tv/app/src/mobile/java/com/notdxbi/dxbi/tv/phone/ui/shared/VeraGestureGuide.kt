package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.ui.VeraHeading
import com.notdxbi.dxbi.tv.playback.VeraGestures

/**
 * The player's gestures, shown once on this phone the first time a video plays (VeraGestures.guideSeen), and
 * again after "Show the gestures again" in Settings → Player: the gestures that are on, each with its own
 * picture and what it does (the words Settings → Player uses), and Got it. Only what's switched on is listed,
 * so nothing here does nothing. Everything under it waits: a touch anywhere but Got it does nothing.
 */
@Composable
fun VeraGestureGuide(on: Map<String, Boolean>, onDone: () -> Unit) {
    val shown = VeraGestures.ALL.filter { it.key in GUIDE_ICONS && on[it.key] == true }
    Box(
        Modifier.fillMaxSize().background(Color.Black.copy(alpha = .88f))
            // (the video's own gestures and controls under it get nothing while it shows)
            .clickable(interactionSource = remember { MutableInteractionSource() }, indication = null) {},
        contentAlignment = Alignment.Center,
    ) {
        Column(
            Modifier.windowInsetsPadding(WindowInsets.safeDrawing).widthIn(max = 460.dp).fillMaxWidth()
                .verticalScroll(rememberScrollState()).padding(horizontal = VeraSpace.section, vertical = VeraSpace.xl),
        ) {
            Text("Gestures in the player", color = Color.White, style = MaterialTheme.typography.headlineSmall, modifier = Modifier.semantics { heading() })
            Text("Change them in Settings → Player.", color = VeraTokens.TextSecondary, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Normal, modifier = Modifier.padding(top = VeraSpace.xs, bottom = VeraSpace.lg))
            shown.forEach { g ->
                Row(Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(vertical = VeraSpace.sm).semantics(mergeDescendants = true) {}, verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(40.dp).clip(CircleShape).background(VeraTokens.Surface3), contentAlignment = Alignment.Center) {
                        Icon(GUIDE_ICONS.getValue(g.key), contentDescription = null, tint = Color.White, modifier = Modifier.size(22.dp))
                    }
                    Spacer(Modifier.width(VeraSpace.lg))
                    Column(Modifier.weight(1f)) {
                        Text(g.label, color = Color.White, style = MaterialTheme.typography.titleSmall)
                        Text(g.description, color = VeraTokens.TextSecondary, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Normal)
                    }
                }
            }
            Spacer(Modifier.height(VeraSpace.xl))
            Box(
                // (a dark ripple: the player's own is white, which wouldn't show on this white button)
                Modifier.fillMaxWidth().heightIn(min = 48.dp).veraPress(0.96f).clip(RoundedCornerShape(VeraRadius.Control)).background(VeraTokens.LightSurface)
                    .clickable(interactionSource = remember { MutableInteractionSource() }, indication = androidx.compose.material3.ripple(color = Color.Black), onClick = onDone)
                    .padding(vertical = VeraSpace.md),
                contentAlignment = Alignment.Center,
            ) {
                Text("Got it", color = VeraTokens.OnLight, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
            }
        }
    }
}

// (each gesture's picture; "resumeSame" isn't a gesture and isn't shown)
private val GUIDE_ICONS = mapOf(
    "brightness" to VeraUiIcons.Brightness,
    "volume" to VeraUiIcons.VolumeUp,
    "doubleTap" to VeraUiIcons.Forward10,
    "seek" to VeraUiIcons.SwapHoriz,
    "hold" to VeraUiIcons.Speed,
    "pinch" to VeraUiIcons.ZoomOutMap,
)
