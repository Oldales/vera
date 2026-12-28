package com.notdxbi.dxbi.tv.phone.ui.settings

import android.content.Intent
import android.net.Uri
import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.HorizontalDivider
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
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.Setting
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.net.AddonDescriptor
import com.notdxbi.dxbi.tv.phone.ui.AddonsScreen
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.VeraHeading
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiAppearance
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiCompanion
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraButton
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.veraOpenWebLink
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.filterNotNull
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONObject

/**
 * First-time Setup Wizard gate hosted around [Screens] inside [PhoneApp].
 *
 * - For already-signed-in installs (or accounts that already finished setup on this device),
 *   evaluates synchronously on the first frame to [SetupEntryMode.NONE] with zero flicker or extra work.
 * - For accounts that just came through Sign-in (or resumed mid-wizard), fetches Vera-specific
 *   account signals in parallel under a single 2s ceiling, then opens either the 1-step Returning
 *   summary or the 4-step Setup Wizard.
 * - Never opens automatically on PIN-locked (`mustChoose`) or Kids profiles (`SetupWizardSpec.lean`).
 */
@Composable
fun VeraSetupGate(
    stremio: Stremio,
    content: @Composable () -> Unit,
) {
    val context = LocalContext.current
    val account by stremio.account.collectAsState()
    val guest by stremio.guest.collectAsState()
    val ready by stremio.ready.collectAsState()
    val viewer by stremio.viewer.collectAsState()
    val startupProfiles by stremio.veraStartupProfiles.collectAsState()
    val startupFresh by stremio.veraStartupFresh.collectAsState()
    val shareNote by stremio.veraShareNote.collectAsState()
    val storeState by remember(context) { VeraSetupStore.stateFlow(context) }.collectAsState()

    val storageKey = setupAccountStorageKey(account, guest)
    val signedIn = account?.signedIn == true
    val justEntered = storeState.justEntered
    val pendingStep = storageKey?.let { storeState.pendingStepFor(it) }
    val completed = storageKey?.let { storeState.isCompleted(it) } == true

    var resolvedKey by remember(storageKey) { mutableStateOf<String?>(null) }
    var entryMode by remember(storageKey) { mutableStateOf<SetupEntryMode?>(null) }
    val resumeStep = remember(storageKey) { pendingStep }
    var dismissed by remember(storageKey) { mutableStateOf(false) }
    var initialSettings by remember(storageKey) { mutableStateOf<List<Setting>?>(null) }
    var initialProfiles by remember(storageKey) { mutableStateOf<JSONObject?>(startupProfiles) }

    // Fast path: nothing to show for normal launches on existing installs or completed accounts.
    val wizardAlreadyOpen = entryMode == SetupEntryMode.FULL || entryMode == SetupEntryMode.RETURNING
    val needsEvaluation = storageKey != null && !completed && !dismissed && (wizardAlreadyOpen || justEntered || pendingStep != null)
    if (!needsEvaluation) {
        content()
        return
    }

    // Keyed only on (storageKey, ready) so late startupFresh updates never cancel and restart the wait.
    LaunchedEffect(storageKey, ready) {
        if (resolvedKey == storageKey || dismissed) return@LaunchedEffect
        if (!ready) return@LaunchedEffect

        // Fetch profiles, settings, and share links in parallel within a single 2s ceiling.
        // Assign each result as it arrives so a slow source never discards faster answers.
        var freshProfiles: JSONObject? = startupProfiles?.takeIf { startupFresh && !it.optBoolean("mustChoose", false) }
        var settings: List<Setting> = emptyList()
        var shareState: JSONObject? = null
        withTimeoutOrNull(2_000L) {
            coroutineScope {
                val profilesJob = async {
                    val live = freshProfiles
                        ?: if (startupProfiles?.optBoolean("mustChoose", false) == true) {
                            runCatching { stremio.veraCall("phone.veraProfiles") as? JSONObject }.getOrNull()
                        } else {
                            combine(stremio.veraStartupProfiles, stremio.veraStartupFresh) { p, f ->
                                p.takeIf { f }
                            }.filterNotNull().first()
                        }
                    if (live != null) freshProfiles = live
                }
                val settingsJob = async {
                    settings = runCatching { stremio.settings() }.getOrNull().orEmpty()
                }
                val shareJob = async {
                    if (signedIn) shareState = runCatching { stremio.veraShare("State") }.getOrNull()
                }
                profilesJob.await()
                settingsJob.await()
                shareJob.await()
            }
        }
        if (freshProfiles == null) freshProfiles = stremio.veraStartupProfiles.value
        initialProfiles = freshProfiles
        initialSettings = settings

        val hasDbKey = settings.any { s ->
            s.key in SETUP_DB_KEY_SET && ((s.value as? String)?.isNotBlank() == true || s.sharedBy.isNotBlank())
        }
        val hasShareLink = !shareNote.isNullOrBlank() ||
            ((shareState?.optJSONArray("links")?.length() ?: 0) > 0) ||
            ((shareState?.optJSONArray("from")?.length() ?: 0) > 0)

        val currentId = freshProfiles?.optString("current")
        val list = freshProfiles?.optJSONArray("list")
        var currentKids = viewer?.kids == true
        if (!currentKids && list != null) {
            for (i in 0 until list.length()) {
                val p = list.optJSONObject(i) ?: continue
                if (p.optString("id") == currentId && p.optInt("kids", 0) > 0) {
                    currentKids = true
                    break
                }
            }
        }
        val mustChoose = freshProfiles?.optBoolean("mustChoose", false) == true

        val signals = buildSetupAccountSignals(
            profiles = freshProfiles,
            hasDbKey = hasDbKey,
            hasShareLink = hasShareLink,
        )
        val decision = decideSetupEntry(
            SetupEntryContext(
                ready = true,
                signedIn = signedIn,
                guest = guest,
                mustChoose = mustChoose,
                isKids = currentKids,
                kidsUnlocked = false,
                justEntered = justEntered,
                pending = pendingStep != null,
                completed = completed,
                explicitReopen = false,
                signals = signals,
            ),
        )
        if (decision == SetupEntryMode.NONE) {
            VeraSetupStore.clearJustEntered(context)
        }
        entryMode = decision
        resolvedKey = storageKey
    }

    if (dismissed || entryMode == SetupEntryMode.NONE) {
        content()
        return
    }

    val activeMode = entryMode
    if (activeMode == null) {
        // Quiet loading screen while Vera account signals settle (capped at 2s)
        Box(
            Modifier
                .fillMaxSize()
                .then(VeraLook.ground())
                .windowInsetsPadding(WindowInsets.safeDrawing),
            contentAlignment = Alignment.Center,
        ) {
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(VeraSpace.xl),
            ) {
                LumiCompanion(LumiMood.Loading, size = 104.dp)
                VeraCinemaArc(size = 24.dp, strokeWidth = 2.dp, color = Dx.Accent)
                Text("Checking your setup…", color = Dx.Muted, style = MaterialTheme.typography.bodyMedium)
            }
        }
        return
    }

    val startStep = if (activeMode == SetupEntryMode.FULL && resumeStep != null && resumeStep != SetupWizardStep.RETURNING) {
        resumeStep
    } else {
        setupInitialStep(activeMode) ?: SetupWizardStep.ADDONS
    }

    VeraSetupWizardScreen(
        stremio = stremio,
        initialStep = startStep,
        explicitReopen = false,
        storageKey = storageKey,
        prefetchedProfiles = initialProfiles,
        prefetchedSettings = initialSettings,
        onDone = {
            VeraSetupStore.markCompleted(context, storageKey)
            dismissed = true
        },
    )
}

