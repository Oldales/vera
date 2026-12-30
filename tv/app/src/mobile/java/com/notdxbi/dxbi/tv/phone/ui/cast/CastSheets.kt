package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.SizeTransform
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ColumnScope
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.RowScope
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSwitch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.veraStepIn
import com.notdxbi.dxbi.tv.phone.ui.shared.veraStepOut
import com.notdxbi.dxbi.tv.playback.CastActions
import com.notdxbi.dxbi.tv.playback.CastAutoSync
import com.notdxbi.dxbi.tv.playback.CastUiState
import com.notdxbi.dxbi.tv.playback.SyncSays
import kotlin.math.abs

/** The pages of the cast screen's sheet. The four without a [from] are its tabs; [DEVICE] is a sheet of its own. */
internal enum class CastPage(val title: String, val from: CastPage? = null) {
    SUBTITLES("Subtitles"), AUDIO("Audio"), STREAMS("Streams"), MORE("More"),
    MORE_SUBTITLES("More languages", SUBTITLES), STYLE("Size and timing", SUBTITLES), MORE_AUDIO("More languages", AUDIO), SPEED("Speed", MORE), HEIGHT("Subtitle height", MORE), NEXT("Next episode", MORE),
    DEVICE("Cast options");

    companion object { val TABS = listOf(SUBTITLES, AUDIO, STREAMS, MORE) }
}

/** The sheet of the cast screen, on [page]; null: closed */
@Composable
internal fun CastSheet(page: CastPage?, s: CastUiState, actions: CastActions, onPage: (CastPage?) -> Unit) {
    // (while it slides away it keeps the page it had)
    val last = remember { arrayOf(CastPage.SUBTITLES) }
    SideEffect { if (page != null) last[0] = page }
    val shown = page ?: last[0]
    // (put in order as it opens, and not again as it slides away)
    val times = remember { intArrayOf(0) }
    val opening = remember(page != null) { if (page != null) ++times[0] else times[0] }
    // (the next episode can come while it's open: its menus are new ones)
    val video = opening to s.title?.let { it.title to it.episode }
    val subtitles = rememberCastSubtitles(s.subtitles, s.bestSubtitle, s.languages.subtitles, video)
    val audio = remember(video, s.audio.isEmpty()) { CastLanguageMenu(s.languages.audio + s.audio.mapNotNull { it.language }) }
    CastSheetFrame(page != null, shown.title, { onPage(null) }) {
        // (the frame's own Back closes it: this one, asked first, goes back a page)
        BackHandler(page?.from != null) { onPage(page?.from) }
        // the tabs stay where they are while their pages change; a page further in takes the place of both
        AnimatedContent(
            shown, contentKey = { if (it in CastPage.TABS) CastPage.TABS else it },
            transitionSpec = {
                val on = targetState.from != null
                (veraStepIn(on) togetherWith veraStepOut(on)).using(SizeTransform(clip = true) { _, _ -> tween(VeraMotion.Dur.Move, easing = VeraMotion.Standard) })
            },
            label = "cast sheet",
        ) { now ->
            Column {
                when (now) {
                    CastPage.DEVICE -> CastDevicePage(s, actions) { onPage(null) }
                    CastPage.MORE_SUBTITLES, CastPage.STYLE, CastPage.MORE_AUDIO, CastPage.SPEED, CastPage.HEIGHT, CastPage.NEXT -> {
                        CastSubHead(now.title) { onPage(now.from) }
                        CastFurtherPage(now, s, subtitles, audio, actions, onPage)
                    }
                    // (read from outside: inside, the page is the one it opened with)
                    else -> CastTabbed(if (shown in CastPage.TABS) shown else now, s, subtitles, audio, actions, onPage)
                }
            }
        }
    }
}

