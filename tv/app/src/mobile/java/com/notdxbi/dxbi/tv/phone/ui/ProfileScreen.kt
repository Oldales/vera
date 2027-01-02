package com.notdxbi.dxbi.tv.phone.ui

import androidx.compose.animation.Crossfade
import androidx.compose.animation.core.tween
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.veraFade
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import android.content.Intent
import android.net.Uri
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.ui.draw.clip
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import org.json.JSONObject
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.Stremio
import kotlinx.coroutines.launch
import com.notdxbi.dxbi.tv.phone.ui.detail.RatingGallery
import com.notdxbi.dxbi.tv.phone.ui.settings.PinDialog
import com.notdxbi.dxbi.tv.phone.ui.settings.VERA_SUPPORT_URL
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraShareParts
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiCompanion
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMark
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUpdatePrompt
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

// ---------------------------------------------------------------------------------------------------
// Profile: the account, its lists, and settings

@Composable
fun ProfileScreen(
    stremio: Stremio,
    onAddons: () -> Unit,
    onDownloads: () -> Unit,
    onSettings: () -> Unit,
    onStats: () -> Unit,
    onShare: () -> Unit = {},
    onSetup: () -> Unit = {},
) {
    val account by stremio.account.collectAsState()
    var reporting by rememberSaveable { mutableStateOf(false) }
    // Vera: signing out of the whole account asks first
    var veraSignOut by rememberSaveable { mutableStateOf(false) }
    val signOutContext = LocalContext.current
    if (veraSignOut) VeraDialog(
        title = "Sign out?",
        onDismiss = { veraSignOut = false },
        confirmLabel = "Sign out",
        onConfirm = {
            veraSignOut = false
            com.notdxbi.dxbi.tv.phone.ui.settings.VeraSetupStore.clearPending(signOutContext)
            stremio.signOut()
        },
        confirmColor = VeraTokens.Destructive,
    ) { Text("This signs the whole Stremio account out of this phone, every profile. Downloads stay.") }
    // Vera: on a kids profile, Addons, Customise Home and the settings need the parental PIN (as Settings
    // and Addons do on the computer); once given, they stay open until the viewer changes
    val veraScope = rememberCoroutineScope()
    val veraToast = LocalContext.current
    var veraThen by remember { mutableStateOf<(() -> Unit)?>(null) }
    fun veraGate(go: () -> Unit) {
        veraScope.launch {
            when (stremio.veraLocked()) {
                null -> VeraNotice.say(veraToast, "Vera isn't ready yet. Try again in a moment.")
                false -> go()
                true -> if (stremio.veraUnlock(null)?.optBoolean("ok") == true) go() else veraThen = go
            }
        }
    }
    // (a wrong PIN keeps the dialog open with a red line under the field, not a toast behind its scrim)
    var veraPinWrong by remember { mutableStateOf<String?>(null) }
    veraThen?.let { go ->
        PinDialog("Settings and Addons need the parental PIN.", error = veraPinWrong, onCancel = { veraThen = null; veraPinWrong = null }) { pin ->
            veraPinWrong = null
            veraScope.launch {
                val r = stremio.veraUnlock(pin)
                val lockout = com.notdxbi.dxbi.tv.phone.ui.settings.veraPinLockoutMessage(r)
                if (r?.optBoolean("ok") == true) { veraThen = null; go() }
                else if (lockout != null) veraPinWrong = lockout
                else veraPinWrong = "That isn't the parental PIN."
            }
        }
    }
    if (reporting) ReportDialog(stremio) { reporting = false }
    // Vera: Profile tapped again in the tab bar: back to the top
    val veraTop = androidx.compose.foundation.lazy.rememberLazyListState()
    val veraFade = remember { androidx.compose.animation.core.Animatable(1f) }
    val veraCalmTop = com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm.current()
    com.notdxbi.dxbi.tv.phone.ui.shared.VeraTabTop.Follow("profile") { com.notdxbi.dxbi.tv.phone.ui.shared.VeraGlide.list(veraTop, veraCalmTop, veraFade) }
    // (main quest phase 4: Profile always opens at the top, whatever scroll the tab kept from last time)
    LaunchedEffect(Unit) { veraTop.scrollToItem(0) }
    LazyColumn(
        state = veraTop,
        modifier = Modifier.fillMaxSize().veraFade(veraFade).then(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal)),
        contentPadding = PaddingValues(bottom = VeraSpace.xxl + LocalBarSpace.current),
    ) {
        item {
            Column(Modifier.fillMaxWidth().padding(top = VeraSpace.xxl, bottom = VeraSpace.xl), horizontalAlignment = Alignment.CenterHorizontally) {
                com.notdxbi.dxbi.tv.phone.ui.settings.VeraProfileHeader(stremio, signedIn = account?.signedIn == true) // Vera
            }
        }
        // (an empty My List was a heading over a blank gap: it shows once something's in it)
        // (Vera: My List is Library's, not a shelf here too)
        // (main quest phase 4: the rows sit under Settings' own headings, Watching / App / Help / Account)
        item {
            Column {
                com.notdxbi.dxbi.tv.phone.ui.settings.GroupHeading("Watching", first = true)
                Line(VeraUiIcons.Download, "Downloads", "Films and episodes saved to watch offline", onClick = { veraGate(onDownloads) })
                Line(VeraUiIcons.BarChart, "Your stats", "How long you've watched, what and when", onClick = onStats)
                com.notdxbi.dxbi.tv.phone.ui.settings.GroupHeading("App", first = false)
                Line(VeraUiIcons.Settings, "Settings", "Look, Home, streams, player, subtitles and more", onClick = { veraGate(onSettings) })
                Line(VeraUiIcons.AddonsOff, "Addons", "Add, remove and order your addons", onClick = { veraGate(onAddons) })
                // Vera (REV 123): Share your setup (VeraShare.kt); its note comes from the page's last answer
                if (account?.signedIn == true) {
                    val veraShareNote by stremio.veraShareNote.collectAsState()
                    Line(VeraShareParts.GroupAdd, "Share your setup", veraShareNote ?: "Give someone your addons and Home, or use their code",
                        badge = "New", onClick = { veraGate(onShare) })
                }
                val veraContext = LocalContext.current
                val availableUpdate by VeraUpdatePrompt.availableVersion.collectAsState()
                com.notdxbi.dxbi.tv.phone.ui.settings.GroupHeading("Help", first = false)
                Line(VeraUiIcons.Tune, "Setup guide", "Addons, profiles, database keys and Lumi", onClick = { veraGate(onSetup) })
                // (the row itself says how the look goes: a notice would cover it)
                val updateCheck by VeraUpdatePrompt.check.collectAsState()
                androidx.lifecycle.compose.LifecycleStartEffect(Unit) { onStopOrDispose { VeraUpdatePrompt.checkSeen() } }
                Line(
                    VeraUiIcons.Refresh,
                    "Check for updates",
                    VeraUpdatePrompt.checkNote(updateCheck, availableUpdate),
                    badge = if (availableUpdate != null) "Update" else null,
                    state = VeraUpdatePrompt.checkShown(updateCheck, availableUpdate)?.state,
                ) {
                    if (updateCheck?.state != VeraUpdatePrompt.CheckState.Looking)
                        (veraContext as? com.notdxbi.dxbi.tv.MainActivity)?.let { com.notdxbi.dxbi.tv.Updates.checkApp(it, veraAsked = true, inRow = true) }
                }
                Line(VeraUiIcons.BugReport, "Report a problem", "Send a note and recent errors to your configured sync server") { reporting = true }
                com.notdxbi.dxbi.tv.phone.ui.settings.GroupHeading("Account", first = false)
                // (on a kids profile, signing out needs the parental PIN: it would undo the kids rules)
                if (account?.signedIn == true) { Line(VeraUiIcons.SignOut, "Sign out", "The whole Stremio account, every profile") { veraGate { veraSignOut = true } } }
                // (a guest's Sign in only shows the sign-in screen: nothing is cleared until a sign-in works)
                else Line(VeraUiIcons.SignOut, "Sign in", "Your library, progress and addons on every device") { veraGate { stremio.guestSignIn() } }
            }
        }
        item(key = "support") {
            // (it opens the browser: on a kids profile it needs the parental PIN, as it did inside Settings)
            SupportVeraButton(gate = { veraGate(it) })
        }
    }
}