private val SETUP_DB_KEY_SET = SETUP_DB_KEYS.mapTo(HashSet()) { it.key }

/** Full-screen first-time Setup Wizard (also reopenable from Profile -> Help -> Setup guide). */
@Composable
fun VeraSetupWizardScreen(
    stremio: Stremio,
    initialStep: SetupWizardStep = SetupWizardStep.ADDONS,
    explicitReopen: Boolean = true,
    storageKey: String? = null,
    prefetchedProfiles: JSONObject? = null,
    prefetchedSettings: List<Setting>? = null,
    onDone: () -> Unit,
) {
    val context = LocalContext.current
    val view = LocalView.current
    val scope = rememberCoroutineScope()
    val calm = VeraCalm.current()

    val account by stremio.account.collectAsState()
    val guest by stremio.guest.collectAsState()
    val ready by stremio.ready.collectAsState()
    val viewer by stremio.viewer.collectAsState()
    val addonBundle by stremio.veraAddonBundle.collectAsState()
    val installedAddons by stremio.installedAddons.collectAsState()
    val lumiAppearance by VeraLook.lumiAppearance

    val signedIn = account?.signedIn == true
    val isKids = viewer?.kids == true
    val effectiveKey = storageKey ?: setupAccountStorageKey(account, guest)

    // Defensive lock guard aligned with `SetupWizard.decideEntry` (`kidsUnlocked`):
    // reopening Setup guide on a Kids profile stays closed until the parental PIN is verified.
    var lockState by remember(viewer?.id) {
        mutableStateOf<Boolean?>(if (explicitReopen && isKids) true else false)
    }
    var gatePinWrong by remember(viewer?.id) { mutableStateOf<String?>(null) }
    LaunchedEffect(explicitReopen, viewer?.id, isKids) {
        if (!explicitReopen || !isKids) {
            lockState = false
            return@LaunchedEffect
        }
        when (stremio.veraLocked()) {
            false -> lockState = false
            true -> lockState = stremio.veraUnlock(null)?.optBoolean("ok") != true
            null -> {
                lockState = true
                VeraNotice.say(context, "Vera isn't ready yet. Try again in a moment.")
                onDone()
            }
        }
    }

    var profilesJson by remember { mutableStateOf(prefetchedProfiles) }
    val mustChoose = profilesJson?.optBoolean("mustChoose", false) == true
    val kidsUnlocked = lockState == false
    val reopenAllowed = !explicitReopen || decideSetupEntry(
        SetupEntryContext(
            ready = ready,
            signedIn = signedIn,
            guest = guest,
            mustChoose = mustChoose,
            isKids = isKids,
            kidsUnlocked = kidsUnlocked,
            justEntered = false,
            pending = false,
            completed = false,
            explicitReopen = true,
            signals = SetupAccountSignals(false, false, false, false),
        ),
    ) == SetupEntryMode.FULL

    if (lockState != false || !reopenAllowed) {
        Box(Modifier.fillMaxSize().then(VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing))
        if (lockState == true) {
            PinDialog(
                why = "Setup guide needs the parental PIN.",
                error = gatePinWrong,
                onCancel = onDone,
            ) { pin ->
                gatePinWrong = null
                scope.launch {
                    val r = stremio.veraUnlock(pin)
                    if (r?.optBoolean("ok") == true) lockState = false
                    else gatePinWrong = veraPinLockoutMessage(r) ?: "That isn't the parental PIN."
                }
            }
        }
        return
    }

    var profiles by remember(profilesJson) { mutableStateOf(profilesJson?.let(::Profiles)) }
    var profilesReloads by remember { mutableIntStateOf(0) }
    var settingsList by remember { mutableStateOf(prefetchedSettings) }
    var settingsReloads by remember { mutableIntStateOf(0) }

    LaunchedEffect(profilesReloads) {
        if (profilesJson == null || profilesReloads > 0) {
            (stremio.veraCall("phone.veraProfiles") as? JSONObject)?.let { profilesJson = it }
        }
    }
    LaunchedEffect(settingsReloads) {
        if (settingsList == null || settingsReloads > 0) {
            runCatching { stremio.settings() }.getOrNull()?.let { fresh ->
                if (fresh.isNotEmpty() || settingsList == null) settingsList = fresh
            }
        }
    }

    val canManage = profiles?.canManage ?: true
    val activeSteps = remember(signedIn, canManage) { setupStepsFor(signedIn, canManage) }

    var step by rememberSaveable { mutableStateOf(initialStep) }
    LaunchedEffect(signedIn, canManage, step) {
        if (step != SetupWizardStep.RETURNING && !setupIsActiveFullStep(step, signedIn, canManage)) {
            step = SetupWizardStep.API_KEYS
        }
    }
    // Persist progress for first-time runs so leaving to a browser for API keys resumes on the same step
    LaunchedEffect(step, explicitReopen, effectiveKey) {
        if (!explicitReopen && effectiveKey != null && step != SetupWizardStep.RETURNING) {
            VeraSetupStore.setPendingStep(context, effectiveKey, step)
        }
    }

    // Sub-flows hosted in-place inside the wizard
    var showShareEnter by rememberSaveable { mutableStateOf(false) }
    var showAddons by rememberSaveable { mutableStateOf(false) }
    var editPin by remember { mutableStateOf<String?>(null) }
    var askEditPinFor by remember { mutableStateOf<Profile?>(null) }
    var editPinWrong by remember { mutableStateOf<String?>(null) }
    var editTarget by remember { mutableStateOf<Profile?>(null) }
    var showAddProfile by remember { mutableStateOf(false) }
    var showSetPin by remember { mutableStateOf(false) }
    var editingDbKey by remember { mutableStateOf<SetupDbKeyInfo?>(null) }

    if (showShareEnter) {
        BackHandler { showShareEnter = false }
        VeraShareEnterScreen(
            stremio = stremio,
            onBack = {
                showShareEnter = false
                stremio.loadAddons()
                settingsReloads++
            },
            onHome = {
                showShareEnter = false
                stremio.loadAddons()
                settingsReloads++
                val next = setupNextStep(SetupWizardStep.ADDONS, signedIn, canManage)
                if (next != null) step = next else onDone()
            },
        )
        return
    }

    if (showAddons) {
        BackHandler {
            showAddons = false
            stremio.loadAddons()
        }
        AddonsScreen(
            stremio = stremio,
            onBack = {
                showAddons = false
                stremio.loadAddons()
            },
        )
        return
    }

    val settledAddons = addonBundle?.addons.orEmpty()
    val streamAddons = remember(settledAddons) { streamAddonsOf(settledAddons) }
    val addonsSettled = addonBundle?.settled == true

    fun finishWizard() {
        VeraHaptics.confirm(view)
        if (!explicitReopen && effectiveKey != null) {
            VeraSetupStore.markCompleted(context, effectiveKey)
        }
        onDone()
    }

    fun stepBack() {
        val prev = setupPrevStep(step, signedIn, canManage)
        if (prev != null) {
            VeraHaptics.tick(view)
            step = prev
        } else if (explicitReopen) {
            onDone()
        }
    }

    val canGoBack = setupPrevStep(step, signedIn, canManage) != null || explicitReopen
    // On the first step of a first-time run, let system Back exit the app cleanly instead of trapping the user.
    BackHandler(enabled = canGoBack) {
        stepBack()
    }

    val stepPosition = activeSteps.indexOf(step)

    Column(
        Modifier
            .fillMaxSize()
            .then(VeraLook.ground())
            .windowInsetsPadding(WindowInsets.safeDrawing)
            .imePadding(),
    ) {
        // Quiet top bar: Back (when available), segmented step progress (in full wizard), and Skip/Done
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = 56.dp)
                .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.xs),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            if (canGoBack) {
                IconButton(
                    onClick = { stepBack() },
                    modifier = Modifier.size(VeraSize.touch).veraPress(0.92f),
                ) {
                    Icon(
                        if (setupPrevStep(step, signedIn, canManage) == null) VeraUiIcons.Close else VeraUiIcons.ArrowBack,
                        contentDescription = if (setupPrevStep(step, signedIn, canManage) == null) "Close setup" else "Previous step",
                        tint = Dx.Text,
                    )
                }
            } else {
                Spacer(Modifier.width(VeraSize.touch))
            }

            if (step != SetupWizardStep.RETURNING && stepPosition >= 0) {
                Row(
                    Modifier
                        .weight(1f)
                        .padding(horizontal = VeraSpace.md),
                    horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    activeSteps.forEachIndexed { idx, _ ->
                        val active = idx <= stepPosition
                        Box(
                            Modifier
                                .weight(1f)
                                .height(3.dp)
                                .clip(CircleShape)
                                .background(if (active) VeraTokens.Ivory else VeraTokens.Hairline),
                        )
                    }
                }
            } else {
                Spacer(Modifier.weight(1f))
            }

            if (step != SetupWizardStep.RETURNING && (explicitReopen || step != SetupWizardStep.LUMI)) {
                TextButton(
                    onClick = { finishWizard() },
                    modifier = Modifier.heightIn(min = VeraSize.touch).veraPress(0.95f),
                ) {
                    Text(
                        if (explicitReopen) "Done" else "Skip",
                        color = Dx.Muted,
                        style = MaterialTheme.typography.labelLarge,
                    )
                }
            } else {
                Spacer(Modifier.width(VeraSize.touch))
            }
        }

        // Step content with quiet darkroom crossfade (zero bounce)
        AnimatedContent(
            targetState = step,
            modifier = Modifier.weight(1f).fillMaxWidth(),
            transitionSpec = {
                if (calm) {
                    EnterTransition.None togetherWith ExitTransition.None
                } else {
                    fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)) togetherWith
                        fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate))
                }
            },
            label = "setupStep",
        ) { current ->
            when (current) {
                SetupWizardStep.RETURNING -> ReturningStep(
                    profiles = profiles,
                    streamAddons = streamAddons,
                    settingsList = settingsList.orEmpty(),
                    lumiAppearance = lumiAppearance,
                    onStartWatching = { finishWizard() },
                    onReviewSetup = {
                        VeraHaptics.tick(view)
                        step = SetupWizardStep.ADDONS
                    },
                )

                SetupWizardStep.ADDONS -> AddonsStep(
                    signedIn = signedIn,
                    isKids = isKids,
                    kidsUnlocked = kidsUnlocked,
                    addonsSettled = addonsSettled,
                    streamAddons = streamAddons,
                    totalAddonCount = maxOf(settledAddons.size, installedAddons.size),
                    onUseShareCode = { showShareEnter = true },
                    onBrowseAddons = {
                        stremio.loadAddons()
                        showAddons = true
                    },
                    onContinue = {
                        val next = setupNextStep(SetupWizardStep.ADDONS, signedIn, canManage)
                        if (next != null) step = next else finishWizard()
                    },
                )

                SetupWizardStep.PROFILE -> ProfileStep(
                    profiles = profiles,
                    onEdit = { target ->
                        if (profiles?.editNeedsPin == true && editPin == null) {
                            askEditPinFor = target
                            editPinWrong = null
                        } else {
                            editTarget = target
                        }
                    },
                    onAddProfile = { showAddProfile = true },
                    onSetPin = { showSetPin = true },
                    onContinue = {
                        val next = setupNextStep(SetupWizardStep.PROFILE, signedIn, canManage)
                        if (next != null) step = next else finishWizard()
                    },
                )

                SetupWizardStep.API_KEYS -> ApiKeysStep(
                    settingsList = settingsList.orEmpty(),
                    onEditKey = { editingDbKey = it },
                    onContinue = {
                        val next = setupNextStep(SetupWizardStep.API_KEYS, signedIn, canManage)
                        if (next != null) step = next else finishWizard()
                    },
                )

                SetupWizardStep.LUMI -> LumiStep(
                    appearance = lumiAppearance,
                    onChange = { VeraLook.setLumiAppearance(it) },
                    onFinish = { finishWizard() },
                )
            }
        }
    }

    // ---- Modal sheets and dialogs invoked from steps ----

    askEditPinFor?.let { target ->
        PinDialog(
            why = "Editing profiles needs the parental PIN.",
            error = editPinWrong,
            onCancel = { askEditPinFor = null; editPinWrong = null },
        ) { pin ->
            editPinWrong = null
            scope.launch {
                val res = stremio.veraCall("phone.veraPinCheck", pin) as? JSONObject
                if (res?.optBoolean("ok") == true) {
                    editPin = pin
                    askEditPinFor = null
                    editTarget = target
                } else {
                    editPinWrong = veraPinLockoutMessage(res) ?: "That isn't the parental PIN."
                }
            }
        }
    }

    val pData = profiles
    editTarget?.let { target ->
        if (pData != null) {
            EditProfile(
                stremio = stremio,
                p = target,
                d = pData,
                pin = editPin,
                onPin = { editPin = it },
                onClose = { changed ->
                    editTarget = null
                    if (changed) {
                        profilesReloads++
                        stremio.veraLoadStartup(forNextStart = true)
                    }
                },
            )
        }
    }

    if (showAddProfile && pData != null) {
        AddProfileWizardDialog(
            stremio = stremio,
            ages = pData.ages,
            initialPin = editPin,
            onVerifiedPin = { editPin = it },
            onDismiss = { showAddProfile = false },
            onAdded = {
                showAddProfile = false
                profilesReloads++
                stremio.veraLoadStartup(forNextStart = true)
            },
        )
    }

    if (showSetPin) {
        NewPinDialog(
            stremio = false,
            onCancel = { showSetPin = false },
        ) { newPin ->
            scope.launch {
                val r = stremio.veraCall("phone.veraSetParentPin", newPin) as? JSONObject
                if (r?.optBoolean("ok") == true) {
                    editPin = newPin
                    showSetPin = false
                    profilesReloads++
                    stremio.veraLoadStartup(forNextStart = true)
                    VeraNotice.say(context, "Parental PIN set.")
                } else {
                    VeraNotice.say(context, r?.optString("error")?.ifEmpty { null } ?: "Couldn't set the PIN.")
                }
            }
        }
    }

    editingDbKey?.let { keyInfo ->
        val setting = settingsList.orEmpty().firstOrNull { it.key == keyInfo.key }
        SetupApiKeySheet(
            info = keyInfo,
            currentValue = (setting?.value as? String).orEmpty(),
            sharedBy = setting?.sharedBy.orEmpty(),
            onDismiss = { editingDbKey = null },
            onSave = { value ->
                editingDbKey = null
                val clean = value.trim()
                settingsList = settingsList?.map { if (it.key == keyInfo.key) it.copy(value = clean) else it }
                scope.launch {
                    stremio.saveSetting(keyInfo.key, clean)
                    settingsReloads++
                }
            },
        )
    }
}