@Composable
private fun CastTabbed(page: CastPage, s: CastUiState, subtitles: CastSubtitleMenu, audio: CastLanguageMenu, actions: CastActions, onPage: (CastPage?) -> Unit) {
    // (after a failure there are only the streams)
    CastTabs(page, { it == page || CastRules.stage(s) != CastStage.FAILED }) { onPage(it) }
    AnimatedContent(
        page,
        transitionSpec = {
            // (one list after the other: both at once is a frame or two of words over words)
            (fadeIn(tween(VeraMotion.Dur.Exit, VeraMotion.Dur.Catch, VeraMotion.Standard)) togetherWith fadeOut(tween(VeraMotion.Dur.Catch)))
                .using(SizeTransform(clip = true) { _, _ -> tween(VeraMotion.Dur.Move, easing = VeraMotion.Standard) })
        },
        label = "cast tab",
    ) { now ->
        CastList {
            when (now) {
                CastPage.AUDIO -> CastAudioPage(s, audio, actions, onPage)
                CastPage.STREAMS -> CastStreamsPage(s, actions) { onPage(null) }
                CastPage.MORE -> CastMorePage(s, actions, onPage)
                else -> CastSubtitlesPage(s, subtitles, actions, onPage)
            }
        }
    }
}

/** What scrolls in a sheet when it is higher than there's room */
@Composable
internal fun CastList(content: @Composable ColumnScope.() -> Unit) {
    Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).padding(top = 6.dp, bottom = VeraSpace.xs), content = content)
}

/** The four tabs, each a quarter of the width. Those that aren't [can] rest. */
@Composable
private fun CastTabs(page: CastPage, can: (CastPage) -> Boolean, onPick: (CastPage) -> Unit) {
    val view = LocalView.current
    Row(
        Modifier.fillMaxWidth().drawBehind {
            val line = 1.dp.toPx()
            drawRect(VeraTokens.Hairline, Offset(0f, size.height - line), Size(size.width, line))
        }.padding(horizontal = VeraSpace.md).heightIn(min = VeraSize.touch).selectableGroup(),
    ) {
        CastPage.TABS.forEach { tab ->
            val on = tab == page
            val lit by rememberCastFade(on)
            val touch = rememberCastTouch()
            Box(
                Modifier.weight(1f).heightIn(min = VeraSize.touch).graphicsLayer { alpha = if (can(tab)) 1f else .34f }
                    .selectable(on, enabled = can(tab), role = Role.Tab, interactionSource = touch.source, indication = null) {
                        if (!on) VeraHaptics.segment(view)
                        onPick(tab)
                    }
                    .castRing(touch, VeraRadius.Control, within = true)
                    .drawBehind {
                        val h = 3.dp.toPx()
                        val side = 16.dp.toPx()
                        // (round at the top only: its lower half is past the edge)
                        drawRoundRect(VeraTokens.BrandAmber, Offset(side, size.height - h), Size(size.width - 2 * side, h), CornerRadius(1.5.dp.toPx()), alpha = lit)
                    }.padding(horizontal = VeraSpace.xs),
                Alignment.Center,
            ) {
                Text(
                    tab.title, color = lerp(VeraTokens.TextTertiary, VeraTokens.TextPrimary, lit),
                    style = castStyle(14f, if (on) FontWeight.Bold else FontWeight.Medium), maxLines = 1, overflow = TextOverflow.Ellipsis,
                )
            }
        }
    }
}

/** The switch, a row a language, and how they look at the end: as in the phone's player */
@Composable
private fun CastSubtitlesPage(s: CastUiState, subtitles: CastSubtitleMenu, actions: CastActions, onPage: (CastPage?) -> Unit) {
    if (s.subtitles.isEmpty()) return CastFootnote("No subtitles were found for this video.")
    CastSubtitleSwitch(s.choice.subtitle != null) { on -> actions.chooseSubtitle(subtitles.flip(on, s.choice.subtitle)) }
    CastSubtitleRows(s, subtitles, more = false, actions) { onPage(CastPage.MORE_SUBTITLES) }
    CastDivider()
    CastOnwardRow(CastPage.STYLE.title, CastRules.size(s.subtitleLook.size)) { onPage(CastPage.STYLE) }
}

