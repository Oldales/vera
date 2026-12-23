package com.notdxbi.dxbi.tv.tvui.screens

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.wrapContentWidth
import androidx.compose.runtime.Composable
import androidx.compose.runtime.Stable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.LocalTvHost
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvBack
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRoute
import com.notdxbi.dxbi.tv.tvui.focus.TvTarget
import com.notdxbi.dxbi.tv.tvui.focus.TvTyped
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvKey
import com.notdxbi.dxbi.tv.tvui.parts.tvColour
import com.notdxbi.dxbi.tv.tvui.parts.tvFill
import com.notdxbi.dxbi.tv.tvui.parts.tvRing
import com.notdxbi.dxbi.tv.tvui.px
import kotlinx.coroutines.launch

/** What the keyboard shows: every sign a password can have is on one of them. */
internal enum class TvKeys(val signs: String) {
    LETTERS("abcdefghijklmnopqrstuvwxyz.@-_"),
    SIGNS("1234567890!?#$%&*+=/()\"':;,~^|"),
    MORE("<>[]{}\\` "),
}

/** The email and password being typed. (Never saved with the screen: the password is one.) */
@Stable
internal class TvTyping {
    var email by mutableStateOf("")
        private set
    var password by mutableStateOf("")
        private set
    var onPassword by mutableStateOf(false)
    var keys by mutableStateOf(TvKeys.LETTERS)
        private set
    var capitals by mutableStateOf(false)
        private set

    fun type(text: String) = edit { it + text }
    fun delete() = edit { it.dropLast(1) }
    fun clear() = edit { "" }

    private inline fun edit(change: (String) -> String) {
        if (onPassword) password = change(password)
        else email = change(email).filterNot(Char::isWhitespace)
    }

    /** "123" and back to letters */
    fun turn() {
        keys = if (keys == TvKeys.LETTERS) TvKeys.SIGNS else TvKeys.LETTERS
    }

    /** Capitals, or the other signs */
    fun shift() {
        when (keys) {
            TvKeys.LETTERS -> capitals = !capitals
            TvKeys.SIGNS -> keys = TvKeys.MORE
            TvKeys.MORE -> keys = TvKeys.SIGNS
        }
    }
}

@Composable
internal fun TvSignInForm(stremio: Stremio, route: TvRoute, back: TvBack) {
    val host = LocalTvHost.current
    val scope = rememberCoroutineScope()
    val typing = remember { TvTyping() }
    var shown by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf<String?>(null) }

    fun ask(what: suspend () -> String?) {
        if (busy) return
        busy = true
        problem = null
        scope.launch {
            try {
                problem = what()
            } finally {
                busy = false
            }
        }
    }

    fun signIn() {
        if (typing.email.isEmpty() || typing.password.isEmpty()) problem = "Type your email and your password first."
        else ask { stremio.signIn(typing.email, typing.password) }
    }

    fun next() {
        if (typing.onPassword) return signIn()
        typing.onPassword = true
        host.keep("si-pass")
    }

    TvPlace(route, start = "k-a", back = back, typed = { key ->
        when (key) {
            is TvTyped.Letter -> typing.type(key.char.toString())
            TvTyped.Delete -> typing.delete()
        }
    }) {
        TvTwoSides(
            left = {
                TvText("Sign in", TvType.heading(68), Modifier.padding(bottom = 20.px))
                TvText("Use your Stremio email and password.", TvType.ui(27, line = 1.5), TvColour.Text2, Modifier.padding(bottom = 30.px))
                TvCluster("form", TvAxis.Y, pane = "form", right = "kbd", down = "si") {
                    Column(verticalArrangement = Arrangement.spacedBy(18.px)) {
                        Field("si-email", "Email", typing.email, active = !typing.onPassword, landed = { typing.onPassword = false }) { host.focus("k-a") }
                        val password = if (shown) typing.password else "•".repeat(typing.password.length)
                        Field("si-pass", "Password", password, active = typing.onPassword, spoken = "Password, ${typing.password.length} typed", landed = { typing.onPassword = true }) { host.focus("k-a") }
                    }
                }
                TvCluster("si", TvAxis.X, pane = "form", right = "kbd") {
                    Row(Modifier.padding(top = 30.px), horizontalArrangement = Arrangement.spacedBy(20.px)) {
                        TvButton("si-go", if (busy) "Signing in…" else "Sign in", ::signIn, primary = true, wide = 210.px)
                        TvButton("si-see", if (shown) "Hide password" else "Show password", { shown = !shown }, wide = 262.px)
                    }
                }
                TvCluster("si-out", TvAxis.X, pane = "form", right = "kbd") {
                    TvButton("si-guest", "Continue without an account", { ask { stremio.continueAsGuest()?.let { GUEST_NOT_YET } } }, Modifier.padding(top = 30.px), small = true)
                }
                TvProblem(problem)
            },
            right = { Keyboard(typing, ::next) },
        )
    }
}

