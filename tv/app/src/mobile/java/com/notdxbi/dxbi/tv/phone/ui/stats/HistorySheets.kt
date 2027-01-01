package com.notdxbi.dxbi.tv.phone.ui.stats

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.StatsClock
import com.notdxbi.dxbi.tv.phone.ui.StatsRow
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.settings.DeleteHistorySheet
import com.notdxbi.dxbi.tv.phone.ui.settings.SettingSheet
import com.notdxbi.dxbi.tv.phone.ui.deleteHistoryError
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraDialog
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraPopMenu
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import kotlinx.coroutines.launch

/** The line round what's raised: a menu, a thumb's circle */
private val Rim = Color.White.copy(alpha = .14f)

/** A tap on a row of History: its episodes, its rating, its page, Hide and Delete */
@Composable
internal fun HistoryRowSheet(model: StatsModel, row: StatsRow, clock: StatsClock, goes: StatsGoes, onClose: () -> Unit) {
    // (what was picked happens once the sheet is gone: its message would be under it)
    var picked by remember { mutableStateOf<(() -> Unit)?>(null) }
    fun pick(what: () -> Unit) { if (picked == null) picked = what }
    SettingSheet(
        onDismiss = {
            onClose()
            picked?.invoke()
        },
        closing = picked != null,
    ) {
        // (large text, or a day of many episodes: it scrolls)
        Column(Modifier.verticalScroll(rememberScrollState()).padding(horizontal = VeraSpace.gutter)) {
            Row(Modifier.padding(top = 2.dp, bottom = 14.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp)) {
                StatsThumb(row.title)
                StatsRowWords(row.title.name, remember(row, clock) { StatsWords.sheet(row, clock) }, big = true)
            }
            if (row.lines.size > 1) {
                for ((i, line) in row.lines.withIndex()) {
                    if (i > 0) StatsRule()
                    val (name, time) = remember(row, line, clock) { StatsWords.line(row, line, clock) }
                    HistoryLine(name, time) { pick { model.delete(row, line) } }
                }
                StatsRule(Modifier.padding(top = VeraSpace.xs))
            }
            model.rating(row)?.let { now -> HistoryRating(now) { model.rate(row, it) } }
            StatsMenuRow(VeraUiIcons.Info, if (row.title.film) "Open film page" else "Open series page") { pick { goes.open(row.title.card()) } }
            StatsMenuRow(VeraUiIcons.EyeOff, "Hide from stats") { pick { model.hide(row.title) } }
            StatsRule()
            StatsMenuRow(VeraUiIcons.Trash, StatsWords.deleteAll(row), red = true) { pick { model.delete(row, null) } }
        }
    }
}

@Composable
private fun StatsRule(modifier: Modifier = Modifier) = Box(modifier.fillMaxWidth().height(1.dp).background(VeraTokens.Hairline))

/** "Episode 4  20:15 · 44 min" and its bin */
@Composable
private fun HistoryLine(name: String, time: String, onDelete: () -> Unit) {
    val style = StatsType.action.copy(fontSize = MaterialTheme.typography.bodyMedium.fontSize)
    Row(Modifier.heightIn(min = VeraSize.touch), verticalAlignment = Alignment.CenterVertically) {
        Row(Modifier.weight(1f).semantics(mergeDescendants = true) {}, horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
            Text(name, color = Dx.Text, style = style, maxLines = 1)
            Text(time, color = Dx.Muted, style = style, modifier = Modifier.weight(1f))
        }
        Box(
            Modifier.offset(x = VeraSpace.md).size(VeraSize.touch).veraPress(0.92f)
                .clickable(remember { MutableInteractionSource() }, null, role = Role.Button, onClick = onDelete)
                .semantics { contentDescription = "Delete $name from history" },
            contentAlignment = Alignment.Center,
        ) { Icon(VeraUiIcons.Trash, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(VeraSize.iconSmall)) }
    }
}

/** The title's own rating, the one "How was it?" asks for */
@Composable
private fun HistoryRating(now: String, onRate: (String) -> Unit) =
    Row(Modifier.fillMaxWidth().heightIn(min = 51.dp), verticalAlignment = Alignment.CenterVertically) {
        Text("Your rating", color = Dx.Text, style = StatsType.action, modifier = Modifier.weight(1f))
        // (circles of 40 dp, each 50 to touch)
        Row(Modifier.offset(x = 5.dp)) {
            for ((kind, said) in listOf("like" to "I like this", "dislike" to "Not for me")) HistoryThumb(kind == "like", said, now == kind) { onRate(kind) }
        }
    }

