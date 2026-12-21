package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.Setting
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSwitch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

// ---------------------------------------------------------------------------------------------------
// The page's pieces

/** Flat row group sitting directly on Vera's ground, matching Profile and Search */
@Composable
internal fun SettingsGroup(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth(), content = content)
}

/** The hairline between rows, aligned from [start] to the right gutter */
@Composable
internal fun RowLine(start: androidx.compose.ui.unit.Dp = Gutter) {
    Box(Modifier.padding(start = start, end = Gutter).fillMaxWidth().height(1.dp).background(VeraTokens.Hairline))
}

@Composable
internal fun GroupHeading(name: String, first: Boolean) {
    Text(name, color = Dx.Muted, style = MaterialTheme.typography.labelMedium,
        modifier = Modifier.padding(start = Gutter, end = Gutter, top = if (first) VeraSpace.md else VeraSpace.xxl, bottom = VeraSpace.sm).semantics { heading() })
}

/** The search box above the sections: Search's own look (48 dp, 14 dp corners) */
@Composable
internal fun SettingsSearch(query: String, onQuery: (String) -> Unit) {
    BasicTextField(
        value = query,
        onValueChange = onQuery,
        singleLine = true,
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = Dx.Text),
        cursorBrush = SolidColor(Dx.Accent),
        keyboardOptions = KeyboardOptions(autoCorrectEnabled = false),
        modifier = Modifier.padding(horizontal = Gutter).padding(top = VeraSpace.hair, bottom = VeraSpace.sm).fillMaxWidth().semantics { contentDescription = "Search settings" },
        decorationBox = { field ->
            Row(Modifier.fillMaxWidth().heightIn(min = 48.dp).clip(RoundedCornerShape(VeraRadius.Control)).background(Dx.Raised).padding(start = VeraSpace.lg, end = VeraSpace.xs, top = VeraSpace.sm, bottom = VeraSpace.sm), verticalAlignment = Alignment.CenterVertically) {
                Icon(VeraUiIcons.Search, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(VeraSpace.md))
                Box(Modifier.weight(1f)) {
                    if (query.isEmpty()) Text("Search settings", color = Dx.Faint, style = MaterialTheme.typography.bodyLarge, maxLines = 1, modifier = Modifier.clearAndSetSemantics {})
                    field()
                }
                if (query.isNotEmpty()) IconButton(onClick = { onQuery("") }, modifier = Modifier.veraPress(0.92f).size(40.dp)) {
                    Icon(VeraUiIcons.Close, contentDescription = "Clear search", tint = Dx.Muted, modifier = Modifier.size(20.dp))
                }
            }
        },
    )
}

@Composable
internal fun VeraStatusChip(label: String, ok: Boolean) {
    val bg = if (ok) VeraTokens.StatusOkSurface else VeraTokens.ChipBg
    val fg = if (ok) VeraTokens.StatusOk else Dx.Muted
    Row(
        Modifier
            .clip(VeraRadius.Pill)
            .background(bg)
            .border(1.dp, if (ok) VeraTokens.StatusOk.copy(alpha = 0.35f) else VeraTokens.BorderSubtle, VeraRadius.Pill)
            .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs),
    ) {
        Box(Modifier.size(6.dp).clip(CircleShape).background(if (ok) VeraTokens.StatusOk else Dx.Faint))
        Text(label, color = fg, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Medium, maxLines = 1)
    }
}

