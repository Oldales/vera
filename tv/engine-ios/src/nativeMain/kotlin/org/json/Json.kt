package org.json

/** Android's own org.json, as far as the shared files use it: what counts as a number, a missing value and a word is the same */
class JSONException(message: String?) : Exception(message)

class JSONObject() {
    internal val map = LinkedHashMap<String, Any?>()

    constructor(text: String) : this() { map.putAll((Reader(text).document() as? JSONObject ?: throw JSONException("Not an object")).map) }
    constructor(copyFrom: Map<*, *>) : this() { copyFrom.forEach { (k, v) -> map[k.toString()] = wrap(v) } }

    fun length() = map.size
    fun has(name: String) = map.containsKey(name)
    fun isNull(name: String) = map[name].let { it == null || it === NULL }
    fun keys(): MutableIterator<String> = map.keys.iterator()
    fun names(): JSONArray? = if (map.isEmpty()) null else JSONArray(map.keys.toList())
    fun remove(name: String): Any? = map.remove(name)
    fun opt(name: String?): Any? = map[name]
    fun get(name: String): Any = map[name] ?: throw JSONException("No value for $name")

    fun put(name: String, value: Any?): JSONObject { if (value == null) map.remove(name) else map[name] = checked(value); return this }
    fun put(name: String, value: Boolean): JSONObject { map[name] = value; return this }
    fun put(name: String, value: Int): JSONObject { map[name] = value; return this }
    fun put(name: String, value: Long): JSONObject { map[name] = value; return this }
    fun put(name: String, value: Double): JSONObject { map[name] = checked(value); return this }
    fun putOpt(name: String?, value: Any?): JSONObject = if (name == null || value == null) this else put(name, value)

    fun optString(name: String?, fallback: String = ""): String = map[name]?.toString() ?: fallback
    fun optBoolean(name: String?, fallback: Boolean = false): Boolean = bool(map[name]) ?: fallback
    fun optInt(name: String?, fallback: Int = 0): Int = int(map[name]) ?: fallback
    fun optLong(name: String?, fallback: Long = 0L): Long = long(map[name]) ?: fallback
    fun optDouble(name: String?, fallback: Double = Double.NaN): Double = dbl(map[name]) ?: fallback
    fun optJSONObject(name: String?): JSONObject? = map[name] as? JSONObject
    fun optJSONArray(name: String?): JSONArray? = map[name] as? JSONArray
    fun getString(name: String): String = get(name).toString()
    fun getBoolean(name: String): Boolean = bool(get(name)) ?: bad(name)
    fun getInt(name: String): Int = int(get(name)) ?: bad(name)
    fun getLong(name: String): Long = long(get(name)) ?: bad(name)
    fun getDouble(name: String): Double = dbl(get(name)) ?: bad(name)
    fun getJSONObject(name: String): JSONObject = get(name) as? JSONObject ?: bad(name)
    fun getJSONArray(name: String): JSONArray = get(name) as? JSONArray ?: bad(name)

    override fun toString(): String = StringBuilder().also { write(it, this) }.toString()

    companion object {
        val NULL: Any = object {
            override fun toString() = "null"
            override fun equals(other: Any?) = other == null || other === this
            override fun hashCode() = 0
        }
        fun quote(s: String?): String = StringBuilder().also { quoteTo(it, s ?: "") }.toString()
    }
}

class JSONArray() {
    internal val list = ArrayList<Any?>()

    constructor(text: String) : this() { list.addAll((Reader(text).document() as? JSONArray ?: throw JSONException("Not an array")).list) }
    constructor(copyFrom: Collection<*>) : this() { copyFrom.forEach { list.add(wrap(it)) } }

