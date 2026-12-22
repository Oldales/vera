package com.notdxbi.dxbi.tv.phone.ui

private val RUNTIME_DIGITS_RE = Regex("""\d+""")

/** "107 min" as "1h 47m" */
fun shortRuntime(runtime: String): String {
    val mins = RUNTIME_DIGITS_RE.find(runtime)?.value?.toIntOrNull() ?: return runtime
    if (!runtime.contains("min") && runtime.contains("h")) return runtime
    return if (mins < 60) "${mins}m" else "${mins / 60}h ${if (mins % 60 > 0) "${mins % 60}m" else ""}".trim()
}