// ---------------------------------------------------------------------------------------------------
// Step 0: Returning account 1-step summary ("Welcome back")

@Composable
private fun ReturningStep(
    profiles: Profiles?,
    streamAddons: List<AddonDescriptor>,
    settingsList: List<Setting>,
    lumiAppearance: LumiAppearance,
    onStartWatching: () -> Unit,
    onReviewSetup: () -> Unit,
) {
    val activeProfile = profiles?.list?.firstOrNull { it.id == profiles.current } ?: profiles?.list?.firstOrNull()
    val profileCount = profiles?.list?.size ?: 1
    val profileLine = when {
        profileCount > 1 -> "$profileCount profiles on this account"
        activeProfile != null && activeProfile.name.isNotBlank() -> activeProfile.name
        else -> "1 profile ready"
    }
    val addonLine = when (streamAddons.size) {
        0 -> "No stream addons installed yet"
        1 -> "1 stream addon (${streamAddons.first().name})"
        else -> "${streamAddons.size} stream addons ready"
    }
    val addedKeys = SETUP_DB_KEYS.filter { info ->
        val s = settingsList.firstOrNull { it.key == info.key }
        (s?.value as? String)?.isNotBlank() == true || s?.sharedBy?.isNotBlank() == true
    }
    val keysLine = if (addedKeys.isEmpty()) "Not added" else addedKeys.joinToString(" · ") { it.name }
    val lumiLine = if (lumiAppearance.isDefault) "Default look" else lumiAppearance.summaryLabel()

    Column(Modifier.fillMaxSize()) {
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Gutter),
        ) {
            Spacer(Modifier.height(VeraSpace.lg))
            LumiCompanion(LumiMood.Idle, size = 88.dp)
            Spacer(Modifier.height(VeraSpace.lg))
            Text(
                activeProfile?.name?.takeIf { it.isNotBlank() }?.let { "Welcome back, $it" } ?: "Welcome back",
                color = VeraTokens.Ivory,
                fontFamily = VeraHeading,
                fontWeight = FontWeight.Bold,
                fontSize = 28.sp,
                lineHeight = 33.sp,
                modifier = Modifier.semantics { heading() },
            )
            Spacer(Modifier.height(VeraSpace.sm))
            Text(
                "Your Vera setup came along with your Stremio account.",
                color = Dx.Muted,
                style = MaterialTheme.typography.bodyMedium,
            )

            Spacer(Modifier.height(VeraSpace.xxl))

            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(VeraRadius.Sheet))
                    .background(Dx.Surface)
                    .border(1.dp, VeraTokens.Hairline, RoundedCornerShape(VeraRadius.Sheet)),
            ) {
                SummaryRow(VeraUiIcons.ProfileOff, "Profiles", profileLine)
                HorizontalDivider(color = VeraTokens.Hairline)
                SummaryRow(VeraUiIcons.AddonsOff, "Addons", addonLine)
                HorizontalDivider(color = VeraTokens.Hairline)
                SummaryRow(VeraUiIcons.Key, "Database keys", keysLine)
                HorizontalDivider(color = VeraTokens.Hairline)
                SummaryRow(VeraUiIcons.Palette, "Lumi", lumiLine)
            }
            Spacer(Modifier.height(VeraSpace.xxl))
        }

        Column(
            Modifier
                .fillMaxWidth()
                .padding(horizontal = Gutter, vertical = VeraSpace.lg),
            verticalArrangement = Arrangement.spacedBy(VeraSpace.sm),
        ) {
            VeraButton(
                label = "Start watching",
                icon = null,
                primary = true,
                modifier = Modifier.fillMaxWidth(),
                onClick = onStartWatching,
            )
            VeraButton(
                label = "Review setup",
                icon = null,
                primary = false,
                modifier = Modifier.fillMaxWidth(),
                onClick = onReviewSetup,
            )
        }
    }
}

