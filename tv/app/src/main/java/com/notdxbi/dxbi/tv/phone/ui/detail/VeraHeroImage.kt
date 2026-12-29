package com.notdxbi.dxbi.tv.phone.ui.detail

import android.content.Context
import android.graphics.Bitmap
import android.util.Base64
import coil3.BitmapImage
import coil3.SingletonImageLoader
import coil3.request.CachePolicy
import coil3.request.ImageRequest
import coil3.request.SuccessResult
import coil3.request.allowHardware
import coil3.size.Size
import coil3.transform.Transformation
import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.net.CoalescedCache
import com.notdxbi.dxbi.tv.phone.net.CoalescingMode
import com.notdxbi.dxbi.tv.phone.net.VeraDiskCache
import com.notdxbi.dxbi.tv.phone.net.veraPluginSettings
import com.notdxbi.dxbi.tv.phone.ui.veraGridPoster
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import kotlinx.coroutines.withTimeoutOrNull
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.util.concurrent.ConcurrentHashMap

/**
 * The title page's hero: About's first textless poster that isn't the card's own artwork (VeraHeroSimilarity.kt),
 * so the page shows another picture than the one tapped. All of them the same artwork: the best one anyway.
 * Chosen while the card is on screen (VeraTitlePrefetch.kt) or as the page opens, and kept in memory. A tap starts both
 * at almost the same time: they share one comparison and one download.
 */
internal object VeraHeroPick {
    private const val MAX = 300
    private const val DISK_TTL_MS = 30L * 86_400_000L
    private val chosen = CoalescedCache<String, String>(MAX, mode = CoalescingMode.REF_COUNTED)
    /** The posters downloaded this session (Coil keeps them on disk) */
    private val fetched = CoalescedCache<String, Boolean>(MAX, mode = CoalescingMode.REF_COUNTED)
    @Volatile private var disk: VeraDiskCache? = null
    @Volatile private var appContext: Context? = null
    private val ioScope = CoroutineScope(SupervisorJob() + Dispatchers.IO)

    private fun disk(context: Context): VeraDiskCache {
        val app = context.applicationContext
        appContext = app
        return disk ?: synchronized(this) {
            disk ?: VeraDiskCache(File(app.cacheDir, "vera-hero-picks"), maxEntries = 500).also { disk = it }
        }
    }

    // (the card at grid size, as Search, the rows and the prefetch have it: the banner's w1280 poster is the same)
    fun key(type: String, id: String, card: String?) = "$type:$id|${veraGridPoster(card).orEmpty()}"

    fun cached(key: String): String? = chosen.get(key)

    /** (what's being compared or downloaded goes on: a page may be waiting for it) */
    fun clear(context: Context? = null) {
        chosen.clear(cancelInFlight = false)
        fetched.clear(cancelInFlight = false)
        val ctx = context?.applicationContext ?: appContext
        val existing = disk
        if (existing != null) {
            ioScope.launch { runCatching { existing.clear() } }
        } else if (ctx != null) {
            ioScope.launch { runCatching { disk(ctx).clear() } }
        }
    }

    private class Pick(val url: String?, val decided: Boolean)

    suspend fun choose(
        context: Context,
        key: String,
        card: String?,
        candidates: List<VeraHeroCandidate>,
        provisional: Boolean = false,
    ): String? {
        if (candidates.isEmpty()) return null
        cached(key)?.let { c ->
            if (candidates.any { it.url == c }) return c
            if (!provisional) chosen.remove(key)
        }
        val diskKey = "pick:$key"
        val saved = withContext(Dispatchers.IO) { disk(context).getString(diskKey) }
        if (saved != null && candidates.any { it.url == saved }) {
            chosen.put(key, saved)
            return saved
        }
        return chosen.getOrFetchMapped(
            key,
            flightKey = Triple(key, candidates.map { it.url }, provisional),
            fromCached = { Pick(it, true) },
            extractCacheValue = { p -> p.url?.takeIf { p.decided } },
        ) {
            compare(context, card, candidates, provisional).also { p ->
                val url = p.url
                if (p.decided && url != null && (!provisional || chosen.get(key) == null)) {
                    withContext(Dispatchers.IO) { disk(context).put(diskKey, url, DISK_TTL_MS) }
                }
            }
        }.url
    }

