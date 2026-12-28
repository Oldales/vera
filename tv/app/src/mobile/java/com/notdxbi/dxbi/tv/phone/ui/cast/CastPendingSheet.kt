package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.veraStepIn
import com.notdxbi.dxbi.tv.phone.ui.shared.veraStepOut
import com.notdxbi.dxbi.tv.playback.CastActions
import com.notdxbi.dxbi.tv.playback.CastPending

/** The subtitles asked for before a video goes to the TV. The best one is picked, and only Play sends anything. */
@Composable
internal fun CastPendingSheet(pending: CastPending?, actions: CastActions) {
    // (while it slides away it keeps what it asked)
    val last = remember { arrayOf(pending) }
    SideEffect { if (pending != null) last[0] = pending }
    val p = pending ?: last[0] ?: return
    var own by remember { mutableStateOf<CastPicked?>(null) }
    val picked = CastRules.picked(p, own)
    var all by remember(p.ask) { mutableStateOf(false) }
    val pick: (String?) -> Unit = { own = CastPicked(p.ask, it) }
    val subtitles = rememberCastSubtitles(p.subtitles, p.best, p.languages.subtitles, p.ask)
    val tv = CastRules.tv(p.deviceName)
    CastSheetFrame(pending != null, "Subtitles for $tv", actions::cancelPending) {
        BackHandler(all) { all = false }
        AnimatedContent(
            all,
            transitionSpec = {
                (veraStepIn(targetState) togetherWith veraStepOut(targetState)).using(SizeTransform(clip = true) { _, _ -> tween(VeraMotion.Dur.Move, easing = VeraMotion.Standard) })
            },
            label = "before a cast",
        ) { every ->
            Column {
                if (every) {
                    CastSubHead(CastPage.MORE_SUBTITLES.title) { all = false }
                    CastList { CastLanguageRows(subtitles.all, subtitles.menu, more = true, plays = { it.url == picked }) { pick(it.url); all = false } }
                }
                else CastPendingPage(p, tv, subtitles, picked, pick, { all = true }) { actions.startPending(picked, own?.ask == p.ask) }
            }
        }
    }
}

@Composable
private fun CastPendingPage(p: CastPending, tv: String, subtitles: CastSubtitleMenu, picked: String?, onPick: (String?) -> Unit, onAll: () -> Unit, onPlay: () -> Unit) {
    Column(
        Modifier.fillMaxWidth().drawBehind {
            val line = 1.dp.toPx()
            drawRect(VeraTokens.Hairline, Offset(0f, size.height - line), Size(size.width, line))
        }.padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = 6.dp, bottom = 10.dp),
    ) {
        Text("Subtitles for $tv", Modifier.semantics { heading() }, color = VeraTokens.TextPrimary, style = castHeading(18f), maxLines = 2, overflow = TextOverflow.Ellipsis)
        Text(CastRules.pendingLine(p), Modifier.padding(top = 2.dp), color = VeraTokens.TextSecondary, style = castStyle(13f), maxLines = 2, overflow = TextOverflow.Ellipsis)
        if (p.stream.isNotEmpty()) Text(p.stream, Modifier.padding(top = 2.dp), color = VeraTokens.TextTertiary, style = castStyle(12f), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
    CastList {
        if (p.subtitles.isEmpty()) CastFootnote("No subtitles were found for this video.")
        else {
            CastSubtitleSwitch(picked != null) { on -> onPick(subtitles.flip(on, picked)) }
            CastLanguageRows(subtitles.all, subtitles.menu, more = false, plays = { it.url == picked }, onMore = onAll) { onPick(it.url) }
        }
        CastPrimaryPill("Play on $tv", VeraUiIcons.Play, Modifier.padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = VeraSpace.lg, bottom = VeraSpace.sm), onClick = onPlay)
    }
}
