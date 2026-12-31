package com.notdxbi.dxbi.tv.phone.ui.settings

import android.content.ComponentName
import android.content.pm.PackageManager
import android.util.Log
import androidx.compose.foundation.Image
import androidx.compose.runtime.produceState
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.core.graphics.drawable.toBitmap
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraAppIcon
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import androidx.compose.foundation.selection.selectable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.SheetValue
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalClipboardManager
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.Setting
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSheetHandle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSwitch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import kotlinx.coroutines.ensureActive
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

// ---------------------------------------------------------------------------------------------------
// Sheets: one look for all of them (Search's 24 dp handle, the setting's name and its whole explanation)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun SettingSheet(onDismiss: () -> Unit, busy: Boolean? = null, closing: Boolean = false, content: @Composable ColumnScope.() -> Unit) {
    // (busy: a swipe, a tap beside it and Back leave it where it is. null: a sheet that never is)
    val busyNow by rememberUpdatedState(busy == true)
    val sheet = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { !busyNow || it != SheetValue.Hidden })
    val scope = rememberCoroutineScope()
    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = sheet,
        // (Material reads this once, from Android 13 on, and hides the sheet before it asks anyone: one that can be busy
        // has a Back of its own)
        properties = ModalBottomSheetProperties(shouldDismissOnBackPress = busy == null),
        containerColor = Dx.Surface,
        dragHandle = { VeraSheetHandle() },
    ) {
        // (its button can still be tapped while the sheet goes away: then it comes back, or nobody sees how that went)
        LaunchedEffect(busy) { if (busy == true) sheet.show() }
        // (one of its choices was taken: it slides away first, then [onDismiss])
        LaunchedEffect(closing) {
            if (!closing) return@LaunchedEffect
            try {
                sheet.hide()
            } catch (_: kotlinx.coroutines.CancellationException) {
                // (a finger on it stopped the slide: it goes all the same, unless the sheet itself is gone)
                kotlinx.coroutines.currentCoroutineContext().ensureActive()
            }
            onDismiss()
        }
        if (busy != null) BackHandler { if (!busy) scope.launch { sheet.hide() }.invokeOnCompletion { if (!sheet.isVisible) onDismiss() } }
        Column(Modifier.fillMaxWidth().imePadding().padding(bottom = VeraSpace.md), content = content)
    }
}

@Composable
internal fun SheetHeading(title: String, about: String) {
    Text(title, color = Dx.Text, style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = VeraSpace.xl).padding(top = VeraSpace.xs).semantics { heading() })
    if (about.isNotBlank()) Text(about, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = VeraSpace.xl).padding(top = VeraSpace.sm))
    Spacer(Modifier.height(VeraSpace.lg))
}

/** A sheet's button: a pill, the accent for the one that saves */
@Composable
internal fun SheetButton(label: String, primary: Boolean = false, enabled: Boolean = true, onClick: () -> Unit) {
    // (dimmed as one, pill and label; a layer that stays, since alpha() drops out at 1 and took the pill with it)
    Box(
        Modifier.height(40.dp).veraPress(0.95f, enabled = enabled).graphicsLayer { alpha = if (enabled) 1f else .45f }
            .clip(CircleShape).background(if (primary) Dx.Accent else Dx.Raised)
            .clickable(enabled = enabled, role = Role.Button, onClick = onClick).padding(horizontal = VeraSpace.xl),
        contentAlignment = Alignment.Center,
    ) { Text(label, color = if (primary) VeraLook.knob() else Dx.Text, style = MaterialTheme.typography.labelLarge) }
}

@Composable
internal fun SheetButtons(start: (@Composable () -> Unit)? = null, end: @Composable () -> Unit) {
    Row(Modifier.fillMaxWidth().padding(horizontal = VeraSpace.xl).padding(top = VeraSpace.lg), verticalAlignment = Alignment.CenterVertically) {
        start?.invoke()
        Spacer(Modifier.weight(1f))
        Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) { end() }
    }
}