    /**
     * [choose], and the chosen poster downloaded: ready to be shown. [ahead]: the likeliest one is already downloaded
     * while they're compared (thrown away when another one is chosen, so not on mobile data). [onLost]: the chosen one
     * didn't come, so whoever shows it goes on to the next without waiting for it a second time.
     */
    suspend fun ready(
        context: Context,
        key: String,
        card: String?,
        candidates: List<VeraHeroCandidate>,
        ahead: Boolean,
        provisional: Boolean = false,
        onLost: (String) -> Unit = {},
    ): String? = coroutineScope {
        val likeliest = veraFirstDistinctHeroCandidate(card, candidates)?.url?.takeIf { ahead && cached(key) == null }
        val early = likeliest?.let { launch { fetch(context, it) } }
        val pick = choose(context, key, card, candidates, provisional = provisional)
        if (pick != likeliest) early?.cancel()
        if (pick != null && !fetch(context, pick)) onLost(pick)
        pick
    }

    /**
     * Interactive variant for an already-open detail page ([VeraFilmPage]): speculatively warms the likeliest distinct
     * candidate while comparing when [ahead] is true, but hands a non-speculated [pick] straight to Compose's
     * `AsyncImage` instead of blocking on a redundant 96px download+decode pass before full-res display decoding.
     */
    suspend fun chooseForDisplay(
        context: Context,
        key: String,
        card: String?,
        candidates: List<VeraHeroCandidate>,
        ahead: Boolean,
        provisional: Boolean = false,
        onLost: (String) -> Unit = {},
    ): String? = coroutineScope {
        val likeliest = veraFirstDistinctHeroCandidate(card, candidates)?.url?.takeIf { ahead && cached(key) == null }
        val early = likeliest?.let { async { fetch(context, it) } }
        val pick = choose(context, key, card, candidates, provisional = provisional)
        if (pick != likeliest) {
            early?.cancel()
        } else if (pick != null && early != null && !early.await()) {
            onLost(pick)
        }
        pick
    }

    /** Downloads [url] to Coil's disk cache; false when it didn't come (not remembered: the next one to ask tries again) */
    suspend fun fetch(context: Context, url: String): Boolean = fetched.getOrFetch(url, shouldCache = { it }) {
        SingletonImageLoader.get(context).execute(
            ImageRequest.Builder(context).data(url).size(96).memoryCachePolicy(CachePolicy.DISABLED).build(),
        ) is SuccessResult
    }

    private suspend fun compare(
        context: Context,
        card: String?,
        candidates: List<VeraHeroCandidate>,
        provisional: Boolean = false,
    ): Pick {
        // (kept only when it was really decided: a picture that didn't load, on a bad connection, leaves the choice
        // to be made again next time instead of keeping the fallback for the session)
        var decided = true
        val normCard = veraGridPoster(card) ?: card
        val distinct = if (normCard == null) candidates else candidates.filterNot { veraSameTmdbImage(normCard, it.url) }
        if (provisional && (normCard == null || distinct.isEmpty())) {
            // Provisional (wide-TMDB-only while TVDB loads): never fall back to an unverified poster.
            return Pick(null, decided = false)
        }
        val pick: String? = if (!provisional && (normCard == null || candidates.size == 1 || distinct.isEmpty())) candidates.first().url
        else coroutineScope {
            val cardDeferred = async { signatureOf(context, normCard!!) }
            val eagerCount = minOf(3, distinct.size)
            val eagerDeferred = distinct.take(eagerCount).map { c -> async { signatureOf(context, c.thumb) } }
            val cardSig = cardDeferred.await()
            if (cardSig == null) {
                eagerDeferred.forEach { it.cancel() }
                decided = false
                if (provisional) null else distinct.first().url
            } else {
                var chosenUrl: String? = null
                for (i in 0 until eagerCount) {
                    val sig = eagerDeferred[i].await()
                    if (sig == null) decided = false
                    if (sig != null && !VeraHeroSimilarity.sameArt(cardSig, sig)) {
                        chosenUrl = distinct[i].url
                        for (j in i + 1 until eagerCount) eagerDeferred[j].cancel()
                        break
                    }
                }
                if (chosenUrl == null && distinct.size > eagerCount) {
                    for (i in eagerCount until distinct.size) {
                        val sig = signatureOf(context, distinct[i].thumb)
                        if (sig == null) decided = false
                        if (sig != null && !VeraHeroSimilarity.sameArt(cardSig, sig)) {
                            chosenUrl = distinct[i].url
                            break
                        }
                    }
                }
                val choice = veraResolveHeroChoice(
                    firstDistinctUrl = chosenUrl,
                    fallbackUrl = candidates.first().url,
                    allPriorCompared = decided,
                    provisional = provisional,
                )
                decided = choice.decided
                choice.url
            }
        }
        return Pick(pick, decided && pick != null)
    }

