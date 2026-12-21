package com.notdxbi.dxbi.tv.phone.ui.detail

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.BlurredEdgeTreatment
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import coil3.BitmapImage
import coil3.compose.AsyncImage
import coil3.request.ImageRequest
import coil3.request.allowHardware
import coil3.request.transformations
import com.notdxbi.dxbi.tv.R
import com.notdxbi.dxbi.tv.phone.Score
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.ui.Gutter
import com.notdxbi.dxbi.tv.phone.ui.TitleArt
import com.notdxbi.dxbi.tv.phone.ui.home.VeraLogoPick
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSize
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shortRuntime
import com.notdxbi.dxbi.tv.ranking.VeraTitleMetadata
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

@Composable
internal fun VeraDetailHeroSection(
    title: Title,
    about: VeraAbout?,
    scores: List<Score>,
    metaExtra: String?,
    releaseBadge: VeraTitleMetadata.ReleaseBadge?,
    wide: Boolean,
    calm: Boolean,
    heroHeight: Dp,
    logoMaxH: Dp,
    logoTextSize: Int,
    contentPad: PaddingValues,
    portraitMode: Boolean,
    scrollState: LazyListState,
    heroBase: String?,
    heroTop: String?,
    topReady: Boolean,
    heroFace: VeraHeroFace?,
    heroTopAspect: Float,
    artWorded: Boolean,
    logo: String?,
    onHeroBaseLoaded: (String) -> Unit,
    onHeroBaseError: (String) -> Unit,
    onHeroTopSuccess: (String, Float?) -> Unit,
    onHeroTopError: (String) -> Unit,
    onLogoError: (String) -> Unit,
    ratingsRevealed: Boolean = true,
    detailsAlpha: () -> Float = { 1f },
) {
    val context = LocalContext.current
    val centered = !wide
    val density = LocalDensity.current
    val heroPx = with(density) { heroHeight.toPx().coerceAtLeast(1f) }
    val fadeDenom = heroPx * 0.72f

    fun bias(url: String?) = if (portraitMode && url != title.background && url != title.backdrop) -0.58f else -0.2f
    val topAlphaState = animateFloatAsState(if (topReady) 1f else 0f, tween(if (calm) 0 else VeraMotion.Dur.Ui), label = "heroTop")
    val frameAspect = heroPx / with(density) { LocalConfiguration.current.screenWidthDp.dp.toPx().coerceAtLeast(1f) }
    val topBias by animateFloatAsState(
        veraHeroBias(heroFace, heroTopAspect, frameAspect, bias(heroTop)),
        tween(if (calm || !topReady) 0 else VeraMotion.Dur.Slow),
        label = "heroFrame",
    )

    Box(Modifier.fillMaxWidth().height(heroHeight)) {
        // Stationary masked container dissolves artwork smoothly into the dual ambient backdrop.
        // Scroll offset and topAlpha are read inside graphicsLayer so scrolling causes 0 recompositions.
        Box(Modifier.fillMaxSize().graphicsLayer { alpha = detailsAlpha() }.veraHeroBottomMask()) {
            if (heroBase != null) AsyncImage(
                model = heroBase,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                onSuccess = { onHeroBaseLoaded(heroBase) },
                onError = { onHeroBaseError(heroBase) },
                alignment = BiasAlignment(0f, bias(heroBase)),
                modifier = Modifier.fillMaxSize().graphicsLayer {
                    if (calm || wide) {
                        translationY = 0f
                        alpha = 1f
                    } else {
                        val scrollPx = if (scrollState.firstVisibleItemIndex == 0) scrollState.firstVisibleItemScrollOffset.toFloat() else 1200f
                        val fadeFrac = (scrollPx / fadeDenom).coerceIn(0f, 1f)
                        translationY = scrollPx * 0.24f
                        alpha = (1f - fadeFrac * 0.85f).coerceIn(0.15f, 1f)
                    }
                },
            )
            if (heroTop != null) AsyncImage(
                model = heroTop,
                contentDescription = null,
                contentScale = ContentScale.Crop,
                onSuccess = { state ->
                    val img = state.result.image
                    val aspect = if (img.width > 0 && img.height > 0) img.height.toFloat() / img.width else null
                    onHeroTopSuccess(heroTop, aspect)
                },
                onError = { onHeroTopError(heroTop) },
                alignment = BiasAlignment(0f, topBias),
                modifier = Modifier.fillMaxSize().graphicsLayer {
                    val topA = topAlphaState.value
                    if (calm || wide) {
                        translationY = 0f
                        alpha = topA
                    } else {
                        val scrollPx = if (scrollState.firstVisibleItemIndex == 0) scrollState.firstVisibleItemScrollOffset.toFloat() else 1200f
                        val fadeFrac = (scrollPx / fadeDenom).coerceIn(0f, 1f)
                        translationY = scrollPx * 0.24f
                        alpha = (1f - fadeFrac * 0.85f).coerceIn(0.15f, 1f) * topA
                    }
                },
            )
        }
        // Subtle top scrim for floating Back & Cast buttons
        Box(
            Modifier.fillMaxWidth().height(110.dp).background(
                Brush.verticalGradient(0f to Color.Black.copy(alpha = 0.56f), 1f to Color.Transparent),
            ),
        )
        // Large clearLogo + centered metadata + official ratings row anchored cleanly at bottom
        val cert = about?.certification
        val rtScore = scores.firstOrNull { it.source == "tomatoes" }
        val mcScore = scores.firstOrNull { it.source == "metacritic" }
        val tmdbVal = about?.tmdbScore ?: scores.firstOrNull { it.source == "tmdb" }?.value
        Column(
            Modifier
                .align(if (centered) Alignment.BottomCenter else Alignment.BottomStart)
                .fillMaxWidth()
                .padding(contentPad)
                .padding(start = Gutter, end = Gutter, bottom = if (centered) VeraSpace.sm else VeraSpace.md)
                .graphicsLayer { alpha = detailsAlpha() },
            horizontalAlignment = if (centered) Alignment.CenterHorizontally else Alignment.Start,
        ) {
            var logoReady by remember(logo) { mutableStateOf(false) }
            var darkLogo by remember(logo) { mutableStateOf(false) }
            var logoAspect by remember(logo) { mutableStateOf(0f) }
            val logoRequest = remember(context, logo) {
                logo?.let { ImageRequest.Builder(context).data(it).allowHardware(false).transformations(VeraLogoTrim).build() }
            }
            val logoAlign = if (centered) Alignment.BottomCenter else Alignment.BottomStart
            Box(
                Modifier.fillMaxWidth().height(logoMaxH),
                contentAlignment = logoAlign,
            ) {
                if (artWorded) Box(Modifier.clearAndSetSemantics { contentDescription = title.name })
                if (!artWorded && !logoReady) TitleArt(title.copy(logo = null), Modifier.fillMaxWidth(), logoTextSize, start = !centered)
                if (!artWorded && darkLogo && logo != null) {
                    if (android.os.Build.VERSION.SDK_INT >= 31) AsyncImage(
                        model = logoRequest,
                        contentDescription = null,
                        contentScale = ContentScale.Fit,
                        alignment = logoAlign,
                        colorFilter = ColorFilter.tint(VeraTokens.Halo),
                        modifier = Modifier.fillMaxSize()
                            .blur(7.dp, BlurredEdgeTreatment.Unbounded),
                    ) else Box(
                        Modifier.matchParentSize().drawBehind {
                            val h = if (logoAspect > 0f) minOf(size.height, size.width / logoAspect) else size.height
                            val w = if (logoAspect > 0f) h * logoAspect else size.width
                            val at = Offset(if (centered) size.width / 2f else w / 2f, size.height - h / 2f)
                            val r = minOf(size.height / 2f, h / 2f + 16.dp.toPx())
                            scale((w / 2f + 16.dp.toPx()) / r, 1f, at) {
                                drawCircle(Brush.radialGradient(0f to VeraTokens.Halo.copy(alpha = VeraTokens.Halo.alpha * .6f), .6f to VeraTokens.Halo.copy(alpha = VeraTokens.Halo.alpha * .36f), 1f to Color.Transparent, center = at, radius = r), radius = r, center = at)
                            }
                        },
                    )
                }
                if (!artWorded && logo != null) AsyncImage(
                    model = logoRequest,
                    contentDescription = if (logoReady) title.name else null,
                    contentScale = ContentScale.Fit,
                    alignment = logoAlign,
                    modifier = Modifier.fillMaxSize(),
                    onSuccess = { state ->
                        val img = state.result.image
                        if (img.width > 0 && img.height > 0) logoAspect = img.width.toFloat() / img.height
                        darkLogo = (state.result.image as? BitmapImage)?.bitmap?.let(VeraLogoPick::hasDarkInk) == true
                        logoReady = true
                    },
                    onError = { onLogoError(logo) },
                )
            }
            Spacer(Modifier.height(if (centered) VeraSpace.md else VeraSpace.sm))
            // Metadata line: Year · Runtime · Genres · [Cert]
            val factsLine = buildList {
                title.year?.takeIf { it.isNotBlank() }?.let(::add)
                title.runtime?.let(::shortRuntime)?.takeIf { it.isNotBlank() }?.let(::add)
                metaExtra?.takeIf { it.isNotBlank() }?.let(::add)
                title.genres.take(2).joinToString(", ").takeIf { it.isNotBlank() }?.let(::add)
            }
            Row(
                Modifier.fillMaxWidth(),
                horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm, if (centered) Alignment.CenterHorizontally else Alignment.Start),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                factsLine.forEachIndexed { idx, txt ->
                    if (idx > 0) Text("·", color = VeraTokens.TextTertiary, style = MaterialTheme.typography.bodySmall, modifier = Modifier.clearAndSetSemantics {})
                    Text(
                        txt,
                        color = VeraTokens.TextSecondary,
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = if (idx == factsLine.lastIndex) Modifier.weight(1f, fill = false) else Modifier,
                    )
                }
                cert?.let { c ->
                    Text(
                        c,
                        color = VeraTokens.TextSecondary,
                        style = MaterialTheme.typography.labelSmall,
                        fontWeight = FontWeight.Bold,
                        maxLines = 1,
                        modifier = Modifier
                            .border(1.dp, VeraTokens.BorderStrong, RoundedCornerShape(VeraRadius.Micro))
                            .padding(horizontal = VeraSpace.xs, vertical = VeraSpace.nudge),
                    )
                }
            }
            // Official ratings row: IMDb · RT · MC · TMDB. Its line is held from the first frame (main quest phase 3,
            // D9): placeholder tiles until every source answered (or RatingsReveal.WAIT_MS), then every logo fades in
            // together; a line with no scores stays as empty space, so nothing under the hero moves.
            Spacer(Modifier.height(VeraSpace.sm))
            val reveal by animateFloatAsState(
                if (ratingsRevealed) 1f else 0f,
                tween(if (calm) VeraMotion.Dur.Calm else VeraMotion.Dur.Reveal),
                label = "ratingsReveal",
            )
            val rowArrange = Arrangement.spacedBy(VeraSpace.md, if (centered) Alignment.CenterHorizontally else Alignment.Start)
            // (18 dp, or the scores' own line once large text makes it taller: tiles and scores share one height)
            val scoreLine = with(density) { MaterialTheme.typography.bodySmall.lineHeight.toDp() }
            Box(Modifier.fillMaxWidth().height(maxOf(VeraSize.ratingLine, scoreLine))) {
                if (reveal < 1f) Row(
                    Modifier.fillMaxSize().graphicsLayer { alpha = 1f - reveal }.clearAndSetSemantics {},
                    horizontalArrangement = rowArrange,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    for (w in listOf(VeraSize.ratingTileImdb, VeraSize.ratingTileRt, VeraSize.ratingTileMc, VeraSize.ratingTileTmdb)) {
                        Box(Modifier.size(w, VeraSize.ratingLine).clip(RoundedCornerShape(VeraRadius.Micro)).background(VeraTokens.Placeholder))
                    }
                }
                if (ratingsRevealed) Row(
                    Modifier.fillMaxSize().graphicsLayer { alpha = reveal },
                    horizontalArrangement = rowArrange,
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    title.imdb?.let { RatingValue("IMDb", it, R.drawable.vera_rating_imdb) }
                    rtScore?.let { score ->
                        val percent = score.value.trim().removeSuffix("%").toDoubleOrNull()
                        val icon = percent?.let {
                            if (it >= 60) R.drawable.vera_rating_rt_fresh else R.drawable.vera_rating_rt_rotten
                        }
                        RatingValue("Rotten Tomatoes", score.value, icon, "RT")
                    }
                    mcScore?.let { RatingValue("Metacritic", it.value, abbreviation = "MC") }
                    tmdbVal?.let { RatingValue("TMDB", it, R.drawable.vera_rating_tmdb) }
                }
            }
            releaseBadge?.let { badge ->
                Spacer(Modifier.height(VeraSpace.sm))
                val amber = badge.tone == VeraTitleMetadata.BadgeTone.AMBER
                val bg = if (amber) VeraTokens.StatusWarnSurface else VeraTokens.ChipBg
                val stroke = if (amber) VeraTokens.StatusWarn.copy(alpha = 0.36f) else VeraTokens.BorderSubtle
                val ink = if (amber) VeraTokens.StatusWarn else VeraTokens.TextSecondary
                Row(
                    Modifier.fillMaxWidth(),
                    horizontalArrangement = if (centered) Arrangement.Center else Arrangement.Start,
                ) {
                    Row(
                        Modifier
                            .clip(CircleShape)
                            .background(bg)
                            .border(1.dp, stroke, CircleShape)
                            .padding(horizontal = VeraSpace.md, vertical = VeraSpace.xs),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs),
                    ) {
                        Icon(
                            imageVector = if (amber) VeraUiIcons.Theaters else VeraUiIcons.Info,
                            contentDescription = null,
                            tint = ink,
                            modifier = Modifier.size(13.dp),
                        )
                        Text(
                            badge.label,
                            color = ink,
                            style = MaterialTheme.typography.labelSmall,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis,
                        )
                    }
                }
            }
        }
    }
}

@Composable
private fun RatingValue(source: String, value: String, icon: Int? = null, abbreviation: String = source) {
    Row(
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs),
        modifier = Modifier.clearAndSetSemantics { contentDescription = "$source $value" },
    ) {
        if (icon != null) {
            Image(
                painterResource(icon),
                contentDescription = null,
                modifier = Modifier.height(16.dp).widthIn(max = 40.dp),
            )
        } else {
            Text(abbreviation, color = VeraTokens.TextSecondary, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold)
        }
        Text(value, color = Color.White, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold)
    }
}
