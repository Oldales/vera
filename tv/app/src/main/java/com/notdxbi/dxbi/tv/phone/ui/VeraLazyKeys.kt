package com.notdxbi.dxbi.tv.phone.ui

/**
 * Collision-free Lazy-list keys for [items] from a base key [baseKeyOf]: the first item with a
 * non-empty base key keeps it verbatim (preserving scroll and placement stability), while blank
 * keys or any duplicate receive a deterministic suffix that cannot collide with any other key.
 */
internal fun <T> veraUniqueKeys(items: List<T>, baseKeyOf: (T) -> String): List<String> {
    if (items.isEmpty()) return emptyList()
    val used = HashSet<String>(items.size * 2)
    val counts = HashMap<String, Int>(items.size)
    return ArrayList<String>(items.size).apply {
        for (i in items.indices) {
            val raw = baseKeyOf(items[i])
            if (raw.isNotEmpty() && used.add(raw)) {
                counts[raw] = 1
                add(raw)
            } else {
                var n = counts[raw] ?: if (raw.isEmpty()) i else 1
                var candidate = "$raw\u0000#$n"
                while (!used.add(candidate)) {
                    n++
                    candidate = "$raw\u0000#$n"
                }
                counts[raw] = n + 1
                add(candidate)
            }
        }
    }
}
