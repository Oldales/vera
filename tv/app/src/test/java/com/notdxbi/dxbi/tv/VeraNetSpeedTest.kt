package com.notdxbi.dxbi.tv

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import com.notdxbi.dxbi.tv.playback.VeraNetSpeedCore

class VeraNetSpeedTest {

    @Test
    fun asymmetricEwmaStallHandlingHeadroomFloorHandleResetAndTtlDecay() {
        val c = VeraNetSpeedCore()
        val t0 = 1_700_000_000_000L

        // Unmeasured returns null
        assertNull(c.budget("wifi", 101L, t0))

        // First healthy wifi measurement: 40 Mbps -> 0.70 headroom -> 28.0 Mbps cap
        assertTrue(c.recordHealthy("wifi", 101L, 40.0, t0))
        val b1 = c.budget("wifi", 101L, t0 + 1000)
        assertNotNull(b1)
        assertEquals(40.0, b1!!.mbps, 0.0)
        assertEquals(28.0, b1.cap, 0.0)
        assertEquals("wifi", b1.bucket)

        // Moderate downward healthy EWMA (alpha = 0.30): 40 -> 20 => 40 + 0.3*(20-40) = 34.0
        assertTrue(c.recordHealthy("wifi", 101L, 20.0, t0 + 2000))
        assertEquals(34.0, c.sample("wifi")!!.mbps, 0.0)

        // Fast upward healthy EWMA (alpha = 0.50): 34 -> 50 => 34 + 0.5*(50-34) = 42.0
        assertTrue(c.recordHealthy("wifi", 101L, 50.0, t0 + 3000))
        assertEquals(42.0, c.sample("wifi")!!.mbps, 0.0)

        // Silent server drop (stallMbps == 0) MUST NOT poison wifi estimate
        assertFalse(c.recordStall("wifi", 101L, 0.0, 24.0, t0 + 4000))
        assertEquals(42.0, c.sample("wifi")!!.mbps, 0.0)

        // Stall where wire kept up with file (stallMbps >= fileMbps * 0.90) MUST NOT poison estimate
        assertFalse(c.recordStall("wifi", 101L, 23.0, 24.0, t0 + 5000))
        assertEquals(42.0, c.sample("wifi")!!.mbps, 0.0)

        // Confirmed VPN bandwidth stall (12 Mbps on 24 Mbps file) drops sharply & applies 0.60 VPN headroom -> 7.2 Mbps cap
        assertTrue(c.recordHealthy("vpn", 202L, 30.0, t0 + 6000))
        assertTrue(c.recordStall("vpn", 202L, 12.0, 24.0, t0 + 7000))
        val vpnB = c.budget("vpn", 202L, t0 + 8000)
        assertNotNull(vpnB)
        assertEquals(12.0, vpnB!!.mbps, 0.0)
        assertEquals(7.2, vpnB.cap, 0.0)

        // Floor at 6.0 Mbps even on terrible hotel Wi-Fi (4 Mbps -> 2.8 raw -> floored to 6.0)
        assertTrue(c.recordStall("mobile data", 303L, 4.0, 10.0, t0 + 9000))
        val mobB = c.budget("mobile data", 303L, t0 + 10000)
        assertNotNull(mobB)
        assertEquals(6.0, mobB!!.cap, 0.0)

        // Switching Wi-Fi AP (networkHandle changes 101 -> 999) resets live estimate immediately
        assertNull(c.budget("wifi", 999L, t0 + 11000))

        // 24-hour TTL decay expires stale VPN sample
        assertNull(c.budget("vpn", 202L, t0 + 7000 + VeraNetSpeedCore.DECAY_MS + 1000))
    }
}
