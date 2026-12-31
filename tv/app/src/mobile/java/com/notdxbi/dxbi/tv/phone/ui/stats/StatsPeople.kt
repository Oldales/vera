package com.notdxbi.dxbi.tv.phone.ui.stats

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.BiasAlignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import com.notdxbi.dxbi.tv.phone.text
import com.notdxbi.dxbi.tv.phone.ui.Art
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.StatsPage
import com.notdxbi.dxbi.tv.phone.ui.StatsPerson
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.search.VeraBioMemory
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import org.json.JSONObject

/** Asks TMDB who somebody is (Stremio.veraPersonInfo) */
internal val LocalStatsPeople = compositionLocalOf<suspend (String) -> JSONObject?> { { null } }

@Composable
internal fun StatsPeople(page: StatsPage, goes: StatsGoes) = StatsSection("People") {
    for ((kind, people) in listOf("Actors" to page.actors, "Directors" to page.directors)) {
        if (people.isEmpty()) continue
        Text(kind, color = VeraTokens.TextSecondary, style = StatsType.small, modifier = Modifier.padding(top = VeraSpace.lg, bottom = 2.dp).semantics { heading() })
        people.forEachIndexed { i, person ->
            if (i > 0) Box(Modifier.fillMaxWidth().height(1.dp).background(VeraTokens.Hairline))
            StatsPersonRow(person, person.titles.mapNotNull(page::title), goes.person)
        }
    }
}

/** (the diary only has their names: the photo is TMDB's, and with no key there are initials and nothing to open) */
@Composable
private fun StatsPersonRow(person: StatsPerson, titles: List<StatsTitle>, onOpen: ((String, String?) -> Unit)?) {
    // (the same answer the person's own page shows: it opens with it)
    val key = "p|0|${person.name}"
    val ask = LocalStatsPeople.current
    if (onOpen != null) LaunchedEffect(key) { VeraBioMemory.ask(key) { ask(person.name) } }
    val photo = if (onOpen == null) null else VeraBioMemory.info[key]?.text("photo")
    StatsRowFrame(onOpen?.let { open -> { open(person.name, photo) } }) {
        StatsFace(person.name, photo)
        StatsRowWords(person.name, StatsWords.person(person))
        if (!statsLargeText()) StatsStack(titles.take(3))
        if (onOpen != null) StatsChevron()
    }
}

@Composable
private fun StatsFace(name: String, photo: String?) =
    Box(Modifier.size(56.dp).clip(CircleShape).background(Dx.Raised).clearAndSetSemantics {}, contentAlignment = Alignment.Center) {
        Text(StatsWords.initials(name), color = VeraTokens.TextSecondary, style = MaterialTheme.typography.titleMedium)
        // (a face is near the top of its photo)
        if (photo != null) AsyncImage(photo, contentDescription = null, contentScale = ContentScale.Crop, alignment = BiasAlignment(0f, -.72f), modifier = Modifier.fillMaxSize())
    }

/** Their first titles, each over the one before, with a rim of the page's ground between them */
@Composable
private fun StatsStack(titles: List<StatsTitle>) = Row(Modifier.clearAndSetSemantics {}, horizontalArrangement = Arrangement.spacedBy((-14).dp)) {
    for (title in titles) Box(Modifier.clip(RoundedCornerShape(7.dp)).background(Dx.Background).padding(2.dp)) {
        Art(title.card().poster, "", Modifier.size(28.dp, 42.dp), RoundedCornerShape(5.dp))
    }
}
