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
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.flow.update
import java.util.Locale

/**
 * State holder for the phone's in-app update sheet.
 * [Updates] feeds release metadata and live download/verification phases here; [VeraUpdateHost]
 * renders the bottom sheet in [com.notdxbi.dxbi.tv.phone.PhoneApp].
 */
object VeraUpdatePrompt {
    data class Offer(
        val currentVersion: String,
        val latestVersion: String,
        val sizeBytes: Long,
        val notes: String?,
        val releasePageUrl: String? = null,
        val phase: Updates.Phase = Updates.Phase.Available,
        val visible: Boolean = true,
        val installResumed: Boolean = false,
    )

    private val _offer = MutableStateFlow<Offer?>(null)
    val offer: StateFlow<Offer?> = _offer.asStateFlow()

    /** Non-null when an unskipped newer version is known, so Profile and the tab bar can show a badge. */
    private val _availableVersion = MutableStateFlow<String?>(null)
    val availableVersion: StateFlow<String?> = _availableVersion.asStateFlow()

    /** One-shot version string queued when Vera launches right after finishing an in-app update. */
    private val _justUpdatedVersion = MutableStateFlow<String?>(null)
    val justUpdatedVersion: StateFlow<String?> = _justUpdatedVersion.asStateFlow()

    /** This version's notes, waiting for (or on) the What's new sheet; [onScreen] saves that this device saw them */
    internal data class WhatsNew(val version: String, val notes: String, val onScreen: () -> Unit)

    private val _whatsNew = MutableStateFlow<WhatsNew?>(null)
    internal val whatsNew: StateFlow<WhatsNew?> = _whatsNew.asStateFlow()

    internal fun showWhatsNew(whatsNew: WhatsNew) {
        _whatsNew.value = whatsNew
    }

    internal fun closeWhatsNew() {
        _whatsNew.value = null
    }

    fun setAvailableVersion(version: String?) {
        _availableVersion.value = version?.takeIf { it.isNotBlank() }
    }

    fun setJustUpdated(version: String) {
        if (version.isNotBlank()) _justUpdatedVersion.value = version
    }

    fun consumeJustUpdated(): String? {
        val v = _justUpdatedVersion.value ?: return null
        _justUpdatedVersion.value = null
        return v
    }

    fun show(
        currentVersion: String,
        latestVersion: String,
        sizeBytes: Long,
        notes: String?,
        releasePageUrl: String? = null,
    ) {
        _offer.value = Offer(
            currentVersion = currentVersion,
            latestVersion = latestVersion,
            sizeBytes = sizeBytes,
            notes = notes,
            releasePageUrl = releasePageUrl,
            phase = Updates.Phase.Available,
            visible = true,
            installResumed = false,
        )
    }

    fun updatePhase(phase: Updates.Phase) {
        _offer.update { current ->
            if (current == null) return@update null
            val shouldReveal = phase is Updates.Phase.Failed ||
                phase is Updates.Phase.NeedsPermission ||
                (phase is Updates.Phase.Available && current.phase is Updates.Phase.Installing)
            current.copy(
                phase = phase,
                visible = if (shouldReveal) true else current.visible,
                installResumed = if (phase is Updates.Phase.Installing && current.phase is Updates.Phase.Installing) {
                    current.installResumed
                } else {
                    false
                },
            )
        }
    }

    fun setInstallResumed(resumed: Boolean) {
        _offer.update { current ->
            if (current == null || current.phase !is Updates.Phase.Installing) current
            else current.copy(installResumed = resumed)
        }
    }

    fun isShowingInstalling(): Boolean =
        _offer.value?.let { it.visible && it.phase is Updates.Phase.Installing } == true

    /** Re-opens a hidden sheet (for example when the viewer taps Check for updates while downloading). */
    fun reopen(): Boolean {
        var reopened = false
        _offer.update { current ->
            if (current == null) {
                reopened = false
                null
            } else {
                reopened = true
                current.copy(visible = true)
            }
        }
        return reopened
    }

    /** Hides the sheet. Keeps state alive if a download/install is active so progress can resume on reopen. */
    fun dismiss() {
        var cleared = false
        _offer.update { current ->
            if (current == null) {
                cleared = false
                return@update null
            }
            val active = current.phase is Updates.Phase.Downloading ||
                current.phase is Updates.Phase.Verifying ||
                current.phase is Updates.Phase.Installing
            if (active) {
                cleared = false
                current.copy(visible = false)
            } else {
                cleared = true
                null
            }
        }
        if (cleared) Updates.dismissOffer()
    }

    fun clear() {
        _offer.value = null
    }

    internal fun clearAllForTest() {
        _offer.value = null
        _availableVersion.value = null
        _justUpdatedVersion.value = null
        _whatsNew.value = null
    }
}

/** Parsed line of GitHub release notes for native darkroom rendering. */
internal sealed class ReleaseNoteLine {
    data class Heading(val text: String) : ReleaseNoteLine()
    data class Item(val title: String, val body: String) : ReleaseNoteLine()
    data class Bullet(val text: String) : ReleaseNoteLine()
    data class Paragraph(val text: String) : ReleaseNoteLine()
}

internal data class ParsedReleaseNotes(
    val lines: List<ReleaseNoteLine>,
    val truncated: Boolean,
)