@Composable
private fun Field(id: String, name: String, text: String, active: Boolean, spoken: String = "$name, $text", landed: () -> Unit, press: () -> Unit) {
    TvTarget(id, press, Modifier.fillMaxWidth(), label = spoken, landed = landed, align = Alignment.CenterStart) { touch ->
        val back = tvColour(if (touch.on.value) TvColour.Raised2 else TvColour.Soft)
        Row(Modifier.tvRing(touch.on).tvFill(back).fillMaxWidth().height(76.px).padding(horizontal = 30.px), verticalAlignment = Alignment.CenterVertically) {
            // (the end of a long one: it's what is being typed)
            if (text.isNotEmpty()) TvText(if (text.length > FITS) "…" + text.takeLast(FITS) else text, TvType.ui(28), maxLines = 1)
            // (beside the words, never pushing them)
            if (active) Box(Modifier.width(0.px).wrapContentWidth(Alignment.Start, unbounded = true).offset(x = if (text.isEmpty()) (-5).px else 4.px).size(3.px, 34.px).background(TvColour.Amber))
            if (text.isEmpty()) TvText(name, TvType.ui(28), TvColour.Text3, maxLines = 1)
        }
    }
}

@Composable
private fun Keyboard(typing: TvTyping, next: () -> Unit) {
    TvCluster("kbd", TvAxis.GRID, pane = "kbd", left = "form") {
        Column(Modifier.width(468.px), verticalArrangement = Arrangement.spacedBy(GAP.px)) {
            val signs = typing.keys.signs
            for (row in 0 until 5) Row(Modifier.height(66.px), horizontalArrangement = Arrangement.spacedBy(GAP.px)) {
                for (column in 0 until COLUMNS) {
                    val sign = signs.getOrNull(row * COLUMNS + column)?.let { if (typing.capitals && typing.keys == TvKeys.LETTERS) it.uppercaseChar() else it }
                    // (named by its place: the ring stays where it was when the signs change)
                    if (sign == null) Spacer(Modifier.width(wide(1)))
                    else if (sign == ' ') TvKey("k-space", { typing.type(" ") }, Modifier.width(wide(3)), text = "Space", wide = true)
                    else TvKey(if (row + column == 0) "k-a" else "k-$row-$column", { typing.type(sign.toString()) }, Modifier.width(wide(1)), text = sign.toString(), label = spoken(sign))
                }
            }
            Row(horizontalArrangement = Arrangement.spacedBy(GAP.px)) {
                val letters = typing.keys == TvKeys.LETTERS
                TvKey("k-turn", typing::turn, Modifier.width(wide(2)), text = if (letters) "123" else "abc", wide = true, label = if (letters) "Numbers and signs" else "Letters")
                TvKey("k-com", { typing.type(".com") }, Modifier.width(wide(2)), text = ".com", wide = true)
                TvKey(
                    "k-shift", typing::shift, Modifier.width(wide(2)), wide = true, lit = letters && typing.capitals || typing.keys == TvKeys.MORE,
                    text = if (letters) "ABC" else "#+=", label = if (letters) "Capitals" else "More signs",
                )
            }
            Row(horizontalArrangement = Arrangement.spacedBy(GAP.px)) {
                TvKey("k-del", typing::delete, Modifier.width(wide(3)), icon = TvIcons.Backspace, wide = true, label = "Delete. Hold to clear", hold = typing::clear)
                TvKey("k-next", next, Modifier.width(wide(3)), text = if (typing.onPassword) "Sign in" else "Next", wide = true)
            }
        }
    }
}

/** The width of [keys] keys and the gaps between them */
private fun wide(keys: Int) = (keys * 73 + (keys - 1) * GAP).px

private fun spoken(sign: Char): String = when (sign) {
    '.' -> "Dot"
    '@' -> "At"
    '-' -> "Dash"
    '_' -> "Underscore"
    else -> if (sign.isUpperCase()) "Capital $sign" else sign.toString()
}

private const val COLUMNS = 6
private const val GAP = 6
private const val FITS = 42
private const val GUEST_NOT_YET = "Stremio hasn't finished signing out on this TV yet. Try again in a moment."
