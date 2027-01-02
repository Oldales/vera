package com.notdxbi.dxbi.tv.phone.ui.shared

import com.notdxbi.dxbi.tv.Updates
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

    /** What "Check for updates" on Profile is doing, or what it found: its own row says it, so no notice covers that row */
    enum class CheckState { Looking, Latest, Failed }
    data class Check(val state: CheckState, val words: String)
    private val _check = MutableStateFlow<Check?>(null)
    val check: StateFlow<Check?> = _check.asStateFlow()

    fun checked(state: CheckState, words: String) { _check.value = Check(state, words) }

    /** It's over with nothing for the row to say (an update was found, and its sheet is open) */
    fun checkOver() { _check.update { it?.takeIf { c -> c.state != CheckState.Looking } } }

    /** The page with the row is gone: an old answer isn't there when it comes back. A look still under way is */
    fun checkSeen() { _check.update { it?.takeIf { c -> c.state == CheckState.Looking } } }

    /** What the row shows of [check], in its line and its sign: "You have the latest" is over once an update is known */
    fun checkShown(check: Check?, available: String?): Check? = check?.takeIf { available == null || it.state != CheckState.Latest }

    /** The row's line: a known update stays there, unless a new look is under way or just failed */
    fun checkNote(check: Check?, available: String?): String =
        checkShown(check, available)?.words ?: available?.let { "Vera $it is ready — tap to update" } ?: "Look for a new Vera now"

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