    fun length() = list.size
    fun isNull(i: Int) = opt(i).let { it == null || it === JSONObject.NULL }
    fun opt(i: Int): Any? = list.getOrNull(i)
    fun get(i: Int): Any = opt(i) ?: throw JSONException("Value at $i is null")
    fun remove(i: Int): Any? = if (i in list.indices) list.removeAt(i) else null
    fun put(value: Any?): JSONArray { list.add(value?.let(::checked)); return this }
    fun put(i: Int, value: Any?): JSONArray { while (list.size <= i) list.add(null); list[i] = value?.let(::checked); return this }
    fun optString(i: Int, fallback: String = ""): String = opt(i)?.toString() ?: fallback
    fun optBoolean(i: Int, fallback: Boolean = false): Boolean = bool(opt(i)) ?: fallback
    fun optInt(i: Int, fallback: Int = 0): Int = int(opt(i)) ?: fallback
    fun optLong(i: Int, fallback: Long = 0L): Long = long(opt(i)) ?: fallback
    fun optDouble(i: Int, fallback: Double = Double.NaN): Double = dbl(opt(i)) ?: fallback
    fun optJSONObject(i: Int): JSONObject? = opt(i) as? JSONObject
    fun optJSONArray(i: Int): JSONArray? = opt(i) as? JSONArray
    fun getString(i: Int): String = get(i).toString()
    fun getBoolean(i: Int): Boolean = bool(get(i)) ?: bad("$i")
    fun getInt(i: Int): Int = int(get(i)) ?: bad("$i")
    fun getLong(i: Int): Long = long(get(i)) ?: bad("$i")
    fun getDouble(i: Int): Double = dbl(get(i)) ?: bad("$i")
    fun getJSONObject(i: Int): JSONObject = get(i) as? JSONObject ?: bad("$i")
    fun getJSONArray(i: Int): JSONArray = get(i) as? JSONArray ?: bad("$i")
    override fun toString(): String = StringBuilder().also { write(it, this) }.toString()
}

private fun bad(name: String): Nothing = throw JSONException("Wrong type at $name")
private fun bool(v: Any?): Boolean? = when { v is Boolean -> v; v is String && v.equals("true", true) -> true; v is String && v.equals("false", true) -> false; else -> null }
private fun dbl(v: Any?): Double? = when (v) { is Number -> v.toDouble(); is String -> v.toDoubleOrNull(); else -> null }
private fun int(v: Any?): Int? = when (v) { is Number -> v.toInt(); is String -> v.toDoubleOrNull()?.toInt(); else -> null }
private fun long(v: Any?): Long? = when (v) { is Number -> v.toLong(); is String -> v.toLongOrNull() ?: v.toDoubleOrNull()?.toLong(); else -> null }
private fun checked(v: Any): Any {
    if ((v is Double && !v.isFinite()) || (v is Float && !v.isFinite())) throw JSONException("Forbidden numeric value: $v")
    return v
}
private fun wrap(v: Any?): Any? = when (v) {
    null -> JSONObject.NULL
    is Map<*, *> -> JSONObject(v)
    is Collection<*> -> JSONArray(v)
    is Array<*> -> JSONArray(v.toList())
    else -> v
}

private fun number(n: Number): String {
    val d = n.toDouble()
    if (d == 0.0 && 1 / d < 0) return "-0"
    return if (d == n.toLong().toDouble()) n.toLong().toString() else n.toString()
}

private fun write(o: StringBuilder, v: Any?) {
    when (v) {
        null, JSONObject.NULL -> o.append("null")
        is JSONObject -> {
            o.append('{')
            var first = true
            for ((k, x) in v.map) { if (!first) o.append(','); first = false; quoteTo(o, k); o.append(':'); write(o, x) }
            o.append('}')
        }
        is JSONArray -> { o.append('['); v.list.forEachIndexed { i, x -> if (i > 0) o.append(','); write(o, x) }; o.append(']') }
        is Number -> o.append(number(v))
        is Boolean -> o.append(v.toString())
        else -> quoteTo(o, v.toString())
    }
}

