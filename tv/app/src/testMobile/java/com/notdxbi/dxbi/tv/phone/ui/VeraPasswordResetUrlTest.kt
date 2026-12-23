package com.notdxbi.dxbi.tv.phone.ui

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class VeraPasswordResetUrlTest {
    @Test
    fun plainEmailIsAppendedAsIs() {
        assertEquals("https://www.strem.io/reset-password/first.last+tv@mail-host.com", veraPasswordResetUrl("  first.last+tv@mail-host.com "))
    }

    @Test
    fun otherCharactersArePercentEncodedAsUtf8() {
        assertEquals("https://www.strem.io/reset-password/a%2Fb%3Fc%23@x.com", veraPasswordResetUrl("a/b?c#@x.com"))
        assertEquals("https://www.strem.io/reset-password/%C3%A9t%C3%A9@x.fr", veraPasswordResetUrl("été@x.fr"))
    }

    @Test
    fun noEmailYetGivesNoPage() {
        for (e in listOf("", "   ", "name", "@x.com", "name@", "a@b@c", "a b@c.com")) assertNull(e, veraPasswordResetUrl(e))
    }

    @Test
    fun openWebLinkReturnsFallbackWhenNoBrowserHandlesIntent() {
        val msg = "No browser found to open Stremio's sign-up page."
        assertEquals(msg, veraOpenWebLink(msg) { throw android.content.ActivityNotFoundException("no browser") })
        assertNull(veraOpenWebLink(msg) {})
    }
}
