package com.notdxbi.dxbi.tv.phone.ui.search

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.foundation.selection.selectable
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.snap
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.ButtonDefaults
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.ModalBottomSheetProperties
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.Text
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberUpdatedState
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import org.json.JSONArray
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraCalm
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraHaptics
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraMotion
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSheetHandle
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSwitch
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

private val MOOD_PALETTE_SWATCHES = MOOD_PALETTE_ARGB.map { (k, argb) -> k to Color(argb) }

/**
 * Bottom sheet for creating or editing a custom "Your mood" shelf (Mood v2).
 * Supports natural prompts (200 chars), dynamic starter chips, "Like these titles" seed anchors,
 * and a collapsible Fine-tune drawer (length, discovery/hidden gems, cross-DB sub-genres, avoid, palette).
 */
@OptIn(ExperimentalMaterial3Api::class, ExperimentalLayoutApi::class)
@Composable
internal fun VeraCreateMoodSheet(
    kids: Boolean,
    aiEnabled: Boolean,
    creating: Boolean,
    error: String?,
    onDismiss: () -> Unit,
    onCreate: (prompt: String, name: String, type: String, opts: JSONObject) -> Unit,
    editing: JSONObject? = null,
    suggestions: List<Pair<String, String>> = emptyList(),
    onSearchSeeds: (suspend (String) -> List<JSONObject>)? = null,
    onSaveEdit: ((id: String, patch: JSONObject) -> Unit)? = null,
    /** Whether this profile lets its Moods be searched for by description; null when that isn't offered here. */
    descriptionSearch: Boolean? = null,
    onDescriptionSearch: ((Boolean) -> Unit)? = null,
    /** Whether this profile opts in to adult (18+) titles; null when that isn't offered here. */
    adultContent: Boolean? = null,
    onAdultContent: ((Boolean) -> Unit)? = null,
) {
    val isEdit = editing != null && editing.optString("id").isNotEmpty()
    val editKey = editing?.optString("id").orEmpty()
    var prompt by remember(editKey) { mutableStateOf(editing?.optString("line").orEmpty()) }
    var name by remember(editKey) { mutableStateOf(editing?.optString("name").orEmpty()) }
    var type by remember(editKey) {
        mutableStateOf(editing?.optString("type")?.takeIf { it == "movie" || it == "series" || it == "all" } ?: "all")
    }
    val initialLength = editing?.optString("length")?.takeIf { it in setOf("short", "medium", "long") } ?: "any"
    val initialObscurity = editing?.optString("obscurity")?.takeIf { it in setOf("gems", "mainstream") } ?: "any"
    val initialRating = editing?.optDouble("rating", 0.0) ?: 0.0
    val initialSubgenres = editing?.optJSONArray("subgenres")?.let { arr ->
        (0 until arr.length()).mapNotNull { arr.optString(it).ifEmpty { null } }.toSet()
    }.orEmpty()
    val initialExclusions = editing?.optJSONArray("excludeGenres")?.let { arr ->
        (0 until arr.length()).map { arr.optInt(it, -1) }.filter { it > 0 }.toSet()
    }.orEmpty()
    val initialAvoid = editing?.optString("avoid").orEmpty()
    val initialPalette = editing?.optString("palette").orEmpty()
    val initialSeeds = editing?.optJSONArray("seeds")?.let { arr ->
        (0 until arr.length()).mapNotNull { arr.optJSONObject(it) }
    }.orEmpty()
    var length by remember(editKey) { mutableStateOf(initialLength) }
    var obscurity by remember(editKey) { mutableStateOf(initialObscurity) }
    var rating by remember(editKey) { mutableStateOf(initialRating) }
    var discoveryTouched by remember(editKey) { mutableStateOf(false) }
    var subgenres by remember(editKey) { mutableStateOf(initialSubgenres) }
    var excludeGenres by remember(editKey) { mutableStateOf(initialExclusions) }
    var avoidText by remember(editKey) { mutableStateOf(initialAvoid) }
    var palette by remember(editKey) { mutableStateOf(initialPalette) }
    var seeds by remember(editKey) { mutableStateOf(initialSeeds) }
    val initialMoodAdultOnly = editing?.optBoolean("includeAdult") == true && editing.optBoolean("kidsSafe") != true
    var moodAdultOnly by remember(editKey) { mutableStateOf(initialMoodAdultOnly) }
    var moodAdultOnlyTouched by remember(editKey) { mutableStateOf(false) }
    var seedPickerOpen by remember(editKey) { mutableStateOf(false) }
    var seedQuery by remember(editKey) { mutableStateOf("") }
    var seedResults by remember(editKey) { mutableStateOf<List<JSONObject>>(emptyList()) }
    var seedLoading by remember(editKey) { mutableStateOf(false) }
    var fineTuneOpen by remember(editKey) { mutableStateOf(isEdit) }

    val chips = remember(kids, suggestions) {
        if (suggestions.isNotEmpty()) suggestions.take(4)
        else if (kids) listOf(
            "Magical animals" to "Magical animals and talking creatures, nothing scary",
            "Cozy anime" to "Cozy iyashikei anime adventure, warm and gentle",
            "Quick laugh" to "Funny quick watch under 90 minutes for family",
            "Space adventure" to "Space exploration and friendly robots",
        )
        else listOf(
            "Rainy neo-noir" to "Rainy night neo-noir, slow burn, no gore",
            "Korean thriller" to "Korean revenge thriller, high tension",
            "Cozy 90s mystery" to "Cozy 90s whodunit mystery, no gore",
            "Slow-burn sci-fi" to "Slow-burn sci-fi mystery, hidden gems",
        )
    }
    val visibleSubgenres = remember(kids) { veraVisibleMoodSubgenres(kids) }
    val searchSeedsNow by rememberUpdatedState(onSearchSeeds)
    LaunchedEffect(seedPickerOpen, seedQuery) {
        if (!seedPickerOpen || seedQuery.trim().length < 2 || searchSeedsNow == null) {
            seedResults = emptyList()
            seedLoading = false
            return@LaunchedEffect
        }
        seedLoading = true
        delay(260)
        seedResults = try {
            searchSeedsNow?.invoke(seedQuery.trim()).orEmpty()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            emptyList()
        } finally {
            seedLoading = false
        }
    }

    val pillSpec = if (VeraCalm.current()) snap<Color>() else VeraMotion.liquidColorSpec
    val view = LocalView.current
    val creatingNow by rememberUpdatedState(creating)
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { !creatingNow })
    val tfColors = OutlinedTextFieldDefaults.colors(
        focusedBorderColor = Dx.Accent,
        unfocusedBorderColor = VeraTokens.BorderSubtle,
        focusedTextColor = Dx.Text,
        unfocusedTextColor = Dx.Text,
        focusedLabelColor = Dx.Accent,
        unfocusedLabelColor = Dx.Muted,
        cursorColor = Dx.Accent,
    )

    fun seedKey(s: JSONObject): String {
        val m = if (s.optString("media") == "tv" || s.optString("type") == "series") "tv" else "movie"
        val id = s.optInt("tmdbId", s.optInt("id", 0))
        return "$m:$id"
    }

    fun buildOptsJson(): JSONObject = JSONObject().apply {
        put("type", type)
        if (isEdit) put("baseUpdatedAt", editing?.optLong("updatedAt", 0L) ?: 0L)
        val moodKidsSafe = editing?.optBoolean("kidsSafe") == true
        if (!kids && !moodKidsSafe) {
            val effectiveAdultOnly = adultContent == true && moodAdultOnly
            if (isEdit) {
                if (moodAdultOnlyTouched && effectiveAdultOnly != initialMoodAdultOnly) put("includeAdult", effectiveAdultOnly)
            } else if (effectiveAdultOnly) {
                put("includeAdult", true)
            }
        }
        if (length != initialLength) put("length", length)
        if (discoveryTouched && (!isEdit || obscurity != initialObscurity)) put("obscurity", obscurity)
        if (discoveryTouched && (!isEdit || rating != initialRating)) put("rating", rating)
        if (subgenres != initialSubgenres) put("subgenres", JSONArray(subgenres.toList()))
        if (excludeGenres != initialExclusions) put("excludeGenres", JSONArray(excludeGenres.toList()))
        if (avoidText.trim() != initialAvoid.trim()) put("avoid", avoidText.trim())
        if (palette != initialPalette) put("palette", palette)
        if (seeds.map(::seedKey) != initialSeeds.map(::seedKey)) {
            val sa = JSONArray()
            seeds.take(3).forEach { s ->
                sa.put(
                    JSONObject()
                        .put("id", s.optInt("tmdbId", s.optInt("id", 0)))
                        .put("media", s.optString("media").ifEmpty { if (s.optString("type") == "series") "tv" else "movie" })
                        .put("title", s.optString("title").ifEmpty { s.optString("name") })
                        .apply {
                            s.optJSONArray("genreIds")?.let { put("genreIds", it) }
                            val yr = s.optString("year")
                            if (yr.isNotEmpty()) put("year", yr)
                        }
                )
            }
            put("seeds", sa)
        }
    }

    ModalBottomSheet(
        onDismissRequest = { if (!creatingNow) onDismiss() },
        sheetState = sheetState,
        modifier = Modifier.statusBarsPadding(),
        properties = ModalBottomSheetProperties(shouldDismissOnBackPress = !creating),
        containerColor = Dx.Surface,
        dragHandle = { VeraSheetHandle() },
    ) {
        Column(
            Modifier
                .fillMaxWidth()
                .imePadding()
                .navigationBarsPadding()
                .verticalScroll(rememberScrollState())
                .padding(horizontal = VeraSpace.xl)
                .padding(bottom = VeraSpace.xxl),
        ) {
            Text(
                if (isEdit) "Edit \"${editing?.optString("name").orEmpty()}\"" else "Create a mood",
                color = Dx.Text,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
            )
            Text(
                if (isEdit) "Tweak the vibe, anchor titles, exclusions or sub-genres."
                else if (aiEnabled) "Describe a vibe, try \"like <title>\" or \"no horror\" — Vera builds a multi-source shelf."
                else "Describe a vibe, anchor titles, or exclusions to build a custom shelf.",
                color = Dx.Muted,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Normal,
                modifier = Modifier.padding(top = VeraSpace.xs, bottom = VeraSpace.lg),
            )
            OutlinedTextField(
                value = prompt,
                onValueChange = { if (it.length <= 200) prompt = it },
                label = { Text("What mood are you in?") },
                placeholder = { Text(chips.first().second, color = Dx.Faint) },
                singleLine = false,
                maxLines = 3,
                enabled = !creating,
                colors = tfColors,
                modifier = Modifier.fillMaxWidth(),
            )
            if (!isEdit) {
                FlowRow(
                    modifier = Modifier.fillMaxWidth().padding(top = VeraSpace.md),
                    horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                    verticalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                ) {
                    chips.forEach { (chipLabel, chipPrompt) ->
                        Box(
                            Modifier.clip(RoundedCornerShape(VeraRadius.Sheet)).background(VeraTokens.ChipBg)
                                .border(1.dp, VeraTokens.Divider, RoundedCornerShape(VeraRadius.Sheet))
                                .veraPress(0.95f, enabled = !creating).clickable(enabled = !creating) { VeraHaptics.tick(view); prompt = chipPrompt }
                                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                        ) {
                            Text(chipLabel, color = VeraTokens.TextSecondary, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
            }
            OutlinedTextField(
                value = name,
                onValueChange = { if (it.length <= 24) name = it },
                label = { Text("Short label (optional)") },
                placeholder = { Text("Auto-named from mood", color = Dx.Faint) },
                singleLine = true,
                enabled = !creating,
                colors = tfColors,
                modifier = Modifier.fillMaxWidth().padding(top = VeraSpace.md),
            )
            Row(Modifier.fillMaxWidth().padding(top = VeraSpace.lg), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                listOf("all" to "All", "movie" to "Films", "series" to "Series").forEach { (k, label) ->
                    val on = type == k
                    val pillBg by animateColorAsState(if (on) Dx.Accent else VeraTokens.ChipBg, pillSpec, label = "moodTypeBg")
                    val pillInk by animateColorAsState(if (on) VeraTokens.OnAccent else VeraTokens.TextSecondary, pillSpec, label = "moodTypeInk")
                    Box(
                        Modifier.heightIn(min = 36.dp).veraPress(0.94f).clip(VeraRadius.Pill)
                            .background(pillBg)
                            .clickable(enabled = !creating) { VeraHaptics.tick(view); type = k }
                            .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(label, color = pillInk, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }

            // "Like these titles" anchor seed section (explicitly mounted on tap so focus/taps are never stolen)
            if (onSearchSeeds != null) {
                Text(
                    "Like these titles (optional)",
                    color = Dx.Muted,
                    style = MaterialTheme.typography.bodySmall,
                    fontWeight = FontWeight.SemiBold,
                    modifier = Modifier.padding(top = VeraSpace.lg, bottom = VeraSpace.sm),
                )
                FlowRow(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                    verticalArrangement = Arrangement.spacedBy(VeraSpace.sm),
                ) {
                    seeds.forEach { s ->
                        val title = s.optString("title").ifEmpty { s.optString("name") }
                        val sk = seedKey(s)
                        Row(
                            Modifier.clip(RoundedCornerShape(VeraRadius.Sheet)).background(Dx.Accent.copy(alpha = .16f))
                                .border(1.dp, Dx.Accent.copy(alpha = .4f), RoundedCornerShape(VeraRadius.Sheet))
                                .veraPress(0.95f, enabled = !creating).clickable(enabled = !creating) {
                                    VeraHaptics.tick(view)
                                    seeds = seeds.filterNot { seedKey(it) == sk }
                                }
                                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs),
                        ) {
                            Text(title, color = Dx.Text, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Icon(VeraUiIcons.Close, contentDescription = "Remove $title", tint = Dx.Muted, modifier = Modifier.size(13.dp))
                        }
                    }
                    if (seeds.size < 3) {
                        Row(
                            Modifier.clip(RoundedCornerShape(VeraRadius.Sheet)).background(VeraTokens.ChipBg)
                                .border(1.dp, VeraTokens.Divider, RoundedCornerShape(VeraRadius.Sheet))
                                .veraPress(0.95f, enabled = !creating).clickable(enabled = !creating) {
                                    VeraHaptics.tick(view)
                                    seedPickerOpen = !seedPickerOpen
                                    if (!seedPickerOpen) { seedQuery = ""; seedResults = emptyList() }
                                }
                                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(VeraSpace.xs),
                        ) {
                            Icon(if (seedPickerOpen) VeraUiIcons.Close else VeraUiIcons.Add, contentDescription = null, tint = Dx.Text, modifier = Modifier.size(14.dp))
                            Text(if (seedPickerOpen) "Close search" else "Add title", color = Dx.Text, style = MaterialTheme.typography.bodySmall)
                        }
                    }
                }
                if (seedPickerOpen && seeds.size < 3) {
                    OutlinedTextField(
                        value = seedQuery,
                        onValueChange = { if (it.length <= 60) seedQuery = it },
                        placeholder = { Text("Search a movie or series (e.g. Severance)", color = Dx.Faint) },
                        singleLine = true,
                        enabled = !creating,
                        colors = tfColors,
                        modifier = Modifier.fillMaxWidth().padding(top = VeraSpace.sm),
                    )
                    if (seedLoading) {
                        Text("Searching TMDB…", color = Dx.Faint, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.sm))
                    } else if (seedResults.isNotEmpty()) {
                        Column(
                            Modifier.fillMaxWidth().padding(top = VeraSpace.sm)
                                .clip(RoundedCornerShape(VeraRadius.Control))
                                .background(VeraTokens.ChipBg)
                                .border(1.dp, VeraTokens.Divider, RoundedCornerShape(VeraRadius.Control)),
                        ) {
                            seedResults.take(5).forEach { r ->
                                val rTitle = r.optString("title").ifEmpty { r.optString("name") }
                                val rYear = r.optString("year")
                                val rKind = if (r.optString("media") == "tv" || r.optString("type") == "series") "Series" else "Film"
                                val rKey = seedKey(r)
                                val already = seeds.any { seedKey(it) == rKey }
                                Row(
                                    Modifier.fillMaxWidth()
                                        .veraPress(0.95f, enabled = !creating && !already).clickable(enabled = !creating && !already) {
                                            VeraHaptics.tick(view)
                                            seeds = (seeds + r).take(3)
                                            seedQuery = ""
                                            seedResults = emptyList()
                                            if (seeds.size >= 3) seedPickerOpen = false
                                        }
                                        .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                                    verticalAlignment = Alignment.CenterVertically,
                                ) {
                                    Text(
                                        rTitle,
                                        color = if (already) Dx.Faint else Dx.Text,
                                        style = MaterialTheme.typography.labelMedium,
                                        fontWeight = FontWeight.Medium,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis,
                                        modifier = Modifier.weight(1f),
                                    )
                                    Text(
                                        listOfNotNull(rYear.ifEmpty { null }, rKind).joinToString(" · "),
                                        color = Dx.Muted,
                                        style = MaterialTheme.typography.bodySmall,
                                        modifier = Modifier.padding(start = VeraSpace.sm),
                                    )
                                }
                            }
                        }
                    }
                }
            }

            // Search by description: this profile's yes or no for all its Moods, kept at once (not with Save)
            if (!kids && descriptionSearch != null && onDescriptionSearch != null) {
                Row(
                    Modifier.fillMaxWidth().padding(top = VeraSpace.lg)
                        .veraPress(0.98f, enabled = !creating).clip(RoundedCornerShape(VeraRadius.Control))
                        .toggleable(value = descriptionSearch, enabled = !creating, role = Role.Switch) { VeraHaptics.tick(view); onDescriptionSearch(it) }
                        .padding(vertical = VeraSpace.sm),
                    verticalAlignment = Alignment.CenterVertically,
                ) {
                    Column(Modifier.weight(1f).padding(end = VeraSpace.lg)) {
                        Text("Search by description", color = Dx.Text, style = MaterialTheme.typography.labelMedium)
                        Text(
                            "Sends your Moods' descriptions to Vera's server and Cloudflare to find matching titles. For all of this profile's Moods.",
                            color = Dx.Muted,
                            style = MaterialTheme.typography.bodySmall,
                            modifier = Modifier.padding(top = VeraSpace.hair),
                        )
                    }
                    VeraSwitch(checked = descriptionSearch, enabled = !creating)
                }
            }

            // Collapsible Fine-tune drawer (closed by default on Create, open on Edit)
            Row(
                Modifier.fillMaxWidth().padding(top = VeraSpace.lg)
                    .veraPress(0.95f, enabled = !creating).clip(RoundedCornerShape(VeraRadius.Control))
                    .clickable(enabled = !creating) { VeraHaptics.tick(view); fineTuneOpen = !fineTuneOpen }
                    .padding(vertical = VeraSpace.sm),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                val activeCount = (if (length != "any") 1 else 0) +
                    (if (obscurity != "any" || rating >= 7.3) 1 else 0) +
                    subgenres.size + excludeGenres.size +
                    (if (avoidText.isNotBlank()) 1 else 0) +
                    (if (!kids && adultContent == true && moodAdultOnly && editing?.optBoolean("kidsSafe") != true) 1 else 0)
                Text(
                    if (activeCount > 0) "Fine-tune ($activeCount)" else "Fine-tune (length, vibes, avoid)",
                    color = Dx.Text,
                    style = MaterialTheme.typography.labelMedium,
                    modifier = Modifier.weight(1f),
                )
                Icon(
                    if (fineTuneOpen) VeraUiIcons.ChevronUp else VeraUiIcons.ChevronDown,
                    contentDescription = null,
                    tint = Dx.Muted,
                    modifier = Modifier.size(20.dp),
                )
            }
            if (fineTuneOpen) {
                Text("Length", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = VeraSpace.sm, bottom = VeraSpace.sm))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm), verticalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                    listOf("any" to "Any", "short" to "Under 90m", "medium" to "90–150m", "long" to "> 150m").forEach { (k, label) ->
                        val on = length == k
                        val bg by animateColorAsState(if (on) Dx.Accent else VeraTokens.ChipBg, pillSpec, label = "lenBg")
                        val ink by animateColorAsState(if (on) VeraTokens.OnAccent else VeraTokens.TextSecondary, pillSpec, label = "lenInk")
                        Box(
                            Modifier.veraPress(0.95f, enabled = !creating).clip(RoundedCornerShape(VeraRadius.Sheet)).background(bg)
                                .clickable(enabled = !creating) { VeraHaptics.tick(view); length = k }
                                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                        ) { Text(label, color = ink, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold) }
                    }
                }

                Text("Discovery", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = VeraSpace.md, bottom = VeraSpace.sm))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm), verticalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                    listOf("balanced" to "Balanced", "gems" to "Hidden gems", "acclaimed" to "Acclaimed 7.5+").forEach { (k, label) ->
                        val on = when (k) {
                            "gems" -> obscurity == "gems"
                            "acclaimed" -> obscurity != "gems" && rating >= 7.3
                            else -> obscurity != "gems" && rating < 7.3
                        }
                        val bg by animateColorAsState(if (on) Dx.Accent else VeraTokens.ChipBg, pillSpec, label = "discBg")
                        val ink by animateColorAsState(if (on) VeraTokens.OnAccent else VeraTokens.TextSecondary, pillSpec, label = "discInk")
                        Box(
                            Modifier.veraPress(0.95f, enabled = !creating).clip(RoundedCornerShape(VeraRadius.Sheet)).background(bg)
                                .clickable(enabled = !creating) {
                                    VeraHaptics.tick(view)
                                    discoveryTouched = true
                                    when (k) {
                                        "gems" -> { obscurity = "gems"; rating = 0.0 }
                                        "acclaimed" -> { obscurity = "any"; rating = 7.5 }
                                        else -> { obscurity = "any"; rating = 0.0 }
                                    }
                                }
                                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.sm),
                        ) { Text(label, color = ink, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold) }
                    }
                }

                Text("Sub-genres & Vibes (TMDB · AniList · TVDB)", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = VeraSpace.md, bottom = VeraSpace.sm))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm), verticalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                    visibleSubgenres.forEach { sg ->
                        val on = sg.key in subgenres
                        val bg by animateColorAsState(if (on) Dx.Accent else VeraTokens.ChipBg, pillSpec, label = "sgBg")
                        val ink by animateColorAsState(if (on) VeraTokens.OnAccent else VeraTokens.TextSecondary, pillSpec, label = "sgInk")
                        Box(
                            Modifier.veraPress(0.95f, enabled = !creating).clip(RoundedCornerShape(VeraRadius.Sheet)).background(bg)
                                .clickable(enabled = !creating) {
                                    VeraHaptics.tick(view)
                                    subgenres = if (on) subgenres - sg.key else if (subgenres.size < 6) subgenres + sg.key else subgenres
                                }
                                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.xs),
                        ) { Text(sg.label, color = ink, style = MaterialTheme.typography.bodySmall) }
                    }
                }

                Text("Avoid", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = VeraSpace.md, bottom = VeraSpace.sm))
                FlowRow(horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm), verticalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                    MOOD_AVOID_GENRES.forEach { (gid, label) ->
                        val on = gid in excludeGenres
                        val bg by animateColorAsState(if (on) VeraTokens.DestructiveSoft.copy(alpha = .24f) else VeraTokens.ChipBg, pillSpec, label = "avBg")
                        val ink by animateColorAsState(if (on) VeraTokens.DestructiveSoft else VeraTokens.TextSecondary, pillSpec, label = "avInk")
                        Box(
                            Modifier.clip(RoundedCornerShape(VeraRadius.Sheet)).background(bg)
                                .border(1.dp, if (on) VeraTokens.DestructiveSoft.copy(alpha = .45f) else VeraTokens.Divider, RoundedCornerShape(VeraRadius.Sheet))
                                .veraPress(0.95f, enabled = !creating).toggleable(on, enabled = !creating, role = Role.Checkbox) {
                                    VeraHaptics.tick(view)
                                    excludeGenres = if (on) excludeGenres - gid else excludeGenres + gid
                                }
                                .padding(horizontal = VeraSpace.md, vertical = VeraSpace.xs),
                        ) { Text("No $label", color = ink, style = MaterialTheme.typography.bodySmall) }
                    }
                }
                OutlinedTextField(
                    value = avoidText,
                    onValueChange = { if (it.length <= 80) avoidText = it },
                    label = { Text("Anything else to avoid? (optional)") },
                    placeholder = { Text("e.g. no gore, no slapstick", color = Dx.Faint) },
                    singleLine = true,
                    enabled = !creating,
                    colors = tfColors,
                    modifier = Modifier.fillMaxWidth().padding(top = VeraSpace.sm),
                )

                Text("Color", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = VeraSpace.md, bottom = VeraSpace.sm))
                Row(horizontalArrangement = Arrangement.spacedBy(VeraSpace.md), verticalAlignment = Alignment.CenterVertically) {
                    MOOD_PALETTE_SWATCHES.forEach { (pk, col) ->
                        val on = palette == pk
                        Box(
                            Modifier.size(28.dp).clip(CircleShape).background(col)
                                .border(if (on) 2.dp else 1.dp, if (on) Color.White else VeraTokens.BorderStrong, CircleShape)
                                // (TalkBack: one of the colours, by name, and which is chosen: UX audit #2, #6)
                                .veraPress(0.95f, enabled = !creating)
                                .selectable(on, enabled = !creating, role = Role.RadioButton) { VeraHaptics.tick(view); palette = pk }
                                .semantics { contentDescription = "${pk.replaceFirstChar { it.uppercase() }} colour" },
                            contentAlignment = Alignment.Center,
                        ) {
                            if (on) Icon(VeraUiIcons.Check, contentDescription = null, tint = VeraTokens.OnLight, modifier = Modifier.size(15.dp))
                        }
                    }
                }

                // Include adult (18+): this profile's opt-in across browse, search, and non-kids moods, kept at once (not with Save)
                if (!kids && adultContent != null && onAdultContent != null) {
                    Row(
                        Modifier.fillMaxWidth().padding(top = VeraSpace.lg)
                            .veraPress(0.98f, enabled = !creating).clip(RoundedCornerShape(VeraRadius.Control))
                            .toggleable(value = adultContent, enabled = !creating, role = Role.Switch) {
                                VeraHaptics.tick(view)
                                if (!it && moodAdultOnly) {
                                    moodAdultOnly = false
                                    moodAdultOnlyTouched = true
                                }
                                onAdultContent(it)
                            }
                            .padding(vertical = VeraSpace.sm),
                        verticalAlignment = Alignment.CenterVertically,
                    ) {
                        Column(Modifier.weight(1f).padding(end = VeraSpace.lg)) {
                            Text("Include adult (18+)", color = Dx.Text, style = MaterialTheme.typography.labelMedium)
                            Text(
                                "Show adult (18+) titles in browse, search, and non-kids moods for this profile.",
                                color = Dx.Muted,
                                style = MaterialTheme.typography.bodySmall,
                                modifier = Modifier.padding(top = VeraSpace.hair),
                            )
                        }
                        VeraSwitch(checked = adultContent, enabled = !creating)
                    }
                    if (adultContent && editing?.optBoolean("kidsSafe") != true) {
                        Row(
                            Modifier.fillMaxWidth().padding(top = VeraSpace.sm)
                                .veraPress(0.98f, enabled = !creating).clip(RoundedCornerShape(VeraRadius.Control))
                                .toggleable(value = moodAdultOnly, enabled = !creating, role = Role.Switch) {
                                    VeraHaptics.tick(view)
                                    moodAdultOnly = it
                                    moodAdultOnlyTouched = true
                                }
                                .padding(vertical = VeraSpace.sm),
                            verticalAlignment = Alignment.CenterVertically,
                        ) {
                            Column(Modifier.weight(1f).padding(end = VeraSpace.lg)) {
                                Text("Adult (18+) only", color = Dx.Text, style = MaterialTheme.typography.labelMedium)
                                Text(
                                    "Focus this mood on 18+ adult anime and titles only.",
                                    color = Dx.Muted,
                                    style = MaterialTheme.typography.bodySmall,
                                    modifier = Modifier.padding(top = VeraSpace.hair),
                                )
                            }
                            VeraSwitch(checked = moodAdultOnly, enabled = !creating)
                        }
                    }
                }
            }

            if (!error.isNullOrBlank()) {
                Text(error, color = VeraTokens.DestructiveSoft, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(top = VeraSpace.md))
            }
            val canSubmit = !creating && (prompt.trim().length >= 2 || seeds.isNotEmpty() || subgenres.isNotEmpty())
            Button(
                onClick = {
                    val opts = buildOptsJson()
                    if (isEdit && onSaveEdit != null) {
                        opts.put("prompt", prompt.trim())
                        if (name.trim().isNotEmpty()) opts.put("name", name.trim())
                        onSaveEdit(editing!!.optString("id"), opts)
                    } else {
                        onCreate(prompt.trim(), name.trim(), type, opts)
                    }
                },
                enabled = canSubmit,
                shape = RoundedCornerShape(VeraRadius.Control),
                colors = ButtonDefaults.buttonColors(containerColor = Dx.Accent, contentColor = VeraTokens.OnAccent),
                modifier = Modifier.veraPress(0.97f, enabled = canSubmit).fillMaxWidth().padding(top = VeraSpace.lg).heightIn(min = 46.dp),
            ) {
                if (creating) {
                    CircularProgressIndicator(color = VeraTokens.OnAccent, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(VeraSpace.md))
                    Text(if (isEdit) "Saving mood…" else "Building mood…", style = MaterialTheme.typography.labelLarge)
                } else {
                    Text(if (isEdit) "Save changes" else "Create mood", style = MaterialTheme.typography.labelLarge)
                }
            }
        }
    }
}

