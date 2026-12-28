package com.notdxbi.dxbi.tv.phone.ui.cast

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.EnterTransition
import androidx.compose.animation.ExitTransition
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.snap
import androidx.compose.animation.core.tween
import androidx.compose.animation.expandVertically
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.shrinkVertically
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.foundation.selection.toggleable
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCinemaArc
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSwitch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.playback.CastSubtitle
import com.notdxbi.dxbi.tv.playback.LanguageMenu
import com.notdxbi.dxbi.tv.playback.MenuLanguage
import com.notdxbi.dxbi.tv.playback.VeraLanguageMenu

/** A Subtitles or Audio menu of the cast sheet since it opened: the languages' rows, and the one whose versions are open */
internal class CastLanguageMenu(wanted: List<String>) {
    val rows = LanguageMenu(wanted)
    var open by mutableStateOf<String?>(null)
}

/** The subtitles' menu, new each time [of] is another one. [turnedOff]: what the switch brings back */
internal class CastSubtitleMenu(val menu: CastLanguageMenu, val all: List<MenuLanguage<CastSubtitle>>, private val best: String?, private val last: Array<String?>) {
    /** What the switch asks for: null, or what was on before; else the one that fits best, else the first on the menu */
    fun flip(on: Boolean, chosen: String?): String? {
        menu.open = null
        if (!on) {
            last[0] = chosen
            return null
        }
        val there = all.flatMap { l -> l.versions.map { it.of.url } }
        return last[0]?.takeIf { it in there } ?: best?.takeIf { it in there } ?: menu.rows.main(all).firstOrNull()?.versions?.first()?.of?.url
    }
}

@Composable
internal fun rememberCastSubtitles(subtitles: List<CastSubtitle>, best: String?, of: Any): CastSubtitleMenu {
    // (subtitles that come after the menu opened: only then is it known which languages the viewer wants)
    val menu = remember(of, subtitles.isEmpty()) { CastLanguageMenu(CastRules.subtitleLanguages(subtitles, best)) }
    val all = remember(menu, subtitles, best) { CastRules.subtitleMenu(subtitles, best, menu.rows.wanted) }
    val last = remember { arrayOf<String?>(null) }
    // (the best one's language has a row, also when it's found late)
    menu.rows.look(all, best?.let { b -> all.firstOrNull { l -> l.versions.any { it.of.url == b } }?.key })
    return remember(menu, all, best) { CastSubtitleMenu(menu, all, best, last) }
}

/**
 * One row a language, as in the phone's player: a tap plays its best version, a tap on the one that plays opens its versions.
 * [more]: the page under More languages. [getting]: what was picked is still on its way to the TV.
 */
@Composable
internal fun <T> CastLanguageRows(
    all: List<MenuLanguage<T>>, menu: CastLanguageMenu, more: Boolean, plays: (T) -> Boolean, getting: Boolean = false, onMore: () -> Unit = {}, onPick: (T) -> Unit,
) {
    val playing = all.firstOrNull { l -> l.versions.any { plays(it.of) } }?.key
    menu.rows.look(all, playing)
    Column(Modifier.selectableGroup()) {
        for (language in if (more) menu.rows.more(all) else menu.rows.main(all)) key(language.key) {
            val on = language.key == playing
            CastLanguageRow(language, on, open = menu.open == language.key, getting = on && getting, plays = plays, onVersion = { if (!plays(it)) onPick(it) }) {
                when (VeraLanguageMenu.tap(on, false, language.versions.size)) {
                    VeraLanguageMenu.Tap.PLAY -> {
                        menu.open = null
                        menu.rows.look(all, language.key)
                        onPick(language.versions.first().of)
                    }
                    VeraLanguageMenu.Tap.VERSIONS -> menu.open = if (menu.open == language.key) null else language.key
                    VeraLanguageMenu.Tap.KEEP, VeraLanguageMenu.Tap.NOTHING -> Unit
                }
            }
        }
    }
    val under = menu.rows.more(all).size
    if (!more && under > 0) CastOnwardRow("More languages", "$under", under = true) {
        menu.rows.sort(all)
        onMore()
    }
}

/** Where the names start: after the tick */
private val NAMES = VeraSpace.lg + VeraSize.icon + VeraSpace.md

