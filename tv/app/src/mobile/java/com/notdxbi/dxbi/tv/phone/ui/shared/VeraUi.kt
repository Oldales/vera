package com.notdxbi.dxbi.tv.phone.ui.shared

import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Snackbar
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.SnackbarHostState
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.minimumInteractiveComponentSize
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.semantics.toggleableState
import androidx.compose.ui.state.ToggleableState
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.Dx

/**
 * Shared Vera UI primitives matching the phone mockups (smaller Material-sized sheet handle,
 * consistent Vera toggle switch, dark-theme snackbar & dialog, tri-state filter row, hold menu parts).
 */

private val VeraHandleShape = VeraRadius.Pill
private val VeraSnackbarShape = RoundedCornerShape(VeraRadius.Sheet)
private val VeraPillShape = VeraRadius.Pill
private val VeraSheetShape = RoundedCornerShape(VeraRadius.Sheet)
private val VeraFilterRowShape = RoundedCornerShape(VeraRadius.Poster)

/**
 * Draw-phase rounded fill + inset border matching Compose's [Modifier.border] whole-pixel stroke rounding
 * (`ceil(borderWidth.toPx())`) so draw-phase animated borders stay crisp across fractional densities.
 */
internal fun DrawScope.drawRoundedFillAndBorder(
    fill: Color,
    border: Color,
    borderWidth: Dp,
    cornerRadiusPx: Float,
) {
    val cr = CornerRadius(cornerRadiusPx, cornerRadiusPx)
    if (fill.alpha > 0f) drawRoundRect(color = fill, cornerRadius = cr)
    val strokePx = kotlin.math.ceil(borderWidth.toPx())
    val inset = strokePx / 2f
    drawRoundRect(
        color = border,
        topLeft = Offset(inset, inset),
        size = Size(size.width - strokePx, size.height - strokePx),
        cornerRadius = CornerRadius((cornerRadiusPx - inset).coerceAtLeast(0f)),
        style = Stroke(width = strokePx),
    )
}

@Composable
fun VeraSwitch(
    checked: Boolean,
    onCheckedChange: ((Boolean) -> Unit)? = null,
    modifier: Modifier = Modifier,
    enabled: Boolean = true,
) {
    val view = LocalView.current
    val calm = VeraCalm.current()
    val interaction = remember { MutableInteractionSource() }
    val pressed by interaction.collectIsPressedAsState()
    val colorSpec = if (calm) snap<Color>() else VeraMotion.liquidColorSpec
    val trackState = animateColorAsState(
        if (checked) Dx.Accent else VeraTokens.SwitchTrackOff,
        colorSpec,
        label = "vera switch track",
    )
    val knobState = animateColorAsState(
        if (checked) VeraLook.knob() else VeraTokens.SwitchKnobOff,
        colorSpec,
        label = "vera switch knob",
    )
    val targetOffset = if (checked) 18.dp else 2.dp
    val knobOffsetState = animateDpAsState(
        targetOffset,
        if (calm) snap() else VeraMotion.dropletDpSpring,
        label = "vera switch offset",
    )
    val pressStretchState = animateFloatAsState(
        if (pressed && enabled && !calm) 1f else 0f,
        if (calm) snap() else VeraMotion.pressSpring,
        label = "vera switch stretch",
    )
    val semanticsMod = if (onCheckedChange != null) {
        Modifier
            .minimumInteractiveComponentSize()
            .toggleable(
                value = checked,
                enabled = enabled,
                role = Role.Switch,
                interactionSource = interaction,
                indication = null,
            ) {
                VeraHaptics.tick(view)
                onCheckedChange(it)
            }
    } else {
        Modifier.semantics {
            role = Role.Switch
            toggleableState = ToggleableState(checked)
        }
    }
    Box(modifier.then(semanticsMod), contentAlignment = Alignment.Center) {
        // Pure draw-phase watery droplet switch: zero recompositions and zero relayouts per frame.
        Box(
            Modifier
                .width(40.dp)
                .height(24.dp)
                .alpha(if (enabled) 1f else 0.45f)
                .drawBehind {
                    val trackRadius = size.height / 2f
                    drawRoundRect(
                        color = trackState.value,
                        cornerRadius = CornerRadius(trackRadius, trackRadius),
                    )
                    val knobOffset = knobOffsetState.value
                    val travel = if (calm) 0f else (kotlin.math.abs(knobOffset.value - targetOffset.value) / 16f).coerceIn(0f, 1f)
                    val stretchDp = (travel * 5f + pressStretchState.value * 3.5f).coerceAtMost(5.5f).dp
                    val knobWidth = 20.dp + stretchDp
                    val clampedOffset = (knobOffset - stretchDp * (if (checked) 1f else 0f)).coerceIn(2.dp, 38.dp - knobWidth)
                    val kwPx = knobWidth.toPx()
                    val khPx = 20.dp.toPx()
                    val kr = khPx / 2f
                    val xPx = clampedOffset.toPx()
                    val drawX = if (layoutDirection == LayoutDirection.Rtl) size.width - xPx - kwPx else xPx
                    drawRoundRect(
                        color = knobState.value,
                        topLeft = Offset(drawX, (size.height - khPx) / 2f),
                        size = Size(kwPx, khPx),
                        cornerRadius = CornerRadius(kr, kr),
                    )
                },
        )
    }
}