@Composable
private fun SummaryRow(icon: androidx.compose.ui.graphics.vector.ImageVector, title: String, value: String) {
    Row(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.md + VeraSpace.xs),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(VeraSpace.md))
        Column(Modifier.weight(1f)) {
            Text(title, color = Dx.Text, style = MaterialTheme.typography.titleSmall)
            Text(value, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
    }
}

// ---------------------------------------------------------------------------------------------------
// Step 1: Addons & Share setup code

@Composable
private fun AddonsStep(
    signedIn: Boolean,
    isKids: Boolean,
    kidsUnlocked: Boolean,
    addonsSettled: Boolean,
    streamAddons: List<AddonDescriptor>,
    totalAddonCount: Int,
    onUseShareCode: () -> Unit,
    onBrowseAddons: () -> Unit,
    onContinue: () -> Unit,
) {
    val canShare = setupCanUseShareCode(signedIn, isKids, kidsUnlocked)
    val hasStreams = streamAddons.isNotEmpty()

    Column(Modifier.fillMaxSize()) {
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Gutter),
        ) {
            StepHeading(
                title = "Your addons",
                subtitle = "Vera plays through your Stremio addons — it adds no stream sources of its own.",
            )

            Spacer(Modifier.height(VeraSpace.xl))

            // Live stream-addon status card
            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(VeraRadius.Sheet))
                    .background(Dx.Surface)
                    .border(1.dp, VeraTokens.Hairline, RoundedCornerShape(VeraRadius.Sheet))
                    .padding(VeraSpace.lg),
                verticalArrangement = Arrangement.spacedBy(VeraSpace.sm),
            ) {
                Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                    Icon(
                        if (hasStreams) VeraUiIcons.CheckCircle else VeraUiIcons.AddonsOff,
                        contentDescription = null,
                        tint = if (hasStreams) VeraTokens.StatusOk else Dx.Muted,
                        modifier = Modifier.size(20.dp),
                    )
                    Text(
                        when {
                            hasStreams && streamAddons.size == 1 -> "1 stream addon ready"
                            hasStreams -> "${streamAddons.size} stream addons ready"
                            !addonsSettled -> "Checking your addons…"
                            else -> "No stream addons yet"
                        },
                        color = Dx.Text,
                        style = MaterialTheme.typography.titleSmall.copy(fontFeatureSettings = "tnum"),
                    )
                }
                Text(
                    when {
                        hasStreams -> {
                            val names = streamAddons.take(4).map { it.name.ifBlank { it.id } }
                            val extra = streamAddons.size - names.size
                            if (extra > 0) names.joinToString(" · ") + " · +$extra more" else names.joinToString(" · ")
                        }
                        !addonsSettled -> "Reading the addons on your account."
                        totalAddonCount > 0 -> "You have catalog addons, but none that supply streams yet. Use a friend's Share code or add your own below."
                        else -> "Bring a friend's setup with a Share code, or browse addons to add your own."
                    },
                    color = Dx.Muted,
                    style = MaterialTheme.typography.bodySmall,
                )
            }

            Spacer(Modifier.height(VeraSpace.lg))

            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(VeraRadius.Sheet))
                    .background(Dx.Surface)
                    .border(1.dp, VeraTokens.Hairline, RoundedCornerShape(VeraRadius.Sheet)),
            ) {
                if (canShare) {
                    WizardActionRow(
                        icon = VeraShareParts.GroupAdd,
                        title = "Use a Share setup code",
                        subtitle = "Copy a friend's addons, Home and settings with an 8-character code",
                        onClick = onUseShareCode,
                    )
                    HorizontalDivider(color = VeraTokens.Hairline)
                }
                WizardActionRow(
                    icon = VeraUiIcons.AddonsOff,
                    title = "Browse addons",
                    subtitle = "Install community addons or paste an addon manifest URL",
                    onClick = onBrowseAddons,
                )
            }

            if (!signedIn) {
                Spacer(Modifier.height(VeraSpace.md))
                Text(
                    "Sign in with a Stremio account in Profile to use Share codes and keep addons synced across devices.",
                    color = Dx.Muted,
                    style = MaterialTheme.typography.bodySmall,
                )
            }
            Spacer(Modifier.height(VeraSpace.xxl))
        }

        StepFooter(
            note = if (!hasStreams) "You can add or change addons anytime under Profile → Addons." else null,
            primaryLabel = if (hasStreams) "Continue" else "Continue without stream addons",
            onPrimary = onContinue,
        )
    }
}