@Composable
internal fun VeraThemeSwatchGrid(
    setting: Setting,
    activeThemeId: String,
    premium: Boolean,
    onSelect: (String) -> Unit,
) {
    val view = LocalView.current
    val cols = if (LocalConfiguration.current.screenWidthDp >= 600) 3 else 2
    val rows = VeraLook.THEMES.chunked(cols)
    Column(Modifier.fillMaxWidth().padding(horizontal = Gutter, vertical = VeraSpace.sm)) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
            Text(nameOf(setting), color = Dx.Text, style = TitleStyle)
            if (!premium) VeraStatusChip("Premium", ok = false)
        }
        val desc = longText(setting)
        if (desc.isNotEmpty()) {
            Text(desc, color = Dx.Muted, style = LineStyle, modifier = Modifier.padding(top = VeraSpace.hair))
        }
        Spacer(Modifier.height(VeraSpace.md))
        Column(verticalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
            rows.forEach { chunk ->
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
                    chunk.forEach { t ->
                        val unlocked = premium || t.id == VeraLook.VERA.id
                        val isSelected = activeThemeId == t.id
                        val cardShape = RoundedCornerShape(VeraRadius.Control)
                        Column(
                            Modifier
                                .weight(1f)
                                .veraPress(0.97f, enabled = unlocked)
                                .clip(cardShape)
                                .background(Dx.Surface)
                                .border(
                                    width = if (isSelected) 1.8.dp else 1.dp,
                                    color = if (isSelected) Dx.Accent else VeraTokens.BorderSubtle,
                                    shape = cardShape,
                                )
                                .clickable(enabled = unlocked) {
                                    VeraHaptics.tick(view)
                                    onSelect(t.id)
                                }
                                .semantics {
                                    selected = isSelected
                                    role = Role.RadioButton
                                    contentDescription = "${t.name} theme"
                                }
                                .alpha(if (unlocked) 1f else 0.72f),
                        ) {
                            Box(
                                Modifier
                                    .fillMaxWidth()
                                    .height(68.dp)
                                    .drawBehind {
                                        val to = t.backgroundTo
                                        if (to == null) {
                                            drawRect(t.background)
                                        } else {
                                            val (start, end) = VeraLook.cssGradientLine(size.width, size.height, 41f)
                                            drawRect(Brush.linearGradient(listOf(t.background, to), start = start, end = end))
                                        }
                                    }
                                    .padding(VeraSpace.sm),
                            ) {
                                Column(Modifier.align(Alignment.BottomStart).fillMaxWidth(0.74f)) {
                                    Column(
                                        Modifier
                                            .fillMaxWidth()
                                            .clip(RoundedCornerShape(VeraRadius.Small))
                                            .background(t.glass ?: t.surface)
                                            .border(0.75.dp, t.line, RoundedCornerShape(VeraRadius.Small))
                                            .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.sm),
                                        verticalArrangement = Arrangement.spacedBy(VeraSpace.xs),
                                    ) {
                                        Box(Modifier.fillMaxWidth(0.68f).height(4.dp).clip(CircleShape).background(t.text.copy(alpha = 0.88f)))
                                        Box(Modifier.fillMaxWidth(0.46f).height(3.dp).clip(CircleShape).background(t.muted.copy(alpha = 0.65f)))
                                    }
                                    Spacer(Modifier.height(VeraSpace.xs))
                                    Row(
                                        Modifier
                                            .clip(CircleShape)
                                            .background(t.pill)
                                            .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.xs),
                                        verticalAlignment = Alignment.CenterVertically,
                                        horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs),
                                    ) {
                                        Box(Modifier.size(6.dp).clip(CircleShape).background(t.accent ?: Dx.Accent))
                                        Box(Modifier.width(16.dp).height(3.dp).clip(CircleShape).background(t.muted.copy(alpha = 0.7f)))
                                    }
                                }
                                if (isSelected) {
                                    Box(
                                        Modifier.align(Alignment.TopEnd).size(20.dp).clip(CircleShape).background(Dx.Accent),
                                        contentAlignment = Alignment.Center,
                                    ) {
                                        Icon(VeraUiIcons.Check, contentDescription = null, tint = VeraTokens.OnAccent, modifier = Modifier.size(13.dp))
                                    }
                                } else if (!unlocked) {
                                    Icon(
                                        VeraUiIcons.Lock,
                                        contentDescription = "Requires Stremio Premium",
                                        tint = Dx.Muted,
                                        modifier = Modifier.align(Alignment.TopEnd).size(15.dp),
                                    )
                                }
                            }
                            Row(
                                Modifier.fillMaxWidth().padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                                verticalAlignment = Alignment.CenterVertically,
                            ) {
                                Text(
                                    t.name,
                                    color = if (isSelected) Dx.Text else VeraTokens.TextSecondary,
                                    style = MaterialTheme.typography.labelMedium,
                                    fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Medium,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis,
                                )
                            }
                        }
                    }
                    repeat(cols - chunk.size) { Spacer(Modifier.weight(1f)) }
                }
            }
        }
    }
}

/**
 * A section on the index: bare icon matching Profile, its name, what's in it, and the keys in use as one plain
 * line in the summary's own style (D10: was a row of green pills). No key in use: nothing more, today's wording.
 */
