package com.notdxbi.dxbi.tv.lab

import android.content.res.AssetManager
import android.net.Uri
import org.json.JSONArray
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Locale

/** Which made-up account the app opens with. A test sets it before the app's first screen. */
object Lab {
    @Volatile var fixture = "android"
    private var read: Pair<String, LabData>? = null

    @Synchronized
    fun data(assets: AssetManager): LabData {
        val name = fixture
        read?.let { (was, data) -> if (was == name) return data }
        return LabData(LabData.file(assets, name)).also { read = name to it }
    }
}

/**
 * A made-up account, from a JSON file. The iPhone's own (ios/Tests/Fixtures) are here too, so both apps show the same
 * films; `android.json` adds what only this app asks for. A file's `from` names the one it changes.
 *
 * `states`: what the page sends for each field it's watched for. `titles`: a title's page by its id. `dx`: the plugin's
 * answers by method. `web`: answers by the start of an address (the longest wins; a number: nothing there). `tmdb`: what TMDB
 * says besides (LabTmdb). A picture is `drawn:poster:Name`,
 * `drawn:wide:Name`, `drawn:logo:Name`, `drawn:face:Name` or `drawn:art:Name` (a poster without its name).
 * `at:2026-01-31T21:15:00` is that moment on the phone's clock, in ms. `stats`: LabStats. `fails`: the streams that don't play, by their links; the others open
 * `android-player.json` after `linkCheckMs`.
 */
class LabData(private val file: JSONObject) {
    val states: JSONObject = file.optJSONObject("states") ?: JSONObject()
    val titles: JSONObject = file.optJSONObject("titles") ?: JSONObject()
    val dx: JSONObject = file.optJSONObject("dx") ?: JSONObject()
    val web: JSONObject = file.optJSONObject("web") ?: JSONObject()
    val tmdb: JSONObject = file.optJSONObject("tmdb") ?: JSONObject()
    val settings: Any = file.opt("settings") ?: JSONArray()
    val rules: JSONObject? = file.optJSONObject("rules")
    val stats: JSONObject? = file.optJSONObject("stats")
    /** The links of the streams that don't play */
    val fails: List<String> = with(LabTmdb) { file.optJSONArray("fails").strings() }
    /** Each of them fails this often, then plays */
    val failTimes: Int = file.optInt("failTimes", Int.MAX_VALUE)
    val linkCheckMs: Long = file.optLong("linkCheckMs", 1_800)

    /** Never starts: the page doesn't say it's ready */
    val ready: Boolean = file.optBoolean("ready", true)

    val rows: List<JSONObject> = states.optJSONObject("board").list("catalogs")

    /** Every title a row, a list or the billboard names, with all that's said of it anywhere */
    private val known = LinkedHashMap<String, JSONObject>().also { all -> collect(file, all) }

    /** What Browse, a Mood or a genre finds: every title of [type] ("all": both) */
    fun titles(type: String): List<JSONObject> = known.values.filter { type == "all" || type.isEmpty() || it.optString("type") == type }

    /** Everyone in a title's cast, or its director */
    fun people(): List<String> = titles("all").mapNotNull { title(it.optString("id")) }
        .flatMap { title -> with(LabTmdb) { title.optJSONArray("cast").strings() + title.optJSONArray("directors").strings() } }.distinct()

    val library: List<JSONObject> = states.optJSONObject("library").list("items")

    fun title(id: String): JSONObject? = titles.optJSONObject(id)?.optJSONObject("meta") ?: known[id]

    private fun collect(value: Any?, all: MutableMap<String, JSONObject>) {
        when (value) {
            is JSONArray -> for (i in 0 until value.length()) collect(value.opt(i), all)
            is JSONObject -> {
                val id = value.optString("id")
                if (id.startsWith("tt") && ':' !in id && value.optString("type") in setOf("movie", "series") && value.has("poster")) {
                    val had = all.getOrPut(id) { JSONObject() }
                    for (key in value.keys()) if (!had.has(key)) had.put(key, value.get(key))
                }
                for (key in value.keys()) collect(value.opt(key), all)
            }
        }
    }

    companion object {
        const val SITE = "https://lab.invalid"
        const val ADDON = "$SITE/addon/manifest.json"

        fun JSONObject?.list(key: String): List<JSONObject> {
            val array = this?.optJSONArray(key) ?: return emptyList()
            return (0 until array.length()).mapNotNull(array::optJSONObject)
        }

        fun file(assets: AssetManager, name: String): JSONObject {
            val text = assets.open("$name.json").bufferedReader().use { it.readText() }
            val file = drawn(JSONObject(text)) as JSONObject
            val from = file.optString("from").removeSuffix(".json").ifEmpty { return file }
            return merge(file(assets, from), file)
        }

        /** [over] wins; objects are joined key by key, everything else is replaced (as the iPhone's Fixture.swift does) */
        private fun merge(under: JSONObject, over: JSONObject): JSONObject {
            for (key in over.keys()) {
                val old = under.opt(key)
                val new = over.get(key)
                under.put(key, if (old is JSONObject && new is JSONObject) merge(old, new) else new)
            }
            return under
        }

        private fun drawn(value: Any): Any = when (value) {
            is JSONObject -> value.apply { for (key in keys().asSequence().toList()) put(key, drawn(get(key))) }
            is JSONArray -> value.apply { for (i in 0 until length()) put(i, drawn(get(i))) }
            is String -> when {
                value.startsWith("drawn:") -> picture(value)
                value.startsWith("at:") -> SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss", Locale.ROOT).parse(value.removePrefix("at:"))!!.time
                else -> value
            }
            else -> value
        }

        private fun picture(spec: String): String {
            val (_, kind, name) = spec.split(":", limit = 3)
            return "$SITE/drawn/$kind/${Uri.encode(name)}.png"
        }
    }
}