/** One of a choice's options: its name, the accent check on the current one (said to be selected) */
@Composable
internal fun ChoiceLine(label: String, selected: Boolean, leading: (@Composable () -> Unit)? = null, onClick: () -> Unit) {
    Row(
        // (TalkBack: one of a set, the current one read as selected: theme, accent and every other choice, UX audit #6)
        Modifier.fillMaxWidth().heightIn(min = 50.dp).veraPress(0.982f).selectable(selected, role = Role.RadioButton, onClick = onClick).padding(horizontal = VeraSpace.xl, vertical = VeraSpace.md),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        leading?.invoke()
        Text(label, color = Dx.Text, style = if (selected) TitleStyle.copy(fontWeight = FontWeight.SemiBold) else TitleStyle.copy(fontWeight = FontWeight.Normal), modifier = Modifier.weight(1f))
        Box(Modifier.size(24.dp)) { if (selected) Icon(VeraUiIcons.Check, contentDescription = null, tint = Dx.Accent) }
    }
}

/** Read the actual launcher artwork, including the device's adaptive icon mask. */
@Composable
private fun AppLogoPreview(option: VeraAppIcon.Option) {
    val context = LocalContext.current
    val size = 40.dp
    val px = with(LocalDensity.current) { size.roundToPx() }
    val image by produceState<ImageBitmap?>(initialValue = null, context, option, px) {
        value = withContext(Dispatchers.IO) {
            runCatching {
                val pm = context.packageManager
                val alias = ComponentName(context.packageName, option.aliasClassName)
                val info = pm.getActivityInfo(alias, PackageManager.MATCH_DISABLED_COMPONENTS)
                info.loadIcon(pm).toBitmap(px, px).asImageBitmap()
            }.onFailure { e ->
                Log.w("VeraSettingsSheets", "Failed to load app logo preview for ${option.id}", e)
            }.getOrNull()
        }
    }
    val bmp = image
    if (bmp != null) {
        Image(bmp, contentDescription = null, modifier = Modifier.size(size))
    } else {
        Spacer(Modifier.size(size))
    }
    Spacer(Modifier.width(VeraSpace.md))
}

