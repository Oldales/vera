package com.notdxbi.dxbi.tv.phone.ui

import androidx.compose.ui.unit.Constraints
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchPastSidesLayout
import com.notdxbi.dxbi.tv.phone.ui.search.VeraTypeTabsLayout

class VeraTypeTabsConstraintsTest {
    @Test
    fun unboundedWidthKeepsInfinityAcrossSubsequentTabs() {
        // Matches horizontalScroll on VeraFilmPage's SeriesTabBar after tapping a season poster:
        // fixed height 44.dp (116 px) and unbounded width (Constraints.Infinity).
        val parent = Constraints(
            minWidth = 0,
            maxWidth = Constraints.Infinity,
            minHeight = 116,
            maxHeight = 116,
        )

        val first = VeraTypeTabsLayout.childConstraints(parent, usedWidth = 0, height = 116)
        assertFalse(first.hasBoundedWidth)
        assertEquals(Constraints.Infinity, first.maxWidth)
        assertEquals(116, first.minHeight)
        assertEquals(116, first.maxHeight)

        // Previously subtracted first tab width (223 px) from Int.MAX_VALUE -> 2147483424 -> crash.
        val second = VeraTypeTabsLayout.childConstraints(parent, usedWidth = 223, height = 116)
        assertFalse(second.hasBoundedWidth)
        assertEquals(Constraints.Infinity, second.maxWidth)
        assertEquals(116, second.minHeight)
        assertEquals(116, second.maxHeight)
    }

    @Test
    fun boundedWidthSubtractsUsedWidthAndClampsAtZero() {
        val parent = Constraints(
            minWidth = 0,
            maxWidth = 600,
            minHeight = 116,
            maxHeight = 116,
        )

        val first = VeraTypeTabsLayout.childConstraints(parent, usedWidth = 0, height = 116)
        assertTrue(first.hasBoundedWidth)
        assertEquals(600, first.maxWidth)

        val second = VeraTypeTabsLayout.childConstraints(parent, usedWidth = 223, height = 116)
        assertTrue(second.hasBoundedWidth)
        assertEquals(377, second.maxWidth)

        val overflow = VeraTypeTabsLayout.childConstraints(parent, usedWidth = 700, height = 116)
        assertTrue(overflow.hasBoundedWidth)
        assertEquals(0, overflow.maxWidth)
    }

    @Test
    fun searchPastSidesPreservesUnboundedWidthInsteadOfOverflowingInfinity() {
        val unbounded = Constraints(
            minWidth = 0,
            maxWidth = Constraints.Infinity,
            minHeight = 0,
            maxHeight = 116,
        )
        val out = VeraSearchPastSidesLayout.childConstraints(unbounded, sidePx = 42)
        assertFalse(out.hasBoundedWidth)
        assertEquals(Constraints.Infinity, out.maxWidth)

        val bounded = Constraints(
            minWidth = 0,
            maxWidth = 1000,
            minHeight = 0,
            maxHeight = 116,
        )
        val widened = VeraSearchPastSidesLayout.childConstraints(bounded, sidePx = 42)
        assertTrue(widened.hasBoundedWidth)
        assertEquals(1084, widened.minWidth)
        assertEquals(1084, widened.maxWidth)
    }
}
