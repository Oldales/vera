package com.notdxbi.dxbi.tv.lab

import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.Color
import android.graphics.Point
import android.os.SystemClock
import androidx.test.platform.app.InstrumentationRegistry
import androidx.test.uiautomator.By
import androidx.test.uiautomator.BySelector
import androidx.test.uiautomator.Configurator
import androidx.test.uiautomator.UiDevice
import androidx.test.uiautomator.UiObject2
import com.notdxbi.dxbi.tv.phone.ui.settings.VeraWelcome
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

    private val shotDir: File get() = File(app.externalCacheDir, "vera-screens").apply { mkdirs() }

    @Before
    fun noWaiting() {
        // (Lumi and the billboard never stop moving, so the screen is never "idle": each step waits for what it needs)
        Configurator.getInstance().waitForIdleTimeout = 0
        Configurator.getInstance().waitForSelectorTimeout = 0
        shotDir.listFiles()?.forEach { it.delete() }
        val prepared = InstrumentationRegistry.getArguments().getString("prepared") == "1"
        if (!prepared && !devicePrepared) {
            // Android's own words that would cover the app, and its window transitions (Vera's own animations stay on)
            runShell(
                "mkdir -p $FOLDER",
                "settings put secure immersive_mode_confirmations confirmed",
                "settings put global hide_error_dialogs 1",
                "settings put global window_animation_scale 0",
                "settings put global transition_animation_scale 0",
                "settings put global sysui_demo_allowed 1",
                "settings put secure icon_blacklist wifi,mobile",
                "cmd uimode night no",
            )
            devicePrepared = true
        }
    }

    /** Runs several shell commands in one fork (UiAutomation.executeShellCommand does not invoke sh -c by itself) */
    private fun runShell(vararg commands: String) {
        val script = File(app.externalCacheDir, "vera-screens-cmd.sh")
        script.writeText(commands.joinToString("\n") + "\n")
        device.executeShellCommand("sh ${script.path}")
        script.delete()
    }

    /** The same status bar on every picture, set in one shell call once the app is open */
    protected fun statusBar() = runShell(*STATUS_BAR_COMMANDS)

    protected fun open(fixture: String = "android") {
        Lab.fixture = fixture
        // (What's new would be in the way)
        app.getSharedPreferences("updates", Context.MODE_PRIVATE).edit().putLong("veraWhatsNewSeen", Long.MAX_VALUE).commit()
        app.startActivity(Intent(app, LabDoor::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
        if (!until { LabDoor.here != null && device.hasObject(By.pkg(app.packageName)) }) throw AssertionError("the lab's first screen never came")
        instrumentation.runOnMainSync {
            VeraLaunchIntro.skip()
            LabDoor.here!!.startActivity(Intent().setComponent(ComponentName(app.packageName, "com.notdxbi.dxbi.tv.MainActivity")))
        }
        statusBar()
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

    /** The keyboard comes a moment after its field, and is drawn a moment after Android says it's there: light, where Vera is dark */
    protected fun keyboard() {
        if (!until(20_000) { "mInputShown=true" in device.executeShellCommand("dumpsys input_method") }) throw AssertionError("the keyboard never came")
        if (!until(20_000) { Color.red(colour(0.01f, 0.8f)) > 200 }) throw AssertionError("the keyboard was never drawn")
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

    /** Home with its rows, and its header done with the welcome: that waits for the profile, then a moment, and only then goes small */
    protected fun waitForHome() {
        waitFor("Continue Watching")
        if (!until { VeraWelcome.progress.floatValue >= 1f }) {
            keep("failed-${test.methodName}")
            throw AssertionError("Home's welcome never ended")
        }
        // (its line slides in a little longer)
        SystemClock.sleep(500)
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
        device.swipe(arrayOf(Point(x, from), Point(x, (from - device.displayHeight * part).toInt()), Point(x, (from - device.displayHeight * part).toInt())), 30)
        SystemClock.sleep(350)
    }

    protected fun capture(): Bitmap? {
        val raw = instrumentation.uiAutomation.takeScreenshot() ?: return null
        if (raw.config != Bitmap.Config.HARDWARE) return raw
        return raw.copy(Bitmap.Config.ARGB_8888, false).also { raw.recycle() }
    }

    /** A picture of the whole screen, once it's still ([settled]) */
    protected fun shot(name: String) {
        statusBar()
        val shown = settled()
        if (shown != null) {
            save(name, shown)
            shown.recycle()
        } else {
            keep(name)
        }
    }

    /**
     * The screen once nothing on it has changed for [stillMs], or after [maxMs]: some never stop moving. (Two that are the
     * same aren't enough: on a slow phone a menu, a keyboard or a page can still be on its way.)
     */
    protected fun settled(initial: Bitmap? = null, maxMs: Long = 6_000, stepMs: Long = 500, stillMs: Long = 1_500): Bitmap? {
        val end = SystemClock.uptimeMillis() + maxMs
        var before = initial
        var since = SystemClock.uptimeMillis()
        while (true) {
            SystemClock.sleep(stepMs)
            val at = SystemClock.uptimeMillis()
            val now = capture()
            val same = now != null && before != null && alike(now, before, maxPerThousand = 3)
            before?.recycle()
            if (!same) since = at
            if (at - since >= stillMs || at >= end) return now
            before = now
        }
    }

    /** A page from top to bottom: [name], [name]-2, [name]-3… as far as it goes */
    protected fun pages(name: String, most: Int = 6) {
        statusBar()
        var last = settled()
        if (last != null) save(name, last) else keep(name)
        try {
            for (page in 2..most) {
                drag(0.55f)
                val quick = capture()
                if (quick == null || last == null) {
                    quick?.recycle()
                    return
                }
                // (never stop on one frame alone: wait one settle step so a delayed redraw still registers)
                val now = settled(initial = quick)
                if (now == null || alike(now, last)) {
                    now?.recycle()
                    return
                }
                last.recycle()
                last = now
                save("$name-$page", now)
            }
        } finally {
            last?.recycle()
        }
    }

    /** All but the same: something small may still be moving on it (Lumi, a spinner) */
    private fun alike(one: Bitmap, other: Bitmap, maxPerThousand: Int = 10): Boolean {
        if (one.width != other.width || one.height != other.height) return false
        var different = 0
        var all = 0
        for (y in 0 until one.height step 12) for (x in 0 until one.width step 12) {
            all++
            if (one.getPixel(x, y) != other.getPixel(x, y)) different++
        }
        return different * 1000 < all * maxPerThousand
    }

    protected fun save(name: String, bitmap: Bitmap, copyNow: Boolean = true) {
        val file = File(shotDir, "$name.png")
        file.outputStream().use { bitmap.compress(Bitmap.CompressFormat.PNG, 100, it) }
        if (copyNow) {
            device.executeShellCommand("cp ${file.path} $FOLDER/$name.png")
            file.delete()
        }
    }

    protected fun flushShots() {
        val files = shotDir.listFiles { f -> f.extension == "png" } ?: return
        if (files.isEmpty()) return
        runShell("cp ${shotDir.path}/*.png $FOLDER/", "rm -f ${shotDir.path}/*.png")
    }

    /** The colour on the screen now, [x] and [y] from 0 to 1: for what has no words to wait for */
    protected fun colour(x: Float, y: Float): Int {
        val shown = capture() ?: return Color.BLACK
        return shown.getPixel((shown.width * x).toInt(), (shown.height * y).toInt()).also { shown.recycle() }
    }

    /** The screen as it is this moment */
    protected fun keep(name: String) {
        val shown = capture()
        if (shown != null) {
            save(name, shown)
            shown.recycle()
        } else {
            device.executeShellCommand("screencap -p $FOLDER/$name.png")
        }
    }

    /** Only its top left corner, [wide] by [tall], from [shown] */
    protected fun saveCorner(name: String, shown: Bitmap, wide: Int, tall: Int, copyNow: Boolean = true) {
        val part = Bitmap.createBitmap(shown, 0, 0, minOf(wide, shown.width), minOf(tall, shown.height))
        try {
            save(name, part, copyNow = copyNow)
        } finally {
            if (part !== shown) part.recycle()
        }
    }

    companion object {
        /** (not the app's own folder: clearing the app between tests would empty it) */
        const val FOLDER = "/data/local/tmp/vera-screens"
        /** (long: the first start on a slow emulator takes over half a minute) */
        private const val WAIT = 90_000L
        @Volatile private var devicePrepared = false
        private val STATUS_BAR_COMMANDS = arrayOf(
            "cmd activity broadcast -a com.android.systemui.demo -e command enter",
            "cmd activity broadcast -a com.android.systemui.demo -e command clock -e hhmm 0900",
            "cmd activity broadcast -a com.android.systemui.demo -e command network -e wifi show -e level 4 -e fully true -e mobile hide",
            "cmd activity broadcast -a com.android.systemui.demo -e command notifications -e visible false",
            "cmd activity broadcast -a com.android.systemui.demo -e command battery -e level 100 -e plugged false",
        )
    }
}
