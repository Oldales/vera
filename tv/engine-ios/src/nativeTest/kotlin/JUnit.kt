package org.junit

// Android's tests are written for JUnit; here they run on Kotlin's own
typealias Test = kotlin.test.Test
typealias Before = kotlin.test.BeforeTest
typealias After = kotlin.test.AfterTest
@Target(AnnotationTarget.PROPERTY, AnnotationTarget.PROPERTY_GETTER)
annotation class Rule

object Assert {
    fun assertEquals(a: Any?, b: Any?) = kotlin.test.assertEquals(a, b)
    fun assertEquals(m: String?, a: Any?, b: Any?) = kotlin.test.assertEquals(a, b, m)
    fun assertEquals(a: Double, b: Double, d: Double) = kotlin.test.assertEquals(a, b, d)
    fun assertEquals(m: String?, a: Double, b: Double, d: Double) = kotlin.test.assertEquals(a, b, d, m)
    fun assertEquals(a: Float, b: Float, d: Float) = kotlin.test.assertEquals(a, b, d)
    fun assertArrayEquals(a: FloatArray, b: FloatArray, d: Float) {
        kotlin.test.assertEquals(a.size, b.size)
        for (i in a.indices) kotlin.test.assertEquals(a[i], b[i], d, "at $i")
    }
    fun assertNotEquals(a: Any?, b: Any?) = kotlin.test.assertNotEquals(a, b)
    fun assertNotEquals(m: String?, a: Any?, b: Any?) = kotlin.test.assertNotEquals(a, b, m)
    fun assertTrue(b: Boolean) = kotlin.test.assertTrue(b)
    fun assertTrue(m: String?, b: Boolean) = kotlin.test.assertTrue(b, m)
    fun assertFalse(b: Boolean) = kotlin.test.assertFalse(b)
    fun assertFalse(m: String?, b: Boolean) = kotlin.test.assertFalse(b, m)
    fun assertNull(a: Any?) = kotlin.test.assertNull(a)
    fun assertNull(m: String?, a: Any?) = kotlin.test.assertNull(a, m)
    fun assertNotNull(a: Any?) { kotlin.test.assertNotNull(a) }
    fun assertNotNull(m: String?, a: Any?) { kotlin.test.assertNotNull(a, m) }
    fun assertSame(a: Any?, b: Any?) = kotlin.test.assertSame(a, b)
    fun assertNotSame(a: Any?, b: Any?) = kotlin.test.assertNotSame(a, b)
    fun <T : Throwable> assertThrows(kind: kotlin.reflect.KClass<T>, block: () -> Unit): T = kotlin.test.assertFailsWith(kind, null, block)
    fun fail(m: String? = null): Nothing = kotlin.test.fail(m)
}
