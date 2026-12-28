package com.notdxbi.dxbi.tv.phone.ui.shared

import android.Manifest
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.unit.Dp
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LinearProgressIndicator
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.MainActivity
import com.notdxbi.dxbi.tv.Phone
import com.notdxbi.dxbi.tv.Updates
import com.notdxbi.dxbi.tv.phone.ui.Dx
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.update

private sealed interface PhaseBodyState {
    data object Available : PhaseBodyState
    data object NeedsPermission : PhaseBodyState
    data object Progress : PhaseBodyState
    data class Failed(val message: String) : PhaseBodyState
}

private const val INSTALL_CANCEL_GRACE_MS = 6_000L

private fun formatInlineBold(text: String): AnnotatedString = buildAnnotatedString {
    var i = 0
    while (i < text.length) {
        val start = text.indexOf("**", i)
        if (start < 0) {
            append(text.substring(i))
            break
        }
        val end = text.indexOf("**", start + 2)
        if (end < 0) {
            append(text.substring(i))
            break
        }
        if (start > i) append(text.substring(i, start))
        withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = VeraTokens.TextPrimary)) {
            append(text.substring(start + 2, end))
        }
        i = end + 2
    }
}

/** Small neutral indicator dot shared by the floating Profile tab circle and landscape TabRail. */
@Composable
internal fun VeraUpdateBadgeDot(modifier: Modifier = Modifier, size: Dp = 10.dp) {
    Box(
        modifier
            .size(size)
            .background(VeraTokens.ObsidianGround, CircleShape)
            .padding(1.5.dp)
            .background(VeraTokens.Ivory, CircleShape),
    )
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun VeraUpdateHost() {
    val offer by VeraUpdatePrompt.offer.collectAsState()
    val justUpdated by VeraUpdatePrompt.justUpdatedVersion.collectAsState()
    val startingText by VeraStarting.text.collectAsState()
    val introHolding = VeraLaunchIntro.holdsPicker
    val pickerShowing = VeraLaunchIntro.pickerShowing
    val activity = LocalContext.current as? MainActivity ?: return
    val askUpdateNotif = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) {
        // Download proceeds whether the viewer allows or declines the post-update notification.
        Updates.startDownload(activity)
    }
    LaunchedEffect(justUpdated, introHolding, pickerShowing) {
        if (justUpdated != null && !introHolding && !pickerShowing) {
            VeraUpdatePrompt.consumeJustUpdated()?.let { version ->
                VeraNotice.say(activity, "Updated to Vera $version")
            }
        }
    }
    val whatsNew by VeraUpdatePrompt.whatsNew.collectAsState()
    whatsNew?.let { due ->
        // A newer version's offer waits until this one is read
        if (sheetsMayShow(startingText != null, introHolding, activity.isFinishing, pickerShowing)) VeraWhatsNewSheet(due)
        return
    }
    if (!shouldShowUpdateSheet(offer, startingText != null, introHolding, activity.isFinishing, pickerShowing)) return
    val shown = offer ?: return
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)

    fun startUpdate() {
        val prefs = activity.getSharedPreferences("updates", Context.MODE_PRIVATE)
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU &&
            !Phone.hasPostNotificationsPermission(activity) &&
            !prefs.getBoolean("veraAskedUpdateNotif", false)
        ) {
            prefs.edit().putBoolean("veraAskedUpdateNotif", true).apply()
            askUpdateNotif.launch(Manifest.permission.POST_NOTIFICATIONS)
            return
        }
        Updates.startDownload(activity)
    }

    ModalBottomSheet(
        onDismissRequest = { VeraUpdatePrompt.dismiss() },
        sheetState = sheetState,
        containerColor = Dx.Surface,
        shape = RoundedCornerShape(topStart = VeraRadius.Sheet, topEnd = VeraRadius.Sheet),
        dragHandle = { VeraSheetHandle() },
    ) {
        VeraUpdateSheetContent(
            offer = shown,
            onUpdate = { startUpdate() },
            onOpenSettings = { Updates.openInstallPermissionSettings(activity) },
            onOpenReleasePage = { url ->
                tryOpenReleasePage(url) { allowed ->
                    activity.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(allowed)))
                }
            },
            onCancelInstall = { Updates.cancelInstall(activity) },
            onDismiss = { VeraUpdatePrompt.dismiss() },
            onSkip = {
                VeraUpdatePrompt.clear()
                Updates.skipOfferedVersion(activity)
            },
        )
    }
}

