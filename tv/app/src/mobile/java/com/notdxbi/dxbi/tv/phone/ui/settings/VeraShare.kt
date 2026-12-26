package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.ui.semantics.Role
import androidx.compose.foundation.selection.toggleable
import android.content.Intent
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.AlertDialog
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableLongStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathMeasure
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.rotate
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.graphics.vector.addPathNodes
import androidx.compose.ui.platform.LocalContext
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.OffsetMapping
import androidx.compose.ui.text.input.TransformedText
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.em
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.repeatOnLifecycle
import com.notdxbi.dxbi.tv.phone.Stremio
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import org.json.JSONArray
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.Line
import com.notdxbi.dxbi.tv.phone.ui.veraEditorialStyle
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiCompanion
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.ScreenTitle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraQrCode
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSwitch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

// ---------------------------------------------------------------------------------------------------
// Vera (REV 123): Share your setup. One account gives another its addons, and if it likes its Home and settings, with a
// code that works once for 15 minutes. Designs: the Share setup mockup (the pages and dialogs, drawn
// from the app) and its "Setting you up…" screen. The page's side is vera/share.js,
// the server's share() in vera/sync/worker.js.

/** The parts of Share your setup the screens share: icons Material's core set lacks, codes, words */
internal object VeraShareParts {
    private fun icon(name: String, path: String): ImageVector = ImageVector.Builder(name, 24.dp, 24.dp, 24f, 24f)
        .addPath(addPathNodes(path), fill = SolidColor(Color.Black)).build()

    // (Material's group_add, qr_code, qr_code_scanner and schedule)
    val GroupAdd by lazy {
        icon("GroupAdd", "M8 10H5V7H3v3H0v2h3v3h2v-3h3v-2zm10 1c1.66 0 2.99-1.34 2.99-3S19.66 5 18 5c-.32 0-.63.05-.91.14.57.81.9 1.79.9 2.86s-.34 2.04-.9 2.86c.28.09.59.14.91.14zm-5 0c1.66 0 2.99-1.34 2.99-3S14.66 5 13 5c-1.66 0-3 1.34-3 3s1.34 3 3 3zm6.62 2.16c.83.73 1.38 1.66 1.38 2.84v2h3v-2c0-1.54-2.37-2.49-4.38-2.84zM13 13c-2 0-6 1-6 3v2h12v-2c0-2-4-3-6-3z")
    }
    val QrCode by lazy {
        icon("QrCode", "M3 11h8V3H3v8zm2-6h4v4H5V5zM3 21h8v-8H3v8zm2-6h4v4H5v-4zM13 3v8h8V3h-8zm6 6h-4V5h4v4zM19 19h2v2h-2zM13 13h2v2h-2zM15 15h2v2h-2zM13 17h2v2h-2zM15 19h2v2h-2zM17 17h2v2h-2zM17 13h2v2h-2zM19 15h2v2h-2z")
    }
    val QrScanner by lazy {
        icon("QrCodeScanner", "M9.5 6.5v3h-3v-3h3M11 5H5v6h6V5zm-1.5 9.5v3h-3v-3h3M11 13H5v6h6v-6zm6.5-6.5v3h-3v-3h3M19 5h-6v6h6V5zm-6 8h1.5v1.5H13V13zm1.5 1.5H16V16h-1.5v-1.5zM16 13h1.5v1.5H16V13zm-3 3h1.5v1.5H13V16zm1.5 1.5H16V19h-1.5v-1.5zM16 16h1.5v1.5H16V16zm1.5-1.5H19V16h-1.5v-1.5zm0 3H19V19h-1.5v-1.5zM22 7h-2V4h-3V2h5v5zm0 15v-5h-2v3h-3v2h5zM2 22h5v-2H4v-3H2v5zM2 2v5h2V4h3V2H2z")
    }
    val Schedule by lazy {
        icon("Schedule", "M11.99 2C6.47 2 2 6.48 2 12s4.47 10 9.99 10C17.52 22 22 17.52 22 12S17.52 2 11.99 2zM12 20c-4.42 0-8-3.58-8-8s3.58-8 8-8 8 3.58 8 8-3.58 8-8 8zm.5-13H11v6l5.25 3.15.75-1.23-4.5-2.67z")
    }

    /** A code's letters (no I, O, 0 or 1), from anything typed, pasted or scanned: "k7p4 qx9m", "vera-share:K7P4QX9M" */
    fun code(text: String): String = text.uppercase().substringAfter("VERA-SHARE:").filter { it in "ABCDEFGHJKLMNPQRSTUVWXYZ23456789" }.take(8)
    fun shown(code: String) = if (code.length > 4) code.take(4) + " " + code.drop(4) else code

    /** A person's colour, the same each time for the same name */
    private val COLOURS = listOf("#00897B", "#F4511E", "#7E57C2", "#3949AB", "#C0CA33", "#D81B60", "#5E35B1", "#039BE5")
    fun colour(name: String) = COLOURS[Math.floorMod(name.hashCode(), COLOURS.size)]

    fun mask(email: String?): String {
        val at = email?.lastIndexOf('@') ?: -1
        return if (email != null && at > 0) email.take(1) + "••••" + email.substring(at) else ""
    }

    /** "today", "yesterday", "18 Nov" */
    fun day(at: Long): String {
        if (at <= 0) return ""
        val then = java.util.Calendar.getInstance().apply { timeInMillis = at }
        val now = java.util.Calendar.getInstance()
        val days = (startOf(now) - startOf(then)) / 86_400_000L
        return when (days) {
            0L -> "today"
            1L -> "yesterday"
            else -> java.text.SimpleDateFormat("d MMM", java.util.Locale.getDefault()).format(java.util.Date(at))
        }
    }
    private fun startOf(c: java.util.Calendar): Long = (c.clone() as java.util.Calendar).apply {
        set(java.util.Calendar.HOUR_OF_DAY, 0); set(java.util.Calendar.MINUTE, 0); set(java.util.Calendar.SECOND, 0); set(java.util.Calendar.MILLISECOND, 0)
    }.timeInMillis

    /** "just now", "2 min ago", "3 h ago", "18 Nov" */
    fun ago(at: Long, now: Long = System.currentTimeMillis()): String {
        val min = (now - at) / 60_000L
        return when {
            min < 1 -> "just now"
            min < 60 -> "$min min ago"
            min < 24 * 60 -> "${min / 60} h ago"
            else -> day(at)
        }
    }

    /** What Profile's row says: who you share with, or whose setup you get (null: the row's own words) */
    fun note(state: JSONObject): String? {
        fun names(list: JSONArray?) = (0 until (list?.length() ?: 0)).map { list!!.getJSONObject(it).optString("name").ifEmpty { "someone" } }
        val sharing = names(state.optJSONArray("links"))
        val from = names(state.optJSONArray("from"))
        return when {
            sharing.size == 1 -> "Sharing with " + sharing[0]
            sharing.size == 2 -> "Sharing with " + sharing[0] + " and " + sharing[1]
            sharing.size > 2 -> "Sharing with " + sharing[0] + ", " + sharing[1] + " and " + (sharing.size - 2) + " more"
            from.isNotEmpty() -> "You get " + from[0] + "'s setup"
            else -> null
        }
    }

    /** "addons", "addons and Home", "addons, Home and settings" */
    fun what(home: Boolean, settings: Boolean): String {
        val parts = listOf("addons") + (if (home) listOf("Home") else emptyList()) + (if (settings) listOf("settings") else emptyList())
        return if (parts.size > 2) parts.dropLast(1).joinToString(", ") + " and " + parts.last() else parts.joinToString(" and ")
    }