    private suspend fun signatureOf(context: Context, url: String): FloatArray? = try {
        withTimeoutOrNull(4_000) {
            val r = SingletonImageLoader.get(context).execute(
                ImageRequest.Builder(context).data(url).size(80, 120).allowHardware(false)
                    .memoryCachePolicy(CachePolicy.DISABLED).build(),
            )
            val bmp = (r.image as? BitmapImage)?.bitmap ?: return@withTimeoutOrNull null
            withContext(Dispatchers.Default) {
                val px = IntArray(bmp.width * bmp.height)
                bmp.getPixels(px, 0, bmp.width, 0, 0, bmp.width, bmp.height)
                VeraHeroSimilarity.signature(px, bmp.width, bmp.height)
            }
        }
    } catch (ce: CancellationException) {
        throw ce
    } catch (_: Exception) {
        null
    }
}

/**
 * Where the faces are on the title page's tall hero poster (REV 118), so its crop keeps them in view above the logo
 * (veraHeroBias in VeraHero.kt). Jev is shown the poster and asked two questions together: a box around the main
 * character's face, and whether there's a face at all (a box always comes back, face or not). Asked once per poster,
 * while its card is on screen (VeraTitlePrefetch.kt) or as the page opens, with the account's OpenRouter key; the
 * answer is kept on disk for half a year. No key, or no answer: the hero keeps its usual crop.
 */
internal object VeraHeroFrame {
    private const val MODEL = "typesafe/jev-1.14"
    private const val TTL_MS = 180L * 86_400_000L
    // (Jev takes images 256 to 1,568 px a side: the poster at this width is plenty to find a face)
    private const val SIDE = 384
    private const val MEMORY_MAX = 300

