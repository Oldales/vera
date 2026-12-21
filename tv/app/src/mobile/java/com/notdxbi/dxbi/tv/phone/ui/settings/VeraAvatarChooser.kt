package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.graphics.ImageDecoder
import android.net.Uri
import android.os.Build
import android.os.SystemClock
import android.util.Base64
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.ExperimentalLayoutApi
import androidx.compose.foundation.layout.FlowRow
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawing
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.windowInsetsPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.OutlinedTextFieldDefaults
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.semantics.stateDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.window.Dialog
import androidx.compose.ui.window.DialogProperties
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.net.VeraNet
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import java.io.ByteArrayOutputStream
import kotlin.math.min
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraModalHeader
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress

// ------------------------------------------------------------------------------------------------
// Choosing a picture

private val TABS = listOf("Stremio", "Shows", "Illustrated")

@OptIn(ExperimentalLayoutApi::class)
@Composable
internal fun PictureChooser(stremio: Stremio, viewerId: String, d: Profiles, onClose: () -> Unit, onPick: (Pick) -> Unit) {
    // (Stremio's avatars only with Stremio's own profiles)
    val tabs = TABS.filter { it != "Stremio" || d.avatars.isNotEmpty() }
    var tab by remember { mutableStateOf(tabs[0]) }
    Dialog(onDismissRequest = onClose, properties = DialogProperties(usePlatformDefaultWidth = false, decorFitsSystemWindows = false)) {
        EdgeToEdge()
        Column(Modifier.fillMaxSize().background(Color.Black).windowInsetsPadding(WindowInsets.safeDrawing)) {
            VeraModalHeader(title = "Choose a picture", dismissLabel = "Back", onDismiss = onClose)
            Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = VeraSpace.gutter, vertical = VeraSpace.sm), horizontalArrangement = Arrangement.spacedBy(VeraSpace.sm)) {
                tabs.forEach { t -> Chip(t, tab == t) { tab = t } }
            }
            Box(Modifier.weight(1f).fillMaxWidth()) {
                when (tab) {
                    "Stremio" -> StremioAvatars(d, onPick)
                    "Shows" -> Shows(stremio, viewerId, onPick)
                    else -> Illustrated(stremio, onPick)
                }
            }
        }
    }
}

private data class Show(val key: String, val name: String)

/** Stremio's own avatars (the picture in Stremio's apps too) */
@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun StremioAvatars(d: Profiles, onPick: (Pick) -> Unit) {
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(VeraSpace.lg)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(VeraSpace.md), verticalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
            d.avatars.forEachIndexed { i, u -> Pic(null, u, label = "Stremio picture ${i + 1}") { onPick(Pick.Image(u)) } }
        }
        Spacer(Modifier.height(VeraSpace.md))
        // (another profile than the main one keeps it as its picture in Vera: Stremio lets only the main one set it there)
        Note(if (d.canManage) "Stremio's own: this profile shows it in Stremio's apps too." else "Shows in Vera. Stremio's own apps keep the picture the main profile set.")
    }
}