    // (asks again each time the screen comes back: from the code page, or the app from the background)
    @Composable
    fun OnResume(block: () -> Unit) {
        val owner = LocalLifecycleOwner.current
        DisposableEffect(owner) {
            val watch = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_RESUME) block() }
            owner.lifecycle.addObserver(watch)
            onDispose { owner.lifecycle.removeObserver(watch) }
        }
    }
}

private val Ground: Modifier @Composable get() = Modifier.fillMaxSize().then(VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing)

/** A section's heading (Settings' pages: titleSmall in Muted) */
@Composable
private fun Head(text: String, top: Int = 18) {
    Text(text, color = Dx.Muted, style = MaterialTheme.typography.titleSmall, modifier = Modifier.padding(start = Gutter, end = Gutter, top = top.dp, bottom = VeraSpace.xs))
}

/** A small note under a section, with its icon */
@Composable
private fun Note(text: String, icon: ImageVector? = null, top: Int = 6) {
    Row(Modifier.padding(start = Gutter, end = Gutter, top = top.dp)) {
        if (icon != null) {
            Icon(icon, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(16.dp))
            Spacer(Modifier.width(VeraSpace.sm))
        }
        Text(text, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
    }
}

/** A setting's row: its name and note, the switch at the end (the whole row toggles it) */
@Composable
private fun SwitchRow(title: String, note: String, checked: Boolean, enabled: Boolean = true, onChange: ((Boolean) -> Unit)?) {
    Row(
        Modifier.fillMaxWidth()
            // (one node with its label for TalkBack: the row toggles, UX audit #2)
            .then(if (onChange != null) Modifier.toggleable(checked, enabled = enabled, role = Role.Switch) { onChange(it) } else Modifier)
            .padding(horizontal = Gutter, vertical = VeraSpace.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Column(Modifier.weight(1f)) {
            Text(title, color = Dx.Text, style = MaterialTheme.typography.titleSmall)
            Text(note, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.hair))
        }
        Spacer(Modifier.width(VeraSpace.lg))
        VeraSwitch(checked = checked, enabled = enabled)
    }
}

/** The white pill (Addons' filled button) */
@Composable
private fun Pill(text: String, icon: ImageVector? = null, enabled: Boolean = true, busy: Boolean = false, modifier: Modifier = Modifier, onClick: () -> Unit) {
    val live = enabled && !busy
    val spec = if (VeraCalm.current()) snap<Color>() else VeraMotion.liquidColorSpec
    val ground by animateColorAsState(if (live || busy) VeraTokens.LightSurface else Dx.Raised, spec, label = "share pill")
    val ink by animateColorAsState(if (live || busy) VeraTokens.OnLight else Dx.Faint, spec, label = "share pill text")
    Row(
        modifier.fillMaxWidth().heightIn(min = 48.dp).veraPress(0.97f, enabled = live).clip(CircleShape).background(ground)
            .then(if (live) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.md),
        horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically,
    ) {
        if (busy) CircularProgressIndicator(color = VeraTokens.OnLight, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
        else {
            if (icon != null) { Icon(icon, contentDescription = null, tint = ink, modifier = Modifier.size(20.dp)); Spacer(Modifier.width(VeraSpace.sm)) }
            Text(text, color = ink, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold)
        }
    }
}

/** A person: their picture, name and note, a chevron */
@Composable
private fun PersonRow(name: String, note: String, onClick: (() -> Unit)?) {
    Row(
        Modifier.fillMaxWidth().then(if (onClick != null) Modifier.veraPress(0.982f).clickable(onClick = onClick) else Modifier).padding(horizontal = Gutter, vertical = VeraSpace.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        VeraRoundPicture(name, VeraShareParts.colour(name), null, null, 40.dp)
        Spacer(Modifier.width(VeraSpace.lg))
        Column(Modifier.weight(1f)) {
            Text(name, color = Dx.Text, style = MaterialTheme.typography.titleSmall)
            Text(note, color = Dx.Faint, style = MaterialTheme.typography.bodySmall)
        }
        if (onClick != null) Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = Dx.Faint)
    }
}

// ---------------------------------------------------------------------------------------------------
// Share your setup: screen-level fail-closed parental lock guard (matching VeraSettingsScreen / AddonsScreen)

@Composable
private fun VeraShareLockGuard(
    stremio: Stremio,
    title: String,
    onBack: () -> Unit,
    content: @Composable () -> Unit,
) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val activeViewer by stremio.viewer.collectAsState()
    var lockState by remember(activeViewer?.id) {
        mutableStateOf<Boolean?>(if (activeViewer?.kids == true) true else null)
    }
    var gatePinWrong by remember(activeViewer?.id) { mutableStateOf<String?>(null) }
    LaunchedEffect(activeViewer?.id, activeViewer?.kids) {
        when (stremio.veraLocked()) {
            false -> lockState = false
            true -> lockState = stremio.veraUnlock(null)?.optBoolean("ok") != true
            null -> {
                lockState = true
                VeraNotice.say(context, "Vera isn't ready yet. Try again in a moment.")
                onBack()
            }
        }
    }
    if (lockState != false) {
        Column(Ground) {
            ScreenTitle(title, onBack)
            if (lockState == null) {
                Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(color = Dx.Accent)
                }
            } else {
                PinDialog(
                    "Share your setup needs the parental PIN.",
                    error = gatePinWrong,
                    onCancel = { gatePinWrong = null; onBack() },
                ) { pin ->
                    gatePinWrong = null
                    scope.launch {
                        val r = stremio.veraUnlock(pin)
                        if (r?.optBoolean("ok") == true) lockState = false
                        else gatePinWrong = veraPinLockoutMessage(r) ?: "That isn't the parental PIN."
                    }
                }
            }
        }
        return
    }
    content()
}

// ---------------------------------------------------------------------------------------------------
// Share your setup: what they get, Make a code, who you share with (and a way in for someone who has a code)

/** Sharing choices on their way to the service: what a switch shows once the answers are in */
internal class ShareOptionTries {
    private var last = 0
    private val latest = HashMap<String, Int>()
    private val confirmed = HashMap<String, Boolean>()

    /** A choice goes out; [shown] is what the switch said before it */
    fun begin(key: String, shown: Boolean): Int {
        confirmed.getOrPut(key) { shown }
        latest[key] = ++last
        return last
    }

    /**
     * Its answer: [saved] is what the service has now, null when it failed. Returns what the switch shows, or null while
     * a newer choice is still on its way (two quick ones that both fail go back to what the service has).
     */
    fun end(key: String, id: Int, saved: Boolean?): Boolean? {
        if (saved != null) confirmed[key] = saved
        return if (latest[key] == id) confirmed.remove(key) else null
    }
}

@Composable
fun VeraShareScreen(stremio: Stremio, onBack: () -> Unit, onCode: () -> Unit, onEnter: () -> Unit) {
    VeraShareLockGuard(stremio, "Share your setup", onBack) {
        VeraShareScreenUnlocked(stremio, onBack, onCode, onEnter)
    }
}

