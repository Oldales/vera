package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.snapshotFlow
import kotlinx.coroutines.flow.first
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.text
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ColorFilter
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import coil3.compose.AsyncImage
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress

/**
 * The Person Bio or Network/Production card at the top of a scoped Search grid (the name itself is in Search's box,
 * SearchScope), fetching TMDB bio/company info lazily without bloating VeraSearch.kt. As the mockup's bio card
 * (the Person UI design): picture, name, two quiet lines, three lines of text and
 * Show more.
 */
@Composable
internal fun VeraSearchContextHeaderCard(stremio: Stremio, f: JSONObject?) {
    val activePerson = f?.optJSONObject("person") ?: f?.optJSONObject("base")?.optJSONObject("person")
    val activeBrand = f?.optJSONObject("base")?.optJSONObject("brand")
    val personKey = activePerson?.let { "${it.optInt("id")}|${it.optString("name")}" }
    val brandKey = activeBrand?.let { "${it.optString("kind")}|${it.optInt("id")}|${it.optString("name")}" }
    // (every tab's page has its own copy of this card: they read one shared answer, so a new copy is full height
    // from its first frame and the tabs under it don't jump on a switch or show a seam mid-swipe)
    val personInfo = personKey?.let { VeraBioMemory.info["p|$it"] }
    val brandInfo = brandKey?.let { VeraBioMemory.info["b|$it"] }
    LaunchedEffect(personKey) {
        val p = activePerson ?: return@LaunchedEffect
        val name = p.optString("name")
        if (name.isBlank()) return@LaunchedEffect
        VeraBioMemory.ask("p|$personKey") { stremio.veraPersonInfo(p.optInt("id").takeIf { it > 0 }, name) }
    }
    LaunchedEffect(brandKey) {
        val b = activeBrand ?: return@LaunchedEffect
        val name = b.optString("name")
        if (name.isBlank()) return@LaunchedEffect
        val kind = b.optString("kind").ifEmpty { if (f?.optJSONObject("base")?.has("network") == true) "network" else "studio" }
        val bid = b.optInt("id").takeIf { it > 0 }
            ?: f?.optJSONObject("base")?.optInt(if (kind == "network") "network" else "company")?.takeIf { it > 0 }
        VeraBioMemory.ask("b|$brandKey") { stremio.veraBrandInfo(kind, bid, name) }
    }
    if (activePerson != null) VeraSearchPersonCard(activePerson, personInfo, "p|$personKey")
    else if (activeBrand != null) VeraSearchBrandCard(activeBrand, brandInfo, "b|$brandKey")
}

/**
 * What the scoped grid's card has learnt, shared by every copy of it (one per tab's page): TMDB's answer, whether
 * the bio runs past three lines and whether Show more is open. Kept for the app's run; a long session's few dozen
 * people or companies are all it ever holds.
 */
internal object VeraBioMemory {
    val info = mutableStateMapOf<String, JSONObject>()
    val clipped = mutableStateMapOf<String, Boolean>()
    val open = mutableStateMapOf<String, Boolean>()
    private val asking = mutableStateMapOf<String, Boolean>()
    /** the answers' keys, the one a card last asked for last */
    private val used = LinkedHashSet<String>()

    /**
     * TMDB asked once for [key], however many copies of the card want it at once (one per tab's page). The other
     * copies wait for that ask, and ask themselves if it ends with no answer: the copy asking may go mid-ask (its
     * page swiped away), and one that had given up would show no bio (round 6's review).
     */
    suspend fun ask(key: String, fetch: suspend () -> JSONObject?) {
        while (asking[key] == true && !info.containsKey(key)) snapshotFlow { asking[key] == true }.first { !it }
        if (info.containsKey(key)) { used.remove(key); used.add(key); return }
        asking[key] = true
        try {
            val answer = fetch() ?: return
            // (full: the answer no card asked for longest goes with its bio's two flags, never the card on screen's)
            while (info.size >= 64 && used.isNotEmpty()) used.first().let { used.remove(it); info.remove(it); clipped.remove(it); open.remove(it) }
            info[key] = answer
            used.add(key)
        } finally {
            asking.remove(key)
        }
    }
}