@Composable
private fun CastSubtitleRows(s: CastUiState, subtitles: CastSubtitleMenu, more: Boolean, actions: CastActions, onMore: () -> Unit = {}) {
    // (the one marked is the one that shows, also when Vera found another that fits better)
    val file = s.choice.file
    CastLanguageRows(subtitles.all, subtitles.menu, more, plays = { it.url == file }, onMore = onMore) { actions.chooseSubtitle(it.url) }
}

@Composable
private fun CastStylePage(s: CastUiState, actions: CastActions) {
    CastSettingRow("Size", over = VeraSpace.hair) {
        CastChoiceTrack(CastRules.SIZES, CastRules.SIZES.minBy { abs(it.first - s.subtitleLook.size) }.first, { "Size $it" }) {
            actions.setSubtitleStyle(s.subtitleLook.copy(size = it), s.choice.linePercent)
        }
    }
    if (s.choice.subtitle == null) return
    s.sync?.let { CastSyncRow(it, actions::setAutoSync) }
    CastTimingRow {
        // (all of it, Vera's part too, as in the phone's player)
        val can = if (s.sync?.on == true) s.sync.says == SyncSays.HELD else s.choice.offsetMs != 0L
        CastTiming(s.choice.timing.lateAt(s.positionMs), can, actions::shiftSubtitles, actions::resetTiming)
    }
}

/** Whether subtitles sync themselves, and how that goes: as in the phone's player */
@Composable
private fun CastSyncRow(sync: CastAutoSync, onTurn: (Boolean) -> Unit) {
    val touch = rememberCastTouch()
    val view = LocalView.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = 52.dp)
            .toggleable(sync.on, interactionSource = touch.source, indication = null, role = Role.Switch) {
                VeraHaptics.tick(view)
                onTurn(it)
            }
            .castRing(touch, VeraRadius.Control, within = true)
            .drawBehind { drawRect(VeraTokens.Surface2, alpha = touch.pressed.value) }
            .padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.xs),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
    ) {
        Column(Modifier.weight(1f)) {
            Text("Auto-sync", color = VeraTokens.TextPrimary, style = castStyle(14f, FontWeight.Medium))
            Text(
                sync.says.words, Modifier.semantics { liveRegion = LiveRegionMode.Polite },
                color = VeraTokens.TextSecondary, style = castStyle(12f, FontWeight.Normal),
            )
        }
        VeraSwitch(sync.on, modifier = Modifier.clearAndSetSemantics {})
    }
}

/** With large text its buttons don't fit next to its name: they get a line of their own */
@Composable
private fun CastTimingRow(content: @Composable RowScope.() -> Unit) {
    if (LocalDensity.current.fontScale < CastSizes.LARGE_TEXT) return CastSettingRow("Timing", content = content)
    Column(Modifier.fillMaxWidth().padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.xs)) {
        Text("Timing", color = VeraTokens.TextPrimary, style = castStyle(14f, FontWeight.Medium), maxLines = 1)
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.End, verticalAlignment = Alignment.CenterVertically, content = content)
    }
}

@Composable
private fun CastTiming(offsetMs: Long, can: Boolean, onShift: (Long) -> Unit, onReset: () -> Unit) {
    CastStep("−", "Earlier by 0.25 seconds") { onShift(-CastRules.TIMING_STEP_MS) }
    Text(
        CastRules.timing(offsetMs), Modifier.padding(horizontal = VeraSpace.xs).widthIn(min = 60.dp).semantics { liveRegion = LiveRegionMode.Polite },
        color = VeraTokens.TextPrimary, style = castStyle(13.5f, FontWeight.SemiBold, digits = true), maxLines = 1, textAlign = TextAlign.Center,
    )
    CastStep("+", "Later by 0.25 seconds") { onShift(CastRules.TIMING_STEP_MS) }
    // (its room stays when there is nothing to reset: the buttons would move under the finger)
    val touch = rememberCastTouch()
    Box(
        Modifier.padding(start = VeraSpace.xs).widthIn(min = VeraSize.touch).heightIn(min = VeraSize.touch).graphicsLayer { alpha = if (can) 1f else 0f }
            .castTap(touch, "Reset the timing", enabled = can, onClick = onReset)
            .then(if (can) Modifier else Modifier.clearAndSetSemantics {})
            .castRing(touch, within = true).padding(horizontal = VeraSpace.sm),
        Alignment.Center,
    ) { Text("Reset", color = touch.mix(VeraTokens.BrandAmber, VeraTokens.BrandAmberSoft), style = castStyle(13f, FontWeight.SemiBold), maxLines = 1) }
}

