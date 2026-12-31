package com.notdxbi.dxbi.tv.lab

import android.util.Log
import com.notdxbi.dxbi.tv.Phone
import com.notdxbi.dxbi.tv.lab.LabData.Companion.list
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

/** Stremio's page, made up: it answers what the screens ask (phone/Engine.kt says how they talk) from [LabData] */
class LabPage(private val data: () -> LabData, private val player: (startingToken: Int, fails: Boolean, closed: () -> Unit) -> Unit = { _, _, _ -> }) {
    // (one at a time and never on the caller's thread, as the page's answers come)
    private val turn = Executors.newSingleThreadScheduledExecutor()
    private var started = false
    private val failed = java.util.concurrent.ConcurrentHashMap<String, Int>()
    private var chosen: String? = null
    private val stats = LabStats()

    fun ask(script: String) {
        turn.execute {
            if (!started) {
                started = true
                // (Stremio's page takes a while to load: the app is never answered while it's still setting itself up)
                Thread.sleep(PAGE_LOADS_MS)
                if (data().ready) {
                    say(JSONObject().put("type", "ready"))
                    sideChannels()
                }
            }
            if ("veraResendSideChannels(" in script) sideChannels()
            val call = script.substringAfter(".handle(", "").removeSuffix(")")
            if (call.isEmpty()) return@execute
            val message = JSONObject(call)
            val answer = answer(message.optString("op"), message.optJSONObject("args") ?: JSONObject())
            if (message.optInt("id") != 0) {
                say(JSONObject().put("type", "reply").put("id", message.optInt("id")).put("ok", true).put("data", answer ?: JSONObject.NULL))
            }
        }
    }

    private fun answer(op: String, args: JSONObject): Any? {
        val data = data()
        return when (op) {
            "watch" -> {
                val fields = args.optJSONArray("fields") ?: JSONArray()
                for (i in 0 until fields.length()) data.states.optJSONObject(fields.optString(i))?.let { state(fields.optString(i), it) }
                null
            }
            "get" -> data.states.optJSONObject(args.optString("field"))
            "load" -> {
                load(args.optString("field"), args.optJSONObject("args") ?: JSONObject())
                true
            }
            "settings" -> data.settings
            "veraPing" -> JSONObject().put("paused", 0)
            "dx" -> dx(args.optString("method"), args.optJSONArray("args") ?: JSONArray())
            "go", "unload", "loadRange", "dispatch" -> true
            "play" -> play(args)
            else -> if (data.dx.has("op.$op")) data.dx.get("op.$op") else none("op $op $args")
        }
    }

    /** The stream's link is looked at for a while, then the player opens; with one of the file's `fails` it finds nothing there */
    private fun play(args: JSONObject): Any {
        val link = args.optString("link")
        val fails = link in data().fails && failed.merge(link, 1, Int::plus)!! <= data().failTimes
        turn.schedule({
            player(args.optInt("nextToken"), fails) {
                // (as retry-close.js: the list opens again for a stream the viewer picked, not for Vera's own pick)
                if (fails && args.optBoolean("manual")) say(JSONObject().put("type", "event").put("event", "VeraPickFailed").put("args", JSONObject().put("videoId", data().dx.optJSONObject("phone.streams")?.optString("videoId"))))
            }
        }, data().linkCheckMs, TimeUnit.MILLISECONDS)
        return true
    }

    private fun dx(method: String, args: JSONArray): Any? {
        val data = data()
        stats.answer(data, method, args.optJSONObject(0) ?: JSONObject())?.let { return it.takeUnless { it == JSONObject.NULL } }
        // (an answer for one first argument goes over the method's own: "phone.veraSearchConfig movie")
        val key = "$method ${args.opt(0)}".takeIf(data.dx::has) ?: method
        if (!data.dx.has(key)) return found(data, method, args) ?: none("$method $args")
        val answer = data.dx.get(key)
        if (method == "phone.veraChooseViewer" && (answer as? JSONObject)?.optBoolean("ok") == true) chosen = args.optString(0)
        if (method == "phone.viewers" && answer is JSONObject) chosen?.let { return JSONObject(answer.toString()).put("current", it) }
        return answer
    }