@Composable
private fun VeraShareScreenUnlocked(stremio: Stremio, onBack: () -> Unit, onCode: () -> Unit, onEnter: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    var state by remember { mutableStateOf<JSONObject?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var asks by remember { mutableIntStateOf(0) }
    VeraShareParts.OnResume { asks++ }
    LaunchedEffect(asks) {
        if (asks == 0) return@LaunchedEffect
        val got = stremio.veraShare("State")
        when {
            got == null -> problem = "Vera isn't ready yet. Try again in a moment."
            !got.optBoolean("signedIn") -> problem = "Sign in to Stremio to share your setup."
            got.has("error") -> problem = got.optString("error")
            else -> { state = got; problem = null; stremio.veraShareNote.value = VeraShareParts.note(got) }
        }
    }
    val options = state?.optJSONObject("options")
    val optionTries = remember { ShareOptionTries() }
    fun option(key: String) = options?.optBoolean(key) == true
    fun setOption(key: String, on: Boolean) {
        val s = state ?: return
        val id = optionTries.begin(key, option(key))
        val next = JSONObject(s.toString())
        next.getJSONObject("options").put(key, on)
        state = next
        problem = null
        scope.launch {
            val result = stremio.veraShare("Options", JSONObject().put(key, on))
            val err = when {
                result == null -> "Vera couldn't confirm the new sharing options yet."
                result.has("error") -> result.optString("error")
                else -> null
            }
            if (err != null) problem = err
            val now = optionTries.end(key, id, if (err != null) null else on) ?: return@launch
            state = state?.let { cur ->
                JSONObject(cur.toString()).apply { optJSONObject("options")?.put(key, now) }
            }
        }
    }
    // (the person whose dialog is open, and whether it's asking to stop)
    var person by remember { mutableStateOf<JSONObject?>(null) }
    var stopping by remember { mutableStateOf(false) }
    var incoming by remember { mutableStateOf<JSONObject?>(null) }
    var approvingPending by remember { mutableStateOf(false) }

    Column(Ground) {
        ScreenTitle("Share your setup", onBack)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            Text("They sign in to their own Stremio account in Vera, type your code, and wait for your approval. Your setup is encrypted end-to-end.",
                color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = Gutter))
            val s = state
            if (s == null) {
                Box(Modifier.fillMaxWidth().padding(top = 48.dp), contentAlignment = Alignment.Center) {
                    if (problem == null) CircularProgressIndicator(color = Dx.Accent, strokeWidth = 2.dp, modifier = Modifier.size(28.dp))
                    else Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text(problem.orEmpty(), color = Dx.Muted, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = VeraSpace.xxxl))
                        TextButton(modifier = Modifier.veraPress(0.95f), onClick = { problem = null; asks++ }) { Text("Try again", color = Dx.Text) }
                    }
                }
                return@Column
            }
            val pending = s.optJSONObject("pending")
            if (pending != null) {
                val pm = pending.optJSONObject("member")
                val email = pm?.optString("email").orEmpty()
                val name = pm?.optString("name").orEmpty()
                val headline = if (email.isNotEmpty() && name.isNotEmpty() && email != name) "$email ($name)" else email.ifEmpty { name }.ifEmpty { "Someone" }
                val sas = pending.optString("sas")
                Head("Waiting for your approval")
                Column(
                    Modifier.padding(horizontal = Gutter).fillMaxWidth().clip(RoundedCornerShape(VeraRadius.Control))
                        .background(Dx.Surface).padding(VeraSpace.lg),
                ) {
                    Text("$headline wants to use your code", color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.SemiBold)
                    if (sas.isNotEmpty()) {
                        Text("Security code: $sas · make sure their screen shows the same 6 digits", color = Dx.Text, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = VeraSpace.xs))
                    }
                    Spacer(Modifier.height(VeraSpace.md))
                    Pill("Approve", busy = approvingPending) {
                        if (approvingPending) return@Pill
                        approvingPending = true
                        scope.launch {
                            val r = stremio.veraShare("Approve", pending.optString("code"), pm?.optString("pub").orEmpty())
                            approvingPending = false
                            if (r == null || r.has("error")) VeraNotice.say(context, r?.optString("error") ?: "Couldn't approve. Try again.")
                            asks++
                        }
                    }
                    TextButton(
                        modifier = Modifier.fillMaxWidth().veraPress(0.95f, enabled = !approvingPending),
                        enabled = !approvingPending,
                        onClick = {
                            approvingPending = true
                            scope.launch {
                                val r = stremio.veraShare("Deny", pending.optString("code"))
                                approvingPending = false
                                if (r == null || r.has("error")) VeraNotice.say(context, r?.optString("error") ?: "Couldn't decline. Try again.")
                                asks++
                            }
                        },
                    ) { Text("Deny", color = VeraTokens.Destructive, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold) }
                }
            }
            val pendingClaim = s.optJSONObject("pendingClaim")
            if (pendingClaim != null) {
                val ownerName = pendingClaim.optString("name").ifEmpty { "Someone" }
                val claimCode = VeraShareParts.shown(pendingClaim.optString("code"))
                val claimSas = pendingClaim.optString("sas")
                Head("Waiting on $ownerName")
                Note(
                    "Code $claimCode" + (if (claimSas.isNotEmpty()) " · Security code: $claimSas" else "") +
                        ". Tap Use a code and re-enter it to finish once they approve.",
                    VeraShareParts.Schedule,
                )
            }
            Head("What they get")
            val count = s.optInt("addons")
            SwitchRow("Addons", if (count == 1) "Your one HTTPS addon" else "All $count HTTPS addons, in your order", checked = true, onChange = null)
            SwitchRow("Home", if (s.optBoolean("hasHome")) "Home's rows, in your order" else "You haven't arranged Home's rows",
                option("home"), enabled = s.optBoolean("hasHome")) { setOption("home", it) }
            SwitchRow("Settings", "What Home shows, streams, skipping and episodes", option("settings")) { setOption("settings", it) }
            SwitchRow("Keep them up to date", "Your later changes reach them when their Vera opens", option("keep")) { setOption("keep", it) }
            problem?.let { Note(it) }
            Note("API keys are never shared — sync your own devices privately with Encrypted API-key sync in Settings. Addon URLs may contain embedded debrid tokens or keys — only approve people you trust, or self-host your own sync server.", VeraUiIcons.Info)
            Box(Modifier.padding(start = Gutter, end = Gutter, top = VeraSpace.lg, bottom = VeraSpace.xs)) {
                Pill("Make a code", VeraShareParts.QrCode, enabled = !approvingPending, onClick = onCode)
            }

            val links = s.optJSONArray("links") ?: JSONArray()
            if (links.length() > 0) {
                Head("Sharing with", top = 24)
                for (i in 0 until links.length()) {
                    val l = links.getJSONObject(i)
                    val note = (if (l.optBoolean("keep")) "Kept up to date" else "Copied once") + " · " +
                        (if (l.optBoolean("keep")) "since " else "") + VeraShareParts.day(l.optLong("since")) +
                        (if (l.optBoolean("keep") && !l.optBoolean("canPushHere", true)) " · updates push from pairing device" else "")
                    PersonRow(l.optString("name"), note) { person = l }
                }
            }
            val from = s.optJSONArray("from") ?: JSONArray()
            if (from.length() > 0) {
                Head("Your setup comes from", top = 24)
                for (i in 0 until from.length()) {
                    val f = from.getJSONObject(i)
                    val fromNote = when {
                        !f.optBoolean("keep") -> "You have a copy of their setup"
                        !f.optBoolean("canUpdateHere", true) -> "Updates apply from the device that accepted this code"
                        else -> "Their changes reach you when Vera opens"
                    }
                    PersonRow(f.optString("name"), fromNote) { incoming = f }
                }
            }
            Head("Got someone's code?", top = 24)
            Line(VeraShareParts.QrScanner, "Use a code", "Get someone's addons, and their Home and settings if they share them", onClick = onEnter)
            Spacer(Modifier.height(VeraSpace.xxxl))
        }
    }

    person?.let { p ->
        val who = p.optString("name")
        // Both dialogs are closed before the answer comes, so a failure is the app's snackbar
        if (stopping) VeraDialog(
            title = "Stop sharing with $who?",
            onDismiss = { stopping = false },
            confirmLabel = "Stop sharing",
            confirmColor = VeraTokens.Destructive,
            onConfirm = {
                stopping = false
                person = null
                scope.launch {
                    val r = stremio.veraShare("Stop", p.optString("id"))
                    if (r == null || r.has("error")) VeraNotice.say(context, r?.optString("error") ?: "Couldn't stop sharing. Try again.")
                    asks++
                }
            },
        ) { Text("Your addons come off $who's account the next time their Vera opens. Until then they still stream through your addons.") } else {
            var keep by remember(p) { mutableStateOf(p.optBoolean("keep")) }
            val s = state
            val gets = VeraShareParts.what(s?.optJSONObject("options")?.optBoolean("home") == true && s.optBoolean("hasHome"),
                s?.optJSONObject("options")?.optBoolean("settings") == true)
            val email = p.optString("email")
            // Not VeraDialog: here tapping outside means Done while the left button opens Stop sharing, and VeraDialog
            // gives both one action. The container, shape, text colours and button styles are VeraDialog's.
            AlertDialog(
                onDismissRequest = { person = null },
                containerColor = Dx.Surface,
                titleContentColor = Dx.Text,
                textContentColor = VeraTokens.TextSecondary,
                shape = RoundedCornerShape(VeraRadius.Sheet),
                title = { Text(who, color = Dx.Text, fontWeight = FontWeight.SemiBold) },
                text = {
                    Column {
                        Text((if (email.isNotEmpty()) "$email · " else "") + "since " + VeraShareParts.day(p.optLong("since")) + "\nGets your $gets.",
                            style = MaterialTheme.typography.bodyMedium)
                        Spacer(Modifier.height(VeraSpace.sm))
                        val pulled = p.optLong("pulled")
                        val latest = when {
                            p.optBoolean("latest") -> "Has your latest" + if (pulled > 0) " · " + VeraShareParts.ago(pulled) else ""
                            pulled > 0 -> "Last opened Vera " + VeraShareParts.ago(pulled)
                            else -> "Hasn't opened Vera since"
                        }
                        Row(Modifier.fillMaxWidth()
                            .then(if (keep) Modifier.veraPress(0.982f).toggleable(keep, role = Role.Switch) {
                                keep = false
                                scope.launch {
                                    val r = stremio.veraShare("Keep", p.optString("id"), false)
                                    if (r == null || r.has("error")) {
                                        keep = true
                                        VeraNotice.say(context, r?.optString("error")?.takeIf { it.isNotEmpty() } ?: "Couldn't turn off updates. Try again.")
                                    } else asks++
                                }
                            } else Modifier)
                            .padding(vertical = VeraSpace.md),
                            verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f)) {
                                Text("Keep $who up to date", color = Dx.Text, style = MaterialTheme.typography.titleSmall)
                                Text(if (keep) latest else "Off · share a new code to turn updates back on", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                            }
                            Spacer(Modifier.width(VeraSpace.lg))
                            VeraSwitch(keep, enabled = keep)
                        }
                    }
                },
                confirmButton = { TextButton(modifier = Modifier.veraPress(0.95f), onClick = { person = null }) { Text("Done", color = VeraTokens.Ivory, fontWeight = FontWeight.SemiBold) } },
                dismissButton = { TextButton(modifier = Modifier.veraPress(0.95f), onClick = { stopping = true }) { Text("Stop sharing", color = VeraTokens.Destructive) } },
            )
        }
    }

    incoming?.let { f ->
        val ownerId = f.optString("owner")
        val who = f.optString("name").ifEmpty { "Someone" }
        val keepOn = f.optBoolean("keep")
        AlertDialog(
            onDismissRequest = { incoming = null },
            containerColor = Dx.Surface,
            titleContentColor = Dx.Text,
            textContentColor = VeraTokens.TextSecondary,
            shape = RoundedCornerShape(VeraRadius.Sheet),
            title = { Text("$who's setup", color = Dx.Text, fontWeight = FontWeight.SemiBold) },
            text = {
                Column {
                    Text(
                        if (keepOn) "You receive automatic updates from $who when Vera opens. You can stop updates or disconnect completely."
                        else "You have a copy of $who's setup. Disconnect to remove the link and optionally remove their addons.",
                        style = MaterialTheme.typography.bodyMedium,
                    )
                    if (keepOn) {
                        Spacer(Modifier.height(VeraSpace.md))
                        TextButton(onClick = {
                            incoming = null
                            scope.launch {
                                val r = stremio.veraShare("IncomingKeepOff", ownerId)
                                if (r == null || r.has("error")) VeraNotice.say(context, r?.optString("error") ?: "Couldn't stop updates. Try again.")
                                asks++
                            }
                        }) { Text("Turn off automatic updates", color = Dx.Text, fontWeight = FontWeight.SemiBold) }
                    }
                    TextButton(onClick = {
                        incoming = null
                        scope.launch {
                            val r = stremio.veraShare("Disconnect", ownerId, false)
                            if (r == null || r.has("error")) VeraNotice.say(context, r?.optString("error") ?: "Couldn't disconnect. Try again.")
                            asks++
                        }
                    }) { Text("Disconnect (keep addons)", color = Dx.Text) }
                }
            },
            confirmButton = {
                TextButton(modifier = Modifier.veraPress(0.95f), onClick = { incoming = null }) {
                    Text("Close", color = VeraTokens.Ivory, fontWeight = FontWeight.SemiBold)
                }
            },
            dismissButton = {
                TextButton(modifier = Modifier.veraPress(0.95f), onClick = {
                    incoming = null
                    scope.launch {
                        val r = stremio.veraShare("Disconnect", ownerId, true)
                        if (r == null || r.has("error")) VeraNotice.say(context, r?.optString("error") ?: "Couldn't disconnect. Try again.")
                        else stremio.veraAfterShare()
                        asks++
                    }
                }) { Text("Disconnect & remove addons", color = VeraTokens.Destructive) }
            },
        )
    }
}

