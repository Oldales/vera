package com.notdxbi.dxbi.tv.tvui.search

import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawWithCache
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.lerp
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.search.VeraBrandSpec
import com.notdxbi.dxbi.tv.phone.ui.search.VeraMoodSpec
import com.notdxbi.dxbi.tv.phone.ui.shared.LumiMood
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.tvui.TvColour
import com.notdxbi.dxbi.tv.tvui.TvText
import com.notdxbi.dxbi.tv.tvui.TvType
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvTarget
import com.notdxbi.dxbi.tv.tvui.parts.TvButton
import com.notdxbi.dxbi.tv.tvui.parts.TvLumi
import com.notdxbi.dxbi.tv.tvui.parts.TvMoodDisc
import com.notdxbi.dxbi.tv.tvui.parts.TvPicture
import com.notdxbi.dxbi.tv.tvui.parts.TvVeraIcon
import com.notdxbi.dxbi.tv.tvui.parts.tvColour
import com.notdxbi.dxbi.tv.tvui.parts.tvFill
import com.notdxbi.dxbi.tv.tvui.parts.tvIconLift
import com.notdxbi.dxbi.tv.tvui.parts.tvLumiRoom
import com.notdxbi.dxbi.tv.tvui.parts.tvRing
import com.notdxbi.dxbi.tv.tvui.parts.tvScale
import com.notdxbi.dxbi.tv.tvui.parts.tvScaled
import com.notdxbi.dxbi.tv.tvui.px

/** Left inset inside the right pane (`592 + 28 = 620 px`, matching mockup x=620 without ring clipping). */
internal val SEARCH_RIGHT_INSET = 28.px

/** Mood row pill in Search (`.mr`, 396×116 px, 84 px `TvMoodDisc` + title + 2-line description). */
@Composable
internal fun TvSearchMoodPill(id: String, mood: VeraMoodSpec, press: () -> Unit) {
    TvTarget(id, press, label = "${mood.name}, ${mood.line}", align = Alignment.CenterStart) { touch ->
        val on by touch.on
        val scale = tvScale(touch, on = 1.03f)
        val back = tvColour(if (on) TvColour.Soft else TvColour.Soft.copy(alpha = 0f))
        val lit = animateFloatAsState(if (on) 1f else 0f, tween(if (VeraCalm.current()) 0 else 180, easing = VeraMotion.EaseOut), label = "tvSearchMood")
        Row(
            Modifier.tvScaled(scale).size(396.px, 116.px).tvRing(touch.on).tvFill(back)
                .padding(start = 16.px, end = 22.px),
            horizontalArrangement = Arrangement.spacedBy(20.px),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TvMoodDisc(mood, 84.px) { lit.value }
            Column(Modifier.weight(1f)) {
                TvText(mood.name, TvType.heading(26, -.01f).copy(fontWeight = FontWeight.SemiBold, lineHeight = TvType.ui(26, line = 1.2).lineHeight), maxLines = 1)
                if (mood.line.isNotEmpty()) {
                    TvText(mood.line, TvType.ui(19, line = 1.3), TvColour.Text2, Modifier.padding(top = 3.px), maxLines = 2)
                }
            }
        }
    }
}

/** Genre pill in Search (`.gp`, h=68 px, `SearchIconArtwork` icon turns amber on focus). */
@Composable
internal fun TvSearchGenrePill(id: String, genre: TvSearchGenre, press: () -> Unit) {
    TvTarget(id, press, label = genre.name) { touch ->
        val on by touch.on
        val scale = tvScale(touch)
        val back = tvColour(if (on) TvColour.Lift else TvColour.Soft)
        val ink = tvColour(if (on) TvColour.Ivory else TvColour.Text)
        val iconTint = tvColour(if (on) TvColour.Amber else TvColour.Text2)
        Row(
            Modifier.tvScaled(scale).tvRing(touch.on).tvFill(back).height(68.px).padding(start = 24.px, end = 30.px),
            horizontalArrangement = Arrangement.spacedBy(14.px),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            TvVeraIcon(genre.icon, { iconTint.value }, Modifier.size(30.px).tvIconLift(on))
            TvText(genre.name, TvType.ui(24, FontWeight.Medium), colour = { ink.value }, maxLines = 1)
        }
    }
}

