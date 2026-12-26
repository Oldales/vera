package com.notdxbi.dxbi.tv.lab

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Point
import android.os.SystemClock
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Configurator
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraLaunchIntro
import java.io.File
import java.util.regex.Pattern
import org.junit.Before
import org.junit.Rule
import org.junit.rules.TestName

/**
 * Opens the app on a made-up account (src/lab, ios/Tests/Fixtures) and keeps pictures of it in [FOLDER].
 * tools/android-screens.py runs each test in a process of its own, on a cleared app, and fetches the pictures.
 */
abstract class ScreenCase {
    protected val instrumentation = InstrumentationRegistry.getInstrumentation()
    protected val app: Context = instrumentation.targetContext
    protected val device: UiDevice = UiDevice.getInstance(instrumentation)

    @get:Rule val test = TestName()

    @Before
    fun noWaiting() {
        // (Lumi and the billboard never stop moving, so the screen is never "idle": each step waits for what it needs)
        Configurator.getInstance().waitForIdleTimeout = 0
        Configurator.getInstance().waitForSelectorTimeout = 0
        device.executeShellCommand("mkdir -p $FOLDER")
        // Android's own words that would cover the app: how to leave the full screen, and an app that's slow to answer
        device.executeShellCommand("settings put secure immersive_mode_confirmations confirmed")
        device.executeShellCommand("settings put global hide_error_dialogs 1")
        // Its own movement of a window that opens (Vera's own animations follow another setting, which stays as it is)
        device.executeShellCommand("settings put global window_animation_scale 0")
        device.executeShellCommand("settings put global transition_animation_scale 0")
        device.executeShellCommand("settings put global sysui_demo_allowed 1")
        statusBar("notifications -e visible false", "battery -e level 100 -e plugged false")
    }

    /** The same status bar on every picture. Said again before each one: a slow phone forgets it, or wasn't ready to hear it */
    private fun statusBar(vararg more: String) {
        for (said in listOf("enter", "clock -e hhmm 0900", "network -e wifi show -e level 4 -e fully true -e mobile hide") + more) {
            device.executeShellCommand("cmd activity broadcast -a com.android.systemui.demo -e command $said")
        }
    }