// ---------------------------------------------------------------------------------------------------
// Your code: the letters, a QR code, the 15 minutes, and who used it

@Composable
fun VeraShareCodeScreen(stremio: Stremio, onBack: () -> Unit) {
    VeraShareLockGuard(stremio, "Your code", onBack) {
        VeraShareCodeScreenUnlocked(stremio, onBack)
    }
}

@Composable
private fun VeraShareCodeScreenUnlocked(stremio: Stremio, onBack: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    var attempt by remember { mutableIntStateOf(0) }
    var code by remember { mutableStateOf<String?>(null) }
    var busyAction by remember { mutableStateOf(false) }
    var stage by remember { mutableStateOf("making") } // making, waiting, claimed, approved, denied, ended, failed
    var problem by remember { mutableStateOf("") }
    var member by remember { mutableStateOf<JSONObject?>(null) }
    var sas by remember { mutableStateOf("") }
    var expires by remember { mutableLongStateOf(0L) }
    var skew by remember { mutableLongStateOf(0L) } // (the server's clock less this phone's)
    var left by remember { mutableLongStateOf(15 * 60_000L) }

    LaunchedEffect(attempt) {
        stage = "making"; code = null; member = null; sas = ""
        val r = stremio.veraShare("Code")
        val c = r?.optString("code").orEmpty()
        if (r == null || c.length != 8) {
            problem = r?.optString("error")?.takeIf { it.isNotEmpty() } ?: "Couldn't make a code. Try again."
            stage = "failed"
            return@LaunchedEffect
        }
        skew = r.optLong("now") - System.currentTimeMillis()
        expires = r.optLong("expires")
        code = c
        stage = "waiting"
    }
    LaunchedEffect(code, stage, lifecycle) {
        if (stage != "waiting" && stage != "claimed") return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                left = (expires - (System.currentTimeMillis() + skew)).coerceAtLeast(0)
                if (left == 0L) { stage = "ended"; break }
                delay(1000)
            }
        }
    }
    LaunchedEffect(code, stage, lifecycle) {
        val c = code ?: return@LaunchedEffect
        if (stage != "waiting") return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.STARTED) {
            while (true) {
                delay(2500)
                val r = stremio.veraShare("CodeState", c) ?: continue
                when (r.optString("state")) {
                    "claimed" -> { member = r.optJSONObject("member"); sas = r.optString("sas"); stage = "claimed"; break }
                    "approved" -> { member = r.optJSONObject("member"); stage = "approved"; break }
                    "denied" -> { stage = "denied"; break }
                    "ended" -> { stage = "ended"; break }
                }
            }
        }
    }

    Column(Ground) {
        ScreenTitle("Your code", onBack)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            val mEmail = member?.optString("email").orEmpty()
            val mName = member?.optString("name").orEmpty()
            val who = if (mEmail.isNotEmpty() && mName.isNotEmpty() && mEmail != mName) "$mEmail ($mName)" else mEmail.ifEmpty { mName }.ifEmpty { "They" }
            Text(
                when (stage) {
                    "claimed" -> "$who wants to use your code. Confirm their email and the 6-digit security code before approving."
                    "approved" -> "Approved $who. Your setup was encrypted end-to-end."
                    "denied" -> "You declined the share request. Make a new code when ready."
                    "ended" -> "Nobody used it in 15 minutes. Make a new one when they're ready."
                    "failed" -> problem
                    else -> "On their phone: Profile, then Share your setup, then Use a code. You'll approve them before anything is sent."
                },
                color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = Gutter),
            )
            Column(
                Modifier.padding(start = Gutter, end = Gutter, top = VeraSpace.lg).fillMaxWidth().clip(RoundedCornerShape(VeraRadius.Control)).background(Dx.Surface)
                    .padding(start = VeraSpace.lg, end = VeraSpace.lg, top = VeraSpace.xxl, bottom = VeraSpace.xl),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                val c = code
                if (c == null) {
                    Box(Modifier.height(48.dp), contentAlignment = Alignment.Center) {
                        if (stage == "making") CircularProgressIndicator(color = Dx.Accent, strokeWidth = 2.dp, modifier = Modifier.size(28.dp))
                        else Text("No code", color = Dx.Faint, style = MaterialTheme.typography.titleLarge)
                    }
                } else {
                    val live = stage == "waiting" || stage == "claimed"
                    Text(
                        VeraShareParts.shown(c),
                        style = veraEditorialStyle(32.sp, color = Dx.Text).copy(
                            fontFamily = FontFamily.Monospace,
                            fontWeight = FontWeight.Bold,
                            letterSpacing = 4.sp,
                            textDecoration = if (live) null else androidx.compose.ui.text.style.TextDecoration.LineThrough,
                        ),
                        modifier = Modifier.alpha(if (live) 1f else 0.3f).semantics { contentDescription = "Code " + c.toList().joinToString(" ") },
                    )
                    if (stage == "waiting" || stage == "ended") {
                        Spacer(Modifier.height(VeraSpace.lg))
                        Box(Modifier.alpha(if (stage == "ended") 0.15f else 1f).clip(RoundedCornerShape(VeraRadius.Control)).background(Color.White).padding(VeraSpace.md)) {
                            VeraQrCode("vera-share:$c", Modifier.size(156.dp))
                        }
                        Row(Modifier.padding(top = VeraSpace.lg), verticalAlignment = Alignment.CenterVertically) {
                            Icon(VeraShareParts.Schedule, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(18.dp))
                            Spacer(Modifier.width(VeraSpace.sm))
                            val secs = left / 1000
                            Text(if (stage == "ended") "This code ran out" else "Ends in ${secs / 60}:${(secs % 60).toString().padStart(2, '0')}",
                                color = Dx.Text, style = MaterialTheme.typography.bodyMedium.copy(fontWeight = FontWeight.SemiBold, fontFeatureSettings = "tnum"))
                        }
                    }
                    if (stage == "waiting") Row(Modifier.padding(top = VeraSpace.xs), verticalAlignment = Alignment.CenterVertically) {
                        CircularProgressIndicator(color = Dx.Accent, trackColor = Dx.Raised, strokeWidth = 2.dp, modifier = Modifier.size(14.dp))
                        Spacer(Modifier.width(VeraSpace.sm))
                        Text("Waiting for them", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                    }
                }
            }
            member?.let { m ->
                Head(if (stage == "claimed") "Request from" else "Approved")
                val mEmail = m.optString("email")
                val mName = m.optString("name")
                PersonRow(mEmail.ifEmpty { mName.ifEmpty { "Someone" } }, listOf(mName.takeIf { it.isNotEmpty() && it != mEmail }, "just now").filterNotNull().joinToString(" · "), null)
                if (stage == "claimed" && sas.isNotEmpty()) {
                    Note("Security code: $sas — make sure their screen shows the same 6 digits before approving.", VeraUiIcons.Lock)
                }
            }
        }
        Column(Modifier.fillMaxWidth().padding(start = Gutter, end = Gutter, top = VeraSpace.md, bottom = VeraSpace.xxl), horizontalAlignment = Alignment.CenterHorizontally) {
            when (stage) {
                "claimed" -> {
                    Pill("Approve", busy = busyAction) {
                        val c = code ?: return@Pill
                        busyAction = true
                        scope.launch {
                            val r = stremio.veraShare("Approve", c, member?.optString("pub").orEmpty())
                            busyAction = false
                            if (r?.optBoolean("ok") == true) stage = "approved"
                            else VeraNotice.say(context, r?.optString("error")?.takeIf { it.isNotEmpty() } ?: "Couldn't approve. Try again.")
                        }
                    }
                    TextButton(modifier = Modifier.veraPress(0.95f, enabled = !busyAction), enabled = !busyAction, onClick = {
                        val c = code ?: return@TextButton
                        busyAction = true
                        scope.launch {
                            val r = stremio.veraShare("Deny", c)
                            busyAction = false
                            if (r?.optBoolean("ok") == true) stage = "denied"
                            else VeraNotice.say(context, r?.optString("error")?.takeIf { it.isNotEmpty() } ?: "Couldn't decline. Try again.")
                        }
                    }) { Text("Deny", color = VeraTokens.Destructive, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold) }
                }
                "approved" -> Pill("Done", onClick = onBack)
                "denied", "ended", "failed" -> Pill("Make a new code", onClick = { attempt++ })
                else -> Pill("Send the code", VeraUiIcons.Share, enabled = code != null) {
                    val c = code ?: return@Pill
                    val text = "My Vera code: ${VeraShareParts.shown(c)}\nIn Vera: Profile, Share your setup, Use a code. Works once for 15 minutes (requires my approval)."
                    context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text), "Send the code"))
                }
            }
            if (stage == "waiting") TextButton(modifier = Modifier.veraPress(0.95f, enabled = !busyAction), enabled = !busyAction, onClick = {
                val c = code ?: return@TextButton
                busyAction = true
                scope.launch {
                    val result = stremio.veraShare("Cancel", c)
                    busyAction = false
                    if (result?.optBoolean("ok") == true) onBack()
                    else VeraNotice.say(context, result?.optString("error")?.takeIf { it.isNotEmpty() }
                        ?: "Vera couldn't confirm the cancellation. Try again.")
                }
            }) { Text("Cancel code", color = Dx.Text, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold) }
        }
    }
}

