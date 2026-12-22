package com.notdxbi.dxbi.tv.phone.ui

import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.sp
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.Title

/** A title's logo, or its name set large when it has none or it won't load ([textSize] 0: nothing instead) */
@Composable
fun TitleArt(t: Title, modifier: Modifier, textSize: Int = 30, start: Boolean = false) {
    var failed by remember(t.logo) { mutableStateOf(t.logo == null) }
    if (!failed) {
        AsyncImage(model = t.logo, contentDescription = t.name, contentScale = ContentScale.Fit, alignment = if (start) Alignment.CenterStart else Alignment.Center, onError = { failed = true }, modifier = modifier)
    } else if (textSize > 0) {
        Text(t.name, color = Dx.Text, fontWeight = FontWeight.Black, fontSize = textSize.sp, lineHeight = (textSize + 4).sp, textAlign = if (start) TextAlign.Start else TextAlign.Center, maxLines = 3, overflow = TextOverflow.Ellipsis)
    }
}