/**
 * Compact bottom sheet for pinning a Mood to Home (or editing an already-pinned Home mood's options, REV 84).
 * Lets the viewer pick Show (All · Films · Series) and Feed (Popular · Newest · Highest rated) while
 * keeping AI taste ranking active on Home.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
internal fun VeraPinMoodSheet(
    mood: VeraMood,
    aiEnabled: Boolean,
    saving: Boolean,
    onDismiss: () -> Unit,
    onConfirm: (type: String, sort: String) -> Unit,
) {
    val pillSpec = if (VeraCalm.current()) snap<Color>() else VeraMotion.liquidColorSpec
    val view = LocalView.current
    val initialType = remember(mood.id, mood.pinnedType, mood.defaultType, mood.supportsSeries, mood.supportsMovies) {
        val raw = mood.pinnedType ?: mood.defaultType
        when {
            !mood.supportsSeries -> "movie"
            !mood.supportsMovies -> "series"
            else -> raw
        }
    }
    var type by remember(mood.id) { mutableStateOf(initialType) }
    var sort by remember(mood.id) { mutableStateOf(mood.pinnedSort) }
    val savingNow by rememberUpdatedState(saving)
    val sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true, confirmValueChange = { !savingNow })
    ModalBottomSheet(
        onDismissRequest = { if (!savingNow) onDismiss() },
        sheetState = sheetState,
        properties = ModalBottomSheetProperties(shouldDismissOnBackPress = !saving),
        containerColor = Dx.Surface,
        dragHandle = { VeraSheetHandle() },
    ) {
        Column(Modifier.fillMaxWidth().padding(horizontal = VeraSpace.xl).padding(bottom = VeraSpace.xxl)) {
            Text(
                if (mood.pinned) "${mood.name} on Home" else "Add \"${mood.name}\" to Home",
                color = Dx.Text,
                style = MaterialTheme.typography.titleMedium,
                fontWeight = FontWeight.Bold,
            )
            Text(
                if (aiEnabled) "Choose what this row pulls — Vera still ranks it to your taste."
                else "Choose what this Home row shows.",
                color = Dx.Muted,
                style = MaterialTheme.typography.labelMedium,
                fontWeight = FontWeight.Normal,
                modifier = Modifier.padding(top = VeraSpace.xs, bottom = VeraSpace.lg),
            )

            Text("Show", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(bottom = VeraSpace.sm))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                listOf("all" to "All", "movie" to "Films", "series" to "Series").forEach { (k, label) ->
                    val allowed = when (k) {
                        "series" -> mood.supportsSeries
                        "movie" -> mood.supportsMovies
                        else -> mood.supportsSeries && mood.supportsMovies
                    }
                    val on = type == k
                    val pillBg by animateColorAsState(if (on) Dx.Accent else VeraTokens.ChipBg, pillSpec, label = "pinTypeBg")
                    val pillInk by animateColorAsState(if (on) VeraTokens.OnAccent else VeraTokens.TextSecondary, pillSpec, label = "pinTypeInk")
                    Box(
                        Modifier.heightIn(min = 36.dp).veraPress(0.94f, enabled = allowed && !saving).clip(VeraRadius.Pill)
                            .alpha(if (allowed) 1f else 0.38f)
                            .background(pillBg)
                            .clickable(enabled = allowed && !saving) { VeraHaptics.tick(view); type = k }
                            .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(label, color = pillInk, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }
            if (!mood.supportsSeries || !mood.supportsMovies) {
                Text(
                    if (mood.supportsMovies) "Films only for ${mood.name}." else "Series only for ${mood.name}.",
                    color = Dx.Faint,
                    style = MaterialTheme.typography.bodySmall,
                    modifier = Modifier.padding(top = VeraSpace.sm),
                )
            }

            Text("Start from", color = Dx.Muted, style = MaterialTheme.typography.bodySmall, fontWeight = FontWeight.SemiBold, modifier = Modifier.padding(top = VeraSpace.lg, bottom = VeraSpace.sm))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                listOf("popular" to "Popular", "newest" to "Newest", "rated" to "Highest rated").forEach { (k, label) ->
                    val on = sort == k
                    val pillBg by animateColorAsState(if (on) Dx.Accent else VeraTokens.ChipBg, pillSpec, label = "pinSortBg")
                    val pillInk by animateColorAsState(if (on) VeraTokens.OnAccent else VeraTokens.TextSecondary, pillSpec, label = "pinSortInk")
                    Box(
                        Modifier.heightIn(min = 36.dp).veraPress(0.94f).clip(VeraRadius.Pill)
                            .background(pillBg)
                            .clickable(enabled = !saving) { VeraHaptics.tick(view); sort = k }
                            .padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
                        contentAlignment = Alignment.Center,
                    ) {
                        Text(label, color = pillInk, style = MaterialTheme.typography.labelMedium)
                    }
                }
            }

            Button(
                onClick = { onConfirm(type, sort) },
                enabled = !saving,
                shape = RoundedCornerShape(VeraRadius.Control),
                colors = ButtonDefaults.buttonColors(containerColor = Dx.Accent, contentColor = VeraTokens.OnAccent),
                modifier = Modifier.veraPress(0.97f, enabled = !saving).fillMaxWidth().padding(top = VeraSpace.xl).heightIn(min = 46.dp),
            ) {
                if (saving) {
                    CircularProgressIndicator(color = VeraTokens.OnAccent, strokeWidth = 2.dp, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(VeraSpace.md))
                    Text("Saving…", style = MaterialTheme.typography.labelLarge)
                } else {
                    Text(if (mood.pinned) "Save changes" else "Add to Home", style = MaterialTheme.typography.labelLarge)
                }
            }
        }
    }
}
