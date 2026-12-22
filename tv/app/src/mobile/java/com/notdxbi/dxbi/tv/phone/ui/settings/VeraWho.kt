package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.animation.core.animateDpAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.displayCutout
import androidx.compose.foundation.layout.systemBarsIgnoringVisibility
import androidx.compose.foundation.layout.union
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import androidx.lifecycle.repeatOnLifecycle
import com.notdxbi.dxbi.tv.phone.Stremio
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.flow.first
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Logo
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLaunchIntro
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraBlurredBackdrop

/** Pure policy: editing profiles (and entering Edit mode) is disallowed while the active profile is locked (`mustChoose`). */
internal fun veraCanEditProfiles(mustChoose: Boolean): Boolean = !mustChoose

/** Pure policy: Add profile is hidden while locked (`mustChoose`) or on a kids profile unless PIN-verified. */
internal fun veraCanShowAddProfile(
    mustChoose: Boolean,
    isKids: Boolean,
    canAdd: Boolean,
    canManage: Boolean,
    pinVerified: Boolean,
): Boolean = !mustChoose && canAdd && canManage && (!isKids || pinVerified)

/** Formats a clear lockout wait message when a PIN verification response reports lockout (`locked: true`). */
internal fun veraPinLockoutMessage(response: JSONObject?): String? {
    if (response == null || !response.optBoolean("locked", false)) return null
    val ms = response.optLong("retryAfterMs", 0L)
    val secs = ((if (ms > 0L) ms else 30_000L) + 999L) / 1000L
    return "Too many tries. Wait ${secs}s."
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
/**
 * [onCancel]: Back or a tap outside, which isn't a choice (at start it leaves the app: Home opens only once a
 * profile is chosen, with its PIN when it has one); elsewhere it closes the picker as before.
 */
fun WhoIsWatching(
    stremio: Stremio,
    initial: JSONObject? = null,
    introEntrance: Boolean = false,
    onCancel: (() -> Unit)? = null,
    onDrawn: () -> Unit = {},
    onDone: () -> Unit,
) {
    // (its first shown frame is on screen: what was under it may go now, never before: #26)
    val drawnNow = rememberUpdatedState(onDrawn)
    val lifecycle = androidx.lifecycle.compose.LocalLifecycleOwner.current.lifecycle
    val context = LocalContext.current
    val viewers by stremio.viewers.collectAsState()
    val activeViewer by stremio.viewer.collectAsState()
    val ready by stremio.ready.collectAsState()
    val startupProfiles by stremio.veraStartupProfiles.collectAsState()
    val startupFresh by stremio.veraStartupFresh.collectAsState()
    val scope = rememberCoroutineScope()
    val calm = VeraCalm.current()
    var data by remember { mutableStateOf<Profiles?>(initial?.let(::Profiles)) }
    var reloads by remember { mutableIntStateOf(0) }
    var editing by remember { mutableStateOf(false) }
    var editPin by remember { mutableStateOf<String?>(null) }
    var editTarget by remember { mutableStateOf<Profile?>(null) }
    var askEditPin by remember { mutableStateOf<Profile?>(null) }
    var askAddPin by remember { mutableStateOf(false) }
    var pinFor by remember { mutableStateOf<Profile?>(null) }
    var pinWhy by remember { mutableStateOf("") }
    var pinStremio by remember { mutableStateOf(false) } // (a Stremio profile's own PIN, not the parental one)
    var adding by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var busy by remember { mutableStateOf(false) }
    var pickingId by remember { mutableStateOf<String?>(null) }
    var firstLoad by remember { mutableStateOf(true) }
    val currentProfile = data?.let { dd -> dd.list.firstOrNull { it.id == dd.current } }
    val isKids = (currentProfile?.kids ?: 0) > 0 || activeViewer?.kids == true
    val canEdit = veraCanEditProfiles(data?.mustChoose == true)
    val showAddTile = data?.let { dd ->
        veraCanShowAddProfile(
            mustChoose = dd.mustChoose,
            isKids = isKids,
            canAdd = dd.canAdd,
            canManage = dd.canManage,
            pinVerified = editPin != null,
        )
    } == true
    LaunchedEffect(canEdit) {
        if (!canEdit) {
            editing = false
            editTarget = null
            askEditPin = null
            askAddPin = false
            adding = false
        }
    }
    LaunchedEffect(startupProfiles, startupFresh) {
        if (initial != null && startupFresh) startupProfiles?.let {
            data = Profiles(it)
            com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.noteProfiles(context, it, fresh = true)
        }
    }
    LaunchedEffect(lifecycle, ready, viewers, startupFresh, reloads) {
        lifecycle.repeatOnLifecycle(androidx.lifecycle.Lifecycle.State.STARTED) {
            if (!firstLoad || initial == null || (ready && startupFresh)) {
                (stremio.veraCall("phone.veraProfiles") as? JSONObject)?.let {
                    data = Profiles(it)
                    com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.noteProfiles(context, it, fresh = true)
                }
            }
            firstLoad = false
            // Bounded one-shot check if a late startup sync has not yet supplied backdrop/avatars.
            if (data == null || (data?.backdrop.isNullOrEmpty() && data?.list?.any { it.image == null } == true)) {
                delay(2500)
                (stremio.veraCall("phone.veraProfiles") as? JSONObject)?.let {
                    data = Profiles(it)
                    com.notdxbi.dxbi.tv.phone.ui.library.VeraSaved.noteProfiles(context, it, fresh = true)
                }
            }
        }
    }
    // Vera: opened under the launch intro, it loads hidden while the intro plays, and once the intro's light is
    // out it rises in out of the black (wordmark, title, then each row of profiles 20 ms apart, 10 dp up, 110 ms
    // each: keyframes.html v9); with Reduce motion it cross-fades in 120 ms over the intro's splash pose
    val intro = remember { introEntrance }
    val revealed = !intro || !VeraLaunchIntro.holdsPicker
    val introRise = intro && !calm
    var entered by remember { mutableStateOf(if (intro) false else calm) }
    LaunchedEffect(Unit) { if (!intro) entered = true }
    val animatedAlpha by animateFloatAsState(
        if (entered) 1f else 0f,
        if (intro) tween(if (calm) VeraMotion.Dur.Calm else 0, easing = androidx.compose.animation.core.LinearEasing) else tween(if (calm) 0 else VeraMotion.Dur.Ui, easing = VeraMotion.Decelerate),
        label = "whoEnter",
    )
    // (intro without Reduce motion jumps straight to 1 on reveal — skip extra entered/animateFloatAsState/snapshotFlow frames: #26)
    val screenAlpha = if (intro && !calm) { if (revealed) 1f else 0f } else animatedAlpha
    var tilesShown by remember { mutableStateOf(calm || data != null) }
    LaunchedEffect(data != null) { if (data != null) tilesShown = true }

    fun choose(p: Profile, pin: String?) {
        if (busy) return
        busy = true
        pickingId = p.id
        problem = null
        scope.launch {
            val r = stremio.veraChooseViewer(p.id, pin)
            busy = false
            when {
                r == null -> { pickingId = null; problem = "Couldn't switch right now. Try again in a moment." }
                r.optBoolean("ok") -> { pinFor = null; VeraWelcome.picked(p.name); onDone() }
                r.optBoolean("needPin") -> { pickingId = null; pinWhy = r.optString("why"); pinStremio = r.optBoolean("stremioPin"); pinFor = p }
                r.optBoolean("wrongPin") -> {
                    pickingId = null
                    problem = veraPinLockoutMessage(r)
                        ?: if (r.optBoolean("stremioPin")) "That isn't ${p.name}'s PIN." else "That isn't the parental PIN."
                }
                else -> { pickingId = null; problem = r.optString("error").ifEmpty { "Couldn't switch." } }
            }
        }
    }

    // editing asks for the PIN once (when the computer's rule needs it), then opens the profile
    // (another profile than the main one opens only its own, and changes only its look there: Stremio lets
    // only the main profile change names, its avatars and PINs; no parental PIN for that)
    fun edit(p: Profile) {
        if (!veraCanEditProfiles(data?.mustChoose == true)) {
            problem = "Choose a profile first to edit profiles."
            return
        }
        if (data?.canManage == false) {
            if (p.id == data?.current) editTarget = p
            else problem = "Only the main profile can change other profiles, as in Stremio. Press and hold your own to change its picture and colour."
            return
        }
        if (data?.editNeedsPin == true && editPin == null) askEditPin = p else editTarget = p
    }

    // Vera: Profile's "Edit profile" opens this on the profile in use, and closing it closes this too
    val selfEdit = remember { VeraMe.editSelf.value.also { VeraMe.editSelf.value = false } }
    var selfOpened by remember { mutableStateOf(false) }
    LaunchedEffect(data) {
        val dd = data ?: return@LaunchedEffect
        if (!selfEdit || selfOpened || !veraCanEditProfiles(dd.mustChoose)) return@LaunchedEffect
        selfOpened = true
        dd.list.firstOrNull { it.id == dd.current }?.let { edit(it) }
    }

    // Vera (REV 195): with the profile in use still locked (mustChoose), Back or a tap outside never closes the
    // picker onto it: at start it leaves the app as before (onCancel), elsewhere it does nothing. The ways on are
    // another profile, the locked one's PIN, or signing out (below).
    var askSignOut by remember { mutableStateOf(false) }
    val dismiss: () -> Unit = {
        when {
            onCancel != null -> onCancel()
            data?.mustChoose == true -> Unit
            else -> onDone()
        }
    }
    Dialog(onDismissRequest = dismiss, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        EdgeToEdge()
        if (intro) {
            // (while the intro plays its window is open but clear: no window animation, no dimming of the intro,
            // and taps go through it to the intro. Once the intro's light is out it's shown and takes taps; the
            // intro under it goes as soon as its first opaque frame has drawn (calm: once its cross-fade has
            // begun). Its usual animation and dim are back after that, so picking a profile closes it as always.)
            val window = (androidx.compose.ui.platform.LocalView.current.parent as? androidx.compose.ui.window.DialogWindowProvider)?.window
            val usualAnimations = remember { intArrayOf(-1, 0) }
            SideEffect {
                if (window != null && usualAnimations[0] == -1) {
                    usualAnimations[0] = window.attributes.windowAnimations
                    usualAnimations[1] = window.attributes.flags and android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND
                    window.setWindowAnimations(0)
                    window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND)
                    if (!revealed) window.addFlags(android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE)
                }
            }
            LaunchedEffect(revealed) {
                if (!revealed) return@LaunchedEffect
                window?.clearFlags(android.view.WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE)
                entered = true
                withFrameNanos { }
                VeraLaunchIntro.pickerDrawn()
                drawnNow.value()
                if (window != null && usualAnimations[0] != -1) {
                    window.setWindowAnimations(usualAnimations[0])
                    if (usualAnimations[1] != 0) window.addFlags(android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND)
                }
            }
        }
        if (!intro) {
            // (full-screen dialog: no system dim or window fade flashing over the startup loader before screenAlpha rises: #26)
            val window = (androidx.compose.ui.platform.LocalView.current.parent as? androidx.compose.ui.window.DialogWindowProvider)?.window
            SideEffect {
                if (window != null) {
                    window.setWindowAnimations(0)
                    window.clearFlags(android.view.WindowManager.LayoutParams.FLAG_DIM_BEHIND)
                }
            }
            LaunchedEffect(Unit) {
                // (opened after the intro: wait until the picker is opaque so the loader stays underneath during the cross-fade, never showing black: #26)
                androidx.compose.runtime.snapshotFlow { screenAlpha }.first { it >= 1f }
                withFrameNanos { }
                drawnNow.value()
            }
        }
        // (#2, #26: the black ground fades with the picker in both paths, never painting solid black at alpha 0 over the loader)
        Box(Modifier.fillMaxSize().then(if (revealed) Modifier else Modifier.clearAndSetSemantics { }).graphicsLayer { alpha = screenAlpha }.background(Color.Black)) {
            // the art of what this viewer last watched, blurred strongly behind (sigma a tenth of the screen's
            // width, on every Android version: VeraBackdropBlur, made once off the main thread). The top and
            // bottom scrim is baked into the picture before its dither, so the dark gradient doesn't band; on
            // plain black (no art) it would show nothing. (Drawn once: nothing on this screen moves.)
            data?.backdrop?.takeIf { it.isNotEmpty() }?.let { art ->
                VeraBlurredBackdrop(rememberPicture(art, 160, 360), dim = 0.38f, shade = ::whoScrim, fadeMs = if (calm) 0 else VeraMotion.Dur.Ui)
            }
            Column(
                // (the bars' room whether they show or not, known from the first frame: the picker opens while
                // the app is still starting, and the status bar showing, then hiding, or the window's insets
                // arriving a moment later, would move it)
                Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.systemBarsIgnoringVisibility.union(WindowInsets.displayCutout).union(systemBarsRoom())).verticalScroll(rememberScrollState()).padding(horizontal = VeraSpace.xxl, vertical = VeraSpace.lg),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                IntroRise(0, introRise, revealed) {
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                        Logo(size = 32.sp)
                        if (canEdit) Pill(if (editing) "Done" else "Edit", VeraUiIcons.Edit.takeIf { !editing }) { editing = !editing }
                    }
                }
                Spacer(Modifier.height(56.dp))
                IntroRise(1, introRise, revealed) {
                    Text(if (editing) "Edit profiles" else "Who's watching?", color = Dx.Text, style = MaterialTheme.typography.headlineMedium)
                }
                Spacer(Modifier.height(VeraSpace.xxxl))
                val d = data
                if (d != null) FlowRow(
                    horizontalArrangement = Arrangement.spacedBy(VeraSpace.xxxl, Alignment.CenterHorizontally),
                    verticalArrangement = Arrangement.spacedBy(VeraSpace.section),
                    maxItemsInEachRow = 2,
                ) {
                    d.list.forEachIndexed { idx, p ->
                        val picked = pickingId == p.id
                        val dimmed = pickingId != null && !picked
                        StaggeredTile(idx, tilesShown, calm, introGroup = if (introRise) 2 + idx / 2 else null, introGo = revealed) {
                            ProfileTile(
                                p,
                                current = p.id == d.current,
                                editing = editing,
                                enabled = !busy,
                                picked = picked,
                                dimmed = dimmed,
                                calm = calm,
                                onClick = { if (editing && canEdit) edit(p) else choose(p, null) },
                                onLongClick = { if (canEdit) edit(p) },
                            )
                        }
                    }
                    if (showAddTile) StaggeredTile(d.list.size, tilesShown, calm, introGroup = if (introRise) 2 + d.list.size / 2 else null, introGo = revealed) {
                        val addAlpha by animateFloatAsState(if (pickingId != null) 0.28f else 1f, tween(if (calm) 0 else VeraMotion.Dur.Exit, easing = VeraMotion.EaseOut), label = "addDim")
                        Box(Modifier.graphicsLayer { alpha = addAlpha }) {
                            AddTile {
                                if (d.editNeedsPin && editPin == null) askAddPin = true else adding = true
                            }
                        }
                    }
                }
                problem?.let {
                    Spacer(Modifier.height(VeraSpace.xl))
                    Text(it, color = VeraTokens.DestructiveSoft, textAlign = TextAlign.Center)
                }
                Spacer(Modifier.height(40.dp))
                // (a profile chosen before the app has finished starting is opened once it has)
                IntroRise(2 + ((d?.list?.size ?: 0) + (if (showAddTile) 1 else 0) + 1) / 2, introRise, revealed) {
                    if (busy) VeraCinemaArc(color = Dx.Accent, strokeWidth = 2.dp, size = 20.dp)
                    else Text(
                        when {
                            !canEdit -> "Choose a profile to continue."
                            editing -> "Tap a profile to change its name, picture and settings."
                            else -> "Press and hold a profile to edit it"
                        },
                        color = Dx.Muted, style = MaterialTheme.typography.bodySmall, textAlign = TextAlign.Center,
                    )
                }
                if (d?.mustChoose == true && !busy) {
                    Spacer(Modifier.height(18.dp))
                    Text(
                        "Sign out",
                        color = Dx.Text,
                        style = MaterialTheme.typography.bodyMedium,
                        fontWeight = FontWeight.SemiBold,
                        modifier = Modifier.veraPress(0.95f).clip(RoundedCornerShape(50)).clickable { askSignOut = true }.padding(horizontal = 14.dp, vertical = 8.dp),
                    )
                }
            }
        }
    }

    pinFor?.let { p -> PinDialog(pinWhy, title = if (pinStremio) "${p.name}'s PIN" else "Parental PIN", onCancel = { pinFor = null }) { pin -> choose(p, pin) } }
    askEditPin?.let { p ->
        PinDialog("Editing profiles needs the parental PIN.", onCancel = { askEditPin = null }) { pin ->
            scope.launch {
                val r = stremio.veraCall("phone.veraPinRight", pin)
                val obj = r as? JSONObject
                if (r == true || obj?.optBoolean("ok") == true) { editPin = pin; askEditPin = null; editTarget = p }
                else { askEditPin = null; problem = veraPinLockoutMessage(obj) ?: "That isn't the parental PIN." }
            }
        }
    }
    if (askAddPin) {
        PinDialog("Adding a profile needs the parental PIN.", onCancel = { askAddPin = false }) { pin ->
            scope.launch {
                val r = stremio.veraCall("phone.veraPinRight", pin)
                val obj = r as? JSONObject
                if (r == true || obj?.optBoolean("ok") == true) { editPin = pin; askAddPin = false; adding = true }
                else { askAddPin = false; problem = veraPinLockoutMessage(obj) ?: "That isn't the parental PIN." }
            }
        }
    }
    if (adding && showAddTile) {
        NameDialog(onCancel = { adding = false }) { name ->
            scope.launch {
                val r = stremio.veraAddViewer(name, editPin)
                adding = false
                when {
                    r == null -> problem = "Couldn't add the profile right now. Try again in a moment."
                    r.optBoolean("ok") -> problem = null
                    r.optBoolean("needPin") -> {
                        editPin = null
                        askAddPin = true
                        problem = r.optString("why").ifEmpty { "Adding a profile needs the parental PIN." }
                    }
                    r.optBoolean("wrongPin") -> {
                        editPin = null
                        problem = veraPinLockoutMessage(r) ?: "That isn't the parental PIN."
                    }
                    else -> problem = r.optString("error").ifEmpty { "Couldn't add the profile." }
                }
                reloads++
            }
        }
    }
    val d = data
    editTarget?.let { p ->
        if (d != null && veraCanEditProfiles(d.mustChoose)) EditProfile(stremio, p, d, editPin, onPin = { editPin = it }) { changed ->
            editTarget = null
            if (changed) { stremio.refreshExtras(); reloads++ }
            if (selfEdit && data?.mustChoose != true) onDone()
        }
    }
    if (askSignOut) {
        VeraDialog(
            title = "Sign out?",
            onDismiss = { askSignOut = false },
            confirmLabel = "Sign out",
            onConfirm = { askSignOut = false; stremio.signOut() },
        ) {
            Text("You'll need to sign in to Stremio again. Signing in again opens the main profile.", color = Dx.Muted)
        }
    }
}

