package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.expandHorizontally
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkHorizontally
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.role
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Viewer
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

/**
 * Vera: who's watching, everywhere. Their picture is the Profile tab's icon (a tap there opens Who's
 * watching), and Profile shows it centered with their name: tapping the picture expands the other profiles
 * beside it in a horizontal row, with Manage at the end to open Who's watching.
 * Stremio.refreshExtras keeps [me] and [all] up to date (vera/mobile.mjs).
 */
object VeraMe {
    val me = MutableStateFlow<Viewer?>(null)
    val all = MutableStateFlow<List<Viewer>>(emptyList())

    /** Requests to open Who's watching: PhoneApp takes each once, so a rotation doesn't reopen it (UX audit #3) */
    val ask = com.notdxbi.dxbi.tv.phone.ui.shared.VeraOnce()
    fun openWho() { ask.send() }

    /** Who's watching opens straight on the profile in use's editor (Profile's "Edit profile") */
    val editSelf = MutableStateFlow(false)
    fun editMe() { editSelf.value = true; openWho() }

    /** Clears active profile identity on sign-out or account switch (REV 88). */
    fun clear() {
        me.value = null
        all.value = emptyList()
        editSelf.value = false
    }
}

@Composable
private fun Picture(v: Viewer, size: androidx.compose.ui.unit.Dp) = VeraRoundPicture(v.name, v.colour, v.icon, v.image, size)

/** The tab bar's Profile icon: the picture of who's watching (no ring: the label says when it's on), else the usual icon */
@Composable
fun VeraTabIcon(profileTab: Boolean, on: Boolean, usual: @Composable () -> Unit) {
    val me by VeraMe.me.collectAsState()
    val m = me
    if (!profileTab || m == null) { usual(); return }
    Box(Modifier.size(28.dp), contentAlignment = Alignment.Center) { Picture(m, 26.dp) }
}

/** Profile's top: centered avatar and name of who's watching; tapping the picture expands the others beside it */
@Composable
fun VeraProfileHeader(stremio: Stremio, signedIn: Boolean) {
    val me by VeraMe.me.collectAsState()
    val all by VeraMe.all.collectAsState()
    val scope = rememberCoroutineScope()
    val view = LocalView.current
    val calm = VeraCalm.current()
    var open by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf<String?>(null) }
    val m = me
    val others = all.filter { it.id != m?.id }
    LaunchedEffect(m?.id) { open = false }

    fun choose(v: Viewer) {
        if (busy != null) return
        busy = v.id
        scope.launch {
            val r = stremio.veraChooseViewer(v.id, null)
            busy = null
            // (a PIN to type, or anything else in the way: Who's watching, which says what's needed. Not when the
            // screen was left while it switched: the bridge answers null then too, and that's no reason for Who's
            // watching to open over what the viewer went to: REV 48)
            if (r?.optBoolean("ok") == true) VeraWelcome.picked(v.name) else if (isActive) VeraMe.openWho()
        }
    }

    Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
        if (m == null) {
            Box(Modifier.size(72.dp), contentAlignment = Alignment.Center) {
                Icon(VeraUiIcons.AccountCircle, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(64.dp))
            }
            Spacer(Modifier.height(VeraSpace.md))
            Text(if (signedIn) "Signed in" else "Not signed in", style = MaterialTheme.typography.titleMedium, color = Dx.Text)
            return@Column
        }

        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.padding(horizontal = VeraSpace.gutter)) {
            Box(
                Modifier.size(80.dp)
                    .veraPress(0.95f)
                    .border(2.5.dp, if (open) Dx.Text else Dx.Accent, CircleShape)
                    .padding(VeraSpace.xs)
                    .clip(CircleShape)
                    // (TalkBack: what the picture does, and whether the others are showing: UX audit #2, #6)
                    .semantics {
                        contentDescription = if (others.isEmpty()) "${m.name}. Add a profile" else "${m.name}. Switch profile"
                        role = Role.Button
                        if (others.isNotEmpty()) stateDescription = if (open) "Profiles shown" else "Profiles hidden"
                    }
                    .clickable {
                        VeraHaptics.segment(view)
                        if (others.isEmpty()) VeraMe.openWho() else open = !open
                    },
                contentAlignment = Alignment.Center,
            ) { Picture(m, 72.dp) }
            AnimatedVisibility(
                open,
                enter = if (calm) EnterTransition.None else expandHorizontally(VeraMotion.fluid()) + fadeIn(VeraMotion.fluid()),
                exit = if (calm) ExitTransition.None else shrinkHorizontally(VeraMotion.fluid()) + fadeOut(VeraMotion.fluid()),
            ) {
                LazyRow(contentPadding = PaddingValues(start = VeraSpace.lg), horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
                    items(others, key = { it.id }) { v ->
                        // (as much room above the picture as its name takes below: the pictures are centred on yours)
                        Column(
                            Modifier.width(64.dp)
                                .veraPress(0.95f, enabled = busy == null)
                                .clickable(enabled = busy == null, onClickLabel = "Switch to ${v.name}", role = Role.Button) {
                                    VeraHaptics.segment(view)
                                    choose(v)
                                },
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Spacer(Modifier.height(VeraSpace.xl))
                            Box(Modifier.size(56.dp), contentAlignment = Alignment.Center) {
                                Picture(v, 56.dp)
                                if (busy == v.id) CircularProgressIndicator(color = Dx.Text, strokeWidth = 2.dp, modifier = Modifier.size(24.dp))
                            }
                            Spacer(Modifier.height(VeraSpace.xs))
                            Text(v.name, color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.heightIn(min = 16.dp))
                        }
                    }
                    // (adding, removing and locking profiles: Who's watching, which Profile's list no longer has)
                    item(key = "manage") {
                        Column(
                            Modifier.width(64.dp)
                                .veraPress(0.95f)
                                .clickable {
                                    VeraHaptics.segment(view)
                                    VeraMe.openWho()
                                },
                            horizontalAlignment = Alignment.CenterHorizontally,
                        ) {
                            Spacer(Modifier.height(VeraSpace.xl))
                            Box(Modifier.size(56.dp).clip(CircleShape).border(1.5.dp, VeraTokens.BorderStrong, CircleShape), contentAlignment = Alignment.Center) {
                                Icon(VeraUiIcons.Group, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(24.dp))
                            }
                            Spacer(Modifier.height(VeraSpace.xs))
                            Text("Manage", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, maxLines = 1, modifier = Modifier.heightIn(min = 16.dp))
                        }
                    }
                }
            }
        }
        Spacer(Modifier.height(VeraSpace.md))
        Text(m.name.ifEmpty { if (signedIn) "Signed in" else "Not signed in" }, style = MaterialTheme.typography.titleMedium, color = Dx.Text)
        Spacer(Modifier.height(VeraSpace.md))
        // (main quest phase 4: Edit profile stands alone, centred. Switching lives on the big picture, which opens the
        // row of profiles, and on a hold of the Profile tab. Anyone changes their own picture, colour and autoplay; the
        // main profile changes the rest.)
        Row(horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
            Row(
                Modifier.height(com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize.touch)
                    .veraPress(0.95f)
                    .clickable(role = Role.Button) { VeraMe.editMe() }
                    .padding(horizontal = VeraSpace.md),
                horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs + VeraSpace.hair),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(VeraUiIcons.Edit, contentDescription = null, tint = Dx.Text, modifier = Modifier.size(VeraSpace.lg))
                Text("Edit profile", color = Dx.Text, style = MaterialTheme.typography.labelLarge)
            }
        }
    }
}