/** Shows: search on top; the viewer's own shows under it until something is searched */
@Composable
private fun Shows(stremio: Stremio, viewerId: String, onPick: (Pick) -> Unit) {
    val scope = rememberCoroutineScope()
    var q by remember { mutableStateOf("") }
    var results by remember { mutableStateOf<List<Show>?>(null) }
    var problem by remember { mutableStateOf<String?>(null) }
    var shows by remember { mutableStateOf<List<Show>?>(null) }
    var count by remember { mutableIntStateOf(6) }
    LaunchedEffect(viewerId) {
        val list = stremio.veraCall("phone.veraAvatarShows", viewerId) as? JSONArray
        shows = list.objects().map { Show(it.optString("key"), it.optString("name")) }
    }
    // a photo of their own (cut to a square and kept small, it follows the profile to every device)
    val context = LocalContext.current
    var photoProblem by remember { mutableStateOf<String?>(null) }
    val photos = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri ->
        if (uri != null) scope.launch {
            val data = withContext(Dispatchers.IO) { photoData(context, uri) }
            if (data == null) photoProblem = "Couldn't read that photo. Try another." else { photoProblem = null; onPick(Pick.Photo(data)) }
        }
    }
    var searchJob by remember { mutableStateOf<kotlinx.coroutines.Job?>(null) }
    fun go() {
        searchJob?.cancel()
        val term = q.trim()
        if (term.isEmpty()) { results = null; problem = null; return }
        searchJob = scope.launch {
            try {
                val list = VeraNet.get(context).avatars.searchShows(term)
                if (q.trim() != term) return@launch
                problem = null
                results = list.map { Show(it.optString("key"), it.optString("name")) }
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                if (q.trim() != term) return@launch
                problem = "Couldn't search right now."
                results = null
            }
        }
    }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        OutlinedTextField(
            value = q, onValueChange = { q = it.take(60); if (it.isBlank()) { searchJob?.cancel(); results = null; problem = null } }, singleLine = true, placeholder = { Text("Search a show or anime") },
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { go() }),
            modifier = Modifier.fillMaxWidth().padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
            colors = OutlinedTextFieldDefaults.colors(focusedTextColor = Dx.Text, unfocusedTextColor = Dx.Text),
        )
        Box(Modifier.padding(start = VeraSpace.lg, top = VeraSpace.hair, bottom = VeraSpace.xs)) {
            Pill("Use your own photo", null) { photos.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) }
        }
        photoProblem?.let { Note(it) }
        problem?.let { Note(it) }
        val found = results
        if (found != null) {
            if (found.isEmpty()) Note("Nothing found.") else found.forEach { CharacterRow(stremio, it, onPick) }
            Spacer(Modifier.height(VeraSpace.xxl))
            return@Column
        }
        val s = shows
        when {
            s == null -> Note("Loading your shows…")
            s.isEmpty() -> Note("No series or anime watched on this profile yet. Search a show above.")
            else -> {
                s.take(count).forEach { show -> CharacterRow(stremio, show, onPick) }
                if (s.size > count) TextButton(onClick = { count += 6 }, modifier = Modifier.veraPress(0.95f).padding(horizontal = VeraSpace.sm)) { Text("More shows", color = Dx.Text) }
            }
        }
        Spacer(Modifier.height(VeraSpace.xxl))
    }
}

/** One show's characters in a row, looked up as the row is shown */
@Composable
private fun CharacterRow(stremio: Stremio, show: Show, onPick: (Pick) -> Unit) {
    val context = LocalContext.current
    var chars by remember(show.key) { mutableStateOf<List<Pair<String, String>>?>(null) }
    var failed by remember(show.key) { mutableStateOf<String?>(null) }
    LaunchedEffect(show.key) {
        try {
            val list = VeraNet.get(context).avatars.charactersOf(show.key, show.name)
            chars = list.map { it.optString("name") to it.optString("image") }.filter { it.second.isNotEmpty() }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            failed = "Couldn't load the characters."
        }
    }
    val c = chars
    if (c != null && c.isEmpty()) return
    Text(show.name, color = Dx.Text, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.Bold, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(start = VeraSpace.lg, end = VeraSpace.lg, top = VeraSpace.md))
    when {
        failed != null -> Note(failed!!)
        c == null -> Note("Loading…")
        else -> Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm), horizontalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
            c.forEach { (name, image) -> Pic(name, image) { onPick(Pick.Image(image)) } }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
private fun Illustrated(stremio: Stremio, onPick: (Pick) -> Unit) {
    var urls by remember { mutableStateOf<List<String>>(emptyList()) }
    LaunchedEffect(Unit) { urls = (stremio.veraCall("phone.veraIllustrated") as? JSONArray).strings() }
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(VeraSpace.lg)) {
        FlowRow(horizontalArrangement = Arrangement.spacedBy(VeraSpace.md), verticalArrangement = Arrangement.spacedBy(VeraSpace.md)) {
            urls.forEachIndexed { i, u -> Pic(null, u, label = "Illustrated picture ${i + 1}") { onPick(Pick.Image(u)) } }
        }
    }
}

/**
 * One picture tile. A load that fails (DiceBear answers 429 past ~10 PNGs a second) waits and retries on its own,
 * paced across tiles ([VeraAvatarRetry], [VeraAvatarPacer]); after that the tile shows a retry mark to tap.
 * A spinner shows while a load takes more than a moment.
 */