/** Studio/network tinted brand pill (`.brand`, 234×104 px pill, radial gradient + TMDB logo + name fallback). */
@Composable
internal fun TvSearchBrandPill(id: String, brand: VeraBrandSpec, press: () -> Unit) {
    val ground = Color(brand.groundArgb)
    val light = Color(brand.lightArgb)
    val logoUrl = remember(brand.logoPath) { "https://image.tmdb.org/t/p/w300${brand.logoPath}" }
    var failed by remember(logoUrl) { mutableStateOf(false) }

    TvTarget(id, press, label = brand.name.replace("+", " Plus")) { touch ->
        val on by touch.on
        val scale = tvScale(touch)
        val logoScale = animateFloatAsState(if (on) 1.08f else 1f, tween(if (VeraCalm.current()) 0 else 200, easing = VeraMotion.EaseOut), label = "tvBrandLogo")
        Box(
            Modifier.tvScaled(scale).size(234.px, 104.px).tvRing(touch.on).clip(CircleShape)
                .drawWithCache {
                    val brush = Brush.radialGradient(
                        colors = listOf(lerp(ground, light, .14f), ground),
                        center = Offset(size.width / 2f, 0f),
                        radius = size.width * .72f,
                    )
                    onDrawBehind { drawRect(brush) }
                }
                .border(2.px, light.copy(alpha = .14f), CircleShape),
            contentAlignment = Alignment.Center,
        ) {
            if (failed) {
                TvText(brand.name, TvType.ui(22, FontWeight.SemiBold), TvColour.Ivory, Modifier.padding(horizontal = 20.px), align = TextAlign.Center, maxLines = 2)
            } else {
                AsyncImage(
                    model = logoUrl,
                    contentDescription = null,
                    contentScale = ContentScale.Fit,
                    colorFilter = if (brand.tintWhite) ColorFilter.tint(TvColour.Ivory) else null,
                    onError = { failed = true },
                    modifier = Modifier.graphicsLayer {
                        scaleX = logoScale.value
                        scaleY = logoScale.value
                    }.widthIn(max = 126.px).height(44.px),
                )
            }
        }
    }
}

/** Top Hit card (`.hit`, 1180×264 px, radius 32 px, right backdrop + gradient fade, ring only, no scale). */
@Composable
internal fun TvSearchTopHit(
    id: String,
    title: Title,
    facts: TvSearchTopFacts,
    press: () -> Unit,
    hold: () -> Unit,
) {
    val art = title.backdrop ?: title.art
    val spoken = listOfNotNull(title.name, facts.year, facts.runtime, facts.imdb?.let { "IMDb $it" }).joinToString(", ")
    TvTarget(id, press, Modifier.padding(start = SEARCH_RIGHT_INSET, bottom = 30.px), hold = hold, label = spoken, align = Alignment.TopStart) { touch ->
        Box(Modifier.size(1180.px, 264.px).tvRing(touch.on, corner = 32.px).clip(RoundedCornerShape(32.px)).background(TvColour.Soft)) {
            if (art != null) {
                TvPicture(art, Modifier.align(Alignment.CenterEnd).size(560.px, 264.px), width = 560, height = 264)
                Box(Modifier.align(Alignment.CenterEnd).padding(end = 298.px).width(264.px).fillMaxHeight().background(TopHitFade))
            }
            Column(Modifier.width(720.px).fillMaxHeight().padding(horizontal = 40.px, vertical = 34.px), verticalArrangement = Arrangement.Center) {
                TvText(title.name, TvType.heading(42), Modifier.padding(bottom = 12.px), maxLines = 2)
                if (facts.year != null || facts.runtime != null || facts.genres != null || facts.imdb != null) {
                    Row(horizontalArrangement = Arrangement.spacedBy(26.px), verticalAlignment = Alignment.CenterVertically) {
                        facts.year?.let { TvText(it, TvType.ui(23, FontWeight.SemiBold), TvColour.Text, maxLines = 1) }
                        facts.runtime?.let { TvText(it, TvType.ui(23, FontWeight.Medium), TvColour.Text2, maxLines = 1) }
                        facts.genres?.let { TvText(it, TvType.ui(23, FontWeight.Medium), TvColour.Text2, maxLines = 1) }
                        facts.imdb?.let { TvText("IMDb $it", TvType.ui(23, FontWeight.SemiBold), TvColour.Text, maxLines = 1) }
                    }
                }
                if (!facts.description.isNullOrBlank()) {
                    TvText(facts.description, TvType.ui(21, line = 1.4), TvColour.Text2, Modifier.padding(top = 12.px), maxLines = 2)
                }
            }
        }
    }
}