@Composable
internal fun SectionRow(sec: Section, top: Boolean, chips: List<String> = emptyList(), onClick: () -> Unit) {
    if (!top) RowLine(start = 54.dp)
    val gutter = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter
    val rowV = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.listRowVertical
    Row(Modifier.fillMaxWidth().veraPress(0.982f).clickable(onClick = onClick).padding(horizontal = gutter, vertical = rowV + VeraSpace.nudge), verticalAlignment = Alignment.CenterVertically) {
        Icon(sec.icon, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(VeraSpace.lg))
        Column(Modifier.weight(1f)) {
            Text(sec.name, color = Dx.Text, style = TitleStyle)
            // (wraps, never cut: at large text the line said nothing past its first words; UX audit #14)
            Text(sec.summary, color = Dx.Muted, style = LineStyle)
            if (chips.isNotEmpty()) Text(chips.joinToString(" · "), color = Dx.Muted, style = LineStyle)
        }
        Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = Dx.Faint, modifier = Modifier.size(22.dp))
    }
}

/** The last row of the index: opens Vera's Ko-fi page in the browser (↗, not ›: it leaves the app) */
@Composable
internal fun SupportRow() {
    val context = androidx.compose.ui.platform.LocalContext.current
    val gutter = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter
    val rowV = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.listRowVertical
    Row(
        Modifier.fillMaxWidth().veraPress(0.982f)
            .clickable(role = Role.Button) {
                try {
                    context.startActivity(android.content.Intent(android.content.Intent.ACTION_VIEW, android.net.Uri.parse(VERA_SUPPORT_URL)))
                } catch (_: android.content.ActivityNotFoundException) {
                    com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice.say(context, "No browser found to open Ko-fi.")
                }
            }
            .padding(horizontal = gutter, vertical = rowV + VeraSpace.nudge),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(VeraUiIcons.HeartOn, contentDescription = null, tint = Dx.Accent, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(VeraSpace.lg))
        Column(Modifier.weight(1f)) {
            Text("Support Vera", color = Dx.Text, style = TitleStyle)
            Text("Vera is free. If you like it, you can leave a tip on Ko-fi.", color = Dx.Muted, style = LineStyle)
        }
        Icon(VeraUiIcons.OpenInNew, contentDescription = "Opens in your browser", tint = Dx.Faint, modifier = Modifier.size(20.dp))
    }
}

/**
 * A setting's row, the same for every kind: its name, a line under it (what a switch does, what a choice is
 * set to), and at the end a switch, or › for what opens a sheet or a page. The whole row takes the tap.
 * [blocked]: why it can't be changed yet; the row is dimmed and says so.
 */
@Composable
internal fun SettingRow(s: Setting, top: Boolean, blocked: String?, status: Pair<String, Boolean>? = null, note: String? = null, onPick: (Any?) -> Unit, onOpen: () -> Unit, onInfo: () -> Unit) {
    if (!top) RowLine()
    val on = s.value == true
    val enabled = blocked == null
    val tap = when (s.type) {
        "toggle" -> Modifier.toggleable(on, enabled = enabled, role = Role.Switch) { onPick(it) }
        else -> Modifier.veraPress(0.982f, enabled = enabled && !hasMore(s)).clickable(enabled = enabled, role = Role.Button, onClick = onOpen)
    }
    val gutter = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter
    val rowV = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.listRowVertical
    Row(Modifier.fillMaxWidth().heightIn(min = 60.dp).then(tap).padding(start = gutter, end = (gutter - VeraSpace.hair), top = rowV, bottom = rowV), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f).alpha(if (enabled) 1f else .45f)) {
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                Text(nameOf(s), color = Dx.Text, style = TitleStyle, modifier = Modifier.weight(1f, fill = false))
                if (status != null) VeraStatusChip(status.first, ok = status.second)
            }
            val line = blocked ?: summary(s)
            if (line.isNotBlank() && (blocked != null || status == null || s.key !in SECRET)) Text(line, color = Dx.Muted, style = LineStyle, modifier = Modifier.padding(top = VeraSpace.hair))
            if (blocked == null && !note.isNullOrBlank()) Text(note, color = Dx.Faint, style = LineStyle, modifier = Modifier.padding(top = VeraSpace.hair))
        }
        if (hasMore(s)) IconButton(onClick = onInfo, modifier = Modifier.veraPress(0.92f).size(40.dp)) {
            Icon(VeraUiIcons.Info, contentDescription = "About ${nameOf(s)}", tint = Dx.Faint, modifier = Modifier.size(20.dp))
        } else Spacer(Modifier.width(VeraSpace.sm))
        when {
            s.type == "toggle" -> VeraSwitch(checked = on, enabled = enabled)
            s.key == "go.gestureGuide" && s.value == true -> Icon(VeraUiIcons.Check, contentDescription = null, tint = Dx.Accent, modifier = Modifier.size(22.dp))
            else -> Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = Dx.Faint, modifier = Modifier.size(22.dp).alpha(if (enabled) 1f else .45f))
        }
    }
}

