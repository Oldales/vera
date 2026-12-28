package com.notdxbi.dxbi.tv.playback

import com.notdxbi.dxbi.tv.phone.VeraMediaDestination
import com.notdxbi.dxbi.tv.phone.VeraPlayAnswer
import okhttp3.HttpUrl.Companion.toHttpUrlOrNull
import okhttp3.Interceptor
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException

/** A network interceptor sees the actual request at each hop, including Media3 seeks and playlist parts. */
class VeraMediaGuard(stream: JSONObject) : Interceptor {
    private val policy = VeraMediaDestination(stream.optString("veraAdultTitle"), stream.opt("veraAdultAllowed") == true)

    fun permits(url: String?): Boolean = url?.toHttpUrlOrNull()?.let { policy.permits(it.encodedPath) } ?: true

    fun permits(stream: JSONObject): Boolean = permits(stream.optString("url")) && permits(stream.optString("resolvedUrl"))

    class Blocked : IOException(VeraPlayAnswer.DENIED_MESSAGE)

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        if (!policy.permits(request.url.encodedPath)) throw Blocked()
        val response = chain.proceed(request)
        if (response.headers("Content-Disposition").any { !policy.permits(it) }) {
            response.close()
            throw Blocked()
        }
        return response
    }
}