// ---------------------------------------------------------------------------------------------------
// Using someone's code: type or scan it, see what it gives, then "Setting you up…"

@Composable
fun VeraShareEnterScreen(stremio: Stremio, onBack: () -> Unit, onHome: () -> Unit) {
    VeraShareLockGuard(stremio, "Use a code", onBack) {
        VeraShareEnterScreenUnlocked(stremio, onBack, onHome)
    }
}

@Composable
private fun VeraShareEnterScreenUnlocked(stremio: Stremio, onBack: () -> Unit, onHome: () -> Unit) {
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val account by stremio.account.collectAsState()
    var typed by remember { mutableStateOf("") }
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var preview by remember { mutableStateOf<JSONObject?>(null) }
    var working by remember { mutableStateOf(false) }

    fun look(code: String) {
        if (code.length != 8 || busy) return
        busy = true
        problem = null
        scope.launch {
            val r = stremio.veraShare("Peek", code)
            busy = false
            when {
                r == null -> problem = "Vera isn't ready yet. Try again in a moment."
                r.has("error") -> problem = r.optString("error")
                else -> {
                    preview = r.put("code", code)
                    if (r.optString("resumeStatus").isNotEmpty()) working = true
                }
            }
        }
    }

    if (working) {
        val p = preview ?: return
        VeraShareSettingUp(stremio, p, onHome = onHome, onClose = { working = false; preview = null; onBack() })
        return
    }
    val p = preview
    if (p != null) {
        BackHandler { preview = null }
        VeraSharePreview(p, onBack = { preview = null }, onUse = { working = true }, onNotNow = onBack)
        return
    }

    Column(Ground.imePadding()) {
        ScreenTitle("Use a code", onBack)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            Note("Ask them for the code under Share your setup on their phone.", top = 0)
            val field = OutlinedTextFieldDefaults.colors(
                focusedBorderColor = if (problem != null) Dx.Accent else Dx.Text, unfocusedBorderColor = if (problem != null) Dx.Accent else Dx.Line,
                focusedContainerColor = Dx.Raised, unfocusedContainerColor = Dx.Raised,
                focusedLabelColor = if (problem != null) Dx.Accent else Dx.Muted, unfocusedLabelColor = if (problem != null) Dx.Accent else Dx.Faint, cursorColor = Dx.Accent,
            )
            val focus = remember { FocusRequester() }
            LaunchedEffect(Unit) { delay(320); runCatching { focus.requestFocus() } }
            OutlinedTextField(
                value = typed,
                onValueChange = { typed = VeraShareParts.code(it); problem = null },
                label = { Text("Code") },
                singleLine = true,
                colors = field,
                textStyle = MaterialTheme.typography.headlineMedium.copy(fontFamily = FontFamily.Monospace, letterSpacing = 6.sp, color = Dx.Text),
                visualTransformation = CodeSpace,
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Characters, keyboardType = KeyboardType.Ascii, autoCorrectEnabled = false, imeAction = ImeAction.Go),
                keyboardActions = KeyboardActions(onGo = { look(typed) }),
                modifier = Modifier.padding(start = Gutter, end = Gutter, top = VeraSpace.xl).fillMaxWidth().focusRequester(focus),
            )
            Text(problem ?: "8 letters and numbers", color = if (problem != null) VeraTokens.DestructiveSoft else Dx.Muted, style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(start = Gutter + VeraSpace.lg, end = Gutter, top = VeraSpace.xs))
            Box(Modifier.padding(start = Gutter, end = Gutter, top = VeraSpace.lg)) {
                Row(
                    Modifier.fillMaxWidth().heightIn(min = 44.dp).veraPress(0.95f).clip(RoundedCornerShape(VeraRadius.Control)).border(1.5.dp, VeraTokens.BorderStrong, RoundedCornerShape(VeraRadius.Control))
                        .clickable { veraScan(context, onProblem = { problem = it }) { scanned -> typed = scanned; problem = null; look(scanned) } }
                        .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.md),
                    horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically,
                ) {
                    Icon(VeraShareParts.QrScanner, contentDescription = null, tint = Dx.Text, modifier = Modifier.size(20.dp))
                    Spacer(Modifier.width(VeraSpace.sm))
                    Text("Scan their QR code", color = Dx.Text, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
                }
            }
            val email = VeraShareParts.mask(account?.email)
            Note("It goes into the account you're signed in to" + (if (email.isNotEmpty()) ", $email" else "") + ". Your library and history stay yours.",
                VeraUiIcons.ProfileOff, top = 18)
        }
        Box(Modifier.padding(start = Gutter, end = Gutter, top = VeraSpace.md, bottom = VeraSpace.xxl)) {
            Pill("Continue", enabled = typed.length == 8, busy = busy) { look(typed) }
        }
    }
}

