package com.notdxbi.dxbi.tv.phone.ui.search

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraButton
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.rememberVeraPoster
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPoster
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress

/*
 * Typed Search with nothing to show (main quest phase 2, audit #7 and #23): the message under the query, type row
 * and filter chips, which stay, then a short list of titles to go to instead. And the one muted line a recovered search
 * shows when a source still didn't load.
 */

/** "Nothing called “x”…": an icon in a circle, the title, an optional line and an optional primary action */
@Composable
internal fun SearchNoneMessage(icon: ImageVector, title: String, body: String? = null, action: String? = null, onAction: () -> Unit = {}) {
    Column(
        Modifier.fillMaxWidth().padding(start = VeraSpace.xxxl, end = VeraSpace.xxxl, top = VeraSpace.section, bottom = VeraSpace.sm),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.spacedBy(VeraSpace.md),
    ) {
        Box(
            Modifier.size(VeraSize.failMark)
                .clip(CircleShape)
                .background(VeraLook.card())
                .border(VeraSpace.nudge, VeraTokens.Hairline, CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            Icon(icon, null, tint = Dx.Muted, modifier = Modifier.size(VeraSize.stateIcon))
        }
        Text(
            title,
            color = VeraTokens.Ivory,
            style = MaterialTheme.typography.titleLarge,
            textAlign = TextAlign.Center,
            modifier = Modifier.widthIn(max = VeraSize.failText).semantics { heading() },
        )
        if (body != null)
            Text(
                body,
                color = VeraTokens.TextSecondary,
                style = MaterialTheme.typography.bodyMedium,
                textAlign = TextAlign.Center,
                modifier = Modifier.widthIn(max = VeraSize.failText),
            )
        if (action != null)
            VeraButton(action, null, Modifier.padding(top = VeraSpace.sm), primary = true, onClick = onAction)
    }
}

/** A section's heading under the message ("Without these filters") */
@Composable
internal fun SearchSectionHead(title: String) {
    Row(
        Modifier.fillMaxWidth().padding(top = VeraSpace.xl).height(VeraSize.touch).padding(start = VeraSpace.gutter, end = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Text(title, color = VeraTokens.Ivory, style = MaterialTheme.typography.titleLarge, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.semantics { heading() })
    }
}

/** "Film", "Series" or "Anime": a title row's kind */
internal fun searchKindLabel(kind: String) = when (kind) {
    "movie" -> "Film"
    "anime" -> "Anime"
    else -> "Series"
}

/** A title as a row (76 dp): its poster (40 × 60), the name, "year · Kind", a chevron. A tap opens More Info. */
@Composable
internal fun SearchTitleRow(t: Title, kind: String, onOpen: (Title) -> Unit) {
    val art = rememberSearchArt(t)
    val year = t.year?.take(4)?.takeIf { it.length == 4 && it.all(Char::isDigit) }
    val page = rememberVeraPoster(t, VeraRadius.Small)
    Row(
        Modifier.fillMaxWidth()
            .heightIn(min = VeraSize.titleRow)
            .veraPress(0.98f)
            .clickable(role = Role.Button) { if (page != null) page.open { onOpen(art.preview(t)) } else onOpen(art.preview(t)) }
            .padding(horizontal = VeraSpace.gutter),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.md + VeraSpace.hair),
    ) {
        Box(
            Modifier.size(VeraSize.titleThumbWidth, VeraSize.titleThumbHeight).veraPoster(page)
                .clip(RoundedCornerShape(VeraRadius.Small))
                .background(VeraLook.card()),
        ) {
            art.url?.let { AsyncImage(model = it, contentDescription = null, contentScale = ContentScale.Crop, onError = { art.onError() }, modifier = Modifier.fillMaxSize()) }
        }
        Column(Modifier.weight(1f)) {
            Text(t.name, color = Dx.Text, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Text(
                listOfNotNull(t.veraLabel ?: year, searchKindLabel(kind)).joinToString(" · "),
                color = Dx.Muted,
                style = MaterialTheme.typography.bodyMedium,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
            )
        }
        Icon(VeraUiIcons.ChevronRight, null, tint = Dx.Muted, modifier = Modifier.size(VeraSize.chevron))
    }
}

/** "IMDb suggestions didn't load." after a recovery: a muted line with its own Try again (no toast) */
@Composable
internal fun SearchMissedLine(text: String, onRetry: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().heightIn(min = VeraSize.touch).padding(start = VeraSpace.gutter, end = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
    ) {
        Icon(VeraUiIcons.WifiOff, null, tint = Dx.Muted, modifier = Modifier.size(VeraSize.iconTiny))
        Text(text, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
        Box(
            Modifier.heightIn(min = VeraSize.touch)
                .veraPress(0.95f)
                .clip(RoundedCornerShape(VeraRadius.Control))
                .clickable(role = Role.Button, onClick = onRetry)
                .padding(horizontal = VeraSpace.md),
            contentAlignment = Alignment.Center,
        ) {
            Text("Try again", color = Dx.Text, style = MaterialTheme.typography.labelLarge)
        }
    }
}
