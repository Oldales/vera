package standin

import kotlin.test.Test
import kotlin.test.assertEquals

/** Kotlin/Native has regular expressions of its own, and says it can't read one only when it's first used: on somebody's iPhone */
class PatternsTest {
    @Test
    fun everyPatternCanBeRead() {
        val refused = PATTERNS.mapNotNull { (file, pattern) -> runCatching { Regex(pattern) }.exceptionOrNull()?.let { "$file: $pattern (${it.message})" } }
        assertEquals(emptyList(), refused)
    }
}