@Composable
private fun HistoryThumb(up: Boolean, said: String, on: Boolean, onClick: () -> Unit) {
    val view = LocalView.current
    Box(
        Modifier.size(50.dp).veraPress(0.92f)
            .toggleable(on, remember { MutableInteractionSource() }, null, role = Role.Checkbox) {
                VeraHaptics.tick(view)
                onClick()
            }
            .semantics { contentDescription = said },
        contentAlignment = Alignment.Center,
    ) {
        Box(
            Modifier.size(40.dp).clip(CircleShape).background(if (on) VeraTokens.Ivory else Dx.Raised).border(1.dp, if (on) VeraTokens.Ivory else Rim, CircleShape),
            contentAlignment = Alignment.Center,
        ) { StatsThumbIcon(up, tint = if (on) VeraTokens.OnLight else Dx.Text) }
    }
}

/** One thing to do: 51 dp, in the row's sheet and in the ⋮ menu */
@Composable
internal fun StatsMenuRow(icon: ImageVector, label: String, red: Boolean = false, tall: Dp = 51.dp, onClick: () -> Unit) {
    val ink = if (red) VeraTokens.Destructive else Dx.Text
    Row(
        Modifier.fillMaxWidth().veraPress(0.982f).clickable(remember { MutableInteractionSource() }, null, role = Role.Button, onClick = onClick)
            .heightIn(min = tall).padding(vertical = VeraSpace.xs),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.lg),
    ) {
        Icon(icon, contentDescription = null, tint = if (red) ink else Dx.Muted, modifier = Modifier.size(VeraSize.icon))
        Text(label, color = ink, style = StatsType.action)
    }
}

/** History's ⋮. [onDeleteAll] null: a Kids profile, where that's behind the parental PIN in Settings */
@Composable
internal fun HistoryMore(onHidden: () -> Unit, onDeleteAll: (() -> Unit)?) {
    val view = LocalView.current
    var open by remember { mutableStateOf(false) }
    Box(
        Modifier.size(VeraSize.touch).veraPress(0.92f)
            .clickable(remember { MutableInteractionSource() }, null, role = Role.Button) {
                VeraHaptics.tick(view)
                open = true
            }
            .semantics { contentDescription = "More" },
        contentAlignment = Alignment.Center,
    ) {
        Icon(VeraUiIcons.MoreVert, contentDescription = null, tint = Dx.Text, modifier = Modifier.size(24.dp))
        if (open) VeraPopMenu({ open = false }, width = 224.dp, end = VeraSpace.md, round = 14.dp, fill = Dx.Raised, rim = Rim) { close ->
            Column(Modifier.padding(horizontal = VeraSpace.lg, vertical = VeraSpace.xs)) {
                StatsMenuRow(VeraUiIcons.EyeOff, "Hidden from stats") { close(onHidden) }
                if (onDeleteAll != null) {
                    StatsRule()
                    StatsMenuRow(VeraUiIcons.Trash, "Delete all history", red = true) { close(onDeleteAll) }
                }
            }
        }
    }
}

/** Before Vera › Remove. It asks: Vera adds them only once */
@Composable
internal fun RemoveImportDialog(model: StatsModel, onClose: () -> Unit) {
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    VeraDialog(
        title = "Remove titles from before Vera?",
        onDismiss = { if (!busy) onClose() },
        confirmLabel = if (busy) "Removing…" else "Remove",
        onConfirm = {
            busy = true
            scope.launch {
                model.removeImport()
                onClose()
            }
        },
        dismissLabel = if (busy) null else "Keep them",
        confirmColor = VeraTokens.Destructive,
        confirmEnabled = !busy,
    ) {
        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            Text("They leave your totals, Top titles and People on all your devices. Vera won't add them again.")
            Text("Your Stremio library stays as it is.")
        }
    }
}

/** ⋮ › Delete all history: the sheet Settings has too, with what there is of it */
@Composable
internal fun DeleteAllHistory(model: StatsModel, onClose: () -> Unit) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf("") }
    // (as it was asked: the numbers don't go to 0 under the finger)
    val what = remember { StatsWords.deleteEverything(model.history) }
    DeleteHistorySheet(error, busy, onDismiss = { if (!busy) onClose() }, what = what) {
        busy = true
        error = ""
        scope.launch {
            val answer = model.deleteAll()
            busy = false
            error = deleteHistoryError(answer)
            if (error.isEmpty()) {
                kotlinx.coroutines.withContext(kotlinx.coroutines.Dispatchers.IO) { com.notdxbi.dxbi.tv.playback.EndingEar.clear(context) }
                onClose()
                VeraNotice.say(context, "History deleted")
            }
        }
    }
}