/** The mockup's bio card: a soft lighter wash, 16 dp corners, 14 dp inside */
@Composable
private fun VeraSearchBioShell(lead: @Composable () -> Unit, name: String, lines: List<String>, text: String?, key: String) {
    val shape = RoundedCornerShape(VeraRadius.Sheet)
    val open = VeraBioMemory.open[key] == true
    val clipped = VeraBioMemory.clipped[key] == true
    Column(
        Modifier
            .fillMaxWidth()
            .padding(top = VeraSpace.xs, bottom = VeraSpace.sm)
            .clip(shape)
            .background(Brush.linearGradient(listOf(VeraTokens.Surface2, VeraTokens.Surface1), start = Offset.Zero, end = Offset.Infinite))
            .border(1.dp, VeraTokens.Divider, shape)
            .padding(VeraSpace.lg),
    ) {
        Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
            lead()
            Column(Modifier.weight(1f)) {
                Text(name, color = Dx.Text, style = MaterialTheme.typography.titleSmall, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                lines.forEachIndexed { i, l ->
                    Text(
                        l,
                        color = VeraTokens.TextSecondary,
                        style = MaterialTheme.typography.bodySmall,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = if (i == 0) Modifier.padding(top = VeraSpace.xs) else Modifier,
                    )
                }
            }
        }
        if (text != null) {
            Text(
                text,
                color = VeraTokens.TextSecondary,
                style = MaterialTheme.typography.bodySmall,
                maxLines = if (open) Int.MAX_VALUE else 3,
                overflow = TextOverflow.Ellipsis,
                onTextLayout = { if (!open && clipped != it.hasVisualOverflow) VeraBioMemory.clipped[key] = it.hasVisualOverflow },
                modifier = Modifier.padding(top = VeraSpace.md),
            )
            if (clipped || open)
                Text(
                    if (open) "Show less" else "Show more",
                    color = VeraTokens.TextSecondary,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.Bold,
                    modifier = Modifier
                        .padding(top = VeraSpace.hair)
                        .veraPress(0.95f).clip(RoundedCornerShape(VeraRadius.Small))
                        .clickable(role = Role.Button) { VeraBioMemory.open[key] = !open }
                        .padding(vertical = VeraSpace.xs, horizontal = VeraSpace.hair),
                )
        }
    }
}

private val bioMonths = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
private val BIO_DATE_RE = Regex("^(\\d{4})-(\\d{2})-(\\d{2})")

/** TMDB's 1995-12-27 as Dec 27, 1995 (a bare year as itself) */
internal fun veraBioDate(d: String?): String? {
    if (d == null || d.length < 4) return null
    val m = BIO_DATE_RE.find(d) ?: return d.take(4)
    val (y, mo, day) = m.destructured
    val name = bioMonths.getOrNull(mo.toInt() - 1) ?: return y
    return "$name ${day.toInt()}, $y"
}

/**
 * The Person Bio card at the top of Vera's Search grid when browsing a Cast member's, Director's or Creator's
 * credits (all normal Search filters stay active below it)
 */