/** Subtitle style as the player draws it: pinned 16:9 widescreen preview with live size, bold, colour, background and outline */
@Composable
internal fun VeraSubtitlePreview(
    sizePct: Long,
    bold: Boolean,
    textHex: String?,
    bgHex: String?,
    outlineHex: String?,
) {
    val density = LocalDensity.current
    val textColor = parseStremioColor(textHex, Color.White)
    val bgColor = parseStremioColor(bgHex, Color.Transparent)
    val outlineColor = parseStremioColor(outlineHex, Color.Black)
    val scaledSp = (13f * (sizePct.toFloat() / 100f).coerceIn(0.5f, 2.5f)).coerceIn(9f, 26f).sp
    val baseStyle = MaterialTheme.typography.bodyMedium.copy(
        fontSize = scaledSp,
        lineHeight = (scaledSp.value * 1.24f).sp,
        fontWeight = if (bold) FontWeight.Bold else FontWeight.Normal,
    )
    val outlineStroke = remember(density) {
        Stroke(width = with(density) { 2.8.dp.toPx() }, join = StrokeJoin.Round)
    }
    val sample = "Two lines of dialogue look like\nthis over a movie scene."
    val shape = RoundedCornerShape(VeraRadius.Control)

    Box(
        Modifier.fillMaxWidth().padding(horizontal = Gutter, vertical = VeraSpace.sm),
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .widthIn(max = 460.dp)
                .fillMaxWidth()
                .aspectRatio(16f / 9f)
                .clip(shape)
                .border(1.dp, VeraTokens.BorderSubtle, shape)
                .semantics(mergeDescendants = true) {},
        ) {
            Canvas(Modifier.fillMaxSize()) {
                drawRect(
                    Brush.verticalGradient(
                        listOf(
                            VeraTokens.SubtitleFrameTop,
                            VeraTokens.SubtitleFrameMid,
                            VeraTokens.SubtitleFrameBottom,
                        ),
                    ),
                )
                drawRect(
                    Brush.radialGradient(
                        listOf(Dx.Accent.copy(alpha = 0.22f), Color.Transparent),
                        center = Offset(size.width * 0.28f, size.height * 0.34f),
                        radius = size.width * 0.55f,
                    ),
                )
                drawRect(
                    Brush.radialGradient(
                        listOf(VeraTokens.TextSecondary.copy(alpha = 0.14f), Color.Transparent),
                        center = Offset(size.width * 0.78f, size.height * 0.28f),
                        radius = size.width * 0.42f,
                    ),
                )
            }
            Row(
                Modifier.fillMaxWidth().padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Text(
                    "LIVE PREVIEW",
                    color = VeraTokens.TextSecondary.copy(alpha = 0.78f),
                    style = MaterialTheme.typography.bodySmall,
                )
                Text(
                    buildString {
                        append("$sizePct%")
                        if (bold) append(" · Bold")
                    },
                    color = VeraTokens.TextSecondary,
                    style = MaterialTheme.typography.labelSmall,
                    fontWeight = FontWeight.Medium,
                    modifier = Modifier
                        .clip(CircleShape)
                        .background(VeraTokens.Scrim)
                        .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.hair),
                )
            }
            Box(
                Modifier
                    .align(Alignment.BottomCenter)
                    .padding(horizontal = VeraSpace.md, vertical = VeraSpace.md)
                    .then(
                        if (bgColor.alpha > 0f) {
                            Modifier
                                .clip(RoundedCornerShape(VeraRadius.Micro))
                                .background(bgColor)
                                .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.xs)
                        } else Modifier,
                    ),
                contentAlignment = Alignment.Center,
            ) {
                if (outlineColor.alpha > 0f && outlineColor != Color.Transparent) {
                    Text(
                        sample,
                        style = baseStyle.copy(color = outlineColor, drawStyle = outlineStroke),
                        textAlign = TextAlign.Center,
                    )
                }
                Text(
                    sample,
                    style = baseStyle.copy(color = textColor),
                    textAlign = TextAlign.Center,
                )
            }
        }
    }
}
