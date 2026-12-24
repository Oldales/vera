package com.notdxbi.dxbi.tv.tvui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextAlign
import com.notdxbi.dxbi.tv.phone.ui.settings.Profile
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvOver
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvTyped
import com.notdxbi.dxbi.tv.tvui.parts.TvDialog
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvKey
import com.notdxbi.dxbi.tv.tvui.px
import kotlinx.coroutines.delay

/**
 * A PIN. [stremio]: the viewer's own, four numbers, and it opens at the fourth; else the parental one, four to eight,
 * with a key for when it's done.
 */
internal data class TvPin(val who: Profile, val why: String, val stremio: Boolean) : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = Pin(key, leaving, this)
}

@Composable
private fun Pin(key: Int, leaving: Boolean, what: TvPin) {
    val people = LocalTvShell.current.people
    val host = LocalTvHost.current
    TvPinDialog(
        key = key,
        leaving = leaving,
        title = if (what.stremio) "${what.who.name}'s PIN" else "Parental PIN",
        why = what.why,
        problem = people.problem,
        busy = people.opening != null,
        autoSubmitLength = if (what.stremio) SHORT else null,
        onDismiss = { people.problem = null; host.close() },
        onClearProblem = { people.problem = null },
        onProblem = { people.problem = it },
        onSubmit = { people.choose(what.who, it) },
    )
}

/**
 * Shared numeric PIN dialog (dots, 3x4 keypad, hardware keyboard input).
 * When [autoSubmitLength] is non-null, reaching that length submits automatically after a short beat so the last dot is seen;
 * otherwise a Done key submits 4 to 8 digits.
 */
@Composable
internal fun TvPinDialog(
    key: Int,
    leaving: Boolean,
    title: String,
    why: String,
    problem: String?,
    busy: Boolean,
    autoSubmitLength: Int? = null,
    onDismiss: () -> Unit,
    onClearProblem: () -> Unit,
    onProblem: (String) -> Unit,
    onSubmit: (String) -> Unit,
) {
    var typed by remember { mutableStateOf("") }
    val most = autoSubmitLength ?: LONG
    fun add(digit: Char) {
        if (busy || typed.length >= most) return
        onClearProblem()
        typed += digit
    }
    fun delete() {
        if (!busy) typed = typed.dropLast(1)
    }
    fun done() {
        if (busy) return
        if (typed.length >= SHORT) onSubmit(typed) else onProblem("A PIN has 4 to 8 numbers.")
    }
    // (backed out right after the final number: nothing is submitted)
    LaunchedEffect(typed, leaving, autoSubmitLength) {
        if (leaving || autoSubmitLength == null || typed.length < autoSubmitLength) return@LaunchedEffect
        // (the last dot is seen filling)
        delay(220)
        onSubmit(typed)
    }
    LaunchedEffect(problem) { if (problem != null) typed = "" }
    TvPlace(key, start = "n-1", typed = { on ->
        when (on) {
            is TvTyped.Letter -> if (on.char in '0'..'9') add(on.char)
            TvTyped.Delete -> delete()
        }
    }) {
        TvDialog(leaving, onDismiss, width = 560.px, top = 200.px) {
            Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                TvText(title, TvType.heading(42), align = TextAlign.Center)
                Box(Modifier.padding(top = 10.px, bottom = 14.px).heightIn(min = 34.px), contentAlignment = Alignment.Center) {
                    if (problem != null) TvText(problem, TvType.Body, TvColour.Bad, align = TextAlign.Center)
                    else if (why.isNotEmpty()) TvText(why, TvType.Body, TvColour.Text2, align = TextAlign.Center)
                }
                Row(
                    Modifier.padding(top = 12.px, bottom = 30.px).semantics { contentDescription = "${typed.length} numbers typed" },
                    horizontalArrangement = Arrangement.spacedBy(18.px),
                ) {
                    repeat(maxOf(SHORT, typed.length)) { i ->
                        Box(Modifier.size(26.px).then(if (i < typed.length) Modifier.background(TvColour.Ivory, CircleShape) else Modifier.border(3.px, TvColour.Strong, CircleShape)))
                    }
                }
                TvCluster("pin", TvAxis.GRID) {
                    Column(verticalArrangement = Arrangement.spacedBy(6.px)) {
                        for (row in listOf("123", "456", "789")) Row(horizontalArrangement = Arrangement.spacedBy(6.px)) {
                            for (digit in row) Digit(digit, Modifier.weight(1f)) { add(digit) }
                        }
                        Row(horizontalArrangement = Arrangement.spacedBy(6.px)) {
                            if (autoSubmitLength != null) Spacer(Modifier.weight(1f))
                            else TvKey("n-ok", ::done, Modifier.weight(1f), text = "Done", wide = true, fill = TvColour.Raised)
                            Digit('0', Modifier.weight(1f)) { add('0') }
                            TvKey("n-d", ::delete, Modifier.weight(1f), icon = TvIcons.Backspace, label = "Delete")
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun Digit(digit: Char, modifier: Modifier, press: () -> Unit) = TvKey("n-$digit", press, modifier, text = digit.toString(), fill = TvColour.Raised)

private const val SHORT = 4
private const val LONG = 8