@Composable
fun VeraSheetHandle(modifier: Modifier = Modifier) {
    Box(
        modifier
            .fillMaxWidth()
            .padding(top = VeraSpace.md, bottom = VeraSpace.md)
            // (Material's own handle's name: TalkBack reads it, and the sheet hangs expand and close on it)
            .semantics { contentDescription = "Drag handle" },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier
                .width(34.dp)
                .height(4.dp)
                .clip(VeraHandleShape)
                .background(VeraTokens.Handle),
        )
    }
}

/**
 * Vera: short notices from full screens (Settings, Addons, Profile...), shown as the app's one snackbar
 * above the tab bar (PhoneApp), so they look like every other notice in Vera. Close any dialog or sheet
 * before calling [say]: the snackbar would sit under its scrim.
 */
object VeraNotice {
    /** A notice: its words, and an action the snackbar offers beside them ("Undo"), with what it does */
    class Notice(val text: String, val action: String? = null, val onAction: (() -> Unit)? = null)

    private val notices = kotlinx.coroutines.flow.MutableSharedFlow<Notice>(
        extraBufferCapacity = 4,
        onBufferOverflow = kotlinx.coroutines.channels.BufferOverflow.DROP_OLDEST,
    )
    val flow: kotlinx.coroutines.flow.SharedFlow<Notice> = notices
    /** With no snackbar on screen to show it (the app's screens being rebuilt, the offline Downloads), a toast does */
    fun say(context: android.content.Context, text: String) {
        if (notices.subscriptionCount.value == 0 || !notices.tryEmit(Notice(text)))
            android.widget.Toast.makeText(context.applicationContext, text, android.widget.Toast.LENGTH_SHORT).show()
    }
    /** A notice with an action ("Row hidden" with Undo); with no snackbar to offer it, only the words, as a toast */
    fun offer(context: android.content.Context, text: String, action: String, onAction: () -> Unit) {
        if (notices.subscriptionCount.value == 0 || !notices.tryEmit(Notice(text, action, onAction)))
            android.widget.Toast.makeText(context.applicationContext, text, android.widget.Toast.LENGTH_SHORT).show()
    }
}

/** Specular top-lit 1dp rim brush matching VeraBar's optical glass silhouette */
internal val veraCinemaRimBrush: Brush = Brush.verticalGradient(
    0f to VeraTokens.CinemaRimTop,
    0.35f to VeraTokens.CinemaRimMid,
    1f to VeraTokens.CinemaRimBottom,
)

