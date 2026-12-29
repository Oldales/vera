package com.notdxbi.dxbi.tv.lab

import com.notdxbi.dxbi.tv.lab.LabData.Companion.list
import org.json.JSONArray
import org.json.JSONObject

/**
 * TMDB, made up from the fixture's titles: a title's number there is its own (tt99999902 is 99999902). What a title or a
 * person has besides is in the file's `tmdb` (by its id, or the person's name) and goes over what's made here.
 */
class LabTmdb(private val data: LabData) {
    private val extra = data.tmdb
    private val people = data.people()

    /** What TMDB says at [path] ("movie", "99999902"); null: nothing there */
    fun answer(path: List<String>, query: String): JSONObject? = when {
        path.first() == "find" -> data.title(path[1])?.let { title ->
            val found = JSONArray().put(row(title))
            val none = JSONArray()
            JSONObject().put("movie_results", if (film(title)) found else none).put("tv_results", if (film(title)) none else found)
        }
        path.first() == "person" -> {
            val name = path.getOrNull(1)?.toIntOrNull()?.let { people.getOrNull(it - PERSON) }
            when {
                name != null -> if (path.size == 2) person(name) else credits(name)
                path.size > 2 -> JSONObject().put("cast", JSONArray()).put("crew", JSONArray())
                else -> null
            }
        }
        path.first() == "search" && path[1] == "person" -> results(people.filter { it.contains(query, ignoreCase = true) }.map(::person))
        path.first() == "search" -> results(data.titles("all").filter { it.optString("name").contains(query, ignoreCase = true) }.map(::row))
        path.first() == "discover" && path.size == 2 -> results(data.titles(if (path[1] == "movie") "movie" else "series").map(::row))
        path.first() == "collection" && path.size == 2 -> collection(path[1])
        path.first() in setOf("movie", "tv") && path.size == 2 -> data.title("tt${path[1]}")?.let(::detail)
        path.first() in setOf("movie", "tv") && path.getOrNull(2) == "external_ids" -> JSONObject().put("imdb_id", "tt${path[1]}")
        path.first() in setOf("movie", "tv") && path.getOrNull(2) == "images" -> data.title("tt${path[1]}")?.let(::images)
        path.first() in setOf("movie", "tv") && path.getOrNull(2) == "reviews" -> results(extra.optJSONObject("tt${path[1]}").list("reviews"))
        path.first() in setOf("movie", "tv") && path.getOrNull(2) in setOf("release_dates", "content_ratings") -> data.title("tt${path[1]}")?.let(::detail)?.optJSONObject(path[2])
        path.first() == "genre" -> JSONObject().put("genres", genres(data.titles("all").flatMap(::names).distinct()))
        else -> null
    }

    private fun film(title: JSONObject) = title.optString("type") == "movie"
    private fun number(title: JSONObject) = title.optString("id").removePrefix("tt").toInt()
    private fun names(title: JSONObject): List<String> = title.optJSONArray("genres").strings()
    private fun genres(of: List<String>) = JSONArray(of.map { JSONObject().put("id", GENRES[it] ?: 18).put("name", it) })
    private fun results(of: List<JSONObject>) = JSONObject().put("page", 1).put("total_pages", 1).put("total_results", of.size).put("results", JSONArray(of))

    private fun row(title: JSONObject): JSONObject {
        val name = title.optString("name")
        val date = title.optString("year").take(4) + "-03-14"
        return JSONObject().put("id", number(title)).put("media_type", if (film(title)) "movie" else "tv")
            .put("title", name).put("name", name).put("release_date", date).put("first_air_date", date)
            .put("poster_path", picture("poster", name)).put("backdrop_path", picture("wide", name)).put("original_language", "en")
            .put("genre_ids", JSONArray(names(title).map { GENRES[it] ?: 18 })).put("vote_average", 7.8).put("vote_count", 2140).put("popularity", 120)
    }