/** "K7P4QX9M" shown as "K7P4 QX9M" (the space isn't typed) */
private val CodeSpace = VisualTransformation { text ->
    val raw = text.text
    val shown = if (raw.length > 4) raw.take(4) + " " + raw.drop(4) else raw
    TransformedText(AnnotatedString(shown), object : OffsetMapping {
        override fun originalToTransformed(offset: Int) = if (offset > 4) offset + 1 else offset
        override fun transformedToOriginal(offset: Int) = if (offset > 4) offset - 1 else offset.coerceAtMost(raw.length)
    })
}

/**
 * Google's code scanner (Google Play services' own camera screen: Vera asks for no camera permission). Its camera
 * screen has closed by the time it answers, so a problem goes on the line under the code field ([onProblem]).
 */
private fun veraScan(context: android.content.Context, onProblem: (String) -> Unit, onCode: (String) -> Unit) {
    val failed = { onProblem("Couldn't open the scanner. Type the code instead.") }
    try {
        val options = com.google.mlkit.vision.codescanner.GmsBarcodeScannerOptions.Builder()
            .setBarcodeFormats(com.google.mlkit.vision.barcode.common.Barcode.FORMAT_QR_CODE).build()
        com.google.mlkit.vision.codescanner.GmsBarcodeScanning.getClient(context, options).startScan()
            .addOnSuccessListener { barcode ->
                val code = VeraShareParts.code(barcode.rawValue.orEmpty())
                if (code.length == 8) onCode(code) else onProblem("That isn't a Vera code.")
            }
            .addOnFailureListener { failed() }
    } catch (_: RuntimeException) {
        failed()
    }
}

// ---------------------------------------------------------------------------------------------------
// What a code gives: the owner's addons, the member's own after them, and Home and settings