private fun noteListSpacing(lines: List<ReleaseNoteLine>): Dp = when {
    lines.isEmpty() -> VeraSpace.xs
    lines.any { it is ReleaseNoteLine.Item } -> VeraSpace.lg
    lines.any { it is ReleaseNoteLine.Heading } -> VeraSpace.sm
    else -> VeraSpace.md
}

/** One heading, titled item, bullet or paragraph of release notes, as the update offer and the What's new sheet show them */
@Composable
private fun ReleaseNoteRow(line: ReleaseNoteLine, isFirst: Boolean = false) {
    when (line) {
        is ReleaseNoteLine.Heading -> {
            Text(
                line.text,
                color = Dx.Text,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier
                    .padding(top = if (isFirst) 0.dp else VeraSpace.md, bottom = VeraSpace.xs)
                    .semantics { heading() },
            )
        }
        is ReleaseNoteLine.Item -> {
            Column(
                Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(VeraSpace.xs),
            ) {
                Text(
                    line.title,
                    color = Dx.Text,
                    style = MaterialTheme.typography.titleSmall,
                    fontWeight = FontWeight.SemiBold,
                )
                Text(
                    formatInlineBold(line.body),
                    color = VeraTokens.TextSecondary,
                    style = MaterialTheme.typography.bodyMedium,
                )
            }
        }
        is ReleaseNoteLine.Bullet -> {
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                verticalAlignment = Alignment.Top,
            ) {
                Text(
                    "•",
                    color = Dx.Muted,
                    style = MaterialTheme.typography.bodyMedium,
                )
                Text(
                    formatInlineBold(line.text),
                    color = VeraTokens.TextSecondary,
                    style = MaterialTheme.typography.bodyMedium,
                    modifier = Modifier.weight(1f),
                )
            }
        }
        is ReleaseNoteLine.Paragraph -> {
            Text(
                formatInlineBold(line.text),
                color = VeraTokens.TextSecondary,
                style = MaterialTheme.typography.bodyMedium,
            )
        }
    }
}

