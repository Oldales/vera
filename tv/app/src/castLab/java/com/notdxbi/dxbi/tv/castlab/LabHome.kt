package com.notdxbi.dxbi.tv.castlab

import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxHeight
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.notdxbi.dxbi.tv.R
import com.notdxbi.dxbi.tv.phone.ui.cast.CastBarPlace
import com.notdxbi.dxbi.tv.phone.ui.cast.castHeading
import com.notdxbi.dxbi.tv.phone.ui.cast.castStyle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import dev.chrisbanes.haze.HazeState
import dev.chrisbanes.haze.haze

private val POSTERS = listOf(
    R.drawable.castlab_poster1, R.drawable.castlab_poster2, R.drawable.castlab_poster3, R.drawable.castlab_poster4,
    R.drawable.castlab_poster5, R.drawable.castlab_poster6, R.drawable.castlab_poster7, R.drawable.castlab_poster8,
)

/** The mockup's Home behind the bar: only a picture of it, for the bar to lie over. The tab bar is drawn, not VeraBar. */
@Composable
internal fun LabHome(tablet: Boolean) {
    val haze = remember { HazeState() }
    Row(Modifier.fillMaxSize().background(VeraTokens.ObsidianGround)) {
        if (tablet) LabRail()
        Box(Modifier.weight(1f).fillMaxHeight()) {
            Column(Modifier.fillMaxSize().haze(haze).padding(start = if (tablet) 28.dp else 20.dp, top = if (tablet) 40.dp else 84.dp)) {
                val w = if (tablet) 152.dp else 118.dp
                val per = if (tablet) 7 else 3
                if (tablet) Box(Modifier.padding(end = 28.dp, bottom = 18.dp).fillMaxWidth().height(248.dp).clip(RoundedCornerShape(24.dp))) {
                    Image(painterResource(R.drawable.castlab_harbor), null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                }
                Shelf("Continue Watching", if (tablet) 0..6 else 0..1, w, per)
                Shelf("Films for you", 2..4, w, per)
                if (!tablet) Shelf("Series for you", 5..7, w, per)
            }
            CastBarPlace(true, haze, tablet, over = if (tablet) 0.dp else 82.dp)
            if (!tablet) LabTabs()
        }
    }
}

@Composable
private fun Shelf(name: String, which: IntRange, w: Dp, per: Int) {
    Text(name, Modifier.padding(top = 14.dp, bottom = 10.dp), color = VeraTokens.TextPrimary, style = castHeading(17f))
    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        which.take(per).forEach { Image(painterResource(POSTERS[it % 8]), null, Modifier.size(w, w * 1.49f).clip(RoundedCornerShape(12.dp)), contentScale = ContentScale.Crop) }
    }
}

@Composable
private fun BoxScope.LabTabs() {
    Row(Modifier.align(Alignment.BottomCenter).padding(start = 20.dp, end = 20.dp, bottom = 24.dp).fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
        Row(Modifier.weight(1f).height(58.dp).clip(CircleShape).background(Color(0xE6141418)), verticalAlignment = Alignment.CenterVertically) {
            listOf(VeraUiIcons.HomeOn to "Home", VeraUiIcons.SearchIdle to "Search", VeraUiIcons.LibraryOff to "Library").forEach { (icon, name) ->
                Column(Modifier.weight(1f), horizontalAlignment = Alignment.CenterHorizontally) {
                    Icon(icon, null, Modifier.size(20.dp), tint = VeraTokens.TextPrimary)
                    Text(name, color = VeraTokens.TextPrimary, style = castStyle(11f, FontWeight.Medium))
                }
            }
        }
        Box(Modifier.size(58.dp).clip(CircleShape).background(Color(0xFF283D4C)))
    }
}

@Composable
private fun LabRail() {
    Column(Modifier.width(84.dp).fillMaxHeight().background(Color(0xFF0D0D10)).padding(top = 90.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.spacedBy(48.dp)) {
        listOf(VeraUiIcons.HomeOn, VeraUiIcons.SearchIdle, VeraUiIcons.LibraryOff).forEach { Icon(it, null, Modifier.size(22.dp), tint = VeraTokens.TextPrimary) }
        Spacer(Modifier.weight(1f))
    }
}

/** What is behind the sheets before a cast: the title's picture */
@Composable
internal fun LabTitlePage() {
    Box(Modifier.fillMaxSize().background(VeraTokens.ObsidianGround)) {
        Image(painterResource(R.drawable.castlab_harbor), null, Modifier.fillMaxWidth().height(635.dp).graphicsLayer { alpha = .72f }, contentScale = ContentScale.Crop)
    }
}