@Composable
fun VeraSnackbarHost(state: SnackbarHostState, modifier: Modifier = Modifier) {
    val view = LocalView.current
    SnackbarHost(state, modifier) { data ->
        val label = data.visuals.actionLabel
        Snackbar(
            modifier = Modifier
                .shadow(14.dp, VeraSnackbarShape)
                .border(1.dp, veraCinemaRimBrush, VeraSnackbarShape),
            containerColor = VeraTokens.CinemaGlass,
            contentColor = Dx.Text,
            shape = VeraSnackbarShape,
            action = {
                if (label != null) {
                    val actionInk = VeraTokens.wcagOnAccent(Dx.Accent)
                    Box(
                        Modifier
                            .minimumInteractiveComponentSize()
                            .veraPress(0.94f)
                            .clickable(
                                role = Role.Button,
                                interactionSource = remember { MutableInteractionSource() },
                                indication = null,
                            ) {
                                VeraHaptics.tick(view)
                                data.performAction()
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Box(
                            Modifier
                                .padding(end = VeraSpace.xs)
                                .heightIn(min = 32.dp)
                                .clip(VeraPillShape)
                                .background(Dx.Accent)
                                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                            contentAlignment = Alignment.Center,
                        ) {
                            Text(label, color = actionInk, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold)
                        }
                    }
                }
            },
        ) {
            Text(data.visuals.message, color = Dx.Text, fontWeight = FontWeight.Medium)
        }
    }
}

@Composable
fun VeraDialog(
    title: String,
    onDismiss: () -> Unit,
    confirmLabel: String,
    onConfirm: () -> Unit,
    dismissLabel: String? = "Cancel",
    confirmColor: Color = VeraTokens.Ivory,
    confirmEnabled: Boolean = true,
    content: @Composable () -> Unit,
) {
    AlertDialog(
        onDismissRequest = onDismiss,
        containerColor = Dx.Surface,
        titleContentColor = Dx.Text,
        textContentColor = VeraTokens.TextSecondary,
        shape = VeraSheetShape,
        title = { Text(title, color = Dx.Text, fontWeight = FontWeight.SemiBold) },
        text = content,
        confirmButton = {
            TextButton(modifier = Modifier.veraPress(0.95f, enabled = confirmEnabled), onClick = onConfirm, enabled = confirmEnabled) {
                Text(
                    confirmLabel,
                    color = if (confirmEnabled) confirmColor else Dx.Muted,
                    fontWeight = FontWeight.SemiBold,
                )
            }
        },
        dismissButton = dismissLabel?.let { label ->
            {
                TextButton(modifier = Modifier.veraPress(0.95f), onClick = onDismiss) {
                    Text(label, color = Dx.Text)
                }
            }
        },
    )
}

/** A screen's title in its header row (VeraScreenHeader, Home's welcome, the selection header): Bricolage 600 21.4, one line */
@Composable
fun VeraScreenTitleStyle() = MaterialTheme.typography.displaySmall.copy(
    fontSize = androidx.compose.ui.unit.TextUnit(VERA_HEADER_TITLE_SP, androidx.compose.ui.unit.TextUnitType.Sp),
    lineHeight = androidx.compose.ui.unit.TextUnit(26f, androidx.compose.ui.unit.TextUnitType.Sp),
    fontWeight = FontWeight.SemiBold,
)

@Composable
fun VeraTriBox(state: Int, modifier: Modifier = Modifier) {
    val calm = VeraCalm.current()
    val colorSpec = if (calm) snap<Color>() else VeraMotion.liquidColorSpec
    val fillState = animateColorAsState(
        when (state) {
            1 -> Dx.Accent
            -1 -> VeraTokens.ChipBg
            else -> Color.Transparent
        },
        colorSpec,
        label = "vera tri fill",
    )
    val borderState = animateColorAsState(
        when (state) {
            1 -> Dx.Accent
            -1 -> VeraTokens.TriBorderHide
            else -> VeraTokens.TriBorderOff
        },
        colorSpec,
        label = "vera tri border",
    )
    val iconScaleState = animateFloatAsState(
        if (state != 0) 1f else 0.55f,
        if (calm) snap() else VeraMotion.dropletSpring,
        label = "vera tri icon",
    )
    Box(
        modifier
            .size(22.dp)
            .drawBehind {
                drawRoundedFillAndBorder(
                    fill = fillState.value,
                    border = borderState.value,
                    borderWidth = 1.8.dp,
                    cornerRadiusPx = (VeraRadius.Micro + 1.dp).toPx(),
                )
            },
        contentAlignment = Alignment.Center,
    ) {
        if (state == 1) {
            Icon(
                VeraUiIcons.Check,
                contentDescription = null,
                tint = VeraTokens.OnAccent,
                modifier = Modifier.size(16.dp).graphicsLayer { val s = iconScaleState.value; scaleX = s; scaleY = s },
            )
        } else if (state == -1) {
            Icon(
                VeraUiIcons.Remove,
                contentDescription = null,
                tint = VeraTokens.TriBorderHide,
                modifier = Modifier.size(16.dp).graphicsLayer { val s = iconScaleState.value; scaleX = s; scaleY = s },
            )
        }
    }
}

@Composable
fun VeraFilterRow(
    label: String,
    state: Int,
    trailing: String? = null,
    stateDescription: String? = null,
    trailingBold: Boolean = state != 0,
    modifier: Modifier = Modifier,
    onClick: () -> Unit,
) {
    val view = LocalView.current
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 44.dp)
            .clip(VeraFilterRowShape)
            .then(if (stateDescription != null) Modifier.semantics { this.stateDescription = stateDescription } else Modifier)
            .veraPress(0.982f).clickable {
                VeraHaptics.tick(view)
                onClick()
            }
            .padding(horizontal = VeraSpace.xs, vertical = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.lg),
    ) {
        VeraTriBox(state)
        Text(
            label,
            color = if (state == -1) Dx.Muted else Dx.Text,
            style = MaterialTheme.typography.bodyLarge,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (trailing != null) {
            Text(
                trailing,
                color = if (state == 1) Dx.Accent else if (trailingBold) Dx.Text else Dx.Muted,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = if (trailingBold) FontWeight.SemiBold else FontWeight.Normal,
                maxLines = 1,
            )
        }
    }
}

