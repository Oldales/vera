package com.notdxbi.dxbi.tv.phone.ui

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraShareParts

/** Vera (REV 123): Share your setup's codes and words (VeraShare.kt) */
class VeraSharePartsTest {
    @Test
    fun codesComeFromAnythingTypedPastedOrScanned() {
        assertEquals("K7P4QX9M", VeraShareParts.code("k7p4 qx9m"))
        assertEquals("K7P4QX9M", VeraShareParts.code("vera-share:K7P4QX9M"))
        // (no I, O, 0 or 1 in a code: they can't be told apart from 1, 0, O and I)
        assertEquals("K7P4QX9M", VeraShareParts.code("K7P4-QX9M-I0O1"))
        assertEquals("ABCDEFGH", VeraShareParts.code("abcdefghjk"))
        assertEquals("K7P4 QX9M", VeraShareParts.shown("K7P4QX9M"))
        assertEquals("K7P", VeraShareParts.shown("K7P"))
    }

    @Test
    fun whatTheyGetIsSaidAsASentence() {
        assertEquals("addons", VeraShareParts.what(home = false, settings = false))
        assertEquals("addons and Home", VeraShareParts.what(home = true, settings = false))
        assertEquals("addons, Home and settings", VeraShareParts.what(home = true, settings = true))
    }

    @Test
    fun profilesRowSaysWhoYouShareWith() {
        fun state(links: List<String>, from: List<String> = emptyList()) = JSONObject()
            .put("links", JSONArray(links.map { JSONObject().put("name", it) }))
            .put("from", JSONArray(from.map { JSONObject().put("name", it) }))
        assertNull(VeraShareParts.note(state(emptyList())))
        assertEquals("Sharing with Sam", VeraShareParts.note(state(listOf("Sam"))))
        assertEquals("Sharing with Sam and Jordan", VeraShareParts.note(state(listOf("Sam", "Jordan"))))
        assertEquals("Sharing with Sam, Jordan and 2 more", VeraShareParts.note(state(listOf("Sam", "Jordan", "Kai", "Lee"))))
        assertEquals("You get Alex's setup", VeraShareParts.note(state(emptyList(), listOf("Alex"))))
    }

    @Test
    fun emailsAreMasked() {
        assertEquals("s••••@gmail.com", VeraShareParts.mask("sam@gmail.com"))
        assertEquals("", VeraShareParts.mask(null))
        assertEquals("", VeraShareParts.mask("nobody"))
    }
}