/** The launch intro's entrance for the picker: quadratic ease-out, as in keyframes.html (eOut) */
private val IntroEase = androidx.compose.animation.core.CubicBezierEasing(1f / 3f, 2f / 3f, 2f / 3f, 1f)
private const val INTRO_GAP = 20
private const val INTRO_MS = 110

/** One group of the picker rising in after the launch intro ([group] sets its turn); as is otherwise */
@Composable
private fun IntroRise(group: Int, on: Boolean, go: Boolean, content: @Composable () -> Unit) {
    if (!on) { content(); return }
    val p = remember { androidx.compose.animation.core.Animatable(0f) }
    // (held at its start while the picker is hidden under the intro)
    LaunchedEffect(go) { if (go) p.animateTo(1f, tween(INTRO_MS, delayMillis = group * INTRO_GAP, easing = IntroEase)) }
    val risePx = with(LocalDensity.current) { 10.dp.toPx() }
    Box(Modifier.graphicsLayer { alpha = p.value; translationY = risePx * (1f - p.value) }) { content() }
}

@Composable
private fun StaggeredTile(index: Int, entered: Boolean, calm: Boolean, introGroup: Int? = null, introGo: Boolean = true, content: @Composable () -> Unit) {
    // (opened under the launch intro: its turn in the rise, started with the rest once the picker is shown)
    if (introGroup != null) { IntroRise(introGroup, true, introGo, content); return }
    var ready by remember { mutableStateOf(calm) }
    LaunchedEffect(entered, calm) {
        if (calm || entered) ready = entered || calm
    }
    val stagger = if (calm) 0 else (index * 45).coerceAtMost(270)
    val alpha by animateFloatAsState(
        if (ready) 1f else 0f,
        tween(if (calm) 0 else VeraMotion.Dur.Ui, delayMillis = stagger, easing = VeraMotion.Decelerate),
        label = "tileAlpha",
    )
    val riseDp by animateDpAsState(
        if (ready) 0.dp else 14.dp,
        tween(if (calm) 0 else VeraMotion.Dur.Move, delayMillis = stagger, easing = VeraMotion.Decelerate),
        label = "tileRise",
    )
    val risePx = with(LocalDensity.current) { riseDp.toPx() }
    Box(Modifier.graphicsLayer { this.alpha = alpha; translationY = risePx }) {
        content()
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun ProfileTile(
    p: Profile,
    current: Boolean,
    editing: Boolean,
    enabled: Boolean,
    picked: Boolean = false,
    dimmed: Boolean = false,
    calm: Boolean = false,
    onClick: () -> Unit,
    onLongClick: () -> Unit,
) {
    // Profile pick focus: selected tile lifts gently to 1.06x while siblings recede to 0.32 alpha.
    val focusScale by animateFloatAsState(
        targetValue = if (picked && !calm) 1.06f else 1f,
        animationSpec = tween(if (calm) 0 else VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut),
        label = "profilePickScale",
    )
    val tileAlpha by animateFloatAsState(
        targetValue = if (dimmed) 0.32f else 1f,
        animationSpec = tween(if (calm) 0 else VeraMotion.Dur.Exit, easing = VeraMotion.EaseOut),
        label = "profilePickAlpha",
    )
    Column(
        Modifier
            .width(124.dp)
            .graphicsLayer {
                scaleX = focusScale
                scaleY = focusScale
                alpha = tileAlpha
            }
            .veraPress(0.95f, enabled = enabled)
            .combinedClickable(enabled = enabled, onClick = onClick, onLongClick = onLongClick),
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        val ringColor = when {
            picked -> VeraTokens.Ivory
            current && !editing -> Dx.Text
            else -> null
        }
        Box(if (ringColor != null) Modifier.border(3.dp, ringColor, RoundedCornerShape(VeraRadius.avatar(112.dp) + 4.dp)).padding(VeraSpace.xs) else Modifier.padding(VeraSpace.xs)) {
            Avatar(p.name, p.colour, p.icon, p.image, 112.dp)
            if (p.kids > 0) Text(
                "KIDS ${p.kids}", color = VeraTokens.OnLight, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold,
                modifier = Modifier.align(Alignment.BottomStart).padding(VeraSpace.sm).background(VeraTokens.WarningBadge, RoundedCornerShape(VeraRadius.Small)).padding(horizontal = VeraSpace.sm, vertical = VeraSpace.nudge),
            )
            if (editing) Box(Modifier.size(112.dp).clip(RoundedCornerShape(VeraRadius.avatar(112.dp))).background(VeraTokens.Scrim), contentAlignment = Alignment.Center) {
                Icon(VeraUiIcons.Edit, contentDescription = "Edit ${p.name}", tint = Color.White, modifier = Modifier.size(34.dp))
            }
        }
        Spacer(Modifier.height(VeraSpace.md))
        Text(p.name, color = Dx.Text, style = MaterialTheme.typography.labelLarge, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
        if (p.admin) Text(
            "Admin", color = Dx.Muted, style = MaterialTheme.typography.bodySmall,
            modifier = Modifier.padding(top = VeraSpace.xs).background(VeraTokens.Placeholder, RoundedCornerShape(VeraRadius.Small)).padding(horizontal = VeraSpace.sm, vertical = VeraSpace.hair),
        )
        else if (p.stremioPin) Icon(VeraUiIcons.Lock, contentDescription = "Has a PIN", tint = Dx.Muted, modifier = Modifier.padding(top = VeraSpace.xs).size(14.dp))
    }
}

/** The status and navigation bars' height as Android declares them (there before the window's insets are) */
@Composable
private fun systemBarsRoom(): WindowInsets {
    val res = LocalContext.current.resources
    return remember(res) {
        @android.annotation.SuppressLint("DiscouragedApi", "InternalInsetResource")
        fun px(name: String) = res.getIdentifier(name, "dimen", "android").takeIf { it != 0 }?.let { res.getDimensionPixelSize(it) } ?: 0
        WindowInsets(top = px("status_bar_height"), bottom = px("navigation_bar_height"))
    }
}

@Composable
private fun AddTile(onClick: () -> Unit) {
    Column(Modifier.width(124.dp).veraPress(0.95f).clickable(onClick = onClick), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(
            Modifier.padding(VeraSpace.xs).size(112.dp).drawBehind {
                drawRoundRect(VeraTokens.BorderBold, cornerRadius = CornerRadius(VeraRadius.avatar(112.dp).toPx()),
                    style = Stroke(width = 2.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(14f, 10f))))
            },
            contentAlignment = Alignment.Center,
        ) { Icon(VeraUiIcons.Add, contentDescription = null, tint = VeraTokens.TextSecondary, modifier = Modifier.size(44.dp)) }
        Spacer(Modifier.height(VeraSpace.md))
        Text("Add profile", color = Dx.Muted, style = MaterialTheme.typography.bodyLarge, textAlign = TextAlign.Center)
    }
}

// (internal: the title page and Profile ask for the parental PIN too)
@Composable
internal fun PinDialog(why: String, title: String = "Parental PIN", error: String? = null, onCancel: () -> Unit, onPin: (String) -> Unit) {
    var pin by remember { mutableStateOf("") }
    // (the PIN last sent: a wrong-PIN line shows under the field until the PIN is changed)
    var sent by remember { mutableStateOf<String?>(null) }
    VeraDialog(
        title = title,
        onDismiss = onCancel,
        confirmLabel = "OK",
        confirmEnabled = pin.length >= 4,
        onConfirm = { sent = pin; onPin(pin) },
    ) {
        Column {
            Text(why.ifEmpty { "Enter the parental PIN." }, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.height(VeraSpace.md))
            OutlinedTextField(
                value = pin,
                onValueChange = { pin = it.filter(Char::isDigit).take(8) },
                singleLine = true,
                isError = error != null && pin == sent,
                visualTransformation = PasswordVisualTransformation(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword),
            )
            error?.takeIf { pin == sent }?.let {
                Text(it, color = VeraTokens.DestructiveSoft, style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(top = VeraSpace.sm).semantics { liveRegion = LiveRegionMode.Polite })
            }
        }
    }
}

@Composable
internal fun NewPinDialog(stremio: Boolean = false, onCancel: () -> Unit, onPin: (String) -> Unit) {
    val most = if (stremio) 4 else 8
    var pin by remember { mutableStateOf("") }
    var again by remember { mutableStateOf("") }
    VeraDialog(
        title = if (stremio) "Set a PIN" else "Set a parental PIN",
        onDismiss = onCancel,
        confirmLabel = "Set",
        confirmEnabled = (if (stremio) pin.length == 4 else pin.length >= 4) && pin == again,
        onConfirm = { onPin(pin) },
    ) {
        Column {
            Text(if (stremio) "4 digits, asked before opening this profile, in Stremio's apps too." else "4 to 8 digits. It's kept on this phone (each device has its own, as on the computer).", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
            Spacer(Modifier.height(VeraSpace.md))
            OutlinedTextField(value = pin, onValueChange = { pin = it.filter(Char::isDigit).take(most) }, singleLine = true, label = { Text("PIN") },
                visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword))
            OutlinedTextField(value = again, onValueChange = { again = it.filter(Char::isDigit).take(most) }, singleLine = true, label = { Text("Again") },
                visualTransformation = PasswordVisualTransformation(), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.NumberPassword))
        }
    }
}

@Composable
private fun NameDialog(onCancel: () -> Unit, onName: (String) -> Unit) {
    var name by remember { mutableStateOf("") }
    VeraDialog(
        title = "Add profile",
        onDismiss = onCancel,
        confirmLabel = "Add",
        confirmEnabled = name.isNotBlank(),
        onConfirm = { onName(name.trim()) },
    ) {
        OutlinedTextField(value = name, onValueChange = { name = it.take(20) }, singleLine = true, label = { Text("Name") })
    }
}

/**
 * The picker's top-and-bottom darkening (what was a black 60% / 20% / 90% vertical scrim over the art), as a
 * multiplier on the art by row position 0..1; baked into the blurred backdrop before its dither.
 */
private fun whoScrim(t: Float): Float {
    val a = if (t < 0.5f) 0.6f + (0.2f - 0.6f) * (t / 0.5f) else 0.2f + (0.9f - 0.2f) * ((t - 0.5f) / 0.5f)
    return 1f - a
}