/** Centered outlined button at the bottom of Profile with a little Lumi; opens Ko-fi in the browser. */
@Composable
private fun SupportVeraButton(gate: (() -> Unit) -> Unit) {
    val context = LocalContext.current
    val view = androidx.compose.ui.platform.LocalView.current
    val shape = RoundedCornerShape(VeraRadius.Control)
    Box(
        Modifier
            .fillMaxWidth()
            .padding(top = VeraSpace.xl, bottom = VeraSpace.sm),
        contentAlignment = Alignment.Center,
    ) {
        Row(
            Modifier
                .heightIn(min = VeraSize.touch)
                .veraPress(0.96f)
                .clip(shape)
                .background(VeraTokens.Surface1)
                .border(1.25.dp, VeraTokens.BorderStrong, shape)
                .clickable(
                    role = androidx.compose.ui.semantics.Role.Button,
                    onClickLabel = "Open Ko-fi in browser",
                ) {
                    VeraHaptics.tick(view)
                    gate {
                        try {
                            context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(VERA_SUPPORT_URL)))
                        } catch (_: android.content.ActivityNotFoundException) {
                            VeraNotice.say(context, "No browser found to open Ko-fi.")
                        }
                    }
                }
                .padding(horizontal = VeraSpace.xl, vertical = VeraSpace.md),
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
        ) {
            LumiMark(size = 24.dp, interactive = false)
            Text(
                "Support Vera",
                color = Dx.Text,
                style = MaterialTheme.typography.titleSmall,
                fontWeight = FontWeight.SemiBold,
            )
        }
    }
}

