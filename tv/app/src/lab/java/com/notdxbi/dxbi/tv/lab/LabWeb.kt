package com.notdxbi.dxbi.tv.lab

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.Typeface
import android.text.Layout
import android.text.StaticLayout
import android.text.TextPaint
import android.util.Log
import com.notdxbi.dxbi.tv.lab.LabData.Companion.list
import com.notdxbi.dxbi.tv.playback.CONN_EPOCH_HEADER
import okhttp3.HttpUrl
import okhttp3.HttpUrl.Companion.toHttpUrl
import okhttp3.Interceptor
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.Protocol
import okhttp3.Request
import okhttp3.Response
import okhttp3.ResponseBody
import okhttp3.ResponseBody.Companion.toResponseBody
import okio.Buffer
import okio.BufferedSource
import okio.Source
import okio.Timeout
import okio.buffer
import org.json.JSONArray
import org.json.JSONObject
import java.io.ByteArrayOutputStream

/** The internet, made up: one addon with the fixture's rows and titles, plain drawn pictures and a drawn video. Nothing leaves the phone. */
class LabWeb(private val file: (String) -> ByteArray, private val data: () -> LabData) : Interceptor {

    override fun intercept(chain: Interceptor.Chain): Response {
        val request = chain.request()
        val url = request.url
        if (url.host == HOST && url.pathSegments.first() == "file") return part(request, file(url.pathSegments.last()))
        if (url.host == HOST && url.pathSegments.first() == "slow") {
            // (on the first network, 0, which a real socket says itself: the player measures nothing of an answer without it)
            return Response.Builder().request(request).protocol(Protocol.HTTP_1_1).code(200).message("OK").header(CONN_EPOCH_HEADER, "0").body(SlowVideo()).build()
        }
        // (a picture of someone else's, as a trailer's: the file names a drawn one for its address)
        val at = (data().web.answer(url.toString()) as? String)?.toHttpUrl() ?: url
        val drawn = when {
            at.encodedPath.startsWith("/drawn/") -> at.pathSegments[1] to at.pathSegments[2].removeSuffix(".png")
            url.host == "image.tmdb.org" -> LabTmdb.drawnAt(url.pathSegments.last())
            // (a title's pictures by its id: /poster/large/tt1/img, and an episode's: /tt1/1/8/w780.jpg)
            url.host == "images.metahub.space" -> nameOf(url.pathSegments[2])?.let { (if (url.pathSegments[0] == "background") "wide" else url.pathSegments[0]) to it }
            url.host == "episodes.metahub.space" -> nameOf(url.pathSegments[0])?.let { "wide" to "$it ${url.pathSegments[1]} ${url.pathSegments[2]}" }
            else -> null
        }
        val picture = drawn?.let { (kind, name) -> draw(kind, name) }
        val text = if (picture == null) text(url) else null
        // (an address the file gives a number has nothing for these titles, as the real one would say)
        if (picture == null && text == null && data().web.answer(url.toString()) !is Int) Log.w("VeraLab", "no web answer: ${request.method} $url")
        val body = picture?.toResponseBody("image/png".toMediaType()) ?: (text ?: "{}").toResponseBody("application/json".toMediaType())
        val found = picture != null || text != null
        return Response.Builder().request(request).protocol(Protocol.HTTP_1_1)
            .code(if (found) 200 else 404).message(if (found) "OK" else "Not Found").body(body).build()
    }

    private fun nameOf(id: String): String? =
        (data().title(id) ?: data().stats?.optJSONObject("story").list("titles").firstOrNull { it.optString("id") == id })?.optString("name")

    /** A file as a server gives it to a player: from where it's asked */
    private fun part(request: Request, file: ByteArray): Response {
        val from = request.header("Range")?.removePrefix("bytes=")?.substringBefore('-')?.toIntOrNull()
        val to = request.header("Range")?.substringAfter('-')?.toIntOrNull()?.coerceAtMost(file.size - 1) ?: (file.size - 1)
        val type = when {
            request.url.encodedPath.endsWith(".mp4") -> "video/mp4"
            request.url.encodedPath.endsWith(".mkv") -> "video/x-matroska"
            else -> "text/vtt"
        }.toMediaType()
        val answer = Response.Builder().request(request).protocol(Protocol.HTTP_1_1).header("Accept-Ranges", "bytes")
        if (from == null) return answer.code(200).message("OK").body(file.toResponseBody(type)).build()
        return answer.code(206).message("Partial Content").header("Content-Range", "bytes $from-$to/${file.size}")
            .body(file.copyOfRange(from, to + 1).toResponseBody(type)).build()
    }

    /**
     * A video on a slow line, about 2 Mbit/s: its start says that 20 MB come before the first picture, so it goes on loading.
     * They have the name of a part Media3 reads whole ("mvhd"): it jumps over one it does not know, and nothing would come in.
     */
    private class SlowVideo : ResponseBody() {
        private val head = Buffer().writeInt(16).writeUtf8("ftypisom").writeInt(0).writeInt(SIZE - 16).writeUtf8("moov").writeInt(SIZE - 24).writeUtf8("mvhd")
        private var left = SIZE.toLong()
        private val source = object : Source {
            override fun read(sink: Buffer, byteCount: Long): Long {
                if (left <= 0L) return -1L
                Thread.sleep(40)
                val n = minOf(byteCount, 10_000L, left)
                if (head.size > 0L) head.read(sink, minOf(n, head.size)).also { left -= it; return it }
                sink.write(ByteArray(n.toInt()))
                left -= n
                return n
            }
            override fun timeout() = Timeout.NONE
            override fun close() = Unit
        }.buffer()

