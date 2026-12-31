package com.notdxbi.dxbi.tv.castlab

import android.content.Intent
import android.content.pm.ActivityInfo
import android.content.res.Configuration
import android.os.Build
import android.os.Bundle
import android.view.Gravity
import android.view.WindowInsets
import android.view.ViewGroup
import android.view.WindowManager
import androidx.activity.compose.setContent
import androidx.activity.ComponentActivity
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.foundation.layout.width
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.ModalBottomSheet
import androidx.compose.material3.rememberModalBottomSheetState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalConfiguration
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.TextUnit
import androidx.compose.ui.unit.dp
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import androidx.lifecycle.lifecycleScope
import com.notdxbi.dxbi.tv.MainActivity
import com.notdxbi.dxbi.tv.phone.ui.Dx
import com.notdxbi.dxbi.tv.phone.ui.DxTheme
import com.notdxbi.dxbi.tv.phone.ui.StreamPicker
import com.notdxbi.dxbi.tv.phone.ui.StreamPickerTv
import com.notdxbi.dxbi.tv.phone.StreamChoices
import com.notdxbi.dxbi.tv.phone.ui.cast.CastChooser
import com.notdxbi.dxbi.tv.phone.ui.cast.CastChooserHost
import com.notdxbi.dxbi.tv.phone.ui.cast.CastClock
import com.notdxbi.dxbi.tv.phone.ui.cast.CastLayer
import com.notdxbi.dxbi.tv.phone.ui.cast.CastPlug
import com.notdxbi.dxbi.tv.phone.ui.cast.CastScreens
import com.notdxbi.dxbi.tv.phone.ui.cast.CastSource
import com.notdxbi.dxbi.tv.phone.ui.cast.LocalCastClock
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraSheetHandle
import java.util.Calendar
import kotlin.math.min

/**
 * Vera's cast screens with a TV that isn't there, for checking them against the mockup. Debug and preview builds only
 * (tv/app/build.gradle.kts, src/castLab). One entry for each picture of the mockup ([LabFrames]):
 *
 *     am start -n com.oldales.vera.dev/com.notdxbi.dxbi.tv.castlab.CastLabActivity --es frame 03a
 *     am start -a android.intent.action.VIEW -d veralab://cast/03a
 *
 * `motion` and those that begin with it have a clock that runs, and `app` opens the app itself with this TV for its cast.
 */
class CastLabActivity : ComponentActivity() {
    private var frame by mutableStateOf<LabFrame?>(null)
    private var cast: LabCast? = null
    private var turn by mutableStateOf(0)
    private var notch = false

    internal val currentTurn: Int get() = turn

    override fun onCreate(state: Bundle?) {
        super.onCreate(state)
        here = this
        drawnTurn = 0
        LabFrames.pkg = packageName
        WindowCompat.setDecorFitsSystemWindows(window, false)
        if (Build.VERSION.SDK_INT >= 28) window.attributes = window.attributes.apply { layoutInDisplayCutoutMode = WindowManager.LayoutParams.LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES }
        WindowInsetsControllerCompat(window, window.decorView).apply {
            hide(WindowInsetsCompat.Type.systemBars())
            systemBarsBehavior = WindowInsetsControllerCompat.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
        }
        open(intent)
        setContent { frame?.let { key(turn) { Lab(it) } } }
    }

    override fun onDestroy() {
        if (here === this) here = null
        super.onDestroy()
    }

    override fun onConfigurationChanged(now: Configuration) {
        super.onConfigurationChanged(now)
        clearOfCamera()
    }

    /** The mockup's phone has no camera hole: without `--ez notch true` the lab's window keeps clear of this one's (Android 11 and later) */
    private fun clearOfCamera() {
        if (Build.VERSION.SDK_INT < 30) return
        val whole = windowManager.maximumWindowMetrics
        val cut = whole.windowInsets.getInsets(WindowInsets.Type.displayCutout())
        window.setGravity(Gravity.BOTTOM or Gravity.END)
        window.setLayout(
            if (notch) ViewGroup.LayoutParams.MATCH_PARENT else whole.bounds.width() - cut.left - cut.right,
            if (notch) ViewGroup.LayoutParams.MATCH_PARENT else whole.bounds.height() - cut.top - cut.bottom,
        )
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        open(intent)
    }

    internal fun show(id: String, notch: Boolean = true): Int = openFrame(id, notch)

    private fun open(intent: Intent) {
        val id = intent.getStringExtra("frame") ?: intent.data?.lastPathSegment ?: "01"
        openFrame(id, intent.getBooleanExtra("notch", false))
    }

