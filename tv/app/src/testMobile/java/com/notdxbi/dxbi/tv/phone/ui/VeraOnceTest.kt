package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraOnce
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class VeraOnceTest {
    @Test fun nothingWaitingAtFirst() {
        assertFalse(VeraOnce().take())
    }

    @Test fun aRequestIsTakenOnce() {
        val once = VeraOnce()
        once.send()
        assertTrue(once.take())
        // (a screen built again after a rotation asks again and finds nothing)
        assertFalse(once.take())
    }

    @Test fun manyRequestsBeforeATakeAreOne() {
        val once = VeraOnce()
        once.send(); once.send(); once.send()
        assertTrue(once.take())
        assertFalse(once.take())
    }

    @Test fun aNewRequestAfterATakeIsTakenAgain() {
        val once = VeraOnce()
        once.send()
        assertTrue(once.take())
        once.send()
        assertTrue(once.take())
    }

    @Test fun waitingChangesOnSendAndClearsOnTake() {
        val once = VeraOnce()
        assertEquals(0, once.waiting.value)
        once.send()
        assertEquals(1, once.waiting.value)
        once.take()
        assertEquals(0, once.waiting.value)
    }
}