// ---------------------------------------------------------------------------------------------------
// Step 2: Your profile & optional Kids profile / PIN

@Composable
private fun ProfileStep(
    profiles: Profiles?,
    onEdit: (Profile) -> Unit,
    onAddProfile: () -> Unit,
    onSetPin: () -> Unit,
    onContinue: () -> Unit,
) {
    val list = profiles?.list.orEmpty()

    Column(Modifier.fillMaxSize()) {
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Gutter),
        ) {
            StepHeading(
                title = "Who's watching?",
                subtitle = "Each profile keeps its own history, Home and recommendations. Add a Kids profile with an age limit or PIN if you share this account.",
            )

            Spacer(Modifier.height(VeraSpace.xl))

            if (profiles == null) {
                Box(Modifier.fillMaxWidth().padding(vertical = VeraSpace.xxl), contentAlignment = Alignment.Center) {
                    VeraCinemaArc(size = 24.dp, strokeWidth = 2.dp, color = Dx.Accent)
                }
            } else {
                Column(
                    Modifier
                        .fillMaxWidth()
                        .clip(RoundedCornerShape(VeraRadius.Sheet))
                        .background(Dx.Surface)
                        .border(1.dp, VeraTokens.Hairline, RoundedCornerShape(VeraRadius.Sheet)),
                ) {
                    list.forEachIndexed { idx, p ->
                        if (idx > 0) HorizontalDivider(color = VeraTokens.Hairline)
                        val meta = buildList {
                            if (p.id == profiles.current) add("Active")
                            if (p.kids > 0) add("Kids ${p.kids}+")
                            if (p.pinToOpen || p.stremioPin) add("PIN locked")
                        }.joinToString(" · ").ifEmpty {
                            if (profiles.stremio) "Tap to edit name, picture, Kids limit or 4-digit PIN"
                            else "Tap to change name, picture, Kids limit or PIN"
                        }

                        Row(
                            Modifier
                                .fillMaxWidth()
                                .heightIn(min = 64.dp)
                                .veraPress(0.985f)
                                .clickable(role = Role.Button) { onEdit(p) }
                                .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.md),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Avatar(p.name, p.colour, p.icon, p.image, 44.dp)
                            Spacer(Modifier.width(VeraSpace.md))
                            Column(Modifier.weight(1f)) {
                                Text(p.name.ifBlank { "Profile" }, color = Dx.Text, style = MaterialTheme.typography.titleSmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(meta, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            Icon(VeraUiIcons.Edit, contentDescription = "Edit ${p.name}", tint = Dx.Muted, modifier = Modifier.size(18.dp))
                        }
                    }
                }

                Spacer(Modifier.height(VeraSpace.lg))

                if (profiles.canAdd) {
                    VeraButton(
                        label = "Add a profile",
                        icon = VeraUiIcons.Add,
                        primary = false,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = onAddProfile,
                    )
                }

                if (!profiles.stremio && !profiles.pinSet) {
                    Spacer(Modifier.height(VeraSpace.sm))
                    VeraButton(
                        label = "Set a parental PIN",
                        icon = VeraUiIcons.Lock,
                        primary = false,
                        modifier = Modifier.fillMaxWidth(),
                        onClick = onSetPin,
                    )
                    Spacer(Modifier.height(VeraSpace.xs))
                    Text(
                        "Optional. Locks adult profiles or keeps Kids profiles from switching out and changing settings.",
                        color = Dx.Muted,
                        style = MaterialTheme.typography.bodySmall,
                    )
                }
            }

            Spacer(Modifier.height(VeraSpace.xxl))
        }

        StepFooter(
            note = "You can add or edit profiles anytime by tapping your picture on Profile.",
            primaryLabel = "Continue",
            onPrimary = onContinue,
        )
    }
}

