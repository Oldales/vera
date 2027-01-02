package com.notdxbi.dxbi.tv.lab

import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLook
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraStarting
import org.junit.Test

/**
 * Taps beside Lumi while a video loads, on its three loading screens: the entrance goes on, and never starts over.
 *
 * Not one of ScreenTests, so GitHub doesn't run it: it draws about 3 frames a second there, where this takes 7 minutes and
 * taps get lost. Run it after a change to Lumi's touch, with the lab app and its tests installed (assembleMobileLab
 * assembleMobileLabAndroidTest):
 *
 *     adb shell am instrument -w -e class com.notdxbi.dxbi.tv.lab.BesideLumiTest com.oldales.vera.lab.test/androidx.test.runner.AndroidJUnitRunner
 */
class BesideLumiTest : ScreenCase() {
    @Test
    fun besideLumi() {
        open("android-ticket")
        waitForHome()
        tap("More Info")
        waitFor("Two engineers")
        tap("Streams")
        for (style in listOf("lumi_flare", "lumi", "lumi_spiral")) {
            instrumentation.runOnMainSync { VeraLook.setStartScreenStyle(style) }
            tap("Play the best stream")
            waitFor("Starting…")
            // (until then the list still lies over the loading screen, and takes the tap)
            if (!until { VeraStarting.ticket.value?.covers == true && !shows("Any quality", 0) }) throw AssertionError("$style: the list never went")
            val lumi = VeraStarting.activeStage.value ?: throw AssertionError("$style: no Lumi on the loading screen")
            for ((x, y) in listOf(0.2f to 0.42f, 0.8f to 0.42f, 0.2f to 0.42f)) {
                // (the test moves Lumi's clock on itself, or a slow phone is still at it when the loading screen gives up, after 40 s.
                // With the star on Lumi: while it's away, a tap did nothing before either)
                var tappedAt = 0f
                instrumentation.runOnMainSync {
                    while (!lumi.starReady) lumi.step(1f / 60f)
                    tappedAt = lumi.introElapsed
                }
                device.click((device.displayWidth * x).toInt(), (device.displayHeight * y).toInt())
                // (the eyes went to the finger's side, and it's gone again. Each tap is on the other side than the one before)
                val arrived = until {
                    var there = false
                    instrumentation.runOnMainSync { there = lumi.pointerX * (x - 0.5f) > 0f && !lumi.pointerActive }
                    there
                }
                if (!arrived) throw AssertionError("$style: the tap at $x, $y never reached Lumi")
                var startedOver = false
                instrumentation.runOnMainSync {
                    // (it would dip first, then start from 0: by now it can have done both)
                    startedOver = lumi.introElapsed < tappedAt
                    repeat(30) {
                        val before = lumi.introElapsed
                        lumi.step(1f / 60f)
                        if (lumi.replayDipRemaining > 0f || lumi.introElapsed <= before) startedOver = true
                    }
                }
                if (startedOver) throw AssertionError("$style: a tap at $x, $y started the entrance over")
            }
            if (VeraStarting.activeStage.value !== lumi) throw AssertionError("$style: the loading screen has another Lumi now")
            keep("beside-$style")
            back()
            waitFor("Any quality")
        }
    }
}