@Composable
private fun Pic(name: String?, url: String, label: String? = name, onClick: () -> Unit) {
    var st by remember(url) { mutableStateOf(AvatarTileState()) }
    var slow by remember(url, st.attempt) { mutableStateOf(false) }
    LaunchedEffect(url, st.attempt) {
        delay(300)
        slow = true
    }
    LaunchedEffect(url, st.phase, st.failures) {
        if (st.phase != AvatarTilePhase.Waiting) return@LaunchedEffect
        val now = SystemClock.elapsedRealtime()
        val at = VeraAvatarPacer.shared.reserve(now, now + VeraAvatarRetry.backoffMs(st.failures))
        delay(at - now)
        st = VeraAvatarRetry.retryDue(st)
    }
    val failed = st.phase == AvatarTilePhase.Failed
    Column(
        Modifier.width(80.dp).veraPress(0.95f)
            .clickable(onClickLabel = if (failed) "Retry" else null) {
                if (VeraAvatarRetry.tapPicks(st)) onClick() else st = VeraAvatarRetry.tapped(st)
            }
            .semantics {
                if (name == null && label != null) contentDescription = label
                if (failed) stateDescription = "Didn't load"
            },
        horizontalAlignment = Alignment.CenterHorizontally,
    ) {
        Box(Modifier.size(80.dp).clip(RoundedCornerShape(VeraRadius.Sheet)).background(VeraTokens.Placeholder), contentAlignment = Alignment.Center) {
            if (st.phase == AvatarTilePhase.Loading || st.phase == AvatarTilePhase.Shown) key(st.attempt) {
                coil3.compose.AsyncImage(
                    model = url, contentDescription = name, contentScale = ContentScale.Crop, alignment = Alignment.TopCenter,
                    onSuccess = { st = VeraAvatarRetry.loaded(st) },
                    onError = { st = VeraAvatarRetry.failed(st) },
                    modifier = Modifier.fillMaxSize(),
                )
            }
            when {
                failed -> Icon(VeraUiIcons.Refresh, contentDescription = null, tint = Dx.Muted, modifier = Modifier.size(24.dp))
                st.phase == AvatarTilePhase.Waiting || (st.phase == AvatarTilePhase.Loading && slow) ->
                    CircularProgressIndicator(color = Dx.Muted, strokeWidth = 2.dp, modifier = Modifier.size(20.dp))
            }
        }
        if (name != null) Text(name, color = VeraTokens.TextSecondary, style = MaterialTheme.typography.bodySmall, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = VeraSpace.xs))
    }
}

@Composable
private fun Note(text: String) {
    Text(text, color = Dx.Muted, style = MaterialTheme.typography.labelMedium, fontWeight = FontWeight.Normal, modifier = Modifier.padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm))
}

/** A photo as a 320 px square JPEG data address (top-weighted crop, for faces), kept under about 48 KB */
private fun photoData(context: Context, uri: Uri): String? = runCatching {
    val full: Bitmap = if (Build.VERSION.SDK_INT >= 28) {
        ImageDecoder.decodeBitmap(ImageDecoder.createSource(context.contentResolver, uri)) { decoder, info, _ ->
            decoder.allocator = ImageDecoder.ALLOCATOR_SOFTWARE
            val small = min(info.size.width, info.size.height)
            var sample = 1
            while (small / (sample * 2) >= 320) sample *= 2
            decoder.setTargetSampleSize(sample)
        }
    } else {
        val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
        context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, bounds) }
        var sample = 1
        while (min(bounds.outWidth, bounds.outHeight) / (sample * 2) >= 320) sample *= 2
        context.contentResolver.openInputStream(uri)?.use { BitmapFactory.decodeStream(it, null, BitmapFactory.Options().apply { inSampleSize = sample }) } ?: return null
    }
    val side = min(full.width, full.height)
    val square = Bitmap.createBitmap(full, (full.width - side) / 2, ((full.height - side) * 0.25f).toInt(), side, side)
    val scaled = Bitmap.createScaledBitmap(square, 320, 320, true)
    var quality = 86
    var bytes: ByteArray
    do {
        val out = ByteArrayOutputStream()
        scaled.compress(Bitmap.CompressFormat.JPEG, quality, out)
        bytes = out.toByteArray()
        quality -= 8
    } while (bytes.size > 48_000 && quality > 40)
    "data:image/jpeg;base64," + Base64.encodeToString(bytes, Base64.NO_WRAP)
}.getOrNull()