    /** The lists that depend on what's asked: the fixture's own titles */
    private fun found(data: LabData, method: String, args: JSONArray): Any? {
        fun items(of: List<JSONObject>) = JSONObject().put("items", JSONArray(of))
        val asked = args.optJSONObject(0)
        return when (method) {
            "phone.veraSearchBrowse" -> data.titles(asked?.optString("type").orEmpty()).let { items(it).put("more", false).put("total", it.size).put("hidden", 0).put("pending", false) }
            "phone.veraSearchSpotlight" -> items(data.titles(asked?.optString("type").orEmpty()).take(6)).put("incomplete", false)
            // (one language is only in another stream, which the player asks about; the others are nowhere)
            "phone.veraAudioFrom" -> JSONObject().put("copies", JSONArray()).put("link", if (args.optString(1) == "Italian") "#/player/made-up" else "")
            "phone.veraSearchEnrich" -> items(args.optJSONArray(0).let { list -> (0 until (list?.length() ?: 0)).mapNotNull { list?.optJSONObject(it) } })
            "phone.veraSearchMarks" -> JSONObject().put("marks", with(LabTmdb) { args.optJSONArray(0).strings() }.fold(JSONObject()) { marks, id ->
                val saved = data.library.firstOrNull { it.optString("id") == id }
                marks.put(id, JSONObject().put("watched", saved?.optBoolean("watched") == true).put("inList", saved != null))
            })
            "phone.veraMoreOverlay" -> {
                val list = args.optJSONArray(1)
                val marks = JSONObject()
                for (i in 0 until (list?.length() ?: 0)) {
                    val id = list?.optJSONObject(i)?.optString("id").orEmpty()
                    if (id.isEmpty()) continue
                    val saved = data.library.firstOrNull { it.optString("id") == id }
                    marks.put(id, JSONObject().put("watched", saved?.optBoolean("watched") == true).put("inList", saved != null))
                }
                JSONObject()
                    .put("viewer", viewer(data))
                    .put("marks", marks)
                    .put("dismissed", JSONArray())
            }
            "phone.veraSearchCancel" -> true
            // (which stream the app showed: its own link)
            "phone.play" -> args.optJSONObject(2)?.optString("play")
            "phone.veraCalledOff" -> true
            "phone.veraSearchPrefs" -> asked
            "phone.veraLibrarySearch" -> {
                val query = args.optString(0)
                items(data.library.filter { query.isEmpty() || it.optString("name").contains(query, ignoreCase = true) }).put("query", query).put("viewer", viewer(data))
            }
            else -> null
        }
    }

    private fun load(field: String, args: JSONObject) {
        val data = data()
        when (field) {
            "meta_details" -> {
                val id = args.optJSONObject("metaPath")?.optString("id").orEmpty()
                val page = data.titles.optJSONObject(id)?.let { JSONObject(it.toString()) }
                    ?: data.title(id)?.let { JSONObject().put("state", "Ready").put("meta", it).put("streams", JSONArray()) }
                    ?: JSONObject().put("state", "Err")
                state(field, page.put("selected", JSONObject().put("metaPath", args.opt("metaPath")).put("streamPath", args.opt("streamPath"))))
            }
            "library" -> {
                val library = data.states.optJSONObject(field) ?: return
                val type = args.optJSONObject("request")?.takeIf { !it.isNull("type") }?.optString("type").orEmpty()
                val items = library.list("items").filter { type.isEmpty() || it.optString("type") == type }
                state(field, JSONObject(library.toString()).put("items", JSONArray(items)))
            }
            else -> data.states.optJSONObject(field)?.let { state(field, it) }
        }
    }

    /** The viewer's addons and limits, which the app asks its own rows with */
    private fun sideChannels() {
        val data = data()
        val viewers = data.dx.optJSONObject("phone.viewers") ?: return
        val viewer = viewer(data)
        val kids = viewers.list("list").firstOrNull { it.optString("id") == viewer }?.optBoolean("kids") == true
        val rules = JSONObject().put("viewerId", viewer).put("kidsAge", if (kids) 9 else 0)
        data.rules?.let { more -> for (key in more.keys()) rules.put(key, more.get(key)) }
        say(JSONObject().put("type", "rules").put("data", rules))
        say(JSONObject().put("type", "addons").put("data", JSONObject().put("viewer", viewer).put("stremioProfileId", viewer).put("settled", true).put("addons", JSONArray().put(LabWeb.addon(data)))))
    }

    private fun viewer(data: LabData): String {
        val viewers = data.dx.optJSONObject("phone.viewers")
        return chosen ?: viewers?.optString("current").orEmpty().ifEmpty { viewers.list("list").firstOrNull()?.optString("id").orEmpty() }
    }

    private fun state(field: String, data: JSONObject) = say(JSONObject().put("type", "state").put("field", field).put("data", data))

    private fun say(message: JSONObject) = Phone.pageMessage(message.toString())

    private companion object {
        const val PAGE_LOADS_MS = 700L
    }

    /** What a new screen asks shows up here: the file needs an answer for it, or the screen stays empty */
    private fun none(what: String): Any? {
        Log.w("VeraLab", "no page answer: ${what.take(300)}")
        return null
    }
}
