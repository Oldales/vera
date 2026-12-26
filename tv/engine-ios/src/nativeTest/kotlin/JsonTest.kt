package org.json

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFailsWith

class JsonTest {
    /** An addon could send this; without a limit it would close the app */
    @Test
    fun anAnswerNestedForEverIsNoJson() {
        for ((open, close) in listOf("[" to "]", "{\"a\":" to "}")) {
            val inner = if (open == "[") "" else "1"
            fun nested(n: Int) = "{\"a\":" + open.repeat(n) + inner + close.repeat(n) + "}"
            val fine = nested(150)
            assertEquals(fine, JSONObject(fine).toString())
            assertFailsWith<JSONException> { JSONObject(nested(200_000)) }
        }
        // (side by side isn't nested)
        assertEquals(5000, JSONArray("[" + List(5000) { "[]" }.joinToString(",") + "]").length())
    }
}