/** This version's notes, once, on the first open after an update */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun VeraWhatsNewSheet(whatsNew: VeraUpdatePrompt.WhatsNew) {
    val notes = remember(whatsNew.notes) { parseReleaseNotes(whatsNew.notes) }
    LaunchedEffect(whatsNew) { whatsNew.onScreen() }
    ModalBottomSheet(
        onDismissRequest = { VeraUpdatePrompt.closeWhatsNew() },
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = Dx.Surface,
        shape = RoundedCornerShape(topStart = VeraRadius.Sheet, topEnd = VeraRadius.Sheet),
        dragHandle = { VeraSheetHandle() },
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .navigationBarsPadding()
                .padding(horizontal = VeraSpace.gutter)
                .padding(bottom = VeraSpace.xl),
        ) {
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(VeraSpace.lg),
            ) {
                LumiMark(
                    size = 48.dp,
                    tint = VeraTokens.Ivory,
                    glintTint = VeraTokens.BrandAmber,
                    mood = LumiMood.Welcome,
                    interactive = true,
                    still = false,
                )
                Text(
                    "What's new in Vera ${whatsNew.version}",
                    color = Dx.Text,
                    style = MaterialTheme.typography.titleLarge,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier.weight(1f).semantics { heading() },
                )
            }
            Spacer(Modifier.height(VeraSpace.lg))
            HorizontalDivider(color = VeraTokens.Hairline, thickness = 1.dp)
            // Only the list scrolls, so the title and the button stay in reach with long notes or large text
            Column(
                Modifier
                    .fillMaxWidth()
                    .weight(1f, fill = false)
                    .verticalScroll(rememberScrollState())
                    .padding(vertical = VeraSpace.lg),
                verticalArrangement = Arrangement.spacedBy(noteListSpacing(notes.lines)),
            ) {
                notes.lines.forEachIndexed { index, line -> ReleaseNoteRow(line, isFirst = index == 0) }
            }
            Spacer(Modifier.height(VeraSpace.sm))
            VeraButton(
                label = "Got it",
                icon = null,
                primary = true,
                modifier = Modifier.fillMaxWidth(),
                onClick = { VeraUpdatePrompt.closeWhatsNew() },
            )
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun VeraUpdateSheetContent(
    offer: VeraUpdatePrompt.Offer,
    onUpdate: () -> Unit,
    onOpenSettings: () -> Unit,
    onOpenReleasePage: (String) -> Boolean,
    onCancelInstall: () -> Unit,
    onDismiss: () -> Unit,
    onSkip: () -> Unit,
) {
    val calm = VeraCalm.current()
    val view = LocalView.current
    val phase = offer.phase
    val isFailed = phase is Updates.Phase.Failed
    val isActive = phase is Updates.Phase.Downloading ||
        phase is Updates.Phase.Verifying ||
        phase is Updates.Phase.Installing

    var noBrowserNotice by remember(phase) { mutableStateOf(false) }
    var installCancelGraceElapsed by remember { mutableStateOf(false) }
    LaunchedEffect(phase) {
        if (phase is Updates.Phase.Installing) {
            installCancelGraceElapsed = false
            delay(INSTALL_CANCEL_GRACE_MS)
            installCancelGraceElapsed = true
        } else {
            installCancelGraceElapsed = false
        }
    }

    // Keep the last active progress phase so outgoing AnimatedContent never loses its content while fading out.
    var lastProgressPhase by remember { mutableStateOf<Updates.Phase?>(null) }
    if (isActive) {
        lastProgressPhase = phase
    }

    val headline = when (phase) {
        Updates.Phase.Available -> "Vera ${offer.latestVersion} is ready"
        Updates.Phase.NeedsPermission -> "Allow app installs"
        is Updates.Phase.Downloading -> "Downloading update"
        Updates.Phase.Verifying -> "Verifying update"
        Updates.Phase.Installing -> "Installing update"
        is Updates.Phase.Failed -> "Update didn't finish"
    }

    val sizeLabel = remember(offer.sizeBytes) { if (offer.sizeBytes > 0L) formatUpdateBytes(offer.sizeBytes) else "" }
    val parsedNotes = remember(offer.notes) { parseReleaseNotes(offer.notes) }
    val compactAvailable = phase is Updates.Phase.Available && parsedNotes.lines.isEmpty()
    val releaseUrl = offer.releasePageUrl?.takeIf { Updates.isAllowedUpdateUrl(it) }
    val badgeShape = RoundedCornerShape(VeraRadius.Small)

    val phaseBodyState: PhaseBodyState = when (phase) {
        Updates.Phase.Available -> PhaseBodyState.Available
        Updates.Phase.NeedsPermission -> PhaseBodyState.NeedsPermission
        is Updates.Phase.Downloading, Updates.Phase.Verifying, Updates.Phase.Installing -> PhaseBodyState.Progress
        is Updates.Phase.Failed -> PhaseBodyState.Failed(phase.message)
    }

    Column(
        Modifier
            .fillMaxWidth()
            .navigationBarsPadding()
            .padding(horizontal = VeraSpace.gutter)
            .padding(bottom = VeraSpace.xl),
    ) {
        // Scrollable top + middle content so action buttons at the bottom are never clipped in landscape or large text
        Column(
            Modifier
                .fillMaxWidth()
                .weight(1f, fill = false)
                .verticalScroll(rememberScrollState()),
        ) {
            // Header: Lumi companion + Bricolage headline + version badge
            Row(
                Modifier.fillMaxWidth(),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(VeraSpace.lg),
            ) {
                LumiMark(
                    size = 48.dp,
                    tint = if (isFailed) Dx.Muted else VeraTokens.Ivory,
                    glintTint = if (isFailed) VeraTokens.LumiErrorAmber else VeraTokens.BrandAmber,
                    mood = when {
                        isFailed -> LumiMood.Error
                        isActive -> LumiMood.Loading
                        else -> LumiMood.Welcome
                    },
                    interactive = !isFailed,
                    still = isFailed,
                )
                Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                    Text(
                        headline,
                        color = Dx.Text,
                        style = MaterialTheme.typography.titleLarge,
                        fontWeight = FontWeight.Bold,
                        maxLines = 2,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.semantics { heading() },
                    )
                    FlowRow(
                        horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                        verticalArrangement = Arrangement.spacedBy(VeraSpace.xs),
                    ) {
                        Box(
                            Modifier
                                .align(Alignment.CenterVertically)
                                .clip(badgeShape)
                                .background(VeraTokens.ButtonRaised)
                                .border(VeraSpace.nudge, VeraTokens.BorderSubtle, badgeShape)
                                .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.xs),
                        ) {
                            Text(
                                "${offer.currentVersion} → ${offer.latestVersion}",
                                color = VeraTokens.TextSecondary,
                                style = MaterialTheme.typography.labelSmall.copy(fontFeatureSettings = "tnum"),
                                maxLines = 2,
                                overflow = TextOverflow.Ellipsis,
                            )
                        }
                        if (sizeLabel.isNotEmpty()) {
                            Text(
                                sizeLabel,
                                color = Dx.Muted,
                                style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                                maxLines = 1,
                                modifier = Modifier.align(Alignment.CenterVertically),
                            )
                        }
                    }
                }
            }

            val dividerGap = if (compactAvailable) VeraSpace.md else VeraSpace.lg
            Spacer(Modifier.height(dividerGap))
            HorizontalDivider(color = VeraTokens.Hairline, thickness = 1.dp)
            Spacer(Modifier.height(dividerGap))

            // Phase body — each outgoing state carries its own data so transitions never flash fallback text.
            AnimatedContent(
                targetState = phaseBodyState,
                transitionSpec = {
                    val dur = if (calm) VeraMotion.Dur.Calm else VeraMotion.Dur.Ui
                    // The old text leaves before the new text arrives, so the two never overlap.
                    fadeIn(tween(dur, delayMillis = VeraMotion.Dur.Exit)) togetherWith fadeOut(tween(VeraMotion.Dur.Exit))
                },
                label = "updatePhaseBody",
            ) { bodyState ->
                when (bodyState) {
                    PhaseBodyState.Available -> {
                        Column(
                            Modifier.fillMaxWidth(),
                            verticalArrangement = Arrangement.spacedBy(noteListSpacing(parsedNotes.lines)),
                        ) {
                            if (parsedNotes.lines.isNotEmpty()) {
                                parsedNotes.lines.forEachIndexed { index, line -> ReleaseNoteRow(line, isFirst = index == 0) }
                            } else {
                                Text(
                                    "Includes the latest fixes and improvements.",
                                    color = VeraTokens.TextSecondary,
                                    style = MaterialTheme.typography.bodyMedium,
                                )
                            }
                            if (releaseUrl != null && (parsedNotes.lines.isEmpty() || parsedNotes.truncated)) {
                                Box(
                                    Modifier
                                        .heightIn(min = VeraSize.touch)
                                        .veraPress(0.96f)
                                        .clickable(
                                            role = Role.Button,
                                            interactionSource = remember { MutableInteractionSource() },
                                            indication = null,
                                        ) {
                                            VeraHaptics.tick(view)
                                            if (!onOpenReleasePage(releaseUrl)) noBrowserNotice = true
                                        },
                                    contentAlignment = Alignment.CenterStart,
                                ) {
                                    Text(
                                        if (parsedNotes.truncated) "Read full release notes" else "View release notes",
                                        color = Dx.Text,
                                        style = MaterialTheme.typography.bodySmall.copy(
                                            textDecoration = TextDecoration.Underline,
                                        ),
                                        fontWeight = FontWeight.Medium,
                                    )
                                }
                            }
                        }
                    }
                    PhaseBodyState.NeedsPermission -> {
                        Text(
                            "Android needs permission to install updates from Vera. Turn it on in Settings, then come back and the download will start on its own.",
                            color = VeraTokens.TextSecondary,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                    PhaseBodyState.Progress -> {
                        val activePhase = if (isActive) phase else lastProgressPhase
                        if (activePhase != null) {
                            UpdateProgressSection(phase = activePhase, calm = calm)
                        }
                    }
                    is PhaseBodyState.Failed -> {
                        Text(
                            bodyState.message,
                            color = VeraTokens.TextSecondary,
                            style = MaterialTheme.typography.bodyMedium,
                        )
                    }
                }
            }

            if (noBrowserNotice) {
                Spacer(Modifier.height(VeraSpace.sm))
                Text(
                    "There's no web browser on this device to open the download page.",
                    color = VeraTokens.LumiErrorAmber,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
        }

        val actionsGap = when {
            compactAvailable && releaseUrl != null -> VeraSpace.md
            compactAvailable -> VeraSpace.lg
            else -> VeraSpace.xl
        }
        Spacer(Modifier.height(actionsGap))

        // Pinned actions (always reachable regardless of viewport height or font scale)
        when (phase) {
            Updates.Phase.Available -> {
                VeraButton(
                    label = "Update now",
                    icon = VeraUiIcons.Download,
                    primary = true,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = onUpdate,
                )
                Spacer(Modifier.height(VeraSpace.sm))
                VeraButton(
                    label = "Not now",
                    icon = null,
                    primary = false,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = onDismiss,
                )
                Spacer(Modifier.height(VeraSpace.xs))
                Box(
                    Modifier
                        .fillMaxWidth()
                        .height(VeraSize.touch)
                        .veraPress(0.96f)
                        .clickable(
                            role = Role.Button,
                            interactionSource = remember { MutableInteractionSource() },
                            indication = null,
                        ) {
                            VeraHaptics.tick(view)
                            onSkip()
                        },
                    contentAlignment = Alignment.Center,
                ) {
                    Text(
                        "Skip this version",
                        color = Dx.Muted,
                        style = MaterialTheme.typography.bodySmall,
                        fontWeight = FontWeight.Medium,
                    )
                }
            }
            Updates.Phase.NeedsPermission -> {
                VeraButton(
                    label = "Open Settings",
                    icon = VeraUiIcons.Settings,
                    primary = true,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = onOpenSettings,
                )
                Spacer(Modifier.height(VeraSpace.sm))
                VeraButton(
                    label = "Not now",
                    icon = null,
                    primary = false,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = onDismiss,
                )
            }
            is Updates.Phase.Downloading, Updates.Phase.Verifying -> {
                VeraButton(
                    label = "Hide",
                    icon = null,
                    primary = false,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = onDismiss,
                )
            }
            Updates.Phase.Installing -> {
                VeraButton(
                    label = "Hide",
                    icon = null,
                    primary = false,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = onDismiss,
                )
                if (offer.installResumed || installCancelGraceElapsed) {
                    Spacer(Modifier.height(VeraSpace.xs))
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .height(VeraSize.touch)
                            .veraPress(0.96f)
                            .clickable(
                                role = Role.Button,
                                interactionSource = remember { MutableInteractionSource() },
                                indication = null,
                            ) {
                                VeraHaptics.tick(view)
                                onCancelInstall()
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            "Cancel install",
                            color = Dx.Muted,
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                }
            }
            is Updates.Phase.Failed -> {
                VeraButton(
                    label = "Try again",
                    icon = VeraUiIcons.Refresh,
                    primary = true,
                    modifier = Modifier.fillMaxWidth(),
                    onClick = onUpdate,
                )
                if (releaseUrl != null) {
                    Spacer(Modifier.height(VeraSpace.sm))
                    VeraButton(
                        label = "Download in browser",
                        icon = VeraUiIcons.OpenInNew,
                        primary = false,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = {
                            if (!onOpenReleasePage(releaseUrl)) noBrowserNotice = true
                        },
                    )
                    Spacer(Modifier.height(VeraSpace.xs))
                    Box(
                        Modifier
                            .fillMaxWidth()
                            .height(VeraSize.touch)
                            .veraPress(0.96f)
                            .clickable(
                                role = Role.Button,
                                interactionSource = remember { MutableInteractionSource() },
                                indication = null,
                            ) {
                                VeraHaptics.tick(view)
                                onDismiss()
                            },
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(
                            "Not now",
                            color = Dx.Muted,
                            style = MaterialTheme.typography.bodySmall,
                            fontWeight = FontWeight.Medium,
                        )
                    }
                } else {
                    Spacer(Modifier.height(VeraSpace.sm))
                    VeraButton(
                        label = "Not now",
                        icon = null,
                        primary = false,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = onDismiss,
                    )
                }
            }
        }
    }
}

@Composable
private fun UpdateProgressSection(phase: Updates.Phase, calm: Boolean) {
    val barShape = RoundedCornerShape(VeraRadius.Micro)
    Column(Modifier.fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
        when (phase) {
            is Updates.Phase.Downloading -> {
                val hasTotal = phase.totalBytes > 0L
                val progressText = formatDownloadProgressText(phase.downloadedBytes, phase.totalBytes)
                if (hasTotal) {
                    val target = (phase.downloadedBytes.toFloat() / phase.totalBytes.toFloat()).coerceIn(0f, 1f)
                    val animated by animateFloatAsState(
                        targetValue = target,
                        animationSpec = if (calm) snap() else tween(VeraMotion.Dur.Ui),
                        label = "updateDownloadProgress",
                    )
                    LinearProgressIndicator(
                        progress = { animated },
                        modifier = Modifier.fillMaxWidth().height(6.dp).clip(barShape),
                        color = VeraTokens.BrandAmber,
                        trackColor = VeraTokens.ButtonRaised,
                        drawStopIndicator = {},
                    )
                    val pct = (target * 100f).toInt().coerceIn(0, 100)
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        Text(
                            progressText,
                            color = VeraTokens.TextSecondary,
                            style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                        )
                        Text(
                            "$pct%",
                            color = Dx.Text,
                            style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                            fontWeight = FontWeight.SemiBold,
                        )
                    }
                } else {
                    UpdateIndeterminateBar(calm = calm, barShape = barShape)
                    Text(
                        progressText,
                        color = VeraTokens.TextSecondary,
                        style = MaterialTheme.typography.bodySmall.copy(fontFeatureSettings = "tnum"),
                    )
                }
            }
            Updates.Phase.Verifying -> {
                UpdateIndeterminateBar(calm = calm, barShape = barShape)
                Text(
                    "Checking the download…",
                    color = VeraTokens.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Updates.Phase.Installing -> {
                val context = LocalContext.current
                val notifyReady = remember(context, phase) { Phone.canPostUpdateNotifications(context) }
                UpdateIndeterminateBar(calm = calm, barShape = barShape)
                Text(
                    if (notifyReady) {
                        "Vera will close to install the update, then notify you when it's ready to reopen."
                    } else {
                        "Vera will close to install the update. Reopen it from your home screen when it finishes."
                    },
                    color = VeraTokens.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            else -> Unit
        }
    }
}

@Composable
private fun UpdateIndeterminateBar(calm: Boolean, barShape: RoundedCornerShape) {
    if (calm) {
        LinearProgressIndicator(
            progress = { 0.35f },
            modifier = Modifier.fillMaxWidth().height(6.dp).clip(barShape),
            color = VeraTokens.BrandAmber,
            trackColor = VeraTokens.ButtonRaised,
            drawStopIndicator = {},
        )
    } else {
        LinearProgressIndicator(
            modifier = Modifier.fillMaxWidth().height(6.dp).clip(barShape),
            color = VeraTokens.BrandAmber,
            trackColor = VeraTokens.ButtonRaised,
        )
    }
}