@Composable
internal fun VeraSearchPersonCard(person: JSONObject, info: JSONObject?, key: String) {
    val name = info?.text("name") ?: person.text("name").orEmpty()
    val photo = info?.text("photo")?.takeIf { it.startsWith("https://") }
        ?: person.text("photo")?.takeIf { it.startsWith("https://") }
    val dept = info?.text("department") ?: person.text("role")
    val born = veraBioDate(info?.text("birthday"))
    val died = veraBioDate(info?.text("deathday"))
    // (TMDB's "Manhattan, New York City, New York, USA" as "Manhattan, USA": one line, as the mockup's)
    val place = info?.text("place")?.split(",")?.map { it.trim() }?.filter { it.isNotEmpty() }
        ?.let { p -> if (p.size > 2) "${p.first()}, ${p.last()}" else p.joinToString(", ") }?.ifBlank { null }
    val first = listOfNotNull(
        when {
            born != null && died != null -> "$born – $died"
            born != null -> "Born $born"
            else -> null
        },
        place,
    ).joinToString(" · ").ifBlank { null }
    val lines = listOfNotNull(first, dept?.let { "Known for: $it" })
    VeraSearchBioShell(
        lead = {
            Box(
                Modifier.size(58.dp).clip(CircleShape).background(VeraTokens.Surface2),
                contentAlignment = Alignment.Center,
            ) {
                val initials = name.split(" ").filter { it.isNotBlank() }.let { w ->
                    (w.firstOrNull()?.take(1) ?: "") + (if (w.size > 1) w.last().take(1) else "")
                }.uppercase()
                Text(initials, color = Dx.Muted, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.Bold)
                if (photo != null)
                    AsyncImage(
                        model = photo,
                        contentDescription = name,
                        contentScale = ContentScale.Crop,
                        alignment = androidx.compose.ui.BiasAlignment(0f, -0.64f),
                        modifier = Modifier.fillMaxSize(),
                    )
            }
        },
        name = name,
        lines = lines,
        text = info?.text("bio"),
        key = key,
    )
}

/**
 * The Network / Production card at the top of Vera's Search grid when a Network or Production pill on a title page
 * opened it (all normal Search filters stay active below it)
 */
@Composable
internal fun VeraSearchBrandCard(brand: JSONObject, info: JSONObject?, key: String) {
    val kind = info?.text("kind") ?: brand.text("kind") ?: "studio"
    val isNet = kind == "network"
    val name = info?.text("name") ?: brand.text("name").orEmpty()
    val logo = info?.text("logo")?.takeIf { it.startsWith("https://") }
        ?: brand.text("logo")?.takeIf { it.startsWith("https://") }
    val hq = info?.text("headquarters")
    val country = info?.text("country") ?: brand.text("country")
    val where = listOfNotNull(hq, country?.takeIf { hq == null || !hq.contains(it, ignoreCase = true) }).joinToString(" · ").ifBlank { null }
    val lines = listOfNotNull(where, if (isNet) "Series on $name" else "Films and series from $name")
    VeraSearchBioShell(
        lead = {
            // (the same tile as the title page's Network / Production pills, a little larger)
            Box(
                Modifier
                    .width(84.dp)
                    .height(40.dp)
                    .clip(RoundedCornerShape(VeraRadius.Control))
                    .background(VeraTokens.Surface3)
                    .border(1.dp, VeraTokens.BorderStrong, RoundedCornerShape(VeraRadius.Control))
                    .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                contentAlignment = Alignment.Center,
            ) {
                if (logo != null)
                    AsyncImage(
                        model = logo,
                        contentDescription = name,
                        contentScale = ContentScale.Fit,
                        colorFilter = ColorFilter.tint(Dx.Text),
                        modifier = Modifier.fillMaxSize(),
                    )
                else
                    Text(name.uppercase(), color = Dx.Text, style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        },
        name = name,
        lines = lines,
        text = info?.text("description"),
        key = key,
    )
}

/** A person's (Cast & Crew) or company's (Network, Production) grid, opened from a title page: what its box says */
internal fun searchScopeOf(f: JSONObject): SearchScope? {
    val base = f.optJSONObject("base") ?: return null
    base.optJSONObject("person")?.let { p ->
        val name = p.optString("name").takeIf { it.isNotBlank() && it != "null" } ?: return null
        return SearchScope(name, "Cast & Crew")
    }
    base.optJSONObject("brand")?.let { b ->
        val name = b.optString("name").takeIf { it.isNotBlank() && it != "null" } ?: return null
        val network = b.optString("kind") == "network" || (base.has("network") && !base.has("company"))
        return SearchScope(name, if (network) "Network" else "Production")
    }
    return null
}