/** Report a problem: what went wrong, sent with dx.bi's own report (as on the desktop and TV) */
@Composable
private fun ReportDialog(stremio: Stremio, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var text by rememberSaveable { mutableStateOf("") }
    var sending by remember { mutableStateOf(false) }
    var code by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var preview by remember { mutableStateOf<JSONObject?>(null) }
    // (this dialog's draft: previewing again after Edit note keeps it, round 6 review)
    var veraDraftId by remember { mutableStateOf("") }
    // (VeraDialog's look, but its own buttons: "Edit note" goes back while a tap outside closes, and both
    // buttons wait while sending, which VeraDialog's one onDismiss can't do)
    AlertDialog(
        onDismissRequest = { if (!sending) onClose() },
        containerColor = Dx.Surface,
        titleContentColor = Dx.Text,
        textContentColor = VeraTokens.TextSecondary,
        shape = RoundedCornerShape(VeraRadius.Sheet),
        title = {
            Text(
                if (code != null) "Report sent" else if (preview != null) "Preview report" else "Report a problem",
                color = Dx.Text, fontWeight = FontWeight.SemiBold,
            )
        },
        text = {
            Column {
                if (code != null) {
                    Text("Thanks! Your report code is $code.\nSent to your configured sync server with the details of what happened.", color = Dx.Text)
                } else {
                    Text("What went wrong, and what were you doing?", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                    Spacer(Modifier.height(VeraSpace.md))
                    val draft = preview
                    if (draft == null) {
                        OutlinedTextField(value = text, onValueChange = { text = it.take(1500) }, enabled = !sending,
                            minLines = 4, maxLines = 8, modifier = Modifier.fillMaxWidth())
                        Text("Don't include passwords or keys. Sent to your configured sync server if remote logging is enabled.", color = Dx.Muted)
                    } else Column(Modifier.heightIn(max = 240.dp).verticalScroll(rememberScrollState())) {
                        Text("Note to send: " + draft.optString("note").ifEmpty { "(empty)" })
                        Spacer(Modifier.height(VeraSpace.sm))
                        Text("Also sent: " + draft.optString("context"), color = Dx.Muted)
                    }
                    problem?.let { Text(it, color = VeraTokens.DestructiveSoft, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.sm)) }
                }
            }
        },
        confirmButton = {
            if (code != null) TextButton(modifier = Modifier.veraPress(0.95f), onClick = onClose) { Text("OK", color = VeraTokens.Ivory, fontWeight = FontWeight.SemiBold) }
            else TextButton(modifier = Modifier.veraPress(0.95f, enabled = !sending), enabled = !sending, onClick = {
                sending = true
                problem = null
                scope.launch {
                    val draft = preview
                    if (draft == null) {
                        // (why it couldn't, as the page says it: "Sign in to Stremio…", round 5 review)
                        val got = stremio.veraReportPreview(text, veraDraftId)
                        val failed = got?.optString("failed").orEmpty()
                        if (got == null || failed.isNotEmpty()) problem = failed.ifEmpty { "Couldn't preview the report." }
                        else { preview = got; veraDraftId = got.optString("draftId") }
                    } else stremio.report(text, draft.optString("draftId")).onSuccess { code = it }
                        .onFailure { problem = it.message ?: "Couldn't send the report. Try again in a moment." }
                    sending = false
                }
            }) {
                Text(
                    if (sending) "Working…" else if (preview == null) "Preview" else "Send report",
                    color = if (sending) Dx.Muted else VeraTokens.Ivory, fontWeight = FontWeight.SemiBold,
                )
            }
        },
        dismissButton = {
            if (code == null && preview != null) TextButton(modifier = Modifier.veraPress(0.95f, enabled = !sending), enabled = !sending, onClick = { preview = null }) { Text("Edit note", color = if (sending) Dx.Muted else Dx.Text) }
            else if (code == null) TextButton(modifier = Modifier.veraPress(0.95f, enabled = !sending), enabled = !sending, onClick = onClose) { Text("Cancel", color = if (sending) Dx.Muted else Dx.Text) }
        },
    )
}

