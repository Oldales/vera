package com.notdxbi.dxbi.tv.tvui.search

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.parts.TvIcon
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvKey
import com.notdxbi.dxbi.tv.tvui.px

/**
 * Left pane of native TV Search: non-focusable query field + 6-column on-screen keyboard.
 * Matches `vera-tv-mockup.html` (.kb, .field, .keys) with clean numbers layout (no blank gap)
 * and omits `k-qr` (no phone typing relay) and `k-mic` when speech recognition is unavailable.
 */
@Composable
internal fun TvSearchKeyboard(
    query: String,
    numbers: Boolean,
    rightGroup: String?,
    voice: TvVoiceController,
    onChar: (Char) -> Unit,
    onToggleNumbers: () -> Unit,
    onDelete: () -> Unit,
    onClear: () -> Unit,
    modifier: Modifier = Modifier,
) {
    Column(modifier.width(468.px)) {
        SearchField(query)
        TvCluster("kbd", TvAxis.GRID, remembers = true, pane = "kbd", left = TV_SEARCH_KBD_EDGE, right = rightGroup ?: TV_SEARCH_KBD_EDGE) {
            Column(verticalArrangement = Arrangement.spacedBy(KEY_GAP.px)) {
                val rows = if (numbers) TV_SEARCH_NUMBER_ROWS else TV_SEARCH_LETTER_ROWS
                val tail = if (numbers) TV_SEARCH_NUMBER_TAIL else TV_SEARCH_LETTER_TAIL
                for (row in rows) {
                    Row(Modifier.height(66.px), horizontalArrangement = Arrangement.spacedBy(KEY_GAP.px)) {
                        for (cell in row) {
                            TvKey(
                                id = cell.id,
                                press = { onChar(cell.char) },
                                modifier = Modifier.width(keyWide(1)),
                                text = cell.char.toString(),
                                label = cell.spoken,
                            )
                        }
                    }
                }
                Row(Modifier.height(66.px), horizontalArrangement = Arrangement.spacedBy(KEY_GAP.px)) {
                    for (cell in tail) {
                        TvKey(
                            id = cell.id,
                            press = { onChar(cell.char) },
                            modifier = Modifier.width(keyWide(1)),
                            text = cell.char.toString(),
                            label = cell.spoken,
                        )
                    }
                    TvKey(
                        id = "k-num",
                        press = onToggleNumbers,
                        modifier = Modifier.width(keyWide(2)),
                        text = if (numbers) "abc" else "123",
                        wide = true,
                        label = if (numbers) "Letters" else "Numbers and signs",
                    )
                    TvKey(
                        id = "k-sp",
                        press = { onChar(' ') },
                        modifier = Modifier.width(keyWide(2)),
                        text = "Space",
                        wide = true,
                    )
                }
                Row(Modifier.height(66.px), horizontalArrangement = Arrangement.spacedBy(KEY_GAP.px)) {
                    TvKey(
                        id = "k-del",
                        press = onDelete,
                        modifier = Modifier.width(keyWide(3)),
                        icon = TvIcons.Backspace,
                        wide = true,
                        label = "Delete. Hold to clear",
                        hold = onClear,
                    )
                    TvKey(
                        id = "k-clr",
                        press = onClear,
                        modifier = Modifier.width(keyWide(3)),
                        text = "Clear",
                        wide = true,
                    )
                }
                if (voice.available) {
                    Row(Modifier.height(66.px), horizontalArrangement = Arrangement.spacedBy(KEY_GAP.px)) {
                        TvKey(
                            id = "k-mic",
                            press = voice.press,
                            modifier = Modifier.width(keyWide(6)),
                            icon = TvIcons.Mic,
                            text = if (voice.listening) "Listening…" else "Speak",
                            wide = true,
                            lit = voice.listening,
                            label = if (voice.listening) "Stop listening" else "Speak",
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun SearchField(query: String) {
    val empty = query.isEmpty()
    Row(
        Modifier.padding(bottom = 18.px).width(468.px).height(76.px).background(TvColour.Soft, CircleShape).padding(horizontal = 30.px),
        horizontalArrangement = Arrangement.spacedBy(16.px),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TvIcon(TvIcons.Search, 30.px, { if (empty) TvColour.Text3 else TvColour.Text })
        Row(Modifier.weight(1f), verticalAlignment = Alignment.CenterVertically) {
            TvText(
                text = if (empty) "Search" else tvSearchFieldDisplay(query),
                style = TvType.ui(28),
                colour = if (empty) TvColour.Text3 else TvColour.Text,
                modifier = Modifier.weight(1f, fill = false),
                maxLines = 1,
            )
            Box(Modifier.padding(start = 4.px).size(3.px, 34.px).background(TvColour.Amber))
        }
    }
}

/** Width of [keys] single keys and the 6 px gaps between them: 1→73, 2→152, 3→231, 6→468 px. */
private fun keyWide(keys: Int) = (keys * 73 + (keys - 1) * KEY_GAP).px

private const val KEY_GAP = 6