@Composable
fun VeraHoldMenuCard(
    modifier: Modifier = Modifier,
    shape: RoundedCornerShape = VeraSheetShape,
    containerColor: Color = Dx.Surface,
    elevation: Dp = 18.dp,
    content: @Composable ColumnScope.() -> Unit,
) {
    Column(
        modifier
            .shadow(elevation, shape)
            .clip(shape)
            .background(containerColor)
            .border(1.dp, veraCinemaRimBrush, shape),
        content = content,
    )
}

@Composable
fun VeraHoldHeader(
    title: String,
    subtitle: String? = null,
    modifier: Modifier = Modifier,
    leading: (@Composable () -> Unit)? = null,
) {
    Column(modifier.fillMaxWidth()) {
        Row(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.lg),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
        ) {
            if (leading != null) leading()
            Column(Modifier.weight(1f)) {
                Text(
                    title,
                    color = Dx.Text,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.Bold,
                    maxLines = 2,
                    overflow = TextOverflow.Ellipsis,
                )
                if (!subtitle.isNullOrBlank()) {
                    Spacer(Modifier.height(VeraSpace.hair))
                    Text(
                        subtitle,
                        color = Dx.Muted,
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                    )
                }
            }
        }
        HorizontalDivider(color = VeraTokens.Hairline)
    }
}

