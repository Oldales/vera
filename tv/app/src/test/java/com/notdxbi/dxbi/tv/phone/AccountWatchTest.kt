package com.notdxbi.dxbi.tv.phone

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AccountWatchTest {

    private fun account(
        signedIn: Boolean = true,
        email: String? = "master@example.com",
        accountId: String? = "parent-123",
    ) = Account(
        signedIn = signedIn,
        email = email,
        avatar = null,
        addons = emptyList(),
        accountId = accountId,
    )

    @Test
    fun accountFromParsesParentAccountIdAndFallsBackToEmail() {
        val withId = Account.from(
            JSONObject()
                .put("signedIn", true)
                .put("veraShareAccount", "parent-123")
                .put("user", JSONObject().put("email", "sub@profiles.stremio.com")),
        )!!
        assertEquals("parent-123", withId.accountId)
        assertEquals("parent-123", withId.accountKey)

        val legacy = Account.from(
            JSONObject()
                .put("signedIn", true)
                .put("user", JSONObject().put("email", "master@example.com")),
        )!!
        assertEquals(null, legacy.accountId)
        assertEquals("master@example.com", legacy.accountKey)

        val signedOut = Account.from(
            JSONObject()
                .put("signedIn", false)
                .put("veraShareAccount", "parent-123")
                .put("user", JSONObject().put("email", "master@example.com")),
        )!!
        assertEquals("", signedOut.accountKey)
    }

    @Test
    fun premiumSubProfileSwitchWithDifferentEmailIsNoChange() {
        val master = account(email = "master@example.com", accountId = "parent-123")
        val subA = account(email = "sub-a@profiles.stremio.com", accountId = "parent-123")
        val subB = account(email = "sub-b@profiles.stremio.com", accountId = "parent-123")
        val subNoEmail = account(email = null, accountId = "parent-123")

        val s0 = AccountWatchState.from(master)
        val (t1, s1) = classifyAccountTransition(s0, subA)
        assertEquals(AccountTransition.NoChange, t1)
        assertEquals(AccountWatchState("parent-123", hasId = true), s1)

        val (t2, s2) = classifyAccountTransition(s1, subB)
        assertEquals(AccountTransition.NoChange, t2)
        assertEquals(AccountWatchState("parent-123", hasId = true), s2)

        val (t3, s3) = classifyAccountTransition(s2, subNoEmail)
        assertEquals(AccountTransition.NoChange, t3)
        assertEquals(AccountWatchState("parent-123", hasId = true), s3)

        val (t4, s4) = classifyAccountTransition(s3, master)
        assertEquals(AccountTransition.NoChange, t4)
        assertEquals(AccountWatchState("parent-123", hasId = true), s4)
    }

    @Test
    fun legacyEmailCacheUpgradesToAccountIdEvenWhenSubprofileEmailDiffers() {
        val legacyCached = account(email = "master@example.com", accountId = null)
        val liveSameEmail = account(email = "master@example.com", accountId = "parent-123")
        val liveSubprofile = account(email = "sub@profiles.stremio.com", accountId = "parent-123")

        val prev = AccountWatchState.from(legacyCached)
        assertEquals(AccountWatchState("master@example.com", hasId = false), prev)

        val (t1, n1) = classifyAccountTransition(prev, liveSameEmail)
        assertEquals(AccountTransition.UpgradeKey, t1)
        assertEquals(AccountWatchState("parent-123", hasId = true), n1)

        val (t2, n2) = classifyAccountTransition(prev, liveSubprofile)
        assertEquals(AccountTransition.UpgradeKey, t2)
        assertEquals(AccountWatchState("parent-123", hasId = true), n2)
    }

    @Test
    fun signedInWithEmptyKeyPreservesPreviousState() {
        val prev = AccountWatchState("parent-123", hasId = true)
        val emptySignedIn = account(signedIn = true, email = null, accountId = null)

        val (t1, s1) = classifyAccountTransition(prev, emptySignedIn)
        assertEquals(AccountTransition.NoChange, t1)
        assertEquals(prev, s1)

        val (t2, s2) = classifyAccountTransition(prev, null)
        assertEquals(AccountTransition.NoChange, t2)
        assertEquals(prev, s2)
    }

    @Test
    fun differentAccountIdsTriggerAccountSwitch() {
        val acctA = account(email = "alice@example.com", accountId = "parent-123")
        val acctB = account(email = "bob@example.com", accountId = "parent-999")

        val (t, next) = classifyAccountTransition(AccountWatchState.from(acctA), acctB)
        assertEquals(AccountTransition.SwitchedAccount, t)
        assertEquals(AccountWatchState("parent-999", hasId = true), next)
    }

    @Test
    fun signInFromSignedOutAndFromGuestAndSignOut() {
        val acct = account(email = "alice@example.com", accountId = "parent-123")
        val signedOut = account(signedIn = false, email = null, accountId = null)

        val (tSignIn, sSignedIn) = classifyAccountTransition(AccountWatchState(), acct, fromGuest = false)
        assertEquals(AccountTransition.SignedIn, tSignIn)
        assertEquals(AccountWatchState("parent-123", hasId = true), sSignedIn)

        val (tGuest, sGuest) = classifyAccountTransition(AccountWatchState(), acct, fromGuest = true)
        assertEquals(AccountTransition.SwitchedAccount, tGuest)
        assertEquals(AccountWatchState("parent-123", hasId = true), sGuest)

        val (tOut, sOut) = classifyAccountTransition(sSignedIn, signedOut)
        assertEquals(AccountTransition.SignedOut, tOut)
        assertEquals(AccountWatchState("", hasId = false), sOut)
    }

    @Test
    fun startupProfilesMatchBothAccountIdAndLegacyEmailTag() {
        val acct = account(email = "master@example.com", accountId = "parent-123")
        assertTrue(veraStartupMatchesAccount("parent-123", acct))
        assertTrue(veraStartupMatchesAccount("master@example.com", acct))
        assertFalse(veraStartupMatchesAccount("other-999", acct))
        assertFalse(veraStartupMatchesAccount("other@example.com", acct))
        assertFalse(veraStartupMatchesAccount("", acct))
        assertFalse(veraStartupMatchesAccount("parent-123", acct.copy(signedIn = false)))
        assertFalse(veraStartupMatchesAccount("parent-123", null))
    }
}
