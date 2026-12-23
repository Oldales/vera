package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSpace
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.os.Build
import android.util.Base64
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraTokens
import com.notdxbi.dxbi.tv.phone.ui.shared.veraPress

internal data class Profile(
    val id: String, val name: String, val colour: String?, val icon: String?, val image: String?,
    val kids: Int, val pinToOpen: Boolean, val autoplay: Boolean,
    // Stremio's own profiles: the main one, its own PIN, "manage addons"
    val admin: Boolean = false, val stremioPin: Boolean = false, val manageAddons: Boolean = true,
)

internal class Profiles(o: JSONObject) {
    val current: String = o.optString("current")
    val backdrop: String = o.optString("backdrop")
    val pinSet: Boolean = o.optBoolean("pinSet")
    val canAdd: Boolean = o.optBoolean("canAdd", true)
    val editNeedsPin: Boolean = o.optBoolean("editNeedsPin")
    // Vera (REV 195): the profile in use is locked (its PIN not yet given, or a Stremio PIN that can't be checked
    // here): the picker stays until a profile is opened, or the account signs out
    val mustChoose: Boolean = o.optBoolean("mustChoose")
    // Stremio's own profiles: on, whether this profile may change them (the main one), Stremio's avatars
    val stremio: Boolean = o.optBoolean("stremio")
    val canManage: Boolean = o.optBoolean("canManage", true)
    val avatars: List<String> = o.optJSONArray("avatars").strings()
    val colours: List<String> = o.optJSONArray("colours").strings()
    val pictures: List<String> = o.optJSONArray("pictures").strings()
    val ages: List<Pair<Int, String>> = o.optJSONArray("ages").objects().map { it.optInt("age") to it.optString("label") }
    val list: List<Profile> = o.optJSONArray("list").objects().map {
        Profile(
            it.optString("id"), it.optString("name"), it.str("colour"), it.str("icon"), it.str("image"),
            it.optInt("kids"), it.optBoolean("pinToOpen"), it.optBoolean("autoplay", true),
            it.optBoolean("admin"), it.optBoolean("stremioPin"), it.optBoolean("manageAddons", true),
        )
    }
}

internal fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).mapNotNull { optString(it).takeIf(String::isNotEmpty) }
internal fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
// (a JSON null is null, where optString would give the word "null")
internal fun JSONObject.str(key: String): String? = if (isNull(key)) null else optString(key).takeIf(String::isNotEmpty)
internal fun hex(c: String?): Color? = c?.let { runCatching { Color(android.graphics.Color.parseColor(it)) }.getOrNull() }

/**
 * Profile pictures and the picker's backdrop, kept on the phone as small copies (files/vera-pics/): the first
 * time one is shown it's fetched and kept at the size it's drawn; every time after it comes from the phone,
 * small, with nothing to fetch (Stremio's avatars are pictures of up to 900 KB, and the backdrop is a full
 * background). At most 300 are kept, the oldest go first.
 */
internal object VeraPics {
    private const val DIR = "vera-pics"
    private const val MOST = 300
    internal const val MAX_DOWNLOAD_BYTES = 10 * 1024 * 1024
    private val mem = java.util.concurrent.ConcurrentHashMap<String, java.io.File>()

    internal fun readBoundedBytes(stream: java.io.InputStream, maxBytes: Int = MAX_DOWNLOAD_BYTES): ByteArray? {
        val out = java.io.ByteArrayOutputStream()
        val buf = ByteArray(8192)
        var total = 0
        while (true) {
            val n = stream.read(buf)
            if (n <= 0) break
            total += n
            if (total > maxBytes) return null
            out.write(buf, 0, n)
        }
        return out.toByteArray()
    }

    internal fun evict(url: String, w: Int, h: Int) {
        mem.remove(key(url, w, h))
    }

    internal fun clearMemForTest() {
        mem.clear()
    }

    internal fun rememberForTest(url: String, w: Int, h: Int, file: java.io.File) {
        mem[key(url, w, h)] = file
    }

    internal fun prune(dir: java.io.File?, keepCount: Int = MOST) {
        val deleted = dir?.listFiles()
            ?.filter { it.name.endsWith(".jpg") }
            ?.sortedByDescending { it.lastModified() }
            ?.drop(keepCount)
            ?.onEach { it.delete() }
            ?.mapTo(HashSet()) { it.path }
            .orEmpty()
        if (deleted.isNotEmpty()) {
            mem.entries.removeIf { it.value.path in deleted }
        }
    }

    private fun key(url: String, w: Int, h: Int) = "$url|$w|$h"

    private fun file(context: Context, url: String, w: Int, h: Int): java.io.File {
        val hash = java.security.MessageDigest.getInstance("SHA-1").digest(url.toByteArray()).joinToString("") { "%02x".format(it) }
        return java.io.File(java.io.File(context.filesDir, DIR), "$hash-${w}x$h.jpg")
    }