    private fun detail(title: JSONObject): JSONObject {
        val more = extra.optJSONObject(title.optString("id"))
        val roles = more?.optJSONArray("roles").strings()
        val cast = title.optJSONArray("cast").strings().mapIndexed { i, name -> member(name).put("character", roles.getOrElse(i) { "" }).put("order", i) }
        val crew = title.optJSONArray("directors").strings().map { member(it).put("job", "Director").put("department", "Directing") }
        val seasons = title.list("videos").map { it.optInt("season") }.distinct().filter { it > 0 }.map {
            JSONObject().put("season_number", it).put("name", "Season $it").put("poster_path", picture("poster", "${title.optString("name")} $it"))
        }
        val detail = row(title).put("overview", title.optString("description")).put("genres", genres(names(title))).put("status", if (film(title)) "Released" else "Returning Series")
            .put("credits", JSONObject().put("cast", JSONArray(cast)).put("crew", JSONArray(crew))).put("images", images(title)).put("seasons", JSONArray(seasons))
            .put("release_dates", results(listOf(JSONObject().put("iso_3166_1", "US").put("release_dates", JSONArray().put(JSONObject().put("certification", "PG-13").put("type", 3).put("release_date", "2025-03-14T00:00:00.000Z"))))))
            .put("content_ratings", results(listOf(JSONObject().put("iso_3166_1", "US").put("rating", "TV-14"))))
        more?.let { for (key in it.keys()) if (key != "roles" && key != "reviews") detail.put(key, it.get(key)) }
        val media = if (film(title)) "movie" else "tv"
        val videosUrl = "https://api.themoviedb.org/3/$media/${number(title)}/videos"
        val videosObj = (data.web.opt(videosUrl) as? JSONObject) ?: JSONObject().put("results", JSONArray())
        detail.put("videos", videosObj)
        return detail
    }

    private fun images(title: JSONObject): JSONObject {
        val name = title.optString("name")
        fun one(kind: String, language: String?, width: Int, height: Int) = JSONArray().put(
            JSONObject().put("file_path", picture(kind, name)).put("iso_639_1", language ?: JSONObject.NULL).put("width", width).put("height", height)
                .put("aspect_ratio", width.toDouble() / height).put("vote_average", 5.4).put("vote_count", 12),
        )
        return JSONObject().put("posters", one("art", null, 2000, 3000)).put("logos", one("logo", "en", 640, 200)).put("backdrops", one("wide", null, 1280, 720))
    }

    private fun member(name: String) = JSONObject().put("id", people.indexOf(name) + PERSON).put("name", name).put("profile_path", picture("face", name))

    private fun person(name: String): JSONObject = member(name).put("known_for_department", "Acting").put("media_type", "person").put("popularity", 40)
        .also { person -> extra.optJSONObject(name)?.let { more -> for (key in more.keys()) person.put(key, more.get(key)) } }

    private fun credits(name: String): JSONObject {
        val inThem = data.titles("all").filter { name in it.optJSONArray("cast").strings() }.ifEmpty { data.titles("all").take(4) }
        return JSONObject().put("cast", JSONArray(inThem.map(::row))).put("crew", JSONArray())
    }

    private fun collection(id: String): JSONObject? {
        val col = extra.optJSONObject("collection:$id") ?: return null
        val parts = JSONArray()
        for (p in col.list("parts")) {
            val part = JSONObject(p.toString())
            if (!part.has("poster_path") && !part.optBoolean("upcoming", false)) {
                part.put("poster_path", picture("poster", part.optString("title")))
            }
            parts.put(part)
        }
        return JSONObject().put("id", id.toIntOrNull() ?: 0).put("name", col.optString("name")).put("parts", parts)
    }

    companion object {
        /** People's numbers start here */
        const val PERSON = 7000

        private val GENRES = mapOf(
            "Action" to 28, "Adventure" to 12, "Animation" to 16, "Comedy" to 35, "Crime" to 80, "Documentary" to 99, "Drama" to 18, "Family" to 10751,
            "Fantasy" to 14, "Mystery" to 9648, "Romance" to 10749, "Science Fiction" to 878, "Thriller" to 53,
        )

        fun JSONArray?.strings(): List<String> = if (this == null) emptyList() else (0 until length()).map(::optString)

        /** A path TMDB could have given: what to draw, in letters and digits only */
        fun picture(kind: String, name: String): String = "/" + "$kind:$name".toByteArray().joinToString("") { "%02x".format(it) } + ".png"

        fun drawnAt(file: String): Pair<String, String>? {
            val hex = file.substringBeforeLast('.').takeIf { it.length % 2 == 0 && it.all { c -> c in "0123456789abcdef" } } ?: return null
            val said = String(hex.chunked(2).map { it.toInt(16).toByte() }.toByteArray())
            return if (':' in said) said.substringBefore(':') to said.substringAfter(':') else null
        }
    }
}