        override fun contentType() = "video/mp4".toMediaType()
        override fun contentLength() = SIZE.toLong()
        override fun source(): BufferedSource = source

        private companion object { const val SIZE = 20_000_000 }
    }

    private fun text(url: HttpUrl): String? {
        val data = data()
        val address = url.toString()
        data.web.answer(address)?.let { return if (it is Int) null else it.toString() }
        val path = url.pathSegments
        if (url.host == "api.themoviedb.org") return LabTmdb(data).answer(path.drop(1), url.queryParameter("query").orEmpty())?.toString()
        if ("manifest.json" in path) return addon(data).getJSONObject("manifest").toString()
        // (.../meta/series/tt1.json, whichever addon is asked)
        val meta = path.indexOf("meta")
        if (meta >= 0 && path.size > meta + 2) return data.title(path[meta + 2].removeSuffix(".json"))?.let { JSONObject().put("meta", asMeta(it)).toString() }
        val catalog = path.indexOf("catalog")
        if (url.host == HOST && catalog >= 0 && path.size > catalog + 2) return catalog(data, path[catalog + 1], path[catalog + 2].removeSuffix(".json"), path.getOrNull(catalog + 3))
        return null
    }

    private fun JSONObject.answer(address: String): Any? = keys().asSequence().filter(address::startsWith).maxByOrNull { it.length }?.let(::get)

    private fun catalog(data: LabData, type: String, id: String, extra: String?): String {
        val words = extra?.takeIf { it.startsWith("search=") }?.removePrefix("search=")?.removeSuffix(".json")
        val items = when {
            words != null -> data.titles(type).filter { it.optString("name").contains(words, ignoreCase = true) }
            // (one page of each: "skip" is past its end)
            extra?.contains("skip=") == true -> emptyList()
            else -> data.rows.firstOrNull { it.optString("type") == type && it.optString("key") == id }.list("items")
        }
        return JSONObject().put("metas", JSONArray(items.map { asMeta(data.title(it.optString("id")) ?: it) })).toString()
    }

    companion object {
        private const val HOST = "lab.invalid"

        fun addon(data: LabData): JSONObject {
            val catalogs = JSONArray()
            for (row in data.rows) {
                val extra = JSONArray()
                    .put(JSONObject().put("name", "search"))
                    .put(JSONObject().put("name", "genre").put("options", JSONArray(listOf("Adventure", "Comedy", "Drama", "Mystery"))))
                    .put(JSONObject().put("name", "skip"))
                catalogs.put(JSONObject().put("id", row.optString("key")).put("type", row.optString("type")).put("name", row.optString("name")).put("extra", extra))
            }
            val manifest = JSONObject().put("id", "fixture").put("name", "First Addon").put("version", "1.0.0")
                .put("types", JSONArray(listOf("movie", "series"))).put("resources", JSONArray(listOf("catalog", "meta", "stream"))).put("catalogs", catalogs)
            return JSONObject().put("transportUrl", LabData.ADDON).put("manifest", manifest)
        }

        /** A title as an addon says it: the fixture has it as the page does */
        private fun asMeta(title: JSONObject): JSONObject {
            val meta = JSONObject(title.toString())
            meta.put("releaseInfo", title.optString("year"))
            if (!meta.has("imdbRating")) meta.put("imdbRating", title.optString("imdb", "7.4"))
            meta.put("director", title.optJSONArray("directors") ?: JSONArray())
            return meta
        }

        /** The iPhone draws the same ones (Fixture.swift): the same name has the same colour in both apps */
        private fun draw(kind: String, name: String): ByteArray {
            val logo = kind == "logo"
            val (width, height) = when (kind) {
                "logo" -> 640 to 200
                "wide" -> 1280 to 720
                "face" -> 400 to 400
                else -> 400 to 600
            }
            val bitmap = Bitmap.createBitmap(width, height, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bitmap)
            if (!logo) {
                val hue = name.toByteArray().fold(0) { sum, byte -> (sum * 31 + (byte.toInt() and 0xff)) % 360 }.toFloat()
                canvas.drawColor(Color.HSVToColor(floatArrayOf(hue, 0.45f, 0.45f)))
                val round = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.HSVToColor(floatArrayOf(hue, 0.5f, 0.62f)) }
                canvas.drawOval(width * 0.45f, height * 0.08f, width * 1.15f, height * 0.08f + width * 0.7f, round)
            }
            if (kind != "wide" && kind != "face" && kind != "art") {
                val pen = TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
                    color = Color.WHITE
                    typeface = Typeface.create(Typeface.DEFAULT, Typeface.BOLD)
                    textSize = if (logo) 76f else width / 9f
                }
                val words = StaticLayout.Builder.obtain(name, 0, name.length, pen, (width * 0.86f).toInt()).setAlignment(Layout.Alignment.ALIGN_CENTER).build()
                canvas.translate(width * 0.07f, (height - words.height) / 2f)
                words.draw(canvas)
            }
            return ByteArrayOutputStream().also { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }.toByteArray()
        }
    }
}
