package com.notdxbi.dxbi.tv.phone.net

import com.notdxbi.dxbi.tv.diagnostics.VeraHttp
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.ensureActive
import kotlinx.coroutines.withContext
import okhttp3.OkHttpClient
import org.json.JSONArray
import org.json.JSONObject
import java.io.IOException

/**
 * Native viewer avatar show search & character picture lookup mirroring `veraCharacters` in `dxbi.plugin.js`:
 * TVMaze + AniList GraphQL search, ARM / TVMaze / Kitsu / AniList cascade, and strict `veraImageOk` allowlisting.
 */
class VeraAvatarClient(
    private val tvmazeBase: String = "https://api.tvmaze.com",
    private val anilistUrl: String = "https://graphql.anilist.co",
    private val armBase: String = "https://arm.haglund.dev",
    private val kitsuBase: String = "https://kitsu.app",
    private val clientOverride: OkHttpClient? = null,
    private val diskCache: VeraDiskCache? = null,
) {
    private class HttpStatusException(val code: Int) : IOException("HTTP $code")

    private val normalizedTvmaze = tvmazeBase.trimEnd('/')
    private val normalizedArm = armBase.trimEnd('/')
    private val normalizedKitsu = kitsuBase.trimEnd('/')

    private val charCache = CoalescedCache<String, List<JSONObject>>(maxSize = 100)

    /** Clears the in-memory character lookup cache. */
    fun clearMemory() {
        charCache.clear()
    }

    /**
     * Searches TVMaze and AniList in parallel for shows matching [query].
     * Throws [IOException] only when BOTH providers fail (tolerating partial failure).
     */
    suspend fun searchShows(query: String): List<JSONObject> {
        val clean = query.trim().take(60)
        if (clean.isEmpty()) return emptyList()

        val (tvOutcome, animeOutcome) = coroutineScope {
            val tvDef = async(Dispatchers.IO) {
                try {
                    Result.success(getJsonArray("$normalizedTvmaze/search/shows?q=${pctEncode(clean)}"))
                } catch (ce: CancellationException) {
                    throw ce
                } catch (t: Throwable) {
                    Result.failure(t)
                }
            }
            val animeDef = async(Dispatchers.IO) {
                try {
                    val data = anilist(
                        query = "query(\$q:String){Page(perPage:6){media(search:\$q,type:ANIME){id title{english romaji} coverImage{medium}}}}",
                        variables = JSONObject().put("q", clean),
                    )
                    Result.success(data)
                } catch (ce: CancellationException) {
                    throw ce
                } catch (t: Throwable) {
                    Result.failure(t)
                }
            }
            tvDef.await() to animeDef.await()
        }

        if (tvOutcome.isFailure && animeOutcome.isFailure) {
            val cause = tvOutcome.exceptionOrNull()
            if (cause is IOException) throw cause
            throw IOException("Couldn't search right now")
        }

        val out = ArrayList<JSONObject>(12)
        val tv = tvOutcome.getOrNull()
        if (tv != null) {
            for (i in 0 until minOf(tv.length(), 6)) {
                val r = tv.optJSONObject(i) ?: continue
                val show = r.optJSONObject("show") ?: continue
                val showId = show.optInt("id", 0)
                if (showId <= 0) continue
                val poster = show.optJSONObject("image")?.optStr("medium").orEmpty()
                out.add(
                    JSONObject()
                        .put("key", "tvmaze:$showId")
                        .put("name", show.optStr("name"))
                        .put("poster", poster),
                )
            }
        }

        val media = animeOutcome.getOrNull()?.optJSONObject("Page")?.optJSONArray("media")
        if (media != null) {
            for (i in 0 until media.length()) {
                val m = media.optJSONObject(i) ?: continue
                val id = m.optInt("id", 0)
                if (id <= 0) continue
                val titleObj = m.optJSONObject("title")
                val title = titleObj?.optStr("english").orEmpty().ifEmpty { titleObj?.optStr("romaji").orEmpty() }
                val poster = m.optJSONObject("coverImage")?.optStr("medium").orEmpty()
                out.add(
                    JSONObject()
                        .put("key", "anilist:$id")
                        .put("name", title)
                        .put("poster", poster),
                )
            }
        }
        return out
    }

    /**
     * Resolves character avatar candidates (`{name, image}`) for [key] (`tt\d+`, `tvmaze:<id>`, `anilist:<id>`,
     * `mal:<id>`, or `kitsu:<id>`), enforcing [veraImageOk] and excluding AniList `/default.*` placeholders.
     */
    suspend fun charactersOf(key: String, name: String = ""): List<JSONObject> {
        val cleanKey = key.trim()
        if (cleanKey.isEmpty()) return emptyList()
        charCache.get(cleanKey)?.let { return it }

        val parts = cleanKey.split(':', limit = 2)
        val kind = parts[0]
        val id = parts.getOrNull(1).orEmpty()

        var list: List<JSONObject> = emptyList()
        if (IMDB_ID_RE.matches(cleanKey)) {
            val arm = try {
                getJsonArray("$normalizedArm/api/v2/imdb?id=${pctEncode(cleanKey)}")
            } catch (ce: CancellationException) {
                throw ce
            } catch (_: Throwable) {
                null
            }
            val malId = pickArmMalId(arm)
            if (malId != null) {
                list = try {
                    fromAnilist("idMal", malId)
                } catch (ce: CancellationException) {
                    throw ce
                } catch (_: Throwable) {
                    emptyList()
                }
            }
            if (list.isEmpty()) {
                val show = try {
                    getJsonObject("$normalizedTvmaze/lookup/shows?imdb=${pctEncode(cleanKey)}")
                } catch (e: HttpStatusException) {
                    if (e.code == 404) null else throw e
                }
                val showId = show?.optInt("id", 0)?.takeIf { it > 0 }
                if (showId != null) list = fromTvmaze(showId.toString())
            }
        } else if (kind == "tvmaze" && id.isNotEmpty()) {
            list = fromTvmaze(id)
        } else if (kind == "anilist") {
            val aid = id.toIntOrNull()?.takeIf { it > 0 }
            if (aid != null) list = fromAnilist("id", aid)
        } else if (kind == "mal") {
            val malId = id.toIntOrNull()?.takeIf { it > 0 }
            if (malId != null) list = fromAnilist("idMal", malId)
        } else if (kind == "kitsu" && id.isNotEmpty()) {
            val mapping = try {
                getJsonObject("$normalizedKitsu/api/edge/anime/${pctEncode(id)}/mappings?filter%5BexternalSite%5D=myanimelist/anime")
            } catch (ce: CancellationException) {
                throw ce
            } catch (_: Throwable) {
                null
            }
            val malId = mapping
                ?.optJSONArray("data")
                ?.firstJsonObject()
                ?.optJSONObject("attributes")
                ?.optStr("externalId")
                ?.toIntOrNull()
                ?.takeIf { it > 0 }
            list = when {
                malId != null -> fromAnilist("idMal", malId)
                name.trim().isNotEmpty() -> fromAnilist("search", name.trim())
                else -> emptyList()
            }
        }

        charCache.put(cleanKey, list)
        return list
    }

    private suspend fun fromTvmaze(id: String): List<JSONObject> {
        val cast = getJsonArray("$normalizedTvmaze/shows/${pctEncode(id)}/cast")
        val seen = HashSet<String>()
        val out = ArrayList<JSONObject>()
        for (i in 0 until cast.length()) {
            val item = cast.optJSONObject(i) ?: continue
            val ch = item.optJSONObject("character") ?: continue
            val imgObj = ch.optJSONObject("image") ?: continue
            val img = imgObj.optStr("original").ifEmpty { imgObj.optStr("medium") }
            if (!veraImageOk(img)) continue
            val cid = if (ch.isNull("id")) "" else ch.opt("id")?.toString().orEmpty()
            if (cid.isNotEmpty() && !seen.add(cid)) continue
            out.add(JSONObject().put("name", ch.optStr("name")).put("image", img))
        }
        return out
    }

    private suspend fun fromAnilist(field: String, value: Any): List<JSONObject> {
        val gqlType = if (field == "search") "String" else "Int"
        val query = "query(\$v:$gqlType){Media($field:\$v,type:ANIME){characters(sort:[ROLE,RELEVANCE,ID],perPage:30){nodes{name{full} image{large}}}}}"
        val data = try {
            anilist(query, JSONObject().put("v", value))
        } catch (e: HttpStatusException) {
            if (e.code == 404) return emptyList()
            throw e
        }
        val nodes = data.optJSONObject("Media")?.optJSONObject("characters")?.optJSONArray("nodes")
            ?: return emptyList()
        val out = ArrayList<JSONObject>(nodes.length())
        for (i in 0 until nodes.length()) {
            val n = nodes.optJSONObject(i) ?: continue
            val img = n.optJSONObject("image")?.optStr("large").orEmpty()
            if (!veraImageOk(img) || ANILIST_DEFAULT_RE.containsMatchIn(img)) continue
            val fullName = n.optJSONObject("name")?.optStr("full").orEmpty()
            out.add(JSONObject().put("name", fullName).put("image", img))
        }
        return out
    }

    private suspend fun anilist(query: String, variables: JSONObject): JSONObject = withContext(Dispatchers.IO) {
        currentCoroutineContext().ensureActive()
        val body = JSONObject().put("query", query).put("variables", variables).toString()
        val resp = try {
            VeraHttp.postJson(
                url = anilistUrl,
                jsonBody = body,
                headers = mapOf("Accept" to "application/json"),
                timeoutMs = 12_000,
                clientOverride = clientOverride,
            )
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: IOException) {
            null
        }
        if (resp == null) throw IOException("AniList request failed")
        if (resp.code !in 200..299) throw HttpStatusException(resp.code)
        val j = parseJsonObjectOrNull(resp.body) ?: throw IOException("AniList invalid response")
        val data = j.optJSONObject("data")
        if (data == null) {
            val msg = j.optJSONArray("errors")?.firstJsonObject()?.optNonBlank("message") ?: "no data"
            throw IOException("AniList: $msg")
        }
        data
    }

    private suspend fun getJsonObject(url: String): JSONObject {
        val body = getRaw(url)
        return parseJsonObjectOrNull(body) ?: throw IOException("Invalid JSON object")
    }

    private suspend fun getJsonArray(url: String): JSONArray {
        val body = getRaw(url)
        return parseJsonArrayOrNull(body) ?: throw IOException("Invalid JSON array")
    }

    private suspend fun getRaw(url: String): String = withContext(Dispatchers.IO) {
        currentCoroutineContext().ensureActive()
        val resp = try {
            VeraHttp.getCached(
                url = url,
                policy = VeraHttp.VeraCachePolicy(0, 0),
                timeoutMs = 12_000,
                clientOverride = clientOverride,
            )
        } catch (ce: CancellationException) {
            throw ce
        } catch (_: IOException) {
            null
        }
        if (resp == null) throw IOException("Request failed")
        if (resp.code !in 200..299) throw HttpStatusException(resp.code)
        resp.body
    }

    companion object {
        private val IMAGE_HOST_RE = Regex("^https://(static\\.tvmaze\\.com|s4\\.anilist\\.co)/[A-Za-z0-9\\-._~/%]+$")
        private val DICEBEAR_RE = Regex("^https://api\\.dicebear\\.com/9\\.x/(lorelei|notionists|open-peeps)/png\\?seed=[A-Za-z0-9]{1,24}&size=512&backgroundColor=[0-9a-f]{6}$")
        private val STREMIO_AVATAR_RE = Regex("^https://www\\.stremio\\.com/images/avatars/avatar-([0-9]|1[01])\\.png$")
        private val ANILIST_DEFAULT_RE = Regex("/default\\.[a-z]+$")

        /** Verbatim `veraImageOk` allowlist from `dxbi.plugin.js`. */
        fun veraImageOk(url: String?): Boolean {
            if (url == null) return false
            return IMAGE_HOST_RE.matches(url) ||
                DICEBEAR_RE.matches(url) ||
                STREMIO_AVATAR_RE.matches(url)
        }

        private fun pickArmMalId(arm: JSONArray?): Int? {
            if (arm == null) return null
            var fallback: Int? = null
            for (i in 0 until arm.length()) {
                val e = arm.optJSONObject(i) ?: continue
                if (e.isNull("myanimelist")) continue
                val malRaw = e.opt("myanimelist")
                if (malRaw !is Int && malRaw !is Long) continue
                val malId = (malRaw as Number).toInt()
                if (!e.isNull("thetvdb-season")) {
                    val seasonRaw = e.opt("thetvdb-season")
                    if ((seasonRaw is Int || seasonRaw is Long) && (seasonRaw as Number).toInt() == 1) {
                        return malId
                    }
                }
                if (fallback == null) fallback = malId
            }
            return fallback
        }
    }
}
