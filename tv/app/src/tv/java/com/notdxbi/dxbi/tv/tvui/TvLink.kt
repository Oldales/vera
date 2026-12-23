package com.notdxbi.dxbi.tv.tvui

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import com.notdxbi.dxbi.tv.phone.text
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.suspendCancellableCoroutine
import okhttp3.Call
import okhttp3.Callback
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import kotlin.coroutines.resume
import kotlin.coroutines.resumeWithException

/** A sign-in code from Stremio: [code] to read, [link] for the phone's camera. */
data class TvLinkCode(val code: String, val link: String)

/** Signing in with a code. Each answer is about the code numbered [gen]: a late one about an older code does nothing. */
sealed interface TvLink {
    val gen: Int

    data class Asking(override val gen: Int) : TvLink
    data class Showing(override val gen: Int, val code: TvLinkCode) : TvLink
    /** The phone said yes: Vera is signing in with [key]. */
    data class Entering(override val gen: Int, val key: String) : TvLink {
        override fun toString() = "Entering(gen=$gen)"
    }
    data class Failed(override val gen: Int) : TvLink

    sealed interface Told {
        data class Code(val gen: Int, val code: TvLinkCode) : Told
        data class NoCode(val gen: Int) : Told
        data class Waiting(val gen: Int) : Told
        data class Yes(val gen: Int, val key: String) : Told {
            override fun toString() = "Yes(gen=$gen)"
        }
        data class Expired(val gen: Int) : Told
        data class Refused(val gen: Int) : Told
        /** "New code" */
        data object Fresh : Told
    }

    /** vera/proofs/TvNavSpec.lean, `link` */
    fun next(told: Told): TvLink = when (told) {
        is Told.Code -> if (this == Asking(told.gen)) Showing(told.gen, told.code) else this
        is Told.NoCode -> if (this == Asking(told.gen)) Failed(told.gen) else this
        is Told.Waiting -> this
        is Told.Yes -> if (this is Showing && gen == told.gen) Entering(gen, told.key) else this
        is Told.Expired -> if (this is Showing && gen == told.gen) Asking(gen + 1) else this
        is Told.Refused -> if (this is Entering && gen == told.gen) Asking(gen + 1) else this
        Told.Fresh -> if (this is Entering) this else Asking(gen + 1)
    }
}

/** Stremio's link service (stremio-core's LinkRequest): it makes a code, and says when a phone has signed in with it. */
object TvLinkApi {
    private const val API = "https://link.stremio.com/api/v2"
    const val POLL_MS = 5_000L
    const val LIFE_MS = 5 * 60_000L

    /** A new code, or null when Stremio gave none. */
    suspend fun create(): TvLinkCode? = get("$API/create?type=Create")?.let { (http, raw) -> linkCode(http, raw) }

    /** What Stremio says about the code numbered [gen]. */
    suspend fun read(gen: Int, code: TvLinkCode): TvLink.Told =
        get("$API/read?type=Read&code=${java.net.URLEncoder.encode(code.code, "UTF-8")}")
            ?.let { (http, raw) -> linkAnswer(gen, http, raw) } ?: TvLink.Told.Waiting(gen)

    private suspend fun get(url: String): Pair<Int, String>? = try {
        val request = Request.Builder().url(url).header("Accept", "application/json").build()
        VeraHttp.client.newCall(request).answer()
    } catch (e: CancellationException) {
        throw e
    } catch (_: IOException) {
        null
    }

    /** (cancelled with its coroutine, so a screen left behind asks nothing more) */
    private suspend fun Call.answer(): Pair<Int, String> = suspendCancellableCoroutine { waiting ->
        waiting.invokeOnCancellation { cancel() }
        enqueue(object : Callback {
            override fun onFailure(call: Call, e: IOException) {
                if (waiting.isActive) waiting.resumeWithException(e)
            }

            override fun onResponse(call: Call, response: Response) {
                val read = try {
                    response.use { it.code to it.body?.string().orEmpty() }
                } catch (e: IOException) {
                    return onFailure(call, e)
                }
                waiting.resume(read)
            }
        })
    }
}

internal fun linkCode(http: Int, raw: String): TvLinkCode? {
    if (http !in 200..299) return null
    val said = json(raw)?.optJSONObject("result") ?: return null
    val code = said.text("code") ?: return null
    return TvLinkCode(code, said.text("link") ?: "https://link.stremio.com/$code")
}

/** 101: nobody has signed in with it yet. 102, or a code Stremio doesn't know: it's over. A failed ask is asked again. */
internal fun linkAnswer(gen: Int, http: Int, raw: String): TvLink.Told {
    if (http == 404 || http == 410) return TvLink.Told.Expired(gen)
    if (http !in 200..299) return TvLink.Told.Waiting(gen)
    val said = json(raw) ?: return TvLink.Told.Waiting(gen)
    val error = said.optJSONObject("error")
    if (error != null) {
        val text = error.text("message").orEmpty()
        val over = error.optInt("code") == 102 || text.contains("expired", true) || text.contains("not found", true)
        return if (over && error.optInt("code") != 101) TvLink.Told.Expired(gen) else TvLink.Told.Waiting(gen)
    }
    return said.optJSONObject("result")?.text("authKey")?.let { TvLink.Told.Yes(gen, it) } ?: TvLink.Told.Waiting(gen)
}

private fun json(raw: String): JSONObject? = runCatching { JSONObject(raw) }.getOrNull()