@Composable
private fun AddProfileWizardDialog(
    stremio: Stremio,
    ages: List<Pair<Int, String>>,
    initialPin: String?,
    onVerifiedPin: (String) -> Unit,
    onDismiss: () -> Unit,
    onAdded: () -> Unit,
) {
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf("") }
    var isKids by remember { mutableStateOf(false) }
    var kidsAge by remember { mutableIntStateOf(ages.firstOrNull()?.first ?: 7) }
    var saving by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }
    var askPinWhy by remember { mutableStateOf<String?>(null) }
    var pinWrong by remember { mutableStateOf<String?>(null) }

    fun submit(pin: String?) {
        if (saving || name.isBlank()) return
        saving = true
        problem = null
        scope.launch {
            val added = stremio.veraCall("phone.veraAddViewer", name.trim(), pin) as? JSONObject
            when {
                added == null -> {
                    saving = false
                    problem = "Couldn't add the profile right now."
                }
                added.optBoolean("needPin") -> {
                    saving = false
                    pinWrong = null
                    askPinWhy = added.optString("why").ifEmpty { "Adding a profile needs the parental PIN." }
                }
                added.optBoolean("wrongPin") -> {
                    saving = false
                    pinWrong = veraPinLockoutMessage(added) ?: "That isn't the parental PIN."
                    askPinWhy = "Adding a profile needs the parental PIN."
                }
                added.optBoolean("ok") -> {
                    if (!pin.isNullOrEmpty()) onVerifiedPin(pin)
                    askPinWhy = null
                    pinWrong = null
                    val newId = added.optString("id")
                    if (isKids && newId.isNotEmpty()) {
                        val change = JSONObject().put("kids", kidsAge)
                        val saved = stremio.veraCall("phone.veraSaveProfile", newId, change, pin) as? JSONObject
                        if (saved?.optBoolean("ok") != true) {
                            saving = false
                            problem = saved?.optString("error")?.ifEmpty { null } ?: "Profile added, but couldn't set the Kids age limit."
                            return@launch
                        }
                    }
                    saving = false
                    onAdded()
                }
                else -> {
                    saving = false
                    problem = added.optString("error").ifEmpty { "Couldn't add the profile right now." }
                }
            }
        }
    }

    askPinWhy?.let { why ->
        PinDialog(
            why = why,
            error = pinWrong,
            onCancel = { askPinWhy = null; pinWrong = null },
        ) { typedPin ->
            pinWrong = null
            submit(typedPin)
        }
        return
    }

    VeraDialog(
        title = "Add a profile",
        onDismiss = { if (!saving) onDismiss() },
        confirmLabel = if (saving) "Adding…" else "Add",
        confirmEnabled = !saving && name.isNotBlank(),
        onConfirm = { submit(initialPin) },
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
            OutlinedTextField(
                value = name,
                onValueChange = { name = it.take(20); problem = null },
                singleLine = true,
                enabled = !saving,
                label = { Text("Name") },
                placeholder = { Text("Alex, Kids…", color = Dx.Faint) },
                colors = OutlinedTextFieldDefaults.colors(
                    focusedTextColor = Dx.Text,
                    unfocusedTextColor = Dx.Text,
                    focusedBorderColor = Dx.Text,
                    unfocusedBorderColor = Dx.Line,
                    cursorColor = Dx.Accent,
                ),
                modifier = Modifier.fillMaxWidth(),
            )
            Toggle("Kids profile", "Only titles rated for their age", isKids) { isKids = it }
            if (isKids && ages.isNotEmpty()) {
                Row(
                    Modifier.horizontalScroll(rememberScrollState()),
                    horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                ) {
                    ages.forEach { (age, label) ->
                        Chip(label, kidsAge == age) { kidsAge = age }
                    }
                }
            }
            problem?.let {
                Text(it, color = VeraTokens.DestructiveSoft, style = MaterialTheme.typography.bodySmall)
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------------
// Step 3: Optional Database API keys (TMDB, TVDB, MDBList)

@Composable
private fun ApiKeysStep(
    settingsList: List<Setting>,
    onEditKey: (SetupDbKeyInfo) -> Unit,
    onContinue: () -> Unit,
) {
    val addedCount = SETUP_DB_KEYS.count { info ->
        val s = settingsList.firstOrNull { it.key == info.key }
        (s?.value as? String)?.isNotBlank() == true || s?.sharedBy?.isNotBlank() == true
    }

    Column(Modifier.fillMaxSize()) {
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState())
                .padding(horizontal = Gutter),
        ) {
            StepHeading(
                title = "Database API keys",
                subtitle = "All three are free and optional. Add whichever you want for richer search, artwork and ratings.",
            )

            Spacer(Modifier.height(VeraSpace.xl))

            Column(
                Modifier
                    .fillMaxWidth()
                    .clip(RoundedCornerShape(VeraRadius.Sheet))
                    .background(Dx.Surface)
                    .border(1.dp, VeraTokens.Hairline, RoundedCornerShape(VeraRadius.Sheet)),
            ) {
                SETUP_DB_KEYS.forEachIndexed { idx, info ->
                    if (idx > 0) HorizontalDivider(color = VeraTokens.Hairline)
                    val s = settingsList.firstOrNull { it.key == info.key }
                    val ownValue = (s?.value as? String).orEmpty()
                    val sharedBy = s?.sharedBy.orEmpty()
                    // DESIGN.md: one plain line — Added / Not added / Shared by … · what it's for (no status pills)
                    val statusPrefix = when {
                        ownValue.isNotBlank() -> "Added"
                        sharedBy.isNotBlank() -> "Shared by $sharedBy"
                        else -> "Not added"
                    }
                    WizardActionRow(
                        icon = if (ownValue.isNotBlank() || sharedBy.isNotBlank()) VeraUiIcons.CheckCircle else VeraUiIcons.Key,
                        iconTint = if (ownValue.isNotBlank() || sharedBy.isNotBlank()) VeraTokens.StatusOk else Dx.Muted,
                        title = info.name,
                        subtitle = "$statusPrefix · ${info.summary}",
                        onClick = { onEditKey(info) },
                    )
                }
            }

            Spacer(Modifier.height(VeraSpace.md))
            Text(
                "Keys stay on this phone unless you turn on Encrypted API-key sync under Settings → AI & API keys.",
                color = Dx.Muted,
                style = MaterialTheme.typography.bodySmall,
            )
            Spacer(Modifier.height(VeraSpace.xxl))
        }

        StepFooter(
            note = "You can add or change keys anytime in Settings → AI & API keys.",
            primaryLabel = if (addedCount > 0) "Continue" else "Skip for now",
            onPrimary = onContinue,
        )
    }
}