@Composable
private fun <T> CastLanguageRow(language: MenuLanguage<T>, on: Boolean, open: Boolean, getting: Boolean, plays: (T) -> Boolean, onVersion: (T) -> Unit, onClick: () -> Unit) {
    val calm = VeraCalm.current()
    val count = language.versions.size
    val tick by rememberCastFade(on)
    val turn by animateFloatAsState(if (open) 180f else 0f, if (calm) snap() else tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut), label = "versions arrow")
    CastTapRow(on, if (on && count > 1) (if (open) "Versions shown" else "$count versions") else null, onClick) {
        Icon(VeraUiIcons.Check, null, Modifier.size(VeraSize.icon).padding(1.dp).graphicsLayer { alpha = tick }, tint = VeraTokens.BrandAmber)
        Text(
            language.name, Modifier.weight(1f), color = VeraTokens.TextPrimary,
            style = castStyle(14.5f, if (on) FontWeight.SemiBold else FontWeight.Normal, line = 1.3f), maxLines = 2, overflow = TextOverflow.Ellipsis,
        )
        if (getting) VeraCinemaArc(Modifier.semantics { contentDescription = "Getting it" }, size = 16.dp, color = VeraTokens.TextPrimary)
        else if (on && count > 1) Row(Modifier.clearAndSetSemantics {}, verticalAlignment = Alignment.CenterVertically) {
            Text("$count", Modifier.padding(end = 3.dp), color = VeraTokens.TextSecondary, style = castStyle(13f, digits = true), maxLines = 1)
            Icon(VeraUiIcons.ChevronDown, null, Modifier.size(VeraSize.iconSmall).graphicsLayer { rotationZ = turn }, tint = VeraTokens.TextSecondary)
        }
    }
    AnimatedVisibility(
        open,
        enter = if (calm) EnterTransition.None else expandVertically(VeraMotion.fluid()) + fadeIn(tween(VeraMotion.Dur.Ui, easing = VeraMotion.EaseOut)),
        exit = if (calm) ExitTransition.None else shrinkVertically(tween(VeraMotion.Dur.Exit, easing = VeraMotion.EaseOut)) + fadeOut(tween(VeraMotion.Dur.Exit, easing = VeraMotion.Accelerate)),
    ) {
        Column {
            language.versions.forEachIndexed { i, v ->
                key(i) {
                    val chosen = plays(v.of)
                    val mark by rememberCastFade(chosen)
                    CastTapRow(chosen, null, { onVersion(v.of) }) {
                        Column(Modifier.padding(start = VeraSize.icon + VeraSpace.md).weight(1f)) {
                            Text(
                                v.title, color = if (chosen) VeraTokens.TextPrimary else VeraTokens.TextSecondary,
                                style = castStyle(13.5f, if (chosen) FontWeight.SemiBold else FontWeight.Normal, line = 1.3f), maxLines = 2, overflow = TextOverflow.Ellipsis,
                            )
                            if (v.detail.isNotEmpty()) Text(v.detail, Modifier.padding(top = 1.dp), color = VeraTokens.TextTertiary, style = castStyle(12f, line = 1.35f))
                        }
                        Icon(VeraUiIcons.Check, null, Modifier.size(VeraSize.iconSmall).graphicsLayer { alpha = mark }, tint = VeraTokens.BrandAmber)
                    }
                }
            }
        }
    }
}

@Composable
private fun CastTapRow(on: Boolean, state: String?, onClick: () -> Unit, content: @Composable androidx.compose.foundation.layout.RowScope.() -> Unit) {
    val touch = rememberCastTouch()
    val view = LocalView.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = VeraSize.touch)
            .selectable(on, role = Role.RadioButton, interactionSource = touch.source, indication = null) {
                VeraHaptics.tick(view)
                onClick()
            }
            .then(if (state != null) Modifier.semantics { stateDescription = state } else Modifier)
            .castRing(touch, VeraRadius.Control, within = true)
            .drawBehind { drawRect(VeraTokens.Surface2, alpha = touch.pressed.value) }
            .padding(start = VeraSpace.lg, end = VeraSpace.gutter, top = VeraSpace.sm, bottom = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.md), content = content,
    )
}

/** A row that goes a page further, with what it's set to. [under]: it belongs to the languages, so it starts where their names do */
@Composable
internal fun CastOnwardRow(label: String, value: String, under: Boolean = false, onClick: () -> Unit) {
    val touch = rememberCastTouch()
    Row(
        Modifier.fillMaxWidth().heightIn(min = VeraSize.touch).castTap(touch, null, scale = 1f, onClick = onClick)
            .castRing(touch, VeraRadius.Control, within = true)
            .drawBehind { drawRect(VeraTokens.Surface2, alpha = touch.pressed.value) }
            .padding(start = if (under) NAMES else VeraSpace.gutter, end = VeraSpace.gutter, top = VeraSpace.sm, bottom = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(3.dp),
    ) {
        Text(label, Modifier.weight(1f), color = touch.mix(VeraTokens.TextPrimary, VeraTokens.Ivory), style = castStyle(14.5f))
        Text(value, color = VeraTokens.TextSecondary, style = castStyle(13f, digits = true), maxLines = 1)
        Icon(VeraUiIcons.ChevronRight, null, Modifier.size(VeraSize.iconSmall), tint = VeraTokens.TextTertiary)
    }
}

/** Subtitles on or off */
@Composable
internal fun CastSubtitleSwitch(on: Boolean, onTurn: (Boolean) -> Unit) {
    val touch = rememberCastTouch()
    val view = LocalView.current
    Row(
        Modifier.fillMaxWidth().heightIn(min = 52.dp)
            .toggleable(on, interactionSource = touch.source, indication = null, role = Role.Switch) {
                VeraHaptics.tick(view)
                onTurn(it)
            }
            .castRing(touch, VeraRadius.Control, within = true)
            .drawBehind { drawRect(VeraTokens.Surface2, alpha = touch.pressed.value) }
            .padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.xs),
        verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.md),
    ) {
        Text("Show subtitles", Modifier.weight(1f), color = VeraTokens.TextPrimary, style = castStyle(14.5f, FontWeight.Medium))
        Box(Modifier.clearAndSetSemantics {}) { VeraSwitch(on) }
    }
}
