package com.notdxbi.dxbi.tv.lab

import android.os.SystemClock
import android.util.Log
import androidx.test.platform.app.InstrumentationRegistry
import org.junit.Test

/**
 * For writing a new step of [ScreenTests]: does what it's told and says what's on the screen.
 * `python tools/android-screens.py --serial emulator-5560 --explore "wait:Popular; tap:Search; words; shot:search"`.
 * The others: `hold:words`, `type:words`, `back`, `to:words` (down to them), `drag:0.5` (of the screen), `sleep:2` (seconds), `at:x,y`.
 */
class Explore : ScreenCase() {
    @Test
    fun go() {
        val said = InstrumentationRegistry.getArguments()
        val steps = said.getString("steps") ?: return
        open(said.getString("fixture") ?: "android")
        for (step in String(android.util.Base64.decode(steps, android.util.Base64.DEFAULT)).split(";").map { it.trim() }.filter { it.isNotEmpty() }) {
            val what = step.substringAfter(':', "")
            when (step.substringBefore(':')) {
                "wait" -> waitFor(what)
                "tap" -> tap(what)
                "at" -> what.split(",").map { it.trim().toInt() }.let { (x, y) -> device.click(x, y) }
                "hold" -> hold(what)
                "type" -> type(what)
                "back" -> back()
                "drag" -> drag(what.toFloat())
                "to" -> scrollTo(what)
                "sleep" -> SystemClock.sleep(what.toLong() * 1000)
                "shot" -> shot(what)
                "words" -> words().forEach { Log.i("VeraWords", it.replace('\n', '|')) }
                else -> throw IllegalArgumentException("no such step: $step")
            }
        }
    }
}
