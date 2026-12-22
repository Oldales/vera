package com.notdxbi.dxbi.tv.phone.ui.settings

// Vera (REV 45, Welcome header mockup v2.1):
// Home's header after a profile is picked. Home opens with the big VERA; 0.6 s later VERA shrinks into a V mark the
// size of the icons (24 dp) and "Welcome, <name>" (the name in ivory) slides out beside it, as tall as the Watch
// party and Search icons. The header row goes from 56 to 48 dp (the icons keep their 48 dp to tap) and its padding
// under the chips from 10 to 4 dp; Home's page moves up with it in the same motion (HomeScreen's spacer:
// [veraWelcomeSpace]). Once small, Home stays small until the next profile is picked: coming back from a title or
// another tab doesn't play it again. With Android's animations off it is small at once. Scrolled, only the mark and
// the icons stay. The card's height under it: VeraBillboard.fit.

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.animation.core.animate
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.TransformOrigin
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.layout
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.Constraints
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.withTimeoutOrNull
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.Logo
import com.notdxbi.dxbi.tv.phone.ui.VeraHeading
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiDepth
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMark
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens

object VeraWelcome {
    /** The welcome has played: Home's header is the small one */
    val small = mutableStateOf(false)

    /** How far the header has gone, 0 (the big VERA) to 1 (small): read while laying out, so Home isn't recomposed */
    val progress = mutableFloatStateOf(0f)

    /** Who was just picked (Who's watching); with no picker, the profile Stremio says is watching (VeraMe) */
    val name = mutableStateOf<String?>(null)

    /** Each pick: Home's welcome starts again from it */
    val round = mutableIntStateOf(0)

    /** A profile was picked: the next Home plays the welcome again, with its name */
    fun picked(who: String) {
        name.value = who.ifBlank { null }
        small.value = false
        progress.floatValue = 0f
        round.intValue++
    }

    /** Updates sticky welcome name if the active profile was renamed. */
    fun renamed(who: String) {
        if (name.value != null) name.value = who.ifBlank { null }
    }

    /** Clears sticky welcome name (e.g. active profile deleted) so VeraMe.me takes over cleanly. */
    fun clear() {
        name.value = null
    }

    /** Full reset on sign-out or account switch so the next account gets a fresh welcome header (REV 88). */
    fun reset() {
        name.value = null
        small.value = false
        progress.floatValue = 0f
        round.intValue++
    }

    val ROW_BIG = 56.dp
    val ROW_SMALL = 48.dp
    val PAD_BIG = 10.dp
    val PAD_SMALL = 4.dp

    /** Home's spacer over its card: the header (row, 36 dp chips, padding) and 4 dp, so the card starts 8 dp under the chips (main quest phase 1; was 12); small, 14 dp less */
    val SPACE_BIG = 106.dp
    val SPACE_SMALL = SPACE_BIG - (ROW_BIG - ROW_SMALL) - (PAD_BIG - PAD_SMALL)

    val EASE = VeraMotion.Standard
    const val MS = 550
    const val WAIT = 600L

    fun lerp(big: Dp, small: Dp, p: Float): Dp = big + (small - big) * p
}

@Composable
private fun veraCalm(): Boolean = VeraCalm.current()

/** Home's Lumi mark, and how far under the row's middle the welcome line sits (on the shared 74 dp cap line) */
private val WELCOME_MARK = 24.dp
private val WELCOME_DROP = 5.dp

/** Home's side: once Home shows after a pick, 0.6 s, then the header goes small (progress 0 to 1, 550 ms) */
@Composable
fun VeraWelcomePlay() {
    val calm = veraCalm()
    // (each pick starts it again, also while Home is on screen under the picker)
    val round by VeraWelcome.round
    LaunchedEffect(round) {
        if (!VeraWelcome.small.value) {
            VeraWelcome.progress.floatValue = 0f
            // (first the picked profile itself: its name and accent come a few seconds after Home on a cold start, and
            // the welcome said its name in dx.bi's red, then the profile's colour; Stremio's answer sets both at once,
            // VeraMe first. At most 4 s: a profile Stremio doesn't name still gets its welcome.)
            val who = VeraWelcome.name.value
            withTimeoutOrNull(4000) { VeraMe.me.first { it != null && (who == null || it.name == who) } }
            if (!calm) delay(VeraWelcome.WAIT)
            VeraWelcome.small.value = true
        }
        // (the motion itself: one curve for the row, the padding and the page; left halfway, it finishes here)
        if (VeraWelcome.progress.floatValue >= 1f) return@LaunchedEffect
        if (calm) { VeraWelcome.progress.floatValue = 1f; return@LaunchedEffect }
        animate(VeraWelcome.progress.floatValue, 1f, animationSpec = tween(VeraWelcome.MS, easing = VeraWelcome.EASE)) { v, _ ->
            VeraWelcome.progress.floatValue = v
        }
    }
}

