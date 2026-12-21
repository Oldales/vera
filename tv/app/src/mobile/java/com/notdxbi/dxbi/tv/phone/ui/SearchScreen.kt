package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.testTag
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.WindowInsetsSides
import androidx.compose.foundation.layout.only
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusRequester
import androidx.compose.ui.focus.focusRequester
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.platform.LocalSoftwareKeyboardController
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import kotlinx.coroutines.delay
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearch
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

@Composable
fun SearchScreen(stremio: Stremio, focusTap: Int, initial: String, focus: Boolean, onOpen: (Title) -> Unit, onPlay: (Title) -> Unit = onOpen, onDownloads: () -> Unit = {}) {
    var query by rememberSaveable { mutableStateOf(initial) }
    val keyboard = LocalSoftwareKeyboardController.current
    val focuser = remember { FocusRequester() }

    LaunchedEffect(Unit) { if (!focus) com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus.focused.value = false else if (initial.isEmpty()) runCatching { focuser.requestFocus() } }
    // Vera: TalkBack starts on the box, wherever its cursor was on the screen before (VeraSearchEntry.kt)
    com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchEntryFocus(focus, initial)
    // Vera: the Search tab tapped again: the box, with the keyboard
    LaunchedEffect(focusTap) { if (focusTap > 0) { runCatching { focuser.requestFocus() }; keyboard?.show() } }
    val veraAsk by com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus.ask.collectAsState()
    val veraAskSeen = remember { com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus.ask.value }
    LaunchedEffect(veraAsk) { if (veraAsk > veraAskSeen) { delay(260); runCatching { focuser.requestFocus() }; keyboard?.show() } }
    val veraViewer = stremio.viewer.collectAsState().value?.id
    LaunchedEffect(query, veraViewer) {
        if (query.trim().length < 2) return@LaunchedEffect
        if (com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus.kept(stremio, query.trim())) return@LaunchedEffect
        delay(350)
        com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus.search(stremio, query.trim())
    }

    Column(Modifier.fillMaxSize().then(com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook.ground()).windowInsetsPadding(WindowInsets.safeDrawing.only(WindowInsetsSides.Top + WindowInsetsSides.Horizontal))) {
        // Vera: the box, drawn by VeraSearch at the place and size it gives (its ground and corners too)
        val veraBox: @Composable (Modifier) -> Unit = { veraAt ->
        Row(
            veraAt.padding(horizontal = VeraSpace.md),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Icon(VeraUiIcons.Search, contentDescription = null, tint = Dx.Muted)
            Spacer(Modifier.width(VeraSpace.md))
            Box(Modifier.weight(1f)) {
                // (the placeholder is the field's name for TalkBack, read once: UX audit #2)
                if (query.isEmpty()) Text("Films, series, people", color = Dx.Faint, style = MaterialTheme.typography.bodyLarge, maxLines = 1, softWrap = false, modifier = Modifier.clearAndSetSemantics {})
                BasicTextField(
                    value = query,
                    onValueChange = { query = it },
                    singleLine = true,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = Dx.Text),
                    cursorBrush = SolidColor(Dx.Accent),
                    keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                    keyboardActions = KeyboardActions(onSearch = { keyboard?.hide() }),
                    modifier = Modifier.fillMaxWidth().semantics { contentDescription = "Films, series, people"; testTag = com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchEntry.TAG }.focusRequester(focuser).onFocusChanged { com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus.focused.value = it.isFocused },
                )
            }
            if (query.isNotEmpty()) IconButton(onClick = { query = "" }, modifier = Modifier.veraPress(0.92f).size(36.dp).clip(CircleShape)) { Icon(VeraUiIcons.Close, contentDescription = "Clear", tint = Dx.Muted) }
        }
        }

        VeraSearch(stremio, query, { query = it }, onOpen, onPlay, box = veraBox, onDownloads = onDownloads)
    }
}