@Composable
private fun SetupApiKeySheet(
    info: SetupDbKeyInfo,
    currentValue: String,
    sharedBy: String,
    onDismiss: () -> Unit,
    onSave: (String) -> Unit,
) {
    val context = LocalContext.current
    var text by remember(info.key, currentValue) { mutableStateOf(currentValue) }
    var linkError by remember(info.key) { mutableStateOf<String?>(null) }

    SettingSheet(onDismiss = onDismiss) {
        SheetHeading(info.name, info.summary)
        if (currentValue.isBlank() && sharedBy.isNotBlank()) {
            Text(
                "Using $sharedBy's key. Paste your own to use it instead.",
                color = Dx.Muted,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(horizontal = VeraSpace.xl).padding(bottom = VeraSpace.sm),
            )
        }
        SheetField(
            value = text,
            onValue = { text = it },
            placeholder = "Paste your ${info.name} key",
            secret = true,
            modifier = Modifier.padding(horizontal = VeraSpace.xl),
        )
        Spacer(Modifier.height(VeraSpace.sm))
        Row(
            Modifier
                .fillMaxWidth()
                .heightIn(min = VeraSize.touch)
                .padding(horizontal = VeraSpace.xl)
                .clip(RoundedCornerShape(VeraRadius.Control))
                .veraPress(0.98f)
                .clickable(role = Role.Button) {
                    linkError = veraOpenWebLink("No browser found to open ${info.name}.") {
                        context.startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(info.signupUrl)))
                    }
                },
            verticalAlignment = Alignment.CenterVertically,
            horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs),
        ) {
            Text(
                info.signupLabel,
                color = Dx.Text,
                style = MaterialTheme.typography.bodyMedium.copy(textDecoration = TextDecoration.Underline),
            )
            Icon(VeraUiIcons.NorthEast, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(16.dp))
        }
        linkError?.let {
            Text(
                it,
                color = VeraTokens.DestructiveSoft,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier.padding(horizontal = VeraSpace.xl, vertical = VeraSpace.xs),
            )
        }
        SheetButtons(
            start = if (currentValue.isNotBlank()) {
                { SheetButton("Clear") { onSave("") } }
            } else null,
        ) {
            SheetButton("Cancel", onClick = onDismiss)
            SheetButton("Save", primary = true, enabled = text.trim() != currentValue.trim()) {
                onSave(text)
            }
        }
    }
}

