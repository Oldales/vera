package com.notdxbi.dxbi.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.diagnostics.VeraHostMove

class VeraHostMoveTest {
    private val release = "vera-web-cxg.pages.dev"
    private val beta = "beta.vera-web-cxg.pages.dev"

    @Test
    fun freshInstallNeverGetsTheNotice() {
        val s = VeraHostMove.atStart(storedHost = null, currentHost = release, signedInBefore = false, noticeDue = false)
        assertFalse(s.notice)
        assertEquals(release, s.host)
    }

    @Test
    fun upgradeWhileSignedInGetsTheNotice() {
        // (builds before REV 148 stored no address: they loaded web.stremio.com)
        assertTrue(VeraHostMove.atStart(null, release, signedInBefore = true, noticeDue = false).notice)
        assertTrue(VeraHostMove.atStart("web.stremio.com", release, signedInBefore = true, noticeDue = false).notice)
    }

    @Test
    fun upgradeSignedOutOrAsAGuestGetsNone() {
        val s = VeraHostMove.atStart(null, release, signedInBefore = false, noticeDue = false)
        assertFalse(s.notice)
        assertEquals(release, s.host)
    }

    @Test
    fun sameAddressGetsNone() {
        assertFalse(VeraHostMove.atStart(release, release, signedInBefore = true, noticeDue = false).notice)
    }

    @Test
    fun betaAndReleaseAddressChangesCount() {
        assertTrue(VeraHostMove.atStart(release, beta, signedInBefore = true, noticeDue = false).notice)
        assertTrue(VeraHostMove.atStart(beta, release, signedInBefore = true, noticeDue = false).notice)
        assertEquals(beta, VeraHostMove.atStart(release, beta, signedInBefore = true, noticeDue = false).host)
    }

    @Test
    fun aDueNoticeSurvivesARestartBeforeSigningIn() {
        val first = VeraHostMove.atStart(null, release, signedInBefore = true, noticeDue = false)
        // (next start: the page has signed the account out, so nobody is signed in, and the address is stored)
        val again = VeraHostMove.atStart(first.host, release, signedInBefore = false, noticeDue = first.notice)
        assertTrue(again.notice)
        assertEquals(release, again.host)
    }

    @Test
    fun signingInClearsItForGood() {
        val due = VeraHostMove.atStart(null, release, signedInBefore = true, noticeDue = false)
        val done = VeraHostMove.settled(due)
        assertFalse(done.notice)
        assertEquals(release, done.host)
        // (later starts, signed in, same address: never again)
        assertFalse(VeraHostMove.atStart(done.host, release, signedInBefore = true, noticeDue = done.notice).notice)
        assertFalse(VeraHostMove.atStart(done.host, release, signedInBefore = false, noticeDue = done.notice).notice)
    }

    @Test
    fun theSameMoveIsNeverRaisedTwice() {
        val shown = VeraHostMove.settled(VeraHostMove.atStart(null, release, signedInBefore = true, noticeDue = false))
        assertFalse(VeraHostMove.atStart(shown.host, release, signedInBefore = true, noticeDue = shown.notice).notice)
    }
}