private val MARKDOWN_LINK_RE = Regex("""\[([^\]]+)]\([^)]+\)""")
private val HEADING_PREFIX_RE = Regex("""^#{1,6}\s+""")
private val BULLET_PREFIX_RE = Regex("""^(?:[-*+]\s+|\d+\.\s+)""")
private val TITLED_BULLET_RE = Regex("""^\*\*([^*]+)\*\*\s*(?:[—–:]|--)\s*(.+)$""")
private val CODE_TICK_RE = Regex("""`([^`]+)`""")

/**
 * Parses markdown release notes into clean headings, titled items, bullets, and paragraphs,
 * stripping raw markdown links and backticks while preserving **bold** markers for inline styling.
 */
internal fun parseReleaseNotes(raw: String?, maxLines: Int = 120): ParsedReleaseNotes {
    if (raw.isNullOrBlank()) return ParsedReleaseNotes(emptyList(), truncated = false)
    val out = mutableListOf<ReleaseNoteLine>()
    var truncated = false
    for (rawLine in raw.replace("\r\n", "\n").lineSequence()) {
        val trimmed = rawLine.trim()
        if (trimmed.isEmpty() || trimmed == "---" || trimmed == "***") continue
        val cleaned = trimmed
            .replace(MARKDOWN_LINK_RE, "$1")
            .replace(CODE_TICK_RE, "$1")
            .trim()
        if (cleaned.isEmpty()) continue
        val parsed = when {
            HEADING_PREFIX_RE.containsMatchIn(cleaned) -> {
                val text = cleaned.replaceFirst(HEADING_PREFIX_RE, "").trim()
                if (text.isNotEmpty()) ReleaseNoteLine.Heading(text) else null
            }
            BULLET_PREFIX_RE.containsMatchIn(cleaned) -> {
                val text = cleaned.replaceFirst(BULLET_PREFIX_RE, "").trim()
                if (text.isEmpty()) {
                    null
                } else {
                    val titled = TITLED_BULLET_RE.matchEntire(text)
                    val title = titled?.groupValues?.get(1)?.trim().orEmpty()
                    val body = titled?.groupValues?.get(2)?.trim().orEmpty()
                    if (title.isNotEmpty() && body.isNotEmpty()) {
                        ReleaseNoteLine.Item(title, body)
                    } else {
                        ReleaseNoteLine.Bullet(text)
                    }
                }
            }
            else -> ReleaseNoteLine.Paragraph(cleaned)
        } ?: continue
        if (out.size >= maxLines) {
            truncated = true
            break
        }
        out.add(parsed)
    }
    return ParsedReleaseNotes(out, truncated)
}

internal fun formatUpdateBytes(bytes: Long): String {
    if (bytes < 0L) return ""
    val kb = bytes / 1024.0
    if (kb < 1024.0) return String.format(Locale.US, "%.0f KB", kb)
    val mb = kb / 1024.0
    return String.format(Locale.US, "%.1f MB", mb)
}

internal fun formatDownloadProgressText(downloadedBytes: Long, totalBytes: Long): String {
    val safeDown = downloadedBytes.coerceAtLeast(0L)
    if (totalBytes > 0L) {
        return "${formatUpdateBytes(safeDown)} of ${formatUpdateBytes(totalBytes)}"
    }
    return if (safeDown > 0L) "Downloaded ${formatUpdateBytes(safeDown)}…" else "Starting download…"
}

internal fun tryOpenReleasePage(
    url: String,
    isAllowed: (String) -> Boolean = Updates::isAllowedUpdateUrl,
    launch: (String) -> Unit,
): Boolean {
    if (!isAllowed(url)) return false
    return try {
        launch(url)
        true
    } catch (_: Exception) {
        false
    }
}

private sealed interface PhaseBodyState {
    data object Available : PhaseBodyState
    data object NeedsPermission : PhaseBodyState
    data object Progress : PhaseBodyState
    data class Failed(val message: String) : PhaseBodyState
}

internal fun shouldShowUpdateSheet(
    offer: VeraUpdatePrompt.Offer?,
    playbackCurtainShowing: Boolean,
    launchIntroHolding: Boolean,
    activityFinishing: Boolean,
    profilePickerWaiting: Boolean = false,
): Boolean = offer != null &&
    offer.visible &&
    sheetsMayShow(playbackCurtainShowing, launchIntroHolding, activityFinishing, profilePickerWaiting)

/** Nothing of Vera's own is on top: the launch intro, Who's watching or a title about to play */
internal fun sheetsMayShow(
    playbackCurtainShowing: Boolean,
    launchIntroHolding: Boolean,
    activityFinishing: Boolean,
    profilePickerWaiting: Boolean,
): Boolean = !playbackCurtainShowing &&
    !launchIntroHolding &&
    !profilePickerWaiting &&
    !activityFinishing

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
    else -> VeraSpace.md
}

/** One heading, titled item, bullet or paragraph of release notes, as the update offer and the What's new sheet show them */
@Composable
private fun ReleaseNoteRow(line: ReleaseNoteLine) {
    when (line) {
        is ReleaseNoteLine.Heading -> {
            Text(
                line.text,
                color = Dx.Text,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
                modifier = Modifier.padding(top = VeraSpace.xs),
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
                notes.lines.forEach { ReleaseNoteRow(it) }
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
                                parsedNotes.lines.forEach { ReleaseNoteRow(it) }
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