    private fun openFrame(id: String, notch: Boolean): Int {
        val it = LabFrames.all().firstOrNull { f -> f.id == id } ?: run { finish(); return 0 }
        this.notch = notch
        val clock = if (id.startsWith("motion") || id == "app") CastClock() else Frozen
        val fake = LabCast(lifecycleScope, clock, it.state.copy(positionAtMs = clock.nowMs()), it.pending, it.tv)
        if (it.drops) fake.drops(6_000, 5_000)
        cast = fake
        CastScreens.hide()
        CastPlug.source = CastSource(fake.state, fake.pending, fake)
        if (id == "app") {
            frame = null
            startActivity(Intent(this, MainActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
            return 0
        }
        clearOfCamera()
        requestedOrientation = if (it.wide > it.tall) ActivityInfo.SCREEN_ORIENTATION_LANDSCAPE else ActivityInfo.SCREEN_ORIENTATION_PORTRAIT
        frame = it
        turn++
        if (it.open) CastScreens.show(it.page)
        return turn
    }

    companion object {
        @Volatile var here: CastLabActivity? = null
            private set
        @Volatile var drawnTurn: Int = 0
            private set
    }

    /** 9:14 PM, as in the mockup, and it stays that */
    private object Frozen : CastClock() {
        override fun nowMs() = LabFrames.NOW
        override fun wallMs(): Long = Calendar.getInstance().apply { set(Calendar.HOUR_OF_DAY, 21); set(Calendar.MINUTE, 14); set(Calendar.SECOND, 0) }.timeInMillis
    }

    private fun clock(f: LabFrame): CastClock = if (f.id.startsWith("motion")) remembered else Frozen
    private val remembered = CastClock()

    /** [f] at the size it was drawn for, as large as fits, in the screen's top left corner */
    @Composable
    private fun Lab(f: LabFrame) {
        BoxWithConstraints(Modifier.fillMaxSize().background(Color.Magenta)) {
            val px = min(constraints.maxWidth / f.wide.toFloat(), constraints.maxHeight / f.tall.toFloat())
            // (a turned screen first comes as it was before)
            if ((constraints.maxWidth > constraints.maxHeight) != (f.wide > f.tall)) return@BoxWithConstraints
            val current = turn
            LaunchedEffect(current) {
                withFrameNanos { }
                withFrameNanos { }
                drawnTurn = current
            }
            val was = LocalConfiguration.current
            val config = remember(was, f) { Configuration(was).apply { screenWidthDp = f.wide; screenHeightDp = f.tall; fontScale = f.text } }
            // (Android's own scaling of large text isn't a plain factor: its Density knows it)
            val density = remember(px, f) {
                val scaled = Density(createConfigurationContext(Configuration(resources.configuration).apply { fontScale = f.text }))
                object : Density {
                    override val density = px
                    override val fontScale = f.text
                    override fun TextUnit.toDp() = with(scaled) { this@toDp.toDp() }
                    override fun Dp.toSp() = with(scaled) { this@toSp.toSp() }
                }
            }
            CompositionLocalProvider(LocalDensity provides density, LocalConfiguration provides config, LocalCastClock provides clock(f)) {
                Box(Modifier.align(Alignment.TopStart).requiredSize(f.wide.dp, f.tall.dp)) {
                    DxTheme {
                        if (f.streams || f.pending != null || f.asks != null) LabTitlePage() else LabHome(f.wide > 1000)
                        if (f.streams) LabStreams(f)
                        f.asks?.let { LabAsk(f, it) }
                        CastLayer()
                    }
                }
            }
        }
    }

    @Composable
    private fun LabAsk(f: LabFrame, known: StreamChoices) {
        val ask = remember { CastChooser().apply { ask() } }
        var list by remember { mutableStateOf<String?>(null) }
        CastChooserHost(ask, true, known, "The Glass Harbor · S1 E3 · Low Tide", "Living Room TV", onCast = { finish() }, onList = { list = it }, onClose = { finish() })
        list?.let { LabStreams(f, it) }
    }

    @OptIn(ExperimentalMaterial3Api::class)
    @Composable
    private fun LabStreams(f: LabFrame, quality: String? = null) {
        var onPhone by remember { mutableStateOf(false) }
        // (a sheet is a window of its own, which starts from the phone's own sizes again)
        val drawn = LocalDensity.current
        val asDrawn: @Composable (@Composable () -> Unit) -> Unit = { it -> CompositionLocalProvider(LocalDensity provides drawn) { Box(Modifier.width(f.wide.dp), Alignment.Center) { it() } } }
        ModalBottomSheet(
            onDismissRequest = { finish() }, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true), containerColor = Dx.Surface,
            dragHandle = { asDrawn { VeraSheetHandle() } },
        ) {
            asDrawn {
                StreamPicker(
                    LabFrames.choices, "The Glass Harbor", "S1 · E3 · Low Tide", onPlay = { _, _ -> },
                    tv = StreamPickerTv("Living Room TV", onPhone) { onPhone = !onPhone }, startQuality = quality,
                    modifier = Modifier.fillMaxWidth().heightIn(max = (f.tall * .82f).dp - 28.dp),
                )
            }
        }
    }
}