private fun quoteTo(o: StringBuilder, s: String) {
    o.append('"')
    var from = 0
    for (i in s.indices) {
        val c = s[i]
        if (c.code >= 32 && c != '"' && c != '\\' && c != '/') continue
        o.append(s, from, i)
        from = i + 1
        when (c) {
            '"', '\\', '/' -> o.append('\\').append(c)
            '\n' -> o.append("\\n")
            '\r' -> o.append("\\r")
            '\t' -> o.append("\\t")
            '\b' -> o.append("\\b")
            '\u000C' -> o.append("\\f")
            else -> o.append("\\u").append(c.code.toString(16).padStart(4, '0'))
        }
    }
    o.append(s, from, s.length).append('"')
}

private const val DEEPEST = 200

/** Strict JSON, but for what follows the document, which Android doesn't look at either */
private class Reader(private val s: String) {
    private var i = if (s.startsWith("\uFEFF")) 1 else 0
    private var depth = 0

    fun document(): Any = value()

    private fun fail(why: String): Nothing = throw JSONException("$why at character $i")
    private fun space() { while (i < s.length && (s[i] == ' ' || s[i] == '\n' || s[i] == '\r' || s[i] == '\t')) i++ }

    private fun value(): Any {
        space()
        if (i >= s.length) fail("End of input")
        if (s[i] != '{' && s[i] != '[') return if (s[i] == '"') string() else literal()
        // (each level takes some of the thread's stack, and an app that runs out of it closes: nothing real is this deep)
        if (++depth > DEEPEST) fail("Nested too deep")
        return (if (s[i] == '{') obj() else arr()).also { depth-- }
    }

    private fun obj(): JSONObject {
        val o = JSONObject()
        i++
        space()
        if (i < s.length && s[i] == '}') { i++; return o }
        while (true) {
            space()
            if (i >= s.length || s[i] != '"') fail("Names must be strings")
            val k = string()
            space()
            if (i >= s.length || s[i] != ':') fail("Expected ':' after $k")
            i++
            o.map[k] = value()
            space()
            if (i >= s.length) fail("Unterminated object")
            when (s[i++]) { ',' -> {} '}' -> return o; else -> fail("Unterminated object") }
        }
    }

    private fun arr(): JSONArray {
        val a = JSONArray()
        i++
        space()
        if (i < s.length && s[i] == ']') { i++; return a }
        while (true) {
            a.list.add(value())
            space()
            if (i >= s.length) fail("Unterminated array")
            when (s[i++]) { ',' -> {} ']' -> return a; else -> fail("Unterminated array") }
        }
    }

    private fun string(): String {
        i++
        var b: StringBuilder? = null
        var from = i
        while (true) {
            if (i >= s.length) fail("Unterminated string")
            val c = s[i++]
            if (c == '"') return b?.append(s, from, i - 1)?.toString() ?: s.substring(from, i - 1)
            if (c != '\\') continue
            if (i >= s.length) fail("Unterminated escape sequence")
            val o = b ?: StringBuilder().also { b = it }
            o.append(s, from, i - 1)
            when (val e = s[i++]) {
                'n' -> o.append('\n')
                't' -> o.append('\t')
                'r' -> o.append('\r')
                'b' -> o.append('\b')
                'f' -> o.append('\u000C')
                'u' -> {
                    val code = if (i + 4 <= s.length) s.substring(i, i + 4).toIntOrNull(16) else null
                    o.append((code ?: fail("Invalid escape sequence")).toChar())
                    i += 4
                }
                else -> o.append(e)
            }
            from = i
        }
    }

    private fun literal(): Any {
        val from = i
        while (i < s.length && s[i] !in ",]}: \n\r\t") i++
        val t = s.substring(from, i)
        return when (t) {
            "true" -> true
            "false" -> false
            "null" -> JSONObject.NULL
            else -> if (t.isEmpty() || t[0] !in "-0123456789") fail("Unexpected '$t'") else t.toIntOrNull() ?: t.toLongOrNull() ?: t.toDoubleOrNull() ?: fail("Unexpected '$t'")
        }
    }
}