/** A height between [big] and [small] as the welcome goes (read while laying out) */
private fun Modifier.veraWelcomeHeight(big: Dp, small: Dp): Modifier = layout { m, c ->
    val h = VeraWelcome.lerp(big, small, VeraWelcome.progress.floatValue).roundToPx().coerceAtLeast(0)
    val p = m.measure(Constraints(c.minWidth, c.maxWidth, h, h))
    layout(p.width, h) { p.place(0, 0) }
}

/** Home's header row: 56 dp, 48 once small */
fun Modifier.veraWelcomeRow(): Modifier = veraWelcomeHeight(VeraWelcome.ROW_BIG, VeraWelcome.ROW_SMALL)

/** Home's spacer over the card: 106 dp, 92 once small */
fun Modifier.veraWelcomeSpace(): Modifier = veraWelcomeHeight(VeraWelcome.SPACE_BIG, VeraWelcome.SPACE_SMALL)

/** The header's room under its chips: 10 dp, 4 once small */
fun Modifier.veraWelcomeUnder(): Modifier = layout { m, c ->
    val pad = VeraWelcome.lerp(VeraWelcome.PAD_BIG, VeraWelcome.PAD_SMALL, VeraWelcome.progress.floatValue).roundToPx()
    val p = m.measure(c.copy(maxHeight = if (c.hasBoundedHeight) (c.maxHeight - pad).coerceAtLeast(0) else c.maxHeight, minHeight = 0))
    layout(p.width, p.height + pad) { p.place(0, 0) }
}

/**
 * Home's title (filter All): the big Vera. wordmark, then the compact Lumi mark and "Welcome, <name>".
 * Vera shrinks to the left and fades (550 ms, gone by 300 ms); Lumi grows in where it went (from 150 ms);
 * the line slides out (from 350 ms).
 */
@Composable
fun VeraWelcomeTitle(scrolled: Boolean) {
    val calm = veraCalm()
    val small by VeraWelcome.small
    fun spec(ms: Int, wait: Int = 0) = tween<Float>(if (calm) 0 else ms, if (calm) 0 else wait, VeraWelcome.EASE)
    val veraScale by animateFloatAsState(if (small) .3f else 1f, spec(VeraWelcome.MS), label = "VERA size")
    val veraAlpha by animateFloatAsState(if (small) 0f else 1f, tween(if (calm) 0 else VeraMotion.Dur.Move), label = "VERA")
    val markIn by animateFloatAsState(if (small) 1f else 0f, spec(VeraMotion.Dur.Slow, 150), label = "mark")
    val lineIn by animateFloatAsState(if (small) 1f else 0f, spec(VeraMotion.Dur.Slow, 350), label = "welcome")
    // (scrolled: only the mark and the icons)
    val lineShown by animateFloatAsState(if (scrolled) 0f else 1f, tween(if (calm) 0 else VeraMotion.Dur.Ui), label = "welcome shown")
    val me by VeraMe.me.collectAsState()
    val who = VeraWelcome.name.value ?: me?.name?.ifBlank { null }
    val accent = Dx.Accent
    Box(contentAlignment = Alignment.CenterStart) {
        if (veraAlpha > 0f)
            Logo(
                modifier = Modifier.graphicsLayer {
                    scaleX = veraScale; scaleY = veraScale; alpha = veraAlpha
                    transformOrigin = TransformOrigin(0f, .5f)
                }.then(if (small) Modifier.clearAndSetSemantics {} else Modifier),
            )
        // (main quest phase 4, D6: the welcome line in the shared header's title style, 56 dp in and on its 74 dp cap
        // line, so 5 dp under the row's middle with Lumi on the title's centre; drawn lower, so the pills don't move)
        if (markIn > 0f)
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.graphicsLayer { translationY = WELCOME_DROP.toPx() }) {
                LumiMark(
                    size = WELCOME_MARK,
                    tint = VeraTokens.Ivory,
                    glintTint = accent,
                    eyeCutout = VeraTokens.LumiEye,
                    depth = LumiDepth.Frame,
                    modifier = Modifier.graphicsLayer {
                        alpha = markIn.coerceIn(0f, 1f)
                        val s = .6f + .4f * markIn
                        scaleX = s; scaleY = s
                    },
                )
                if (who != null) {
                    Spacer(Modifier.width(com.notdxbi.dxbi.tv.phone.ui.shared.VERA_HEADER_TITLE_X - VeraSpace.gutter - WELCOME_MARK))
                    Text(
                        buildAnnotatedString {
                            append("Welcome, ")
                            // (ivory, not the accent: the accent marks only what's selected or active; main quest D4)
                            withStyle(SpanStyle(color = VeraTokens.Ivory)) { append(who) }
                        },
                        color = Dx.Text, style = com.notdxbi.dxbi.tv.phone.ui.shared.VeraScreenTitleStyle(),
                        maxLines = 1, overflow = TextOverflow.Ellipsis,
                        // (the screen's title, as the shared header's text title is: a TalkBack heading)
                        modifier = Modifier.semantics { heading() }.graphicsLayer {
                            alpha = (lineIn * lineShown).coerceIn(0f, 1f)
                            translationX = (1f - lineIn) * -12.dp.toPx()
                        },
                    )
                }
            }
    }
}
