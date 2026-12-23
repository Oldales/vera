package com.notdxbi.dxbi.tv.diagnostics

import com.notdxbi.dxbi.tv.diagnostics.VeraPluginSecrets.Vault
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Test
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey

/** Saving a key when the phone can no longer read the ones it kept */
class VeraPluginSecretsVaultTest {
    private fun key(): SecretKey = KeyGenerator.getInstance("AES").apply { init(256) }.generateKey()
    private val mine = key()
    private fun blob(key: SecretKey) = VeraPluginSecrets.encryptString("{\"tmdbKey\":\"a\"}", key)

    @Test
    fun `a vault opens with its own key, and there is none before the first save`() {
        assertEquals("a", (VeraPluginSecrets.openVault(blob(mine), mine) as Vault.Open).secrets.getString("tmdbKey"))
        assertEquals(0, (VeraPluginSecrets.openVault(null, mine) as Vault.Open).secrets.length())
    }

    @Test
    fun `one written with another key, damaged or not ours is lost`() {
        assertSame(Vault.Lost, VeraPluginSecrets.openVault(blob(key()), mine))
        assertSame(Vault.Lost, VeraPluginSecrets.openVault("something else", mine))
        assertSame(Vault.Lost, VeraPluginSecrets.openVault(VeraPluginSecrets.encryptString("not json", mine), mine))
    }

    @Test
    fun `one that only cannot be opened right now is not lost`() {
        // (a key the cipher refuses, as when the Keystore doesn't answer)
        val refused = object : SecretKey {
            override fun getAlgorithm() = "AES"
            override fun getFormat(): String? = null
            override fun getEncoded(): ByteArray? = null
        }
        assertSame(Vault.Unavailable, VeraPluginSecrets.openVault(blob(mine), refused))
    }

    @Test
    fun `a key the viewer saves starts a new vault in a lost one's place`() {
        assertEquals(0, VeraPluginSecrets.vaultForSave(Vault.Lost, "tmdbKey", removing = false)!!.length())
        assertEquals(0, VeraPluginSecrets.vaultForSave(Vault.Lost, "veraBorrowedKey", removing = true)!!.length())
        // (the page saves the borrowed key by itself)
        assertNull(VeraPluginSecrets.vaultForSave(Vault.Lost, "veraBorrowedKey", removing = false))
    }

    @Test
    fun `an open vault is written to, one that can't be opened right now never replaced`() {
        val kept = JSONObject("{\"tvdbKey\":\"b\"}")
        assertSame(kept, VeraPluginSecrets.vaultForSave(Vault.Open(kept), "tmdbKey", removing = false))
        assertNull(VeraPluginSecrets.vaultForSave(Vault.Unavailable, "tmdbKey", removing = false))
        assertNull(VeraPluginSecrets.vaultForSave(Vault.Unavailable, "tmdbKey", removing = true))
    }

    @Test
    fun `the viewer hears of a key of theirs that wasn't saved, not of a removal or the borrowed one`() {
        assertTrue(VeraPluginSecrets.tellsUnsaved("tmdbKey", removing = false))
        assertFalse(VeraPluginSecrets.tellsUnsaved("tmdbKey", removing = true))
        assertFalse(VeraPluginSecrets.tellsUnsaved("veraBorrowedKey", removing = false))
        for (gone in listOf(null, JSONObject.NULL, "")) assertTrue(VeraPluginSecrets.isRemoval(gone))
        assertFalse(VeraPluginSecrets.isRemoval("a"))
    }
}