// ---------------------------------------------------------------------------------------------------
// Step 4: Customise Lumi

@Composable
private fun LumiStep(
    appearance: LumiAppearance,
    onChange: (LumiAppearance) -> Unit,
    onFinish: () -> Unit,
) {
    val view = LocalView.current
    Column(Modifier.fillMaxSize()) {
        Column(
            Modifier
                .weight(1f)
                .verticalScroll(rememberScrollState()),
        ) {
            Row(
                Modifier
                    .fillMaxWidth()
                    .padding(horizontal = Gutter),
                verticalAlignment = Alignment.Top,
                horizontalArrangement = Arrangement.SpaceBetween,
            ) {
                Column(Modifier.weight(1f)) {
                    Text(
                        "Make Lumi yours",
                        color = VeraTokens.Ivory,
                        fontFamily = VeraHeading,
                        fontWeight = FontWeight.Bold,
                        fontSize = 28.sp,
                        lineHeight = 33.sp,
                        modifier = Modifier.semantics { heading() },
                    )
                    Spacer(Modifier.height(VeraSpace.xs))
                    Text(
                        "Your companion on launch, empty pages and while streams load.",
                        color = Dx.Muted,
                        style = MaterialTheme.typography.bodyMedium,
                    )
                }
                if (!appearance.isDefault) {
                    TextButton(
                        onClick = {
                            VeraHaptics.tick(view)
                            onChange(LumiAppearance.Default)
                        },
                        modifier = Modifier.heightIn(min = VeraSize.touch).veraPress(0.95f),
                    ) {
                        Text("Reset", color = Dx.Muted, style = MaterialTheme.typography.labelLarge)
                    }
                }
            }

            Spacer(Modifier.height(VeraSpace.lg))

            LumiCustomizerContent(
                appearance = appearance,
                onChange = onChange,
                showHeader = false,
                stageHeight = 228.dp,
                modifier = Modifier.fillMaxWidth(),
            )
            Spacer(Modifier.height(VeraSpace.lg))
        }

        StepFooter(
            note = null,
            primaryLabel = "Finish setup",
            onPrimary = onFinish,
        )
    }
}

// ---------------------------------------------------------------------------------------------------
// Shared quiet wizard layout pieces

@Composable
private fun StepHeading(title: String, subtitle: String) {
    Spacer(Modifier.height(VeraSpace.sm))
    Text(
        title,
        color = VeraTokens.Ivory,
        fontFamily = VeraHeading,
        fontWeight = FontWeight.Bold,
        fontSize = 28.sp,
        lineHeight = 33.sp,
        modifier = Modifier.semantics { heading() },
    )
    Spacer(Modifier.height(VeraSpace.sm))
    Text(
        subtitle,
        color = Dx.Muted,
        style = MaterialTheme.typography.bodyMedium,
    )
}

@Composable
private fun WizardActionRow(
    icon: androidx.compose.ui.graphics.vector.ImageVector,
    title: String,
    subtitle: String,
    iconTint: androidx.compose.ui.graphics.Color = Dx.Muted,
    onClick: () -> Unit,
) {
    val view = LocalView.current
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 64.dp)
            .veraPress(0.985f)
            .clickable(role = Role.Button) {
                VeraHaptics.tick(view)
                onClick()
            }
            .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(icon, contentDescription = null, tint = iconTint, modifier = Modifier.size(22.dp))
        Spacer(Modifier.width(VeraSpace.md))
        Column(Modifier.weight(1f)) {
            Text(title, color = Dx.Text, style = MaterialTheme.typography.titleSmall)
            Text(subtitle, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
        }
        Spacer(Modifier.width(VeraSpace.sm))
        Icon(VeraUiIcons.ChevronRight, contentDescription = null, tint = Dx.Faint, modifier = Modifier.size(20.dp))
    }
}

@Composable
private fun StepFooter(
    note: String?,
    primaryLabel: String,
    onPrimary: () -> Unit,
) {
    Column(
        Modifier
            .fillMaxWidth()
            .padding(horizontal = Gutter)
            .padding(top = VeraSpace.sm, bottom = VeraSpace.lg),
        verticalArrangement = Arrangement.spacedBy(VeraSpace.sm),
    ) {
        if (!note.isNullOrBlank()) {
            Text(note, color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
        }
        VeraButton(
            label = primaryLabel,
            icon = null,
            primary = true,
            modifier = Modifier.fillMaxWidth(),
            onClick = onPrimary,
        )
    }
}