@Composable
private fun CastStep(sign: String, label: String, onClick: () -> Unit) {
    val touch = rememberCastTouch()
    Box(Modifier.size(VeraSize.touch).castTap(touch, label, scale = .92f, onClick = onClick), Alignment.Center) {
        Box(Modifier.size(VeraSize.chip).castRing(touch).castFill(touch, VeraTokens.Surface2, VeraTokens.Surface3), Alignment.Center) {
            Text(sign, Modifier.clearAndSetSemantics {}, color = touch.mix(VeraTokens.TextPrimary, VeraTokens.Ivory), style = castStyle(19f, FontWeight.Medium), maxLines = 1)
        }
    }
}

@Composable
private fun CastAudioPage(s: CastUiState, menu: CastLanguageMenu, actions: CastActions, onPage: (CastPage?) -> Unit) {
    if (s.audio.isEmpty()) return CastNote(if (s.throughPhone) "The sound of this video plays in stereo through your phone." else "The TV plays this video's own sound. There is no other to choose.")
    CastAudioRows(s, menu, more = false, actions) { onPage(CastPage.MORE_AUDIO) }
    CastFootnote("Dolby, DTS, and switched audio tracks play in stereo through your phone. Keep your phone on the Wi-Fi.")
}

@Composable
private fun CastAudioRows(s: CastUiState, menu: CastLanguageMenu, more: Boolean, actions: CastActions, onMore: () -> Unit = {}) {
    val all = remember(s.audio, menu) { CastRules.audioMenu(s.audio, menu.rows.wanted) }
    CastLanguageRows(all, menu, more, plays = { it.chosen }, getting = s.changingAudio, onMore = onMore) { actions.chooseAudio(it.id) }
}

@Composable
private fun CastStreamsPage(s: CastUiState, actions: CastActions, onClose: () -> Unit) {
    if (s.streams.isEmpty()) return CastNote("No other stream of this video plays on the TV.")
    Column(Modifier.selectableGroup()) {
        s.streams.forEach {
            CastPickRow(it.label, it.current, it.detail, it.note) {
                // (the one that plays is picked already; after a failure a tap on it tries it again)
                if (!it.current || CastRules.stage(s) == CastStage.FAILED) {
                    onClose()
                    actions.chooseStream(it.link)
                }
            }
        }
    }
    CastFootnote("Another stream starts from this same moment.")
}

@Composable
private fun CastMorePage(s: CastUiState, actions: CastActions, onPage: (CastPage?) -> Unit) {
    if (s.speedSupported) CastNavRow(VeraUiIcons.Speed, "Speed", CastRules.speed(s.speed), onward = true) { onPage(CastPage.SPEED) }
    if (s.choice.subtitle != null) CastNavRow(VeraUiIcons.Subtitles, "Subtitle height", CastRules.height(s.choice.linePercent), onward = true) { onPage(CastPage.HEIGHT) }
    if (s.next != null) CastNavRow(VeraUiIcons.SkipNext, "Next episode", CastRules.nextCode(s.next).orEmpty(), onward = true) { onPage(CastPage.NEXT) }
    if (s.speedSupported || s.choice.subtitle != null || s.next != null) CastDivider()
    CastNavRow(VeraUiIcons.Phone, "Watch on phone") { onPage(null); actions.watchOnPhone() }
    CastNavRow(VeraUiIcons.Close, "Stop casting") { onPage(null); actions.stop() }
    CastNavRow(VeraUiIcons.SignOut, "Disconnect from the TV") { onPage(null); actions.disconnect() }
}