/** Empty search header: Lumi (180 px) + heading (46 px) + body (24 px), matching `search-no-results.png`. */
@Composable
internal fun TvSearchEmptyHeader(title: String, body: String) {
    Row(
        Modifier.fillMaxWidth().padding(start = SEARCH_RIGHT_INSET, top = 26.px, bottom = 30.px, end = 72.px),
        horizontalArrangement = Arrangement.spacedBy(40.px),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TvLumi(LumiMood.Empty, 180.px, Modifier.tvLumiRoom())
        Column(Modifier.weight(1f)) {
            TvText(title, TvType.heading(46), maxLines = 2)
            TvText(body, TvType.Body, TvColour.Text2, Modifier.padding(top = 10.px), maxLines = 2)
        }
    }
}

/** All-sources-failed / offline state inside the right pane. */
@Composable
internal fun TvSearchFailedCard(
    kids: Boolean,
    offline: Boolean,
    onRetry: () -> Unit,
    onLibrary: () -> Unit,
    onAddons: () -> Unit,
) {
    val body = if (offline) {
        "This TV is offline. Search tries again when you're back online."
    } else {
        "None of your addons answered. Check your connection, or open your Library."
    }
    Column(Modifier.fillMaxWidth().padding(start = SEARCH_RIGHT_INSET, top = 26.px, end = 72.px)) {
        Row(horizontalArrangement = Arrangement.spacedBy(40.px), verticalAlignment = Alignment.CenterVertically) {
            TvLumi(LumiMood.Error, 180.px, Modifier.tvLumiRoom())
            Column(Modifier.weight(1f)) {
                TvText("Couldn't reach your addons", TvType.heading(46), maxLines = 2)
                TvText(body, TvType.Body, TvColour.Text2, Modifier.padding(top = 10.px), maxLines = 3)
            }
        }
        TvCluster("err", TvAxis.X, pane = "res", left = "kbd") {
            Row(Modifier.padding(top = 34.px), horizontalArrangement = Arrangement.spacedBy(20.px)) {
                TvButton("retry", "Try again", onRetry, primary = true)
                TvButton("err-lib", "Open Library", onLibrary)
                if (!kids) TvButton("err-add", "See addons", onAddons)
            }
        }
    }
}

/** Partial recovery line ("<source> didn't load." + small Try again button). */
@Composable
internal fun TvSearchMissedBar(line: String, onRetry: () -> Unit) {
    Row(
        Modifier.fillMaxWidth().padding(start = SEARCH_RIGHT_INSET, end = 72.px, top = 8.px, bottom = 20.px),
        horizontalArrangement = Arrangement.spacedBy(20.px),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        TvText(line, TvType.ui(22), TvColour.Text3, Modifier.weight(1f), maxLines = 1)
        TvCluster("missed", TvAxis.X, pane = "res", left = "kbd") {
            TvButton("missed-retry", "Try again", onRetry, small = true)
        }
    }
}

private val TopHitFade = Brush.horizontalGradient(listOf(TvColour.Soft, TvColour.Soft.copy(alpha = 0f)))
