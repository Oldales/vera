package com.notdxbi.dxbi.tv.phone.ui.settings

import com.notdxbi.dxbi.tv.phone.Setting
import com.notdxbi.dxbi.tv.phone.ui.deleteHistoryError
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraSettingsCatalogTest {
    private fun typed(key: String, value: String?, sharedBy: String = "") =
        Setting(key, "input", key, "", "", emptyList(), value, sharedBy)

    private fun keysOf(section: String) = SECTIONS.first { it.name == section }.keys

    @Test
    fun everySettingHasOnePlace() {
        val keys = SECTIONS.flatMap { it.keys }
        assertEquals(emptyList<String>(), keys.groupBy { it }.filterValues { it.size > 1 }.keys.toList())
    }

    @Test
    fun everySectionIsInTheIndexOnce() {
        assertEquals((SECTIONS.map { it.name } + "More").sorted(), INDEX_GROUPS.flatMap { it.second }.sorted())
    }

    @Test
    fun keysAndWhatNeedsThemShareOnePage() {
        val page = keysOf("AI & API keys")
        assertTrue(page.containsAll(SECRET + NEEDS_OPENROUTER + listOf("go.syncVault", "veraAiModel")))
        assertEquals(listOf("whoIsWatching", "viewer.adultContent"), keysOf("Profile"))
    }

    @Test
    fun deleteMyDataIsWithPrivacyAndSync() {
        assertEquals("go.deleteData", keysOf("Privacy & sync").last())
        assertTrue(SHORT.containsKey("go.deleteData"))
    }

    @Test
    fun deleteAllHistoryIsUnderWatchStats() {
        val page = keysOf("Privacy & sync")
        assertEquals("go.deleteHistory", page[page.indexOf("watchStats") + 1])
        assertTrue(SHORT.containsKey("go.deleteHistory"))
    }

    @Test
    fun deleteAllHistorySaysWhenItDidNotWork() {
        assertEquals("", deleteHistoryError("""{"ok":true}"""))
        val refused = deleteHistoryError("""{"ok":false,"reason":"storage"}""")
        assertTrue(refused.isNotEmpty())
        assertEquals("an answer nobody knows is no yes", refused, deleteHistoryError("?"))
        assertTrue(deleteHistoryError(null).isNotEmpty() && deleteHistoryError(null) != refused)
    }

    @Test
    fun aKeysRowSaysWhetherItIsThereAndNeverShowsIt() {
        for (key in SECRET) {
            val use = KEY_USES.getValue(key)
            assertEquals("Not added · $use", summary(typed(key, null)))
            assertEquals("Not added · $use", summary(typed(key, "  ")))
            assertEquals("Shared by Sam · $use", summary(typed(key, "", "Sam")))
            val added = summary(typed(key, "made-up-key-123", "Sam"))
            assertEquals("Added · $use", added)
            assertFalse(added.contains("made-up"))
        }
    }

    @Test
    fun clearSaysWhatIsLost() {
        for (key in SECRET) {
            val warning = clearWarning(typed(key, "made-up-key-123"))
            assertTrue(warning.contains(KEY_USES.getValue(key)))
            assertFalse(warning.contains("made-up"))
        }
        assertEquals("Vera goes back to the default model.", clearWarning(typed("veraAiModel", "x/y")))
        assertEquals("This removes every word you typed here.", clearWarning(typed("veraStreamHide", "CAM")))
    }
}