    /** Already known in-memory small copy (zero disk I/O) */
    fun cached(url: String, w: Int, h: Int): java.io.File? = mem[key(url, w, h)]

    /** The copy on the phone, when there is one */
    fun local(context: Context, url: String, w: Int, h: Int): java.io.File? =
        if (!url.startsWith("https://")) null else file(context, url, w, h).takeIf { it.isFile && it.length() > 0 }?.also { mem[key(url, w, h)] = it }

    /** Looks up a cached copy or fetches & downscales one, off the main thread */
    suspend fun findOrKeep(context: Context, url: String, w: Int, h: Int): java.io.File? = withContext(Dispatchers.IO) {
        val k = key(url, w, h)
        mem[k]?.let { cached ->
            if (cached.isFile && cached.length() > 0L) return@withContext cached
            mem.remove(k, cached)
        }
        local(context, url, w, h)?.let { return@withContext it }
        keep(context, url, w, h)?.also { mem[k] = it }
    }

    private val http by lazy {
        com.notdxbi.dxbi.tv.diagnostics.VeraHttp.newBuilder()
            .connectTimeout(10, java.util.concurrent.TimeUnit.SECONDS)
            .readTimeout(15, java.util.concurrent.TimeUnit.SECONDS)
            .followSslRedirects(false)
            .build()
    }

    /** Fetches it and keeps a copy at about w x h (its own shape kept), for next time */
    suspend fun keep(context: Context, url: String, w: Int, h: Int): java.io.File? = withContext(Dispatchers.IO) {
        if (!url.startsWith("https://")) return@withContext null
        runCatching {
            val bytes = http.newCall(okhttp3.Request.Builder().url(url).build()).execute().use { r ->
                val body = if (r.isSuccessful) r.body else null
                val len = body?.contentLength() ?: -1L
                if (body != null && len <= MAX_DOWNLOAD_BYTES.toLong()) readBoundedBytes(body.byteStream()) else null
            } ?: return@runCatching null
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) return@runCatching null
            var sample = 1
            while (bounds.outWidth / (sample * 2) >= w && bounds.outHeight / (sample * 2) >= h) sample *= 2
            val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, BitmapFactory.Options().apply { inSampleSize = sample }) ?: return@runCatching null
            // (scaled so it still covers w x h, as it's drawn cropped)
            val scale = maxOf(w.toFloat() / decoded.width, h.toFloat() / decoded.height).coerceAtMost(1f)
            val small = if (scale < 1f) Bitmap.createScaledBitmap(decoded, (decoded.width * scale).toInt().coerceAtLeast(1), (decoded.height * scale).toInt().coerceAtLeast(1), true) else decoded
            // (a picture with see-through parts gets white behind them: Stremio's avatars are on white)
            val flat = Bitmap.createBitmap(small.width, small.height, Bitmap.Config.ARGB_8888).also { b ->
                android.graphics.Canvas(b).apply { drawColor(android.graphics.Color.WHITE); drawBitmap(small, 0f, 0f, null) }
            }
            val out = file(context, url, w, h)
            out.parentFile?.mkdirs()
            val tmp = java.io.File(out.parentFile, out.name + ".part")
            tmp.outputStream().use { flat.compress(Bitmap.CompressFormat.JPEG, 85, it) }
            if (!tmp.renameTo(out)) { tmp.delete(); return@runCatching null }
            mem[key(url, w, h)] = out
            prune(out.parentFile)
            out
        }.getOrNull()
    }
}

private val veraAvatarBitmaps = android.util.LruCache<String, Bitmap>(24)

/** A picture: the phone's small copy when it has one (and keeps one when it hasn't), else the address itself */
@Composable
internal fun rememberPicture(url: String, w: Int, h: Int): Any {
    val context = LocalContext.current
    val initial = remember(url, w, h) { VeraPics.cached(url, w, h) }
    var model by remember(url, w, h) { mutableStateOf<Any>(initial ?: url) }
    LaunchedEffect(url, w, h) {
        if (initial != null) return@LaunchedEffect
        VeraPics.findOrKeep(context, url, w, h)?.let { model = it }
    }
    return model
}

/** A picture picked in the chooser: a character, an illustration, a photo, or an emoji/initials on a colour */
internal sealed class Pick {
    data class Image(val url: String) : Pick()
    data class Photo(val data: String) : Pick()
    data class Tile(val colour: String, val icon: String?) : Pick()
}

/** A profile's picture in a circle (Profile, the tab bar, Home's top bar: vera/android/VeraMe.kt) */
@Composable
internal fun VeraRoundPicture(name: String, colour: String?, icon: String?, image: String?, size: Dp) {
    Box(Modifier.size(size).clip(CircleShape)) { Avatar(name, colour, icon, image, size) }
}