@Composable
private fun VeraSharePreview(p: JSONObject, onBack: () -> Unit, onUse: () -> Unit, onNotNow: () -> Unit) {
    val name = p.optString("name").ifEmpty { "Their" }
    val theirs = p.optJSONArray("addons") ?: JSONArray()
    val mine = p.optJSONArray("mine") ?: JSONArray()
    var all by remember { mutableStateOf(theirs.length() <= 5) }
    Column(Ground) {
        ScreenTitle("$name's setup", onBack)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState())) {
            Row(Modifier.padding(start = Gutter, end = Gutter, top = VeraSpace.sm), verticalAlignment = Alignment.CenterVertically) {
                VeraRoundPicture(name, VeraShareParts.colour(name), null, null, 56.dp)
                Spacer(Modifier.width(VeraSpace.lg))
                Column {
                    Text("From $name", color = Dx.Text, style = MaterialTheme.typography.titleLarge)
                    Text("Code " + VeraShareParts.shown(p.optString("code")) + if (p.optBoolean("keep")) " · kept up to date" else " · a copy",
                        color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.hair))
                }
            }
            Head("Addons")
            val shown = if (all) theirs.length() else 4
            for (i in 0 until shown) AddonRow(theirs.getJSONObject(i))
            if (!all) Text("Show all ${theirs.length()}", color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold,
                modifier = Modifier.fillMaxWidth().veraPress(0.982f).clickable { all = true }.padding(horizontal = Gutter, vertical = VeraSpace.md))
            if (mine.length() > 0) {
                Head("Already on your account")
                for (i in 0 until mine.length()) AddonRow(mine.getJSONObject(i), faint = true)
            }
            val home = p.optBoolean("home")
            val settings = p.optBoolean("settings")
            Head("Also")
            if (home) AlsoRow(VeraUiIcons.HomeOff, "Home", "$name's rows, in $name's order")
            if (settings) AlsoRow(VeraUiIcons.Settings, "Settings", "What Home shows, streams, skipping and episodes")
            if (!home && !settings) Note("Only the addons: your Home and settings stay as they are.", top = 0)
            Note("Streams come through whatever $name set up inside these addons, like a debrid service. You can disconnect anytime.", VeraUiIcons.Info, top = 14)
            Spacer(Modifier.height(VeraSpace.xxl))
        }
        Column(Modifier.fillMaxWidth().padding(start = Gutter, end = Gutter, top = VeraSpace.md, bottom = VeraSpace.xxl), horizontalAlignment = Alignment.CenterHorizontally) {
            Pill("Request setup", onClick = onUse)
            TextButton(modifier = Modifier.veraPress(0.95f), onClick = onNotNow) { Text("Not now", color = Dx.Text, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold) }
        }
    }
}

@Composable
private fun AddonRow(a: JSONObject, faint: Boolean = false) {
    val name = a.optString("name").ifEmpty { a.optString("id") }
    val host = a.optString("host")
    val types = a.optJSONArray("types")?.let { t -> (0 until t.length()).map { t.optString(it) } }.orEmpty()
    val kinds = types.mapNotNull { when (it) { "movie" -> "Films"; "series" -> "series"; "anime" -> "anime"; "tv" -> "TV"; "channel" -> "channels"; else -> null } }
        .distinct().joinToString(", ").replaceFirstChar { it.uppercase() }.ifEmpty { "Streams and more" }
    val subtitle = if (host.isNotEmpty()) "$host · $kinds" else kinds
    Row(Modifier.fillMaxWidth().padding(horizontal = Gutter, vertical = VeraSpace.sm), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(40.dp).clip(RoundedCornerShape(VeraRadius.Poster)).background(androidx.compose.ui.graphics.Color(android.graphics.Color.parseColor(VeraShareParts.colour(name)))),
            contentAlignment = Alignment.Center) {
            Text(name.take(1).uppercase(), color = Color.White, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold)
        }
        Spacer(Modifier.width(VeraSpace.lg))
        Column(Modifier.weight(1f)) {
            Text(name, color = Dx.Text, style = MaterialTheme.typography.titleSmall, maxLines = 1)
            Text(subtitle, color = if (faint) Dx.Faint else Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1)
        }
    }
}

@Composable
private fun AlsoRow(icon: ImageVector, title: String, note: String) {
    Row(Modifier.fillMaxWidth().padding(horizontal = Gutter, vertical = VeraSpace.sm), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(40.dp).clip(RoundedCornerShape(VeraRadius.Poster)).background(Dx.Raised), contentAlignment = Alignment.Center) {
            Icon(icon, contentDescription = null, tint = Dx.Text, modifier = Modifier.size(22.dp))
        }
        Spacer(Modifier.width(VeraSpace.lg))
        Column(Modifier.weight(1f)) {
            Text(title, color = Dx.Text, style = MaterialTheme.typography.titleSmall)
            Text(note, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
        }
    }
}

// ---------------------------------------------------------------------------------------------------
// "Setting you up…" (v1): a ring that turns while the steps run, each step ticked as it's really done, then the ring
// closes on a tick and Go to Home shows