/** A choice: its explanation and its options */
@Composable
internal fun ChoiceSheet(s: Setting, onDismiss: () -> Unit, onPick: (Any?) -> Unit) {
    SettingSheet(onDismiss) {
        SheetHeading(nameOf(s), longText(s))
        LazyColumn(Modifier.heightIn(max = 440.dp)) {
            items(s.options, key = { it.first?.toString() ?: "none" }) { (value, label) ->
                when (s.key) {
                    "look.appIcon" -> {
                        val option = VeraAppIcon.OPTIONS.first { it.id == value }
                        ChoiceLine(label, value == s.value, leading = { AppLogoPreview(option) }) { onPick(value) }
                    }
                    "look.accent" -> {
                        ChoiceLine(
                            label,
                            value == s.value,
                            leading = {
                                VeraAccentSwatchDot(key = value as? String, size = 20.dp)
                                Spacer(Modifier.width(VeraSpace.md))
                            },
                        ) { onPick(value) }
                    }
                    else -> ChoiceLine(label, value == s.value) { onPick(value) }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun VeraLanguagePickerSheet(
    s: Setting,
    onDismiss: () -> Unit,
    onPick: (Any?) -> Unit,
) {
    val view = LocalView.current
    var query by rememberSaveable(s.key) { mutableStateOf("") }
    val cleanQuery = query.trim().lowercase()
    val hasNone = s.options.any { it.first == null }
    val selectedOption = s.options.firstOrNull { it.first == s.value && it.first != null }
    val commonOptions = remember(s.options) {
        val byCode = s.options.mapNotNull { opt -> (opt.first as? String)?.let { it to opt } }.toMap()
        COMMON_LANGUAGES.mapNotNull { byCode[it] }
    }
    val allLanguages = remember(s.options) {
        s.options.filter { it.first != null }
    }
    val filtered = remember(s.options, cleanQuery) {
        if (cleanQuery.isEmpty()) emptyList()
        else s.options.filter { (value, label) ->
            val code = (value as? String).orEmpty().lowercase()
            label.lowercase().contains(cleanQuery) || code.contains(cleanQuery)
        }
    }

    ModalBottomSheet(
        onDismissRequest = onDismiss,
        sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true),
        containerColor = Dx.Surface,
        dragHandle = { VeraSheetHandle() },
    ) {
        BackHandler { onDismiss() }
        Column(
            Modifier
                .fillMaxWidth()
                .heightIn(max = LocalConfiguration.current.screenHeightDp.dp * 0.82f)
                .navigationBarsPadding()
                .imePadding(),
        ) {
            Row(
                Modifier.fillMaxWidth().padding(horizontal = Gutter).padding(bottom = VeraSpace.xs),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(
                    nameOf(s),
                    color = Dx.Text,
                    style = MaterialTheme.typography.titleMedium,
                    modifier = Modifier.weight(1f).semantics { heading() },
                )
                TextButton(modifier = Modifier.veraPress(0.95f), onClick = onDismiss) {
                    Text("Close", color = Dx.Muted)
                }
            }
            val about = longText(s)
            if (about.isNotBlank()) {
                Text(about, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(horizontal = Gutter).padding(bottom = VeraSpace.md))
            }
            SheetField(
                value = query,
                onValue = { query = it },
                placeholder = "Search languages…",
                modifier = Modifier.padding(horizontal = Gutter).padding(bottom = VeraSpace.md),
            )
            LazyColumn(contentPadding = PaddingValues(bottom = VeraSpace.xxl)) {
                if (cleanQuery.isNotEmpty()) {
                    if (filtered.isEmpty()) {
                        item(key = "empty") {
                            Text(
                                "No languages match “${query.trim()}”",
                                color = Dx.Muted,
                                style = MaterialTheme.typography.bodyMedium,
                                modifier = Modifier.padding(horizontal = Gutter, vertical = VeraSpace.xl),
                            )
                        }
                    } else {
                        items(filtered, key = { (v, _) -> v?.toString() ?: "__none__" }) { (value, label) ->
                            VeraLanguageRow(label, value as? String, value == s.value) {
                                VeraHaptics.tick(view)
                                onPick(value)
                            }
                        }
                    }
                } else {
                    if (hasNone) {
                        item(key = "__none__") {
                            VeraLanguageRow("None", null, s.value == null) {
                                VeraHaptics.tick(view)
                                onPick(null)
                            }
                        }
                    }
                    if (selectedOption != null && selectedOption.first !in COMMON_LANGUAGES) {
                        item(key = "selected_header") {
                            VeraLanguageSectionHeader("CURRENT")
                        }
                        item(key = "selected_${selectedOption.first}") {
                            VeraLanguageRow(selectedOption.second, selectedOption.first as? String, true) {
                                VeraHaptics.tick(view)
                                onPick(selectedOption.first)
                            }
                        }
                    }
                    if (commonOptions.isNotEmpty()) {
                        item(key = "common_header") {
                            VeraLanguageSectionHeader("COMMON")
                        }
                        items(commonOptions, key = { "c_${it.first}" }) { (value, label) ->
                            VeraLanguageRow(label, value as? String, value == s.value) {
                                VeraHaptics.tick(view)
                                onPick(value)
                            }
                        }
                    }
                    item(key = "all_header") {
                        VeraLanguageSectionHeader("ALL LANGUAGES")
                    }
                    items(allLanguages, key = { "a_${it.first}" }) { (value, label) ->
                        VeraLanguageRow(label, value as? String, value == s.value) {
                            VeraHaptics.tick(view)
                            onPick(value)
                        }
                    }
                }
            }
        }
    }
}

@Composable
internal fun VeraLanguageSectionHeader(title: String) {
    Text(
        title,
        color = Dx.Faint,
        style = MaterialTheme.typography.bodySmall,
        fontWeight = FontWeight.SemiBold,
        modifier = Modifier.fillMaxWidth().padding(horizontal = Gutter).padding(top = VeraSpace.md, bottom = VeraSpace.xs).semantics { heading() },
    )
}

@Composable
internal fun VeraLanguageRow(
    label: String,
    code: String?,
    isSelected: Boolean,
    onClick: () -> Unit,
) {
    Row(
        Modifier
            .fillMaxWidth()
            .heightIn(min = 48.dp)
            .veraPress(0.95f).clickable(onClick = onClick)
            .semantics { this.selected = isSelected }
            .padding(horizontal = Gutter, vertical = VeraSpace.md),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
    ) {
        Text(
            label,
            color = if (isSelected) Dx.Accent else Dx.Text,
            style = MaterialTheme.typography.bodyLarge,
            fontWeight = if (isSelected) FontWeight.SemiBold else FontWeight.Normal,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis,
            modifier = Modifier.weight(1f),
        )
        if (!code.isNullOrBlank()) {
            Text(
                code,
                color = Dx.Faint,
                style = MaterialTheme.typography.bodySmall,
                modifier = Modifier
                    .clip(RoundedCornerShape(VeraRadius.Micro))
                    .background(VeraTokens.ChipBg)
                    .padding(horizontal = VeraSpace.sm, vertical = VeraSpace.hair),
            )
        }
        Box(Modifier.size(22.dp), contentAlignment = Alignment.Center) {
            if (isSelected) Icon(VeraUiIcons.Check, contentDescription = null, tint = Dx.Accent, modifier = Modifier.size(18.dp))
        }
    }
}

/** A switch's whole explanation, with the switch */
@Composable
internal fun InfoSheet(s: Setting, blocked: String?, onDismiss: () -> Unit, onPick: (Boolean) -> Unit) {
    SettingSheet(onDismiss) {
        SheetHeading(nameOf(s), longText(s))
        val on = s.value == true
        Row(
            Modifier.padding(horizontal = Gutter).fillMaxWidth().clip(CardShape).background(Dx.Raised)
                .toggleable(on, enabled = blocked == null, role = Role.Switch) { onPick(it) }.padding(horizontal = VeraSpace.lg, vertical = VeraSpace.lg),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text(blocked ?: if (on) "On" else "Off", color = Dx.Text, style = TitleStyle, modifier = Modifier.weight(1f))
            VeraSwitch(checked = on, enabled = blocked == null)
        }
    }
}

/** A text box in a sheet, in the theme's colours */
@Composable
internal fun SheetField(
    value: String, onValue: (String) -> Unit, modifier: Modifier = Modifier, placeholder: String = "", label: String? = null,
    secret: Boolean = false, enabled: Boolean = true, keyboard: KeyboardType = KeyboardType.Text,
) {
    var reveal by remember { mutableStateOf(false) }
    OutlinedTextField(
        value, onValue,
        enabled = enabled,
        singleLine = true,
        label = label?.let { { Text(it) } },
        placeholder = if (placeholder.isNotEmpty()) { { Text(placeholder, color = Dx.Faint) } } else null,
        visualTransformation = if (secret && !reveal) PasswordVisualTransformation() else VisualTransformation.None,
        trailingIcon = if (secret) { {
            IconButton(modifier = Modifier.veraPress(0.92f), onClick = { reveal = !reveal }) {
                Icon(if (reveal) VeraUiIcons.EyeOff else VeraUiIcons.Eye, contentDescription = if (reveal) "Hide" else "Show", tint = Dx.Muted)
            }
        } } else null,
        keyboardOptions = KeyboardOptions(keyboardType = if (secret) KeyboardType.Password else keyboard, autoCorrectEnabled = false),
        shape = RoundedCornerShape(VeraRadius.Control),
        colors = OutlinedTextFieldDefaults.colors(
            focusedBorderColor = Dx.Accent, unfocusedBorderColor = Dx.Line, cursorColor = Dx.Accent,
            focusedTextColor = Dx.Text, unfocusedTextColor = Dx.Text, focusedLabelColor = Dx.Accent, unfocusedLabelColor = Dx.Muted,
        ),
        modifier = modifier.fillMaxWidth(),
    )
}

/** A typed setting: stream words, an API key (hidden unless Show), the AI model; Clear asks, then empties it */
@Composable
internal fun TextSheet(s: Setting, onDismiss: () -> Unit, onSave: (String) -> Unit) {
    var confirmClear by remember(s.key) { mutableStateOf(false) }
    SettingSheet(onDismiss) {
        val was = (s.value as? String).orEmpty()
        SheetHeading(nameOf(s), longText(s))
        if (was.isBlank() && s.sharedBy.isNotBlank()) {
            Text("Using " + s.sharedBy + "'s key. Paste your own to use it instead.", color = Dx.Muted,
                style = LineStyle, modifier = Modifier.padding(horizontal = VeraSpace.xl, vertical = VeraSpace.sm))
        }
        var text by remember(s.key) { mutableStateOf(was) }
        SheetField(
            text, { text = it },
            placeholder = when (s.key) {
                "veraStreamHide" -> "CAM, HEVC, 3D"
                "veraStreamPrefer" -> "Remux, Atmos"
                "veraAiModel" -> DEFAULT_AI_MODEL
                else -> if (s.key in SECRET) "Paste your key" else ""
            },
            secret = s.key in SECRET,
            modifier = Modifier.padding(horizontal = VeraSpace.xl),
        )
        SheetButtons(start = if (was.isNotEmpty()) { { SheetButton("Clear") { confirmClear = true } } } else null) {
            SheetButton("Cancel", onClick = onDismiss)
            SheetButton("Save", primary = true, enabled = text.trim() != was.trim()) {
                // Saving an emptied box is a Clear too
                if (text.isBlank() && was.isNotBlank()) confirmClear = true else onSave(text)
            }
        }
    }
    if (confirmClear) VeraDialog(
        title = "Clear ${nameOf(s)}?",
        onDismiss = { confirmClear = false },
        confirmLabel = "Clear",
        onConfirm = { confirmClear = false; onSave("") },
        confirmColor = VeraTokens.DestructiveSoft,
    ) { Text(clearWarning(s)) }
}

/** The streaming server: its address, and whether it answers */
@Composable
internal fun ServerSheet(
    now: String,
    state: String?,
    onRetry: () -> Unit,
    onDismiss: () -> Unit,
    onSave: (String) -> Unit,
) {
    SettingSheet(onDismiss) {
        SheetHeading("Streaming server", "For torrents. Vera on a computer on your network runs one, at http://<its address>:11470/. Debrid streams don't need one.")
        if (now.isNotBlank()) Row(Modifier.padding(horizontal = VeraSpace.xl).padding(bottom = VeraSpace.md), verticalAlignment = Alignment.CenterVertically) {
            val dotColor = when (state) {
                "Ready" -> VeraTokens.StatusOk
                "Loading" -> Dx.Muted
                else -> VeraTokens.StatusWarn
            }
            val label = when (state) {
                "Ready" -> "Connected"
                "Loading" -> "Checking…"
                else -> "Not answering"
            }
            Box(Modifier.size(8.dp).clip(CircleShape).background(dotColor))
            Spacer(Modifier.width(VeraSpace.sm))
            Text(label, color = Dx.Muted, style = LineStyle)
        }
        var url by remember { mutableStateOf(now) }
        SheetField(url, { url = it }, placeholder = "http://192.168.1.10:11470/", keyboard = KeyboardType.Uri, modifier = Modifier.padding(horizontal = VeraSpace.xl))
        SheetButtons(start = if (now.isNotBlank() && state == "Err") { { SheetButton("Retry", onClick = onRetry) } } else null) {
            SheetButton("Cancel", onClick = onDismiss)
            SheetButton("Save", primary = true, enabled = url.trim() != now.trim()) { onSave(url) }
        }
    }
}

/** Copies a secret (e.g. recovery key) with Android's sensitive-clipboard flag so overlays and history hide it. */
internal fun copySensitiveText(context: android.content.Context, label: String, text: String) {
    val cm = context.getSystemService(android.content.ClipboardManager::class.java) ?: return
    val clip = android.content.ClipData.newPlainText(label, text).apply {
        description.extras = android.os.PersistableBundle().apply {
            val extra = if (android.os.Build.VERSION.SDK_INT >= android.os.Build.VERSION_CODES.TIRAMISU) {
                android.content.ClipDescription.EXTRA_IS_SENSITIVE
            } else {
                "android.content.extra.IS_SENSITIVE"
            }
            putBoolean(extra, true)
        }
    }
    cm.setPrimaryClip(clip)
}

/** The encrypted key sync: the recovery key (made here, or typed from another device), Copy, Save */
@Composable
internal fun VaultSheet(
    key: String, onKey: (String) -> Unit, error: String, busy: Boolean, loading: Boolean,
    onDismiss: () -> Unit, onCreate: () -> Unit, onSave: () -> Unit, onStartOver: () -> Unit, note: String = "",
) {
    val context = LocalContext.current
    var confirmStartOver by remember { mutableStateOf(false) }
    SettingSheet(onDismiss) {
        SheetHeading("Encrypted API-key sync", "Create a recovery key on your first device, keep a safe copy, then enter it on your other devices. Cloudflare never receives it. Losing every copy means re-entering your API keys.")
        SheetField(key, onKey, label = "Recovery key", enabled = !busy && !loading, modifier = Modifier.padding(horizontal = VeraSpace.xl))
        if (error.isNotEmpty()) Text(error, color = com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens.DestructiveSoft, style = LineStyle, modifier = Modifier.padding(horizontal = VeraSpace.xl).padding(top = VeraSpace.sm))
        if (note.isNotEmpty()) Text(note, color = Dx.Text, style = LineStyle, modifier = Modifier.padding(horizontal = VeraSpace.xl).padding(top = VeraSpace.sm))
        SheetButtons(start = {
            if (key.isEmpty()) SheetButton("Create key", enabled = !busy && !loading, onClick = onCreate)
            else SheetButton("Copy", enabled = !busy && !loading) { copySensitiveText(context, "Recovery key", key) }
        }) {
            SheetButton("Cancel", enabled = !busy, onClick = onDismiss)
            SheetButton(if (busy) "Saving…" else "Save", primary = true, enabled = !busy && !loading && key.isNotBlank(), onClick = onSave)
        }
        SheetButtons {
            SheetButton("Lost the key? Start over", enabled = !busy && !loading) { confirmStartOver = true }
        }
    }
    if (confirmStartOver) VeraDialog(
        title = "Start over with a new recovery key?",
        onDismiss = { confirmStartOver = false },
        confirmLabel = "Start over",
        onConfirm = { confirmStartOver = false; onStartOver() },
        confirmColor = VeraTokens.DestructiveSoft,
    ) {
        Text("The old key stops working on every device. API keys saved on this phone are kept; any others have to be typed again. You then enter the new key on your other devices.")
    }
}

/** What Delete all history says when the page's [answer] isn't a yes; empty when it's done */
internal fun deleteHistoryError(answer: String?): String = when {
    answer == null -> "Vera isn't ready yet. Try again in a moment."
    runCatching { org.json.JSONObject(answer).optBoolean("ok") }.getOrDefault(false) -> ""
    else -> "Vera couldn't delete it. Try again in a moment."
}

/** Delete all history: this profile's stats, on every device. It stays open until it's done. */
@Composable
internal fun DeleteHistorySheet(error: String, busy: Boolean, onDismiss: () -> Unit, what: String = StatsWords.deleteEverything(null), onDelete: () -> Unit) {
    SettingSheet(onDismiss, busy) {
        // (large text: the buttons stay in reach)
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = 20.dp).padding(top = VeraSpace.sm)) {
            Text("Delete all history?", color = Dx.Text, style = MaterialTheme.typography.titleLarge, modifier = Modifier.semantics { heading() })
            for (words in listOf(
                what,
                "Your Stremio library and Continue Watching stay as they are. This can't be undone.",
            )) Text(words, color = Dx.Muted, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.padding(top = 10.dp))
            if (error.isNotEmpty()) Text(error, color = VeraTokens.DestructiveSoft, style = LineStyle, modifier = Modifier.padding(top = 10.dp))
            Spacer(Modifier.height(10.dp))
            WideSheetButton(if (busy) "Deleting…" else "Delete all history", VeraTokens.DestructiveFill, androidx.compose.ui.graphics.Color.White, !busy, onDelete)
            WideSheetButton("Cancel", VeraTokens.ButtonRaised, Dx.Text, !busy, onDismiss)
        }
    }
}

/** A button over the sheet's whole width, for a question with one serious answer */
@Composable
private fun WideSheetButton(label: String, fill: androidx.compose.ui.graphics.Color, ink: androidx.compose.ui.graphics.Color, enabled: Boolean, onClick: () -> Unit) {
    Box(
        Modifier.padding(top = 10.dp).fillMaxWidth().heightIn(min = 48.dp).veraPress(0.982f, enabled = enabled).graphicsLayer { alpha = if (enabled) 1f else .45f }
            .clip(RoundedCornerShape(10.dp)).background(fill).clickable(enabled = enabled, role = Role.Button, onClick = onClick)
            .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
        contentAlignment = Alignment.Center,
    ) { Text(label, color = ink, style = MaterialTheme.typography.labelLarge.copy(fontSize = 15.sp, fontWeight = FontWeight.SemiBold)) }
}

/** Delete my data: what goes, then what happened. It stays open while the server is asked. */
@Composable
internal fun DeleteDataDialog(
    text: String,
    error: String,
    done: String,
    busy: Boolean,
    ready: Boolean,
    onDismiss: () -> Unit,
    onDelete: () -> Unit,
) {
    val finished = done.isNotEmpty()
    VeraDialog(
        title = if (finished) "Data deleted" else "Delete my data",
        onDismiss = onDismiss,
        confirmLabel = if (finished) "Done" else if (busy) "Deleting…" else "Delete",
        onConfirm = { if (finished) onDismiss() else onDelete() },
        dismissLabel = if (finished || busy) null else "Cancel",
        confirmColor = if (finished) VeraTokens.Ivory else VeraTokens.DestructiveSoft,
        confirmEnabled = finished || (ready && !busy),
    ) {
        // (large text: the whole warning can be read)
        Column(Modifier.verticalScroll(rememberScrollState())) {
            if (finished) Text(done)
            else {
                if (text.isNotEmpty()) Text(text)
                if (error.isNotEmpty()) Text(
                    error,
                    color = VeraTokens.DestructiveSoft,
                    modifier = Modifier.padding(top = if (text.isEmpty()) 0.dp else VeraSpace.md),
                )
            }
        }
    }
}

/** Sync server configuration: built-in default, custom https:// URL with mandatory warning, or reset to default */
@Composable
internal fun SyncServerSheet(
    url: String,
    onUrl: (String) -> Unit,
    stored: String,
    builtIn: String,
    active: String,
    error: String,
    busy: Boolean,
    loading: Boolean,
    onDismiss: () -> Unit,
    onReset: () -> Unit,
    onSave: (String) -> Unit,
) {
    var confirmCustom by remember { mutableStateOf<String?>(null) }
    var localError by remember(url, error) { mutableStateOf(error) }
    SettingSheet(onDismiss) {
        val summary = when {
            active.isNotEmpty() -> "Active: $active"
            builtIn.isNotEmpty() -> "Sync is currently off. Leave blank to use the built-in default."
            else -> "No built-in sync server is configured. Enter your self-hosted https:// URL to enable sync."
        }
        SheetHeading("Sync server", summary)
        SheetField(
            value = url,
            onValue = onUrl,
            label = "Sync server URL",
            placeholder = "https://your-sync.workers.dev/sync",
            enabled = !busy && !loading,
            keyboard = KeyboardType.Uri,
            modifier = Modifier.padding(horizontal = VeraSpace.xl),
        )
        if (localError.isNotEmpty()) {
            Text(
                localError,
                color = VeraTokens.DestructiveSoft,
                style = LineStyle,
                modifier = Modifier.padding(horizontal = VeraSpace.xl).padding(top = VeraSpace.sm),
            )
        }
        SheetButtons(start = if (stored.isNotEmpty()) { { SheetButton("Use default", enabled = !busy && !loading, onClick = onReset) } } else null) {
            SheetButton("Cancel", enabled = !busy, onClick = onDismiss)
            SheetButton(if (busy) "Saving…" else "Save", primary = true, enabled = !busy && !loading && url.trim() != stored.trim()) {
                val trimmed = url.trim()
                if (trimmed.isEmpty() || trimmed.equals("off", ignoreCase = true)) {
                    onSave(trimmed)
                } else if (!trimmed.startsWith("https://", ignoreCase = true)) {
                    localError = "Sync server URL must use https://."
                } else {
                    confirmCustom = trimmed
                }
            }
        }
    }
    confirmCustom?.let { pending ->
        VeraDialog(
            title = "Custom sync server",
            onDismiss = { confirmCustom = null },
            confirmLabel = "Use this server",
            onConfirm = {
                confirmCustom = null
                onSave(pending)
            },
        ) {
            Text("Warning: Vera sends your Stremio session token to your sync server to verify your account. Only enter a server you run yourself or completely trust.")
        }
    }
}