    protected fun open(fixture: String = "android") {
        Lab.fixture = fixture
        // (What's new would be in the way)
        app.getSharedPreferences("updates", Context.MODE_PRIVATE).edit().putLong("veraWhatsNewSeen", Long.MAX_VALUE).commit()
        app.startActivity(Intent(app, LabDoor::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        if (!until { LabDoor.here != null && device.hasObject(By.pkg(app.packageName)) }) throw AssertionError("the lab's first screen never came")
        instrumentation.runOnMainSync {
            LabDoor.here!!.startActivity(Intent().setComponent(ComponentName(app.packageName, "com.notdxbi.dxbi.tv.MainActivity")))
        }
        // (Lumi's launch plays over a screen that already has its words: nothing is tapped or kept until it's over)
        until(30_000) { VeraLaunchIntro.holdsPicker }
        until(WAIT) { !VeraLaunchIntro.holdsPicker }
        SystemClock.sleep(1_500)
    }

    /** Whether [so] came true in time */
    protected fun until(within: Long = WAIT, so: () -> Boolean): Boolean {
        val end = SystemClock.uptimeMillis() + within
        while (!so()) {
            if (SystemClock.uptimeMillis() > end) return false
            SystemClock.sleep(50)
        }
        return true
    }

    /** The keyboard comes a moment after its field */
    protected fun keyboard() {
        if (!until(20_000) { "mInputShown=true" in device.executeShellCommand("dumpsys input_method") }) throw AssertionError("the keyboard never came")
    }

    /** What says exactly [text], or else has it in what it says */
    protected fun find(text: String): UiObject2? {
        val part = Pattern.compile(".*" + Pattern.quote(text) + ".*", Pattern.CASE_INSENSITIVE or Pattern.DOTALL)
        return best(seen(By.text(text)) + seen(By.desc(text))) ?: best(seen(By.text(part)) + seen(By.desc(part)))
    }

    private fun seen(what: BySelector): List<UiObject2> = device.findObjects(what).filter { !it.visibleBounds.isEmpty }

    /** One that takes a tap, over a heading or a label with the same words */
    private fun best(found: List<UiObject2>): UiObject2? =
        found.firstOrNull { one -> generateSequence(one) { it.parent }.any { it.isClickable } } ?: found.firstOrNull()

    protected fun shows(text: String, within: Long = 2_000): Boolean {
        val end = SystemClock.uptimeMillis() + within
        do {
            if (runCatching { find(text) }.getOrNull() != null) return true
            SystemClock.sleep(150)
        } while (SystemClock.uptimeMillis() < end)
        return false
    }

    /** An empty screen fails here: each step says what has to be on it */
    protected fun waitFor(text: String) {
        if (shows(text, WAIT)) return
        keep("failed-${test.methodName}")
        throw AssertionError("\"$text\" never showed. On screen: ${words()}")
    }

    protected fun gone(text: String) {
        val end = SystemClock.uptimeMillis() + WAIT
        while (shows(text, 0)) {
            if (SystemClock.uptimeMillis() > end) throw AssertionError("\"$text\" is still there")
            SystemClock.sleep(150)
        }
    }

    protected fun words(): List<String> =
        device.findObjects(By.pkg(app.packageName)).mapNotNull { runCatching { it.text ?: it.contentDescription }.getOrNull() }.filter { it.isNotBlank() }.distinct()

    protected fun middle(text: String): Point {
        waitFor(text)
        // (what's sliding in is tapped where it stops)
        var at = runCatching { find(text)?.visibleCenter }.getOrNull()
        repeat(20) {
            SystemClock.sleep(120)
            val now = runCatching { find(text)?.visibleCenter }.getOrNull()
            if (now != null && now == at) return now
            at = now
        }
        return at ?: throw AssertionError("\"$text\" went away")
    }

    protected fun tap(text: String) = middle(text).let { device.click(it.x, it.y) }

    protected fun hold(text: String) = middle(text).let { device.swipe(it.x, it.y, it.x, it.y, 160) }

    /** In the field that's open, once the keyboard is there: it would come up under the next tap */
    protected fun type(text: String) {
        keyboard()
        val end = SystemClock.uptimeMillis() + WAIT
        while (true) {
            val field = device.findObjects(By.clazz("android.widget.EditText")).firstOrNull { it.isFocused }
            if (field != null) return field.setText(text)
            if (SystemClock.uptimeMillis() > end) throw AssertionError("no field to type \"$text\" in")
            SystemClock.sleep(150)
        }
    }

    protected fun back() = device.pressBack()

    /** Down the page until [text] is on it, clear of the tab bar, or as far up as the page's end lets it come */
    protected fun scrollTo(text: String) {
        var before: Point? = null
        var still = 0
        repeat(24) {
            val at = if (shows(text, 300)) runCatching { find(text)?.visibleCenter }.getOrNull() else null
            still = if (at != null && at == before) still + 1 else 0
            if (at != null && (at.y < device.displayHeight * 0.85f || still == 2)) return
            before = at
            drag(if (at != null) 0.2f else 0.4f)
        }
        waitFor(text)
    }

    /** Up the page by [part] of the screen (down it when negative) */
    protected fun drag(part: Float) {
        val x = (device.displayWidth * 0.5f).toInt()
        val from = (device.displayHeight * (if (part > 0) 0.8f else 0.35f)).toInt()
        // (the finger rests at the end: no fling)
        device.swipe(arrayOf(Point(x, from), Point(x, (from - device.displayHeight * part).toInt()), Point(x, (from - device.displayHeight * part).toInt())), 40)
        SystemClock.sleep(400)
    }

    /** A picture of the whole screen, once two in a row are the same (or after 4 s: some screens never stop moving) */
    protected fun shot(name: String) {
        settled()
        keep(name)
    }

    protected fun settled(): Bitmap? {
        statusBar()
        val end = SystemClock.uptimeMillis() + 4_000
        var before: Bitmap? = null
        while (true) {
            SystemClock.sleep(500)
            val now = instrumentation.uiAutomation.takeScreenshot()
            if (now != null && before != null && now.sameAs(before) || SystemClock.uptimeMillis() > end) return now
            before = now
        }
    }

    /** A page from top to bottom: [name], [name]-2, [name]-3… as far as it goes */
    protected fun pages(name: String, most: Int = 6) {
        var last = settled()
        keep(name)
        for (page in 2..most) {
            drag(0.55f)
            val now = settled()
            if (now == null || last == null || alike(now, last)) return
            last = now
            keep("$name-$page")
        }
    }

    /** All but the same: something small may still be moving on it (Lumi, a spinner) */
    private fun alike(one: Bitmap, other: Bitmap): Boolean {
        // (a screenshot is in the graphics memory, where its pixels can't be read one by one)
        val a = one.copy(Bitmap.Config.ARGB_8888, false)
        val b = other.copy(Bitmap.Config.ARGB_8888, false)
        var different = 0
        var all = 0
        for (y in 0 until minOf(a.height, b.height) step 12) for (x in 0 until minOf(a.width, b.width) step 12) {
            all++
            if (a.getPixel(x, y) != b.getPixel(x, y)) different++
        }
        return different * 100 < all
    }

    /** The screen as it is this moment */
    protected fun keep(name: String) {
        device.executeShellCommand("screencap -p $FOLDER/$name.png")
    }

    /** Only its top left corner, [wide] by [tall] */
    protected fun keepCorner(name: String, wide: Int, tall: Int) {
        val all = instrumentation.uiAutomation.takeScreenshot().copy(Bitmap.Config.ARGB_8888, false)
        val part = Bitmap.createBitmap(all, 0, 0, minOf(wide, all.width), minOf(tall, all.height))
        // (only the shell may write in [FOLDER])
        val file = File(app.externalCacheDir, "$name.png")
        file.outputStream().use { part.compress(Bitmap.CompressFormat.PNG, 100, it) }
        device.executeShellCommand("cp ${file.path} $FOLDER/$name.png")
    }

    companion object {
        /** (not the app's own folder: clearing the app between tests would empty it) */
        const val FOLDER = "/data/local/tmp/vera-screens"
        /** (long: the first start on a slow emulator takes over half a minute) */
        private const val WAIT = 90_000L
    }
}