@Composable
private fun VeraShareSettingUp(stremio: Stremio, p: JSONObject, onHome: () -> Unit, onClose: () -> Unit) {
    val name = p.optString("name").ifEmpty { "their" }
    val count = p.optJSONArray("addons")?.length() ?: 0
    // (what will be done, by what the code gives: the take's answer says it again)
    val steps = remember {
        mutableStateListOf(
            "addons" to (if (count == 1) "1 addon added" else "$count addons added"),
        ).apply {
            if (p.optBoolean("home")) add("home" to "Home matches $name's")
            if (p.optBoolean("settings")) add("settings" to "Settings copied")
        }
    }
    val done = remember { mutableStateListOf<String>() }
    var approvedOwner by remember { mutableStateOf<String?>(null) }
    var sas by remember { mutableStateOf(p.optString("sas")) }
    var waitingApproval by remember { mutableStateOf(true) }
    var finished by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var canRetry by remember { mutableStateOf(true) }
    var attempt by remember { mutableIntStateOf(0) }
    BackHandler(enabled = !finished && problem == null && !waitingApproval) { /* (it's copying: Back waits for it) */ }
    LaunchedEffect(attempt) {
        problem = null
        val code = p.optString("code")
        var owner = approvedOwner
        if (owner == null) {
            waitingApproval = true
            val claimed = stremio.veraShare("Claim", code)
            if (claimed == null || claimed.has("error")) {
                waitingApproval = false
                problem = claimed?.optString("error") ?: "Vera isn't ready yet. Try again in a moment."
                canRetry = claimed?.optString("reason") !in setOf("changed", "accountChanged", "signedOut", "ended", "used", "denied")
                return@LaunchedEffect
            }
            val claimedSas = claimed.optString("sas")
            if (claimedSas.isNotEmpty()) sas = claimedSas
            var approved: JSONObject? = null
            while (approved == null) {
                val st = stremio.veraShare("ClaimState", code)
                if (st == null) {
                    delay(2500)
                    continue
                }
                if (st.has("error")) {
                    waitingApproval = false
                    problem = st.optString("error")
                    canRetry = st.optString("reason") !in setOf("changed", "accountChanged", "signedOut", "ended", "used", "denied")
                    return@LaunchedEffect
                }
                val polledSas = st.optString("sas")
                if (polledSas.isNotEmpty() && polledSas != sas) sas = polledSas
                if (st.optString("status") == "approved") {
                    approved = st
                } else {
                    delay(2500)
                }
            }
            owner = approved.optString("owner")
            approvedOwner = owner
            waitingApproval = false
        }
        for ((key, _) in steps.toList()) {
            if (key in done) continue
            val r = stremio.veraShare("Step", owner, key)
            if (r == null || r.has("error")) {
                problem = r?.optString("error") ?: "Vera took too long. Try again."
                canRetry = r?.optString("reason") !in setOf("changed", "accountChanged", "signedOut")
                return@LaunchedEffect
            }
            done.add(key)
        }
        val r = stremio.veraShare("Step", owner, "done")
        if (r == null || r.has("error")) {
            problem = r?.optString("error") ?: "Vera took too long. Try again."
            canRetry = r?.optString("reason") !in setOf("changed", "accountChanged", "signedOut")
            return@LaunchedEffect
        }
        stremio.veraAfterShare()
        delay(250)
        finished = true
    }

    val calm = VeraCalm.current()
    var showLumi by remember(attempt) { mutableStateOf(false) }
    LaunchedEffect(finished, problem, calm) {
        when {
            problem != null -> showLumi = true
            finished -> {
                if (!calm) delay(1050)
                showLumi = true
            }
            else -> showLumi = false
        }
    }

    Column(Ground) {
        Column(
            Modifier.weight(1f).fillMaxWidth().padding(horizontal = VeraSpace.xxxl),
            horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
        ) {
            Box(Modifier.size(92.dp), contentAlignment = Alignment.Center) {
                AnimatedContent(
                    targetState = when {
                        problem != null -> "err"
                        showLumi -> "ok"
                        else -> "ring"
                    },
                    modifier = Modifier.fillMaxSize(),
                    contentAlignment = Alignment.Center,
                    transitionSpec = {
                        (if (calm) EnterTransition.None togetherWith ExitTransition.None
                        else fadeIn(tween(VeraMotion.Dur.Ui)) togetherWith fadeOut(tween(VeraMotion.Dur.Exit))) using null
                    },
                    label = "shareHeroVisual",
                ) { visual ->
                    when (visual) {
                        "err" -> LumiCompanion(LumiMood.Error, size = 88.dp)
                        "ok" -> LumiCompanion(LumiMood.Party, size = 88.dp)
                        else -> SettingUpRing(finished, Modifier.size(92.dp))
                    }
                }
            }
            Text(
                if (problem != null) "Couldn't finish" else if (finished) "You're set" else if (waitingApproval) "Waiting for $name…" else "Setting you up…",
                style = MaterialTheme.typography.headlineMedium.copy(color = VeraTokens.Ivory),
                textAlign = TextAlign.Center,
                modifier = Modifier.padding(top = VeraSpace.xxl, bottom = VeraSpace.sm),
            )
            Text(
                problem
                    ?: if (waitingApproval) {
                        "Ask $name to tap Approve on their Vera." +
                            (if (sas.isNotEmpty()) "\nSecurity code: $sas — make sure their screen matches." else " Your setup will decrypt automatically.")
                    }
                    else if (!finished) "This takes a few seconds."
                    else if (p.optBoolean("keep")) "$name will see you in their list. Their changes reach you when Vera opens — you can disconnect anytime."
                    else "$name will see you in their list. You have a copy of their setup.",
                color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, textAlign = TextAlign.Center,
            )
            Column(Modifier.padding(top = VeraSpace.xxl).widthIn(max = 260.dp).fillMaxWidth(), verticalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
                for ((key, label) in steps) CheckRow(label, key in done)
            }
        }
        Column(Modifier.fillMaxWidth().padding(start = Gutter, end = Gutter, top = VeraSpace.md, bottom = VeraSpace.xxl), horizontalAlignment = Alignment.CenterHorizontally) {
            when {
                problem != null -> {
                    if (canRetry) Pill("Try again") { attempt++ }
                    TextButton(modifier = Modifier.veraPress(0.95f), onClick = onClose) { Text("Close", color = Dx.Text, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold) }
                }
                waitingApproval -> TextButton(modifier = Modifier.veraPress(0.95f), onClick = onClose) { Text("Cancel", color = Dx.Text, style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Bold) }
                else -> Pill("Go to Home", modifier = Modifier.alpha(if (finished) 1f else 0f), enabled = finished, onClick = onHome)
            }
        }
    }
}

@Composable
private fun CheckRow(label: String, ok: Boolean) {
    val calm = VeraCalm.current()
    val ink by animateColorAsState(if (ok) Color.White else Dx.Muted, tween(if (calm) 0 else VeraMotion.Dur.Ui), label = "share step text")
    val mark by animateColorAsState(if (ok) Color.White else Color.Transparent, tween(if (calm) 0 else VeraMotion.Dur.Ui), label = "share step mark")
    val edge by animateColorAsState(if (ok) Color.White else VeraTokens.BorderStrong, tween(if (calm) 0 else VeraMotion.Dur.Ui), label = "share step edge")
    Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.semantics { contentDescription = label + if (ok) ", done" else ", waiting" }) {
        Box(Modifier.size(20.dp).clip(CircleShape).background(mark).border(1.5.dp, edge, CircleShape), contentAlignment = Alignment.Center) {
            if (ok) Icon(VeraUiIcons.Check, contentDescription = null, tint = VeraTokens.OnLight, modifier = Modifier.size(13.dp))
        }
        Spacer(Modifier.width(VeraSpace.md))
        Text(label, color = ink, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Normal)
    }
}

/** v1's ring: a short arc turning on a faint track; once done it draws itself closed, then a tick */
@Composable
private fun SettingUpRing(finished: Boolean, modifier: Modifier) {
    val calm = VeraCalm.current()
    val angle = if (!finished && !calm) {
        val turn = rememberInfiniteTransition(label = "share ring")
        turn.animateFloat(0f, 360f, infiniteRepeatable(tween(1000, easing = LinearEasing), RepeatMode.Restart), label = "share ring angle").value
    } else 0f
    val closed = remember { Animatable(0f) }
    val tick = remember { Animatable(0f) }
    LaunchedEffect(finished) {
        if (!finished) return@LaunchedEffect
        if (calm) { closed.snapTo(1f); tick.snapTo(1f); return@LaunchedEffect }
        closed.animateTo(1f, tween(VeraMotion.Dur.Slow))
        tick.animateTo(1f, tween(VeraMotion.Dur.Move))
    }
    Canvas(modifier) {
        val unit = size.width / 100f
        val r = 44f * unit
        val stroke = 4f * unit
        val topLeft = Offset(center.x - r, center.y - r)
        val box = Size(r * 2, r * 2)
        drawCircle(VeraTokens.FillStrong, r, center, style = Stroke(stroke))
        if (!finished) {
            rotate(angle - 90f) { drawArc(Color.White, 0f, 360f * 70f / 276f, false, topLeft, box, style = Stroke(stroke, cap = StrokeCap.Round)) }
        } else {
            drawArc(Color.White, -90f, 360f * closed.value, false, topLeft, box, style = Stroke(stroke, cap = StrokeCap.Round))
            if (tick.value > 0f) {
                val path = Path().apply { moveTo(33f * unit, 51f * unit); relativeLineTo(11f * unit, 11f * unit); relativeLineTo(23f * unit, -24f * unit) }
                val measure = PathMeasure().apply { setPath(path, false) }
                val part = Path()
                measure.getSegment(0f, measure.length * tick.value, part, true)
                drawPath(part, Color.White, style = Stroke(5f * unit, cap = StrokeCap.Round, join = StrokeJoin.Round))
            }
        }
    }
}