/** A profile's picture: a character, illustration or photo over their colour and first letter (which shows while it loads, or if it can't) */
@Composable
internal fun Avatar(
    name: String,
    colour: String?,
    icon: String?,
    image: String?,
    size: Dp,
    shape: Shape = RoundedCornerShape(VeraRadius.avatar(size)),
    letter: TextStyle = TextStyle(fontWeight = FontWeight.Black, fontSize = (size.value * 0.45f).sp),
) {
    // (a picture still loading shows the colour alone; the initial only without one, or when it fails)
    var failed by remember(image) { mutableStateOf(false) }
    // (a picture loading sits on a dark tile, not their colour: Stremio's avatars are big pictures, and the
    // colour flashed for a moment at every start)
    val loading = image != null && !failed
    val bg = if (loading) VeraTokens.Placeholder else hex(colour) ?: Dx.Accent
    Box(Modifier.size(size).clip(shape).background(bg), contentAlignment = Alignment.Center) {
        if (icon != null && image == null) Text(icon, fontSize = (size.value * 0.55f).sp)
        else if (image == null || failed) Text(name.take(1).uppercase(), color = VeraTokens.onColour(bg), style = LocalTextStyle.current.merge(letter))
        when {
            image == null -> {}
            image.startsWith("data:image/") -> {
                val cached = remember(image) { veraAvatarBitmaps.get(image) }
                val decoded by androidx.compose.runtime.produceState<Pair<Bitmap?, Boolean>>(cached to (cached != null), image) {
                    if (cached != null) {
                        value = cached to true
                        return@produceState
                    }
                    val got = withContext(kotlinx.coroutines.Dispatchers.Default) {
                        runCatching {
                            Base64.decode(image.substringAfter(","), Base64.DEFAULT).let { BitmapFactory.decodeByteArray(it, 0, it.size) }
                        }.getOrNull()
                    }
                    if (got != null) veraAvatarBitmaps.put(image, got)
                    value = got to true
                }
                val bmp = decoded.first
                if (bmp != null) Image(bmp.asImageBitmap(), contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.fillMaxSize())
                else if (decoded.second) LaunchedEffect(image) { failed = true }
            }
            else -> {
                // (decoded at the tile's size: Stremio's avatars are up to 900 KB pictures)
                val context = LocalContext.current
                val px = with(androidx.compose.ui.platform.LocalDensity.current) { size.roundToPx() }
                val picture = rememberPicture(image, px, px)
                val request = remember(picture, px) { coil3.request.ImageRequest.Builder(context).data(picture).size(px, px).build() }
                coil3.compose.AsyncImage(model = request, contentDescription = null, contentScale = ContentScale.Crop, alignment = Alignment.TopCenter, modifier = Modifier.fillMaxSize(), onError = {
                    if (picture is java.io.File) VeraPics.evict(image, px, px)
                    failed = true
                })
            }
        }
    }
}

@Composable
internal fun Pill(text: String, icon: androidx.compose.ui.graphics.vector.ImageVector?, onClick: () -> Unit) {
    Row(
        Modifier.veraPress(0.95f).clip(VeraRadius.Pill).background(VeraTokens.Surface3).clickable(onClick = onClick).padding(horizontal = VeraSpace.lg, vertical = VeraSpace.sm),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (icon != null) { Icon(icon, contentDescription = null, tint = Dx.Text, modifier = Modifier.size(16.dp)); Spacer(Modifier.width(VeraSpace.sm)) }
        Text(text, color = Dx.Text, style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold)
    }
}

/** A full-screen dialog drawn under the status and navigation bars too (its content keeps clear of them) */
@Composable
internal fun EdgeToEdge() {
    val window = (androidx.compose.ui.platform.LocalView.current.parent as? androidx.compose.ui.window.DialogWindowProvider)?.window
    androidx.compose.runtime.SideEffect {
        window ?: return@SideEffect
        window.setLayout(android.view.ViewGroup.LayoutParams.MATCH_PARENT, android.view.ViewGroup.LayoutParams.MATCH_PARENT)
        androidx.core.view.WindowCompat.setDecorFitsSystemWindows(window, false)
        window.addFlags(android.view.WindowManager.LayoutParams.FLAG_DRAWS_SYSTEM_BAR_BACKGROUNDS)
        @Suppress("DEPRECATION")
        window.statusBarColor = android.graphics.Color.TRANSPARENT
        @Suppress("DEPRECATION")
        window.navigationBarColor = android.graphics.Color.TRANSPARENT
        if (Build.VERSION.SDK_INT >= 28) window.attributes = window.attributes.apply { layoutInDisplayCutoutMode = android.view.WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
        // (the window over the whole screen, the bars' places too: from Android 12 Compose's edge-to-edge dialog is a
        // floating window, which Android fits between the bars, so a strip of the screen behind showed under the
        // time once the phone kept its status bar. Below that its theme already lays it out over the whole screen.)
        if (Build.VERSION.SDK_INT >= 30) window.attributes = window.attributes.apply { setFitInsetsTypes(0); setFitInsetsSides(0) }
    }
}