@Composable
fun VeraHoldActionRow(
    icon: ImageVector,
    label: String,
    onClick: () -> Unit,
    tint: Color = Dx.Text,
    iconTint: Color = Dx.Muted,
    trailing: String? = null,
    enabled: Boolean = true,
    modifier: Modifier = Modifier,
) {
    val view = LocalView.current
    Row(
        modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .veraPress(0.982f, enabled = enabled).clickable(enabled = enabled) {
                VeraHaptics.tick(view)
                onClick()
            }
            .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
    ) {
        Icon(
            icon,
            contentDescription = null,
            tint = if (enabled) iconTint else Dx.Muted,
            modifier = Modifier.size(20.dp),
        )
        Text(
            label,
            color = if (enabled) tint else Dx.Muted,
            style = MaterialTheme.typography.bodyMedium,
            fontWeight = FontWeight.Medium,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (trailing != null) {
            Text(
                trailing,
                color = Dx.Muted,
                style = MaterialTheme.typography.bodySmall,
                maxLines = 1,
            )
        }
    }
}

/**
 * Shared full-screen modal top bar with centered title, Cancel/Back on the left,
 * and an optional animated accent action pill on the right.
 */
@Composable
fun VeraModalHeader(
    title: String,
    dismissLabel: String = "Cancel",
    onDismiss: () -> Unit,
    actionLabel: String? = null,
    actionEnabled: Boolean = false,
    actionBusy: Boolean = false,
    onAction: (() -> Unit)? = null,
) {
    Column(Modifier.fillMaxWidth()) {
        Row(
            Modifier.fillMaxWidth().heightIn(min = 56.dp).padding(horizontal = VeraSpace.gutter),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TextButton(modifier = Modifier.veraPress(0.95f), onClick = onDismiss) {
                Text(dismissLabel, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Medium)
            }
            Text(
                title,
                color = Dx.Text,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
                textAlign = TextAlign.Center,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f),
            )
            if (actionLabel != null && onAction != null) {
                val view = LocalView.current
                val calm = VeraCalm.current()
                val colorSpec = if (calm) snap<Color>() else VeraMotion.liquidColorSpec
                val bgState = animateColorAsState(
                    if (actionEnabled) Dx.Accent else VeraTokens.ChipBg,
                    colorSpec,
                    label = "modalActionBg",
                )
                val ink by animateColorAsState(
                    if (actionEnabled) VeraTokens.OnAccent else Dx.Faint,
                    colorSpec,
                    label = "modalActionInk",
                )
                Box(
                    Modifier
                        .heightIn(min = 34.dp)
                        .veraPress(0.95f, enabled = actionEnabled)
                        .clip(VeraPillShape)
                        .drawBehind { drawRect(bgState.value) }
                        .clickable(enabled = actionEnabled) {
                            VeraHaptics.press(view)
                            onAction()
                        }
                        .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
                    contentAlignment = Alignment.Center,
                ) {
                    if (actionBusy) {
                        CircularProgressIndicator(color = VeraTokens.OnAccent, strokeWidth = 2.dp, modifier = Modifier.size(14.dp))
                    } else {
                        Text(actionLabel, color = ink, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Bold, maxLines = 1)
                    }
                }
            } else {
                Spacer(Modifier.width(64.dp))
            }
        }
        Box(Modifier.fillMaxWidth().height(1.dp).background(VeraTokens.Hairline))
    }
}

/**
 * Vera's 48 dp button (main quest phase 1): [primary], ivory with ink (Try again); otherwise secondary, the raised fill
 * with a 1 dp border (Edit Home, Switch profile, Downloads). Radius 10, icon 20 dp, 10 dp before the label.
 */
@Composable
fun VeraButton(
    label: String,
    icon: ImageVector?,
    modifier: Modifier = Modifier,
    primary: Boolean = false,
    /** Side padding: 16 dp, or 20 dp for a button that hugs its label (Browse films, main quest #9) */
    sidePad: Dp = VeraSpace.lg,
    onClick: () -> Unit,
) {
    val view = LocalView.current
    val shape = RoundedCornerShape(VeraRadius.Control)
    val ink = if (primary) VeraTokens.OnLight else VeraTokens.TextPrimary
    Row(
        modifier
            .height(VeraSize.touch)
            .veraPress()
            .clip(shape)
            .background(if (primary) VeraTokens.Ivory else VeraTokens.ButtonRaised)
            .then(if (primary) Modifier else Modifier.border(VeraSpace.nudge, VeraTokens.BorderSubtle, shape))
            .clickable(role = Role.Button) {
                VeraHaptics.tick(view)
                onClick()
            }
            .padding(horizontal = sidePad),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm + VeraSpace.hair, Alignment.CenterHorizontally),
    ) {
        if (icon != null) Icon(icon, contentDescription = null, tint = if (primary) ink else VeraTokens.TextSecondary, modifier = Modifier.size(VeraSize.iconSmall))
        Text(label, color = ink, style = MaterialTheme.typography.labelLarge, maxLines = 1)
    }
}