@Composable
private fun ColumnScope.CastFurtherPage(page: CastPage, s: CastUiState, subtitles: CastSubtitleMenu, audio: CastLanguageMenu, actions: CastActions, onPage: (CastPage?) -> Unit) {
    when (page) {
        CastPage.MORE_SUBTITLES -> CastList { CastSubtitleRows(s, subtitles, more = true, actions) }
        CastPage.MORE_AUDIO -> CastList { CastAudioRows(s, audio, more = true, actions) }
        CastPage.STYLE -> CastList { CastStylePage(s, actions) }
        CastPage.SPEED -> CastList {
            Column(Modifier.selectableGroup()) {
                CastRules.SPEEDS.forEach { CastPickRow(CastRules.speed(it), abs(it - s.speed) < .01) { actions.setSpeed(it) } }
            }
        }
        CastPage.HEIGHT -> CastList {
            val now = CastRules.height(s.choice.linePercent)
            Column(Modifier.selectableGroup()) {
                CastRules.HEIGHTS.forEach { (percent, name) -> CastPickRow(name, name == now) { actions.setSubtitleStyle(s.subtitleLook, percent) } }
            }
        }
        else -> CastNextPage(s, actions) { onPage(null) }
    }
}

@Composable
private fun CastNextPage(s: CastUiState, actions: CastActions, onClose: () -> Unit) {
    val next = s.next ?: return
    CastList {
        if (next.art != null) CastArt(
            next.art, Modifier.padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = 6.dp, bottom = 14.dp).fillMaxWidth().height(152.dp).clip(RoundedCornerShape(14.dp)),
        )
        Text(
            CastRules.nextTitle(next).ifEmpty { "Next episode" }, Modifier.padding(horizontal = VeraSpace.gutter).semantics { heading() },
            color = VeraTokens.TextPrimary, style = castHeading(19f),
        )
        if (next.facts.isNotEmpty()) Text(next.facts, Modifier.padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = 3.dp), color = VeraTokens.TextSecondary, style = castStyle(13f))
        if (next.about.isNotEmpty()) Text(
            next.about, Modifier.padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = VeraSpace.sm, bottom = VeraSpace.xs),
            color = VeraTokens.TextSecondary, style = castStyle(13.5f, line = 1.45f), maxLines = 6, overflow = TextOverflow.Ellipsis,
        )
        CastPrimaryPill("Play ${CastRules.nextCode(next) ?: "next episode"}", VeraUiIcons.Play, Modifier.padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = VeraSpace.md, bottom = VeraSpace.sm)) {
            onClose()
            actions.next()
        }
    }
}

/** The TV itself: what it's called, what it plays, and leaving it */
@Composable
private fun CastDevicePage(s: CastUiState, actions: CastActions, onClose: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(start = VeraSpace.gutter, end = VeraSpace.gutter, top = VeraSpace.sm, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(14.dp),
    ) {
        Box(Modifier.size(42.dp).drawBehind { drawCircle(VeraTokens.Surface2) }, Alignment.Center) {
            Icon(VeraUiIcons.Casting, null, Modifier.size(VeraSize.icon), tint = VeraTokens.BrandAmber)
        }
        Column {
            Text(CastRules.tv(s.deviceName).replaceFirstChar { it.uppercase() }, Modifier.semantics { heading() }, color = VeraTokens.TextPrimary, style = castHeading(17f), maxLines = 2, overflow = TextOverflow.Ellipsis)
            Text(
                CastRules.connection(s), Modifier.padding(top = 2.dp), color = VeraTokens.TextSecondary, style = castStyle(13f),
                maxLines = 2, overflow = TextOverflow.Ellipsis,
            )
        }
    }
    CastDivider()
    CastNavRow(VeraUiIcons.Close, "Stop casting") { onClose(); actions.stop() }
    CastNavRow(VeraUiIcons.SignOut, "Disconnect from the TV") { onClose(); actions.disconnect() }
}
