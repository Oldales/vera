package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.foundation.selection.toggleable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import android.os.Build
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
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
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.RadioButton
import androidx.compose.material3.RadioButtonDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.notdxbi.dxbi.tv.phone.Stremio
import kotlinx.coroutines.launch
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraModalHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSwitch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

// ------------------------------------------------------------------------------------------------
// Editing a profile

/** Pure policy: Stremio PIN edits/removals are disallowed when non-managing (`limited`) or while locked (`mustChoose`). */
internal fun veraCanEditStremioPin(limited: Boolean, mustChoose: Boolean): Boolean = !limited && !mustChoose

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun EditProfile(stremio: Stremio, p: Profile, d: Profiles, pin: String?, onPin: (String) -> Unit, onClose: (Boolean) -> Unit) {
    if (!veraCanEditProfiles(d.mustChoose)) {
        androidx.compose.runtime.LaunchedEffect(Unit) { onClose(false) }
        return
    }
    val scope = rememberCoroutineScope()
    var name by remember { mutableStateOf(p.name) }
    var colour by remember { mutableStateOf(p.colour) }
    var icon by remember { mutableStateOf(p.icon) }
    var image by remember { mutableStateOf(p.image) }
    var photo by remember { mutableStateOf<String?>(null) }
    var pictureChanged by remember { mutableStateOf(false) }
    var accent by remember { mutableStateOf(p.accent) }
    var kids by remember { mutableIntStateOf(p.kids) }
    var pinToOpen by remember { mutableStateOf(p.pinToOpen) }
    var autoplay by remember { mutableStateOf(p.autoplay) }
    var manageAddons by remember { mutableStateOf(p.manageAddons) }
    var stremioPin by remember { mutableStateOf(p.stremioPin) }
    var settingStremioPin by remember { mutableStateOf(false) }
    var pinBusy by remember { mutableStateOf(false) }
    var pinSet by remember { mutableStateOf(d.pinSet) }
    var choosing by remember { mutableStateOf(false) }
    var settingPin by remember { mutableStateOf(false) }
    var confirmDelete by remember { mutableStateOf(false) }
    var deletePinWhy by remember { mutableStateOf<String?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var saving by remember { mutableStateOf(false) }
    // (another profile than the main one, on its own: its look only)
    val limited = !d.canManage
    val dirty = name.trim() != p.name ||
        pictureChanged ||
        accent != p.accent ||
        kids != p.kids ||
        pinToOpen != p.pinToOpen ||
        autoplay != p.autoplay ||
        (d.stremio && !p.admin && manageAddons != p.manageAddons)
    val canSave = dirty && !saving && name.isNotBlank()
    val pinUpdated = stremioPin != p.stremioPin

    fun save() {
        if (!canSave) return
        saving = true
        problem = null
        scope.launch {
            val change = JSONObject()
            if (name.trim() != p.name) change.put("name", name.trim())
            if (pictureChanged && photo == null) change.put("image", image ?: "").put("icon", icon ?: "").put("avatarColour", colour ?: "")
            if (pictureChanged && photo != null) change.put("avatarColour", colour ?: "")
            if (accent != p.accent) change.put("accent", accent)
            if (kids != p.kids) change.put("kids", kids)
            if (pinToOpen != p.pinToOpen) change.put("pinToOpen", pinToOpen)
            if (autoplay != p.autoplay) change.put("autoplay", autoplay)
            if (d.stremio && !p.admin && manageAddons != p.manageAddons) change.put("manageAddons", manageAddons)
            var r = if (change.length() > 0) stremio.veraCall("phone.veraSaveProfile", p.id, change, pin) as? JSONObject else JSONObject().put("ok", true)
            if (r?.optBoolean("ok") == true && photo != null) r = stremio.veraCall("phone.veraSaveProfilePhoto", p.id, photo, pin) as? JSONObject
            saving = false
            when {
                r == null -> problem = "Couldn't save right now. Try again in a moment."
                r.optBoolean("ok") -> {
                    if (p.id == stremio.viewer.value?.id && name.trim() != p.name) VeraWelcome.renamed(name.trim())
                    onClose(true)
                }
                r.optBoolean("needPin") -> problem = "That needs the parental PIN. Close and open Edit again."
                r.optBoolean("wrongPin") -> problem = veraPinLockoutMessage(r) ?: "That needs the parental PIN. Close and open Edit again."
                else -> problem = r.optString("error").ifEmpty { "Couldn't save." }
            }
        }
    }

    fun delete(withPin: String?) {
        scope.launch {
            val wasActive = p.id == stremio.viewer.value?.id
            val r = stremio.veraCall("phone.veraRemoveProfile", p.id, withPin ?: pin) as? JSONObject
            when {
                r == null -> problem = "Couldn't delete right now. Try again in a moment."
                r.optBoolean("ok") -> {
                    if (wasActive) {
                        VeraWelcome.clear()
                        stremio.veraNotifyViewerChanged()
                    }
                    onClose(true)
                }
                r.optBoolean("needPin") -> deletePinWhy = r.optString("why")
                r.optBoolean("wrongPin") -> problem = veraPinLockoutMessage(r) ?: "That isn't the parental PIN."
                else -> problem = r.optString("error").ifEmpty { "Couldn't delete." }
            }
        }
    }

    Dialog(onDismissRequest = { onClose(pinUpdated) }, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        EdgeToEdge()
        Box(Modifier.fillMaxSize().background(Color.Black)) {
        // what this profile last watched on this phone, blurred and dimmed behind the form (the owner's choice:
        // this phone's own, so viewing elsewhere never changes it); none yet: plain black
        val context = LocalContext.current
        val lastArt = remember(p.id) { VeraLastArt.of(context, p.id) }
        lastArt?.let { art ->
            val picture = rememberPicture(art, 160, 360)
            val request = remember(picture) { coil3.request.ImageRequest.Builder(context).data(picture).size(160, 360).build() }
            coil3.compose.AsyncImage(
                model = request, contentDescription = null, contentScale = ContentScale.Crop,
                modifier = Modifier.fillMaxSize().graphicsLayer { alpha = if (Build.VERSION.SDK_INT >= 31) 0.32f else 0.14f; scaleX = 1.15f; scaleY = 1.15f }.blur(28.dp),
            )
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Black.copy(alpha = 0.55f), Color.Black.copy(alpha = 0.72f), Color.Black.copy(alpha = 0.92f)))))
        }
        Column(Modifier.fillMaxSize().windowInsetsPadding(WindowInsets.safeDrawing)) {
            VeraModalHeader(
                title = "Edit profile",
                dismissLabel = "Cancel",
                onDismiss = { onClose(pinUpdated) },
                actionLabel = "Save",
                actionEnabled = canSave,
                actionBusy = saving,
                onAction = { save() },
            )
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(horizontal = VeraSpace.xl)) {
                Box(Modifier.align(Alignment.CenterHorizontally).padding(top = VeraSpace.md, bottom = VeraSpace.sm).veraPress(0.95f).clickable { choosing = true }) {
                    Avatar(name.ifBlank { p.name }, colour, icon, photo ?: image, 136.dp)
                    Box(
                        Modifier.align(Alignment.BottomEnd).offset(8.dp, 8.dp).size(38.dp).clip(CircleShape).background(VeraTokens.LightSurface),
                        contentAlignment = Alignment.Center,
                    ) { Icon(VeraUiIcons.Edit, contentDescription = "Change picture", tint = VeraTokens.OnLight, modifier = Modifier.size(18.dp)) }
                }
                Label("Name")
                OutlinedTextField(
                    value = name, onValueChange = { name = it.take(20) }, singleLine = true, modifier = Modifier.fillMaxWidth(), enabled = !limited,
                    colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Dx.Text, unfocusedTextColor = Dx.Text, disabledTextColor = Dx.Muted, focusedBorderColor = Dx.Muted, unfocusedBorderColor = VeraTokens.BorderStrong, disabledBorderColor = VeraTokens.BorderStrong),
                )
                if (limited) Text("Only the main profile can rename profiles, set PINs or kids settings, as in Stremio. Your picture, colour and autoplay are yours to change.", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.sm))
                Label("Accent colour")
                Column(Modifier.fillMaxWidth().selectableGroup()) {
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .selectable(accent.isEmpty(), role = Role.RadioButton) { accent = "" },
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                            RadioButton(
                                selected = accent.isEmpty(), onClick = null,
                                colors = RadioButtonDefaults.colors(selectedColor = Dx.Text, unselectedColor = Dx.Muted),
                            )
                        }
                        Text("Use theme accent", color = Dx.Text, modifier = Modifier.padding(start = VeraSpace.sm))
                    }
                    Row(
                        Modifier.fillMaxWidth().heightIn(min = 48.dp)
                            .selectable(accent == "poster", role = Role.RadioButton) { accent = "poster" },
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Box(Modifier.size(48.dp), contentAlignment = Alignment.Center) {
                            RadioButton(
                                selected = accent == "poster", onClick = null,
                                colors = RadioButtonDefaults.colors(selectedColor = Dx.Text, unselectedColor = Dx.Muted),
                            )
                        }
                        Column(Modifier.padding(start = VeraSpace.sm)) {
                            Text("Home's poster", color = Dx.Text)
                            Text("Matches the featured title on Home", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    FlowRow(
                        Modifier.fillMaxWidth(), maxItemsInEachRow = 4,
                        horizontalArrangement = Arrangement.SpaceBetween,
                    ) {
                        d.accents.forEach { option ->
                            Swatch(hex(option.hex), option.label, accent == option.key) { accent = option.key }
                        }
                    }
                }
                Spacer(Modifier.height(VeraSpace.md))
                if (!limited) Toggle("Kids profile", "Only titles rated for their age", kids > 0) { on -> kids = if (on) (d.ages.firstOrNull()?.first ?: 7) else 0 }
                if (!limited && kids > 0) Row(Modifier.horizontalScroll(rememberScrollState()).padding(bottom = VeraSpace.sm), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                    d.ages.forEach { (age, label) -> Chip(label, kids == age) { kids = age } }
                }
                if (limited) Unit
                else if (d.stremio) {
                    val canEditStremioPin = veraCanEditStremioPin(limited, d.mustChoose)
                    // Stremio's own PIN for this profile (asked before opening it, in Stremio's apps too)
                    Row(Modifier.fillMaxWidth().padding(vertical = VeraSpace.md), verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text("PIN", color = Dx.Text, fontWeight = FontWeight.SemiBold)
                            Text(if (stremioPin) "4 digits to open this profile, in Stremio's apps too" else "Anyone can open this profile", color = Dx.Muted, style = MaterialTheme.typography.bodySmall)
                        }
                        if (pinBusy) androidx.compose.material3.CircularProgressIndicator(color = Dx.Accent, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                        else if (canEditStremioPin) {
                            if (stremioPin) TextButton(modifier = Modifier.veraPress(0.95f), onClick = {
                                if (!veraCanEditStremioPin(limited, d.mustChoose)) return@TextButton
                                pinBusy = true
                                scope.launch {
                                    val r = stremio.veraCall("phone.veraStremioPin", p.id, "") as? JSONObject
                                    pinBusy = false
                                    if (r?.optBoolean("ok") == true) stremioPin = false else problem = r?.optString("error")?.ifEmpty { null } ?: "Couldn't remove the PIN."
                                }
                            }) { Text("Remove", color = Dx.Muted) }
                            TextButton(modifier = Modifier.veraPress(0.95f), onClick = { settingStremioPin = true }) { Text(if (stremioPin) "Change" else "Set a PIN", color = VeraTokens.Ivory, fontWeight = FontWeight.SemiBold) }
                        }
                    }
                    if (!p.admin) Toggle("Allow profile to manage addons", "Install and remove addons for this profile", manageAddons) { manageAddons = it }
                } else Toggle("Ask for the PIN", if (pinSet) "Before opening this profile, on every device" else "Before opening this profile (sets a parental PIN first)", pinToOpen) { on ->
                    if (on && !pinSet) settingPin = true else pinToOpen = on
                }
                Toggle("Autoplay next episode", "The next episode starts by itself", autoplay) { autoplay = it }
                problem?.let { Text(it, color = com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens.DestructiveSoft, modifier = Modifier.padding(top = VeraSpace.md)) }
                if (d.list.size > 1 && !p.admin && !limited) Box(
                    Modifier.fillMaxWidth().padding(vertical = VeraSpace.xxl).veraPress(0.982f).clip(RoundedCornerShape(VeraRadius.Control)).background(VeraTokens.DestructiveSurface).clickable { confirmDelete = true }.padding(VeraSpace.md),
                    contentAlignment = Alignment.Center,
                ) { Text("Delete profile", color = VeraTokens.Destructive, fontWeight = FontWeight.SemiBold) }
                Spacer(Modifier.height(VeraSpace.xxl))
            }
        }
        }
    }

    if (choosing) PictureChooser(stremio, p.id, d, onClose = { choosing = false }) { pick ->
        choosing = false
        pictureChanged = true
        when (pick) {
            is Pick.Image -> { image = pick.url; icon = null; photo = null }
            is Pick.Photo -> { photo = pick.data; icon = null }
            is Pick.Tile -> { colour = pick.colour; icon = pick.icon; image = null; photo = null }
        }
    }
    if (settingStremioPin && veraCanEditStremioPin(limited, d.mustChoose)) NewPinDialog(stremio = true, onCancel = { settingStremioPin = false }) { newPin ->
        if (!veraCanEditStremioPin(limited, d.mustChoose)) return@NewPinDialog
        settingStremioPin = false
        pinBusy = true
        scope.launch {
            val r = stremio.veraCall("phone.veraStremioPin", p.id, newPin) as? JSONObject
            pinBusy = false
            when {
                // (a changed PIN: Stremio only shows that there is one, so it can't be confirmed here)
                r?.optBoolean("ok") == true && r.optBoolean("sent") -> problem = "New PIN sent to Stremio. It can't be checked from here: try it once."
                r?.optBoolean("ok") == true -> stremioPin = true
                else -> problem = r?.optString("error")?.ifEmpty { null } ?: "Couldn't set the PIN."
            }
        }
    }
    if (settingPin) NewPinDialog(onCancel = { settingPin = false }) { newPin ->
        scope.launch {
            val r = stremio.veraCall("phone.veraSetParentPin", newPin) as? JSONObject
            settingPin = false
            if (r?.optBoolean("ok") == true) { pinSet = true; pinToOpen = true; onPin(newPin) }
            else problem = r?.optString("error")?.ifEmpty { null } ?: "Couldn't set the PIN."
        }
    }
    if (confirmDelete) VeraDialog(
        title = "Delete ${p.name}?",
        onDismiss = { confirmDelete = false },
        confirmLabel = "Delete",
        confirmColor = VeraTokens.Destructive,
        onConfirm = { confirmDelete = false; delete(null) },
    ) {
        Text(if (d.stremio) "Their Stremio profile goes: its library, Continue Watching and addons, in Stremio's apps too." else "Their Continue Watching, hidden titles, stats and Home layout go too, on every device.")
    }
    deletePinWhy?.let { why -> PinDialog(why, onCancel = { deletePinWhy = null }) { entered -> deletePinWhy = null; delete(entered) } }
}