@Composable
fun Line(icon: ImageVector, title: String, note: String?, badge: String? = null, state: VeraUpdatePrompt.CheckState? = null, onClick: () -> Unit) {
    val view = androidx.compose.ui.platform.LocalView.current
    Row(
        // (TalkBack says the row again when its line changes under a tap)
        Modifier.fillMaxWidth().then(if (state != null) Modifier.semantics { liveRegion = LiveRegionMode.Polite } else Modifier).veraPress(0.982f).clickable {
            VeraHaptics.tick(view)
            onClick()
        }.padding(horizontal = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.gutter, vertical = com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace.listRowVertical + VeraSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = Dx.Muted)
        Spacer(Modifier.width(VeraSpace.lg))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, color = Dx.Text, style = MaterialTheme.typography.titleSmall)
                // (Vera, REV 123: a new feature's tag)
                badge?.let {
                    Spacer(Modifier.width(VeraSpace.sm))
                    Text(it.uppercase(), color = VeraTokens.OnLight, style = MaterialTheme.typography.labelSmall, fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
                        modifier = Modifier.clip(RoundedCornerShape(VeraRadius.Micro)).background(VeraTokens.LightSurface).padding(horizontal = VeraSpace.sm, vertical = VeraSpace.nudge))
                }
            }
            note?.let { Text(it, color = Dx.Faint, style = MaterialTheme.typography.bodySmall) }
        }
        // (all three in the chevron's place, so nothing in the row moves)
        Crossfade(state, animationSpec = tween(VeraMotion.Dur.Ui), label = "lineState") { s ->
            Box(Modifier.size(24.dp), contentAlignment = Alignment.Center) {
                when (s) {
                    VeraUpdatePrompt.CheckState.Looking -> VeraCinemaArc(size = 18.dp, color = Dx.Muted)
                    VeraUpdatePrompt.CheckState.Latest -> Icon(VeraUiIcons.CheckCircle, contentDescription = null, tint = VeraTokens.StatusOk)
                    else -> Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = Dx.Faint)
                }
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------------
// Signing in (with a Stremio account)

/** Stremio's own reset page (stremio-web `PasswordResetModal`: `https://www.strem.io/reset-password/` + the typed email). */
internal const val STREMIO_RESET_PASSWORD = "https://www.strem.io/reset-password/"

/**
 * The page "Forgot password?" opens: Stremio's reset page for the typed email, or null when the box holds no email
 * yet (the page alone is a 404: checked 2026-12-20, as stremio-web asks for the email first too).
 * Characters outside an email's usual set are percent-encoded (UTF-8) so the address stays one path segment.
 */
internal fun veraPasswordResetUrl(email: String): String? {
    val e = email.trim()
    val at = e.indexOf('@')
    if (at <= 0 || at != e.lastIndexOf('@') || at == e.lastIndex || e.any { it.isWhitespace() }) return null
    val out = StringBuilder(STREMIO_RESET_PASSWORD)
    for (b in e.toByteArray(Charsets.UTF_8)) {
        val c = b.toInt() and 0xFF
        val ch = c.toChar()
        if (c < 0x80 && (ch.isLetterOrDigit() || ch in "@._+-")) out.append(ch)
        else out.append('%').append("0123456789ABCDEF"[c shr 4]).append("0123456789ABCDEF"[c and 0xF])
    }
    return out.toString()
}

internal const val RESET_NEEDS_EMAIL = "Type your email above first, then tap Forgot password? again."

/** Launches an external web link; returns [noBrowserMessage] if no browser activity can handle it. */
internal fun veraOpenWebLink(noBrowserMessage: String, launch: () -> Unit): String? = try {
    launch()
    null
} catch (_: android.content.ActivityNotFoundException) {
    noBrowserMessage
}

internal const val SIGN_IN_AGAIN = "Vera now runs its own copy of Stremio's web app, so please sign in once more. " +
    "Your library, progress and addons come back with your account."

@Composable
fun SignInScreen(stremio: Stremio) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var email by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    var showPassword by rememberSaveable { mutableStateOf(false) }
    var busy by rememberSaveable { mutableStateOf(false) }
    var problem by rememberSaveable { mutableStateOf<String?>(null) }
    val field = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = Dx.Text, unfocusedBorderColor = Dx.Line, focusedContainerColor = Dx.Raised, unfocusedContainerColor = Dx.Raised,
        focusedLabelColor = Dx.Muted, unfocusedLabelColor = Dx.Faint, cursorColor = Dx.Accent,
    )
    // The dev gallery is also available offline, without switching accounts or entering guest mode.
    if (com.notdxbi.dxbi.tv.BuildConfig.DEV_GALLERY && email == ":rating") {
        androidx.activity.compose.BackHandler { email = "" }
        Column(Modifier.fillMaxSize().then(VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing)) {
            RatingGallery()
        }
        return
    }
    Column(
        Modifier.fillMaxSize().then(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing).imePadding().verticalScroll(rememberScrollState()).padding(VeraSpace.xxl),
        verticalArrangement = Arrangement.Center,
    ) {
        if (LocalConfiguration.current.screenHeightDp >= 520) {
            LumiCompanion(LumiMood.Idle, size = 84.dp)
            Spacer(Modifier.height(VeraSpace.lg))
        }
        Logo(52.sp)
        Spacer(Modifier.height(VeraSpace.section))
        Text("Sign in", style = MaterialTheme.typography.headlineMedium, color = Dx.Text)
        Text("With your Stremio account: your addons, library and progress come with it.", color = Dx.Muted, style = MaterialTheme.typography.bodyMedium)
        // Vera (REV 148): signed out by the page's move to Vera's own address (Stremio.veraSignInAgain)
        if (stremio.veraSignInAgain.collectAsState().value) {
            Spacer(Modifier.height(VeraSpace.sm))
            Text(SIGN_IN_AGAIN, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium)
        }
        Spacer(Modifier.height(VeraSpace.xl))
        OutlinedTextField(email, { email = it }, label = { Text("Email") }, singleLine = true, colors = field,
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email), modifier = Modifier.fillMaxWidth())
        Spacer(Modifier.height(VeraSpace.md))
        OutlinedTextField(password, { password = it }, label = { Text("Password") }, singleLine = true, colors = field,
            visualTransformation = if (showPassword) VisualTransformation.None else PasswordVisualTransformation(),
            keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, autoCorrectEnabled = false),
            // UX audit #25: show/hide toggle (IconButton keeps the 48dp touch target)
            trailingIcon = {
                IconButton(onClick = { showPassword = !showPassword }) {
                    Icon(if (showPassword) VeraUiIcons.EyeOff else VeraUiIcons.Eye,
                        contentDescription = if (showPassword) "Hide password" else "Show password", tint = Dx.Muted)
                }
            },
            modifier = Modifier.fillMaxWidth())
        // UX audit #25: Stremio's own reset page (Vera never sees the account's password reset)
        TextButton(
            modifier = Modifier.veraPress(0.95f).align(Alignment.End),
            onClick = {
                val url = veraPasswordResetUrl(email)
                problem = if (url == null) RESET_NEEDS_EMAIL else veraOpenWebLink("No browser found to open Stremio's reset page.") {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(url)))
                }
            },
        ) {
            Text("Forgot password?", color = Dx.Muted, style = MaterialTheme.typography.bodyMedium)
        }
        // (the error colour, not the accent: red accent read under 4.5:1; UX audit #5)
        // (TalkBack reads it out as it shows: "Type your email above first…" or why sign-in failed, without leaving the button)
        problem?.let { Text(it, color = com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens.DestructiveSoft, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.md).semantics { liveRegion = LiveRegionMode.Polite }) }
        Spacer(Modifier.height(VeraSpace.xl))
        Button(
            onClick = {
                busy = true
                problem = null
                com.notdxbi.dxbi.tv.phone.ui.settings.VeraSetupStore.noteEnteredFromSignIn(context)
                scope.launch {
                    val err = stremio.signIn(email.trim(), password)
                    if (err != null) com.notdxbi.dxbi.tv.phone.ui.settings.VeraSetupStore.clearJustEntered(context)
                    problem = err
                    busy = false
                }
            },
            enabled = !busy && email.isNotBlank() && password.isNotEmpty(),
            colors = ButtonDefaults.buttonColors(containerColor = Dx.Accent, contentColor = VeraTokens.OnAccent),
            shape = RoundedCornerShape(VeraRadius.Small),
            modifier = Modifier.veraPress(0.97f, enabled = !busy && email.isNotBlank() && password.isNotEmpty()).fillMaxWidth().height(50.dp),
        ) {
            if (busy) CircularProgressIndicator(color = VeraTokens.OnAccent, modifier = Modifier.size(20.dp), strokeWidth = 2.dp)
            else Text("Sign In", style = MaterialTheme.typography.labelLarge)
        }
        Spacer(Modifier.height(VeraSpace.lg))
        TextButton(
            modifier = Modifier.veraPress(0.95f),
            onClick = {
                problem = veraOpenWebLink("No browser found to open Stremio's sign-up page.") {
                    context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse("https://www.stremio.com/register")))
                }
            },
        ) {
            Text("No account yet? Create a free Stremio account", color = Dx.Muted)
        }
        TextButton(modifier = Modifier.veraPress(0.95f, enabled = !busy), enabled = !busy, onClick = {
            busy = true
            problem = null
            com.notdxbi.dxbi.tv.phone.ui.settings.VeraSetupStore.noteEnteredFromSignIn(context)
            scope.launch {
                val err = stremio.continueAsGuest()
                if (err != null) com.notdxbi.dxbi.tv.phone.ui.settings.VeraSetupStore.clearJustEntered(context)
                problem = err
                busy = false
            }
        }) {
            Text("Continue without an account", color = Dx.Faint)
        }
    }
}
