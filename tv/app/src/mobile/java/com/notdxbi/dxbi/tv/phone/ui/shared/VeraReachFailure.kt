package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import com.notdxbi.dxbi.tv.phone.ui.Dx

/**
 * "Couldn't reach your addons" (main quest phase 1 frame 10, phase 2 frame 5a): a still, grey Lumi (glint at 35%),
 * what happened, then Try again (primary) and Downloads, each 156 × 48 (the second hugs a longer label). Home, typed
 * Search and a title page that didn't load (#24) show it; only the body and the second button differ.
 */
@Composable
fun VeraReachFailure(
    body: String,
    modifier: Modifier = Modifier,
    onRetry: () -> Unit,
    onDownloads: () -> Unit,
    /** The second button (main quest #24: "Play downloaded" on a title page whose title is saved) */
    secondLabel: String = "Downloads",
    secondIcon: ImageVector = VeraUiIcons.Download,
) {
    Column(
        modifier.fillMaxWidth().padding(horizontal = VeraSpace.gutter),
        verticalArrangement = Arrangement.Center,
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        LumiMark(
            size = VeraSize.failMark,
            tint = Dx.Muted,
            glintTint = VeraTokens.BrandAmber.copy(alpha = .35f),
            interactive = false,
            still = true,
        )
        Spacer(Modifier.height(VeraSpace.xxl))
        Text(
            "Couldn't reach your addons",
            color = Dx.Text,
            style = MaterialTheme.typography.headlineSmall,
            fontWeight = FontWeight.Bold,
            textAlign = TextAlign.Center,
            modifier = Modifier.semantics { heading() },
        )
        Spacer(Modifier.height(VeraSpace.sm))
        Text(
            body,
            color = VeraTokens.TextSecondary,
            style = MaterialTheme.typography.bodyMedium,
            textAlign = TextAlign.Center,
            modifier = Modifier.widthIn(max = VeraSize.failText),
        )
        Spacer(Modifier.height(VeraSpace.xxl))
        Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
            VeraButton("Try again", VeraUiIcons.Refresh, Modifier.width(VeraSize.failButton), primary = true, onClick = onRetry)
            VeraButton(secondLabel, secondIcon, Modifier.widthIn(min = VeraSize.failButton), onClick = onDownloads)
        }
    }
}