@Composable
internal fun Label(text: String) {
    Text(text.uppercase(), color = VeraTokens.TextTertiary, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.Bold, modifier = Modifier.padding(top = VeraSpace.xl, bottom = VeraSpace.sm))
}

@Composable
internal fun Swatch(colour: Color?, label: String, on: Boolean, onClick: () -> Unit) {
    Box(
        Modifier.size(48.dp).clip(CircleShape).selectable(on, role = Role.RadioButton, onClick = onClick)
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(34.dp).then(if (on) Modifier.border(2.dp, Color.White, CircleShape) else Modifier)
                .padding(VeraSpace.xs).clip(CircleShape).background(colour ?: VeraTokens.Placeholder),
        )
    }
}

@Composable
internal fun Chip(text: String, on: Boolean, onClick: () -> Unit) {
    Text(
        text, color = if (on) VeraTokens.OnLight else VeraTokens.TextSecondary, style = MaterialTheme.typography.labelMedium, fontWeight = if (on) FontWeight.Bold else FontWeight.Normal,
        modifier = Modifier.veraPress(0.95f).clip(VeraRadius.Pill).background(if (on) VeraTokens.LightSurface else VeraTokens.ChipBg).selectable(on, role = Role.RadioButton, onClick = onClick).padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
    )
}

@Composable
internal fun Toggle(title: String, sub: String, on: Boolean, onChange: (Boolean) -> Unit) {
    // (one node with its label for TalkBack: the row toggles, UX audit #2)
    Row(Modifier.fillMaxWidth().toggleable(on, role = Role.Switch) { onChange(it) }.padding(vertical = VeraSpace.md), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, color = Dx.Text, style = MaterialTheme.typography.titleSmall)
            Text(sub, color = VeraTokens.TextTertiary, style = MaterialTheme.typography.bodySmall)
        }
        VeraSwitch(checked = on)
    }
}