    // (a poster's answer: a face, or none found; absent: not asked yet)
    private val memory = object : LinkedHashMap<String, Result<VeraHeroFace?>>(64, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, Result<VeraHeroFace?>>?) = size > MEMORY_MAX
    }
    private val asking = ConcurrentHashMap<String, CompletableDeferred<VeraHeroFace?>>()
    @Volatile private var disk: VeraDiskCache? = null

    private val TMDB_IMG_PREFIX_RE = Regex("^https://image\\.tmdb\\.org/t/p/[a-z0-9]+/")

    // (the same poster at any of TMDB's sizes is one answer)
    private fun key(url: String) = url.replace(TMDB_IMG_PREFIX_RE, "tmdb:")

    private fun disk(context: Context): VeraDiskCache =
        disk ?: synchronized(this) {
            disk ?: VeraDiskCache(File(context.applicationContext.cacheDir, "vera-hero-frames"), maxEntries = 800).also { disk = it }
        }

    /** What's known for [url] in memory: Result(face or null), or null when not asked yet */
    fun known(url: String): Result<VeraHeroFace?>? = synchronized(memory) { memory[key(url)] }

    fun clear() = synchronized(memory) { memory.clear() }

    /** The faces on [url], asking Jev if no one has yet: null when there's none, no key, or no answer */
    suspend fun face(context: Context, url: String): VeraHeroFace? {
        known(url)?.let { return it.getOrNull() }
        val k = key(url)
        val saved = withContext(Dispatchers.IO) { disk(context).getJsonObject("face:$k") }
        if (saved != null) {
            val f = if (saved.optBoolean("none")) null
            else VeraHeroFace(saved.optDouble("top").toFloat(), saved.optDouble("bottom").toFloat())
            synchronized(memory) { memory[k] = Result.success(f) }
            return f
        }
        val mine = CompletableDeferred<VeraHeroFace?>()
        val other = asking.putIfAbsent(k, mine)
        if (other != null) return other.await()
        try {
            val answer = ask(context, url)
            if (answer != null) {
                val f = answer.getOrNull()
                synchronized(memory) { memory[k] = answer }
                val o = if (f == null) JSONObject().put("none", true) else JSONObject().put("top", f.top.toDouble()).put("bottom", f.bottom.toDouble())
                withContext(Dispatchers.IO) { disk(context).put("face:$k", o, TTL_MS) }
            }
            val f = answer?.getOrNull()
            mine.complete(f)
            return f
        } catch (ce: CancellationException) {
            mine.complete(null)
            throw ce
        } catch (_: Exception) {
            mine.complete(null)
            return null
        } finally {
            asking.remove(k, mine)
        }
    }

    private suspend fun ask(context: Context, url: String): Result<VeraHeroFace?>? {
        val key = withContext(Dispatchers.IO) { veraPluginSettings(context).veraOpenRouterKey }.trim()
        if (key.isEmpty()) return null
        val image = jpeg(context, url) ?: return null
        val body = JSONObject()
            .put("model", MODEL)
            .put("state", JSONArray().put(JSONObject().put("type", "image_url").put("image_url", JSONObject().put("url", image))))
            .put(
                "questions",
                JSONObject()
                    .put("face", JSONObject().put("type", "box").put("instructions", "the main character's face"))
                    .put("hasFace", JSONObject().put("type", "noul").put("instructions", "This poster shows at least one person's or character's face.")),
            )
        val resp = withContext(Dispatchers.IO) {
            VeraHttp.postJson(
                url = "https://openrouter.ai/api/alpha/decisions",
                jsonBody = body.toString(),
                headers = mapOf("Authorization" to "Bearer $key", "HTTP-Referer" to "https://github.com/Oldales/vera", "X-Title" to "Vera"),
                timeoutMs = 8_000,
            )
        } ?: return null
        if (resp.code != 200) return null
        val answers = runCatching { JSONObject(resp.body).optJSONObject("answers") }.getOrNull()
        return veraHeroFaceFrom(answers)
    }

    /** The poster as Jev takes it: a JPEG data URL, at most [SIDE] px wide */
    private suspend fun jpeg(context: Context, url: String): String? = withTimeoutOrNull(8_000) {
        val r = SingletonImageLoader.get(context).execute(
            ImageRequest.Builder(context).data(url).size(SIDE, SIDE * 2).allowHardware(false)
                .memoryCachePolicy(CachePolicy.DISABLED).build(),
        )
        val bmp = (r.image as? BitmapImage)?.bitmap ?: return@withTimeoutOrNull null
        if (bmp.width < 256 || bmp.height < 256) return@withTimeoutOrNull null
        withContext(Dispatchers.Default) {
            val out = ByteArrayOutputStream()
            if (!bmp.compress(Bitmap.CompressFormat.JPEG, 85, out)) return@withContext null
            "data:image/jpeg;base64," + Base64.encodeToString(out.toByteArray(), Base64.NO_WRAP)
        }
    }
}

/**
 * The title page's logo without the clear space around it. Cinemeta's logos (fanart.tv's, from images.metahub.space)
 * sit in the middle of an 800 × 310 canvas, often a quarter of its height clear above and below. Trimmed, the logo
 * rests on the line under it (VeraFilmPage.kt), instead of floating at the same height whatever its box.
 */
internal object VeraLogoTrim : Transformation() {
    override val cacheKey: String = "veraLogoTrim"

    override suspend fun transform(input: Bitmap, size: Size): Bitmap {
        val w = input.width
        val h = input.height
        if (w <= 0 || h <= 0 || !input.hasAlpha()) return input
        val row = IntArray(w)
        val b = veraInkBoundsByRow(w, h) { y ->
            input.getPixels(row, 0, w, 0, y, w, 1)
            row
        } ?: return input
        if (b[0] == 0 && b[1] == 0 && b[2] == w && b[3] == h) return input
        return Bitmap.createBitmap(input, b[0], b[1], b[2] - b[0], b[3] - b[1])
    }
}
