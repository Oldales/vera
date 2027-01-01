package com.notdxbi.dxbi.tv

import android.graphics.Color
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.TextUtils
import android.text.style.ForegroundColorSpan
import android.text.style.RelativeSizeSpan
import android.util.TypedValue
import android.view.Gravity
import android.view.KeyEvent
import android.view.MotionEvent
import android.view.View
import android.view.ViewGroup
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.OptIn
import androidx.media3.common.C
import androidx.media3.common.Player
import androidx.media3.common.Tracks
import androidx.media3.common.util.UnstableApi
import androidx.media3.exoplayer.ExoPlayer
import androidx.media3.ui.AspectRatioFrameLayout
import androidx.media3.ui.PlayerView
import org.json.JSONObject
import com.notdxbi.dxbi.tv.playback.AudioVersion
import com.notdxbi.dxbi.tv.playback.BorrowLanguage
import com.notdxbi.dxbi.tv.playback.BorrowTrack
import com.notdxbi.dxbi.tv.playback.BorrowedAudio
import com.notdxbi.dxbi.tv.playback.LanguageMenu
import com.notdxbi.dxbi.tv.playback.MenuLanguage
import com.notdxbi.dxbi.tv.playback.PlayerTrackController
import com.notdxbi.dxbi.tv.playback.SubtitleChoice
import com.notdxbi.dxbi.tv.playback.VeraChapter
import com.notdxbi.dxbi.tv.playback.VeraChapters
import com.notdxbi.dxbi.tv.playback.VeraLanguageMenu
import com.notdxbi.dxbi.tv.playback.audio
import com.notdxbi.dxbi.tv.playback.VeraPlaySpeed
import com.notdxbi.dxbi.tv.playback.VeraPlayerPrefs
import com.notdxbi.dxbi.tv.playback.VeraQualities
import com.notdxbi.dxbi.tv.playback.VeraQuality
import com.notdxbi.dxbi.tv.playback.VeraSeekMode
import com.notdxbi.dxbi.tv.playback.createExoTrackController
import com.notdxbi.dxbi.tv.playback.veraJump

/** What the player needs from its controls: the remote's ([PlayerControls]) or a phone's ([PhoneControls]) */
interface Controls {
    val tracks: PlayerTrackController
    val visible: Boolean
    val panelOpen: Boolean
    fun show()
    /** Shows controls focused on the seek bar (TV OK-pause so Left/Right seek immediately). */
    fun showForSeek() = show()
    fun hide()
    /** Pressing anything keeps them up a while longer */
    fun poke()
    fun release()
    /** Closes an open menu (true if one was open) */
    fun closePanel(): Boolean
    /** The remote inside an open menu (true if it took the key) */
    fun panelKey(code: Int): Boolean
    fun party(on: Boolean, code: String, people: List<String>)
    fun fit(widthDp: Int, upright: Boolean)
    fun skipsUpdated(list: List<Segment>) {}
    fun chaptersUpdated(list: List<VeraChapter>, durationMs: Long) {}
    fun lateSubtitlesUpdated(list: List<LateSubtitle>) {}
    /** This one couldn't be had; true when another was turned on instead */
    fun lateSubtitleFailed(sub: LateSubtitle): Boolean = false
    /** True when these controls draw Skip intro/outro and Up next themselves (phone Compose UI) */
    val drawsOverlays: Boolean get() = false
    fun skipState(segment: Segment?, runsToEnd: Boolean, onSkip: () -> Unit) {}
    /** Whether nothing of these controls is in the Up next card's way. Its countdown waits while this is false. */
    val upNextCanShow: Boolean get() = veraUpNextCanShow(visible, locked = false, sheetOpen = panelOpen, guideOpen = false)
    fun upNextState(visible: Boolean, title: String, thumbnail: String, secondsLeft: Int, totalSeconds: Int, onPlay: () -> Unit, onDismiss: () -> Unit) {}
    /** Vera (REV 128): whether Next shows can change while playing (a late next episode, a watch party guest) */
    fun setHasNext(hasNext: Boolean, title: String = "") {}
    /** Notified the millisecond ExoPlayer commits its first decoded video frame so phone controls can dissolve the pre-video curtain. */
    fun onFirstFrameRendered() {}
    /** Shows a phone-styled darkroom transition scrim over the frozen last frame when switching episodes/streams. Returns true if handled. */
    fun showTransitionOverlay(label: String): Boolean = false
    /** Vera (phone): the offer to switch to a lighter stream or another source, on the loading screen too; null takes it away */
    fun lighterOffer(text: String?, onSwitch: () -> Unit, onDismiss: () -> Unit, headline: String = "Slow connection") {}
    /** Vera (phone): true while the 40 s timeout screen is visible */
    fun isCurtainTimedOut(): Boolean = false
}

/**
 * dx.bi's player controls: the same layout as on a computer (back at the top, then the times and
 * seek bar, playback on the left, the title in the middle, options on the right), worked by remote.
 * Vera: Quality and Subtitles offer what a phone's do (VeraPlayerChoices.kt, shared with [PhoneControls]),
 * and what's chosen is remembered per profile and title as there (VeraPlayerPrefs).
 */
@OptIn(UnstableApi::class)
class PlayerControls(
    private val activity: PlayerActivity,
    private val playerView: PlayerView,
    private val exo: ExoPlayer,
    private val sound: SoundMode,
    private val zoom: PictureZoom,
    private val subtitleDelay: (Long) -> Long,
    accent: Int,
    private val clock: View?,
    hasNext: Boolean,
    private val seek: (Int) -> Unit,
    private val leaveParty: () -> Unit,
    private val leave: (Boolean) -> Unit,
    private val stream: JSONObject = JSONObject(),
    /** A subtitle picked or switched off by the viewer (the player then shows the current line at once) */
    private val onUserSubtitleAction: () -> Unit = {},
    private val standbyFormat: (String) -> androidx.media3.common.Format? = { null },
    private val borrowed: BorrowedAudio? = null,
    private val onAttachLateSubtitle: (LateSubtitle) -> Unit = {},
) : Controls {
    override fun lateSubtitlesUpdated(list: List<LateSubtitle>) {
        tracks.onLateSubtitlesUpdated(list)
        redrawTracks()
    }
    override fun lateSubtitleFailed(sub: LateSubtitle): Boolean {
        ask(null)
        askedAt = 0L
        askedThenOff = null
        return tracks.onLateSubtitleFailed(sub).also { redrawTracks() }
    }
    private val root: View = activity.findViewById(R.id.controls)
    private val panel: View = activity.findViewById(R.id.panel)
    private val panelTitle: TextView = activity.findViewById(R.id.panel_title)
    private val panelRows: LinearLayout = activity.findViewById(R.id.panel_rows)
    private val line: SeekLine = activity.findViewById(R.id.seek_line)
    private val play: ImageButton = activity.findViewById(R.id.ctl_play)
    private val timeNow: TextView = activity.findViewById(R.id.time_now)
    private val timeLeft: TextView = activity.findViewById(R.id.time_left)
    private val handler = Handler(Looper.getMainLooper())
    private var opener: View? = null
    private var lastFocus: View = play
    private var stats: TextView? = null
    // Vera: the open menu's rows by name, so a menu drawn again keeps the remote's place
    private val rowKeys = HashMap<String, View>()
    // Vera: the page of Subtitles or Audio that's open, and what it shows (VeraLanguageMenu)
    private var trackPage: TrackPage? = null
    private var languages = LanguageMenu(emptyList())
    private var openLanguage: String? = null
    private var lastTrackSignature: String? = null
    /** The language a version's row belongs to, by their keys: the remote goes there when that row is gone */
    private val rowLanguage = HashMap<String, String>()
    /** (posted: one press can change several things at once, and rows aren't replaced while one of them is being pressed) */
    private val borrowChanged = Runnable { if (panelOpen && (trackPage == TrackPage.AUDIO || trackPage == TrackPage.MORE_AUDIO)) redrawTracks() }
    /** The subtitle just asked for ("": whichever the switch brings back). The player says it's on only a moment later, or
     *  seconds later when it has to be loaded, and an HLS video is made anew for it, without the addons' at first. Till then the menu
     *  shows it as on, among the rows it had ([shownSubtitles]). */
    private var askedSubtitle: String? = null
    private var askedAt = 0L
    /** The one still being loaded as subtitles went off: the switch brings it back, not the one before it */
    private var askedThenOff: String? = null
    private var shownSubtitles = emptyList<SubtitleChoice>()

    /** Vera: Quality: the other streams for this episode (the page's list, best match first). Picking one closes
     * this player and the page plays it from this second (PlaybackBus.veraSwitch, dxbi-tv.js), as on a phone */
    private val qualities: List<VeraQuality> = VeraQualities.parse(stream)

    /** Vera: what's chosen here is kept for this profile (and title), as on a phone */
    private val prefs = VeraPlayerPrefs(activity, stream.optString("viewer"), stream.optString("veraTitle").ifEmpty { stream.optString("metaId") })
    // (after the saved choices: a watch party plays at normal speed for everyone)
    private val speed = VeraPlaySpeed(stream.optBoolean("party"), { prefs.speed }, { prefs.speed = it }, { exo.setPlaybackSpeed(it) })
    override val tracks = createExoTrackController(
        exo = exo,
        prefs = prefs,
        stream = stream,
        handler = handler,
        onAttachLateSubtitle = { sub, _ -> onAttachLateSubtitle(sub) },
        onUserSubtitleAction = onUserSubtitleAction,
        standbyFormat = standbyFormat,
    )

    private val drag = SeekDrag()
    private val hide = Runnable { if (!panelOpen && drag.at == null) hide() }
    private val tick = object : Runnable {
        override fun run() {
            paint()
            handler.postDelayed(this, 500)
        }
    }

    private var chapters: List<VeraChapter> = emptyList()
    private val buttons = listOf(R.id.ctl_play, R.id.ctl_rewind, R.id.ctl_forward, R.id.ctl_next, R.id.ctl_chapters, R.id.ctl_stats, R.id.ctl_picture, R.id.ctl_speed, R.id.ctl_subtitles, R.id.ctl_audio, R.id.ctl_quality, R.id.ctl_party)
        .map { activity.findViewById<View>(it) }

    // (Vera, REV 128: setHasNext changes it while playing)
    private var nextAvailable = hasNext

    override val visible get() = root.visibility == View.VISIBLE
    override val panelOpen get() = panel.visibility == View.VISIBLE

    // Vera: remembered audio and subtitles, unified with PhoneControls in PlayerTrackController
    private val trackListener = object : Player.Listener {
        override fun onTracksChanged(tracks: Tracks) {
            this@PlayerControls.tracks.onTracksChanged()
            // (what was picked plays only now)
            if (this@PlayerControls.tracks.subtitlesOn()) this@PlayerControls.tracks.subtitleChoices().let { all -> if (all.none { it.id == askedSubtitle && !it.isSelected }) askedSubtitle = null }
            redrawTracks()
        }
    }

    init {
        line.accent = accent
        click(R.id.ctl_back) { leave(false) }
        click(R.id.ctl_play) { exo.playWhenReady = !exo.playWhenReady; paint() }
        click(R.id.ctl_rewind) { seek(-1); paint() }
        click(R.id.ctl_forward) { seek(+1); paint() }
        click(R.id.ctl_next) { if (nextAvailable) leave(true) }
        activity.findViewById<View>(R.id.ctl_next).visibility = if (hasNext) View.VISIBLE else View.GONE
        click(R.id.ctl_chapters) { showChapters(it) }
        click(R.id.ctl_stats) { showStats(it) }
        click(R.id.ctl_picture) { showPicture(it) }
        click(R.id.ctl_speed) { showSpeed(it) }
        click(R.id.ctl_subtitles) { openTracks(it, TrackPage.SUBTITLES) }
        click(R.id.ctl_audio) { openTracks(it, TrackPage.AUDIO) }
        click(R.id.ctl_quality) { showQuality(it) }
        activity.findViewById<View>(R.id.ctl_quality).visibility = if (VeraQualities.canSwitch(qualities)) View.VISIBLE else View.GONE
        click(R.id.ctl_party) { showParty(it) }
        // Phones: a tap shows or hides them, and the bar can be touched
        playerView.setOnClickListener { if (visible) hide() else show() }
        root.setOnClickListener { hide() }
        line.setOnTouchListener { view, event ->
            val duration = exo.duration.takeIf { it != C.TIME_UNSET && it > 0 }
            if (duration == null) {
                drag.touch(MotionEvent.ACTION_CANCEL, 0f)
                return@setOnTouchListener false
            }
            drag.touch(event.actionMasked, event.x / view.width)?.let { exo.veraJump((duration * it).toLong()) }
            paint()
            poke()
            true
        }
        line.setOnKeyListener { _, code, event ->
            if (event.action != KeyEvent.ACTION_DOWN) return@setOnKeyListener false
            when (code) {
                KeyEvent.KEYCODE_DPAD_LEFT -> { seek(-1); paint(); poke(); true }
                KeyEvent.KEYCODE_DPAD_RIGHT -> { seek(+1); paint(); poke(); true }
                KeyEvent.KEYCODE_DPAD_CENTER, KeyEvent.KEYCODE_ENTER -> {
                    exo.playWhenReady = !exo.playWhenReady
                    paint()
                    poke()
                    true
                }
                else -> false
            }
        }
        // Vera: what this profile chose before (VeraPlayerPrefs, kept on this device)
        prefs.sound?.let { name -> SoundMode.MODES.firstOrNull { it.label == name }?.let { sound.mode = it } }
        prefs.fit?.let { playerView.resizeMode = it }
        prefs.zoom?.let { zoom.set(it) }
        exo.addListener(trackListener)
        borrowed?.onStateChanged = {
            handler.removeCallbacks(borrowChanged)
            handler.post(borrowChanged)
        }
        tracks.restoreIfReady()
    }

    /** Upright on a phone: the title moves above the buttons, and they share the width */
    override fun fit(widthDp: Int, upright: Boolean) {
        val shown = buttons.count { it.visibility != View.GONE }
        val size = dp(minOf(52, (widthDp - 16) / shown - 2))
        for (button in buttons) {
            button.layoutParams = (button.layoutParams as ViewGroup.MarginLayoutParams).apply { width = size; height = size; marginEnd = dp(if (upright) 2 else 4) }
            button.setPadding(size / 4, size / 4, size / 4, size / 4)
        }
        val row = activity.findViewById<ViewGroup>(R.id.controls_row)
        val titles = activity.findViewById<View>(R.id.controls_title)
        row.setPadding(0, if (upright) dp(46) else 0, 0, 0)
        val side = dp(if (upright) 12 else 56)
        // (in the middle of the row, unless it would run into the buttons there: then it keeps to the room between them)
        val step = size + dp(if (upright) 2 else 4)
        val before = buttons.take(4).count { it.visibility != View.GONE }
        titles.measure(View.MeasureSpec.UNSPECIFIED, View.MeasureSpec.UNSPECIFIED)
        val between = !upright && titles.measuredWidth > dp(widthDp) - 2 * side - 2 * maxOf(before, shown - before) * step
        titles.layoutParams = (titles.layoutParams as android.widget.FrameLayout.LayoutParams).apply {
            gravity = if (upright) Gravity.TOP or Gravity.CENTER_HORIZONTAL else if (between) Gravity.START or Gravity.CENTER_VERTICAL else Gravity.CENTER
            topMargin = if (upright) dp(-44) else 0
            width = if (between) ViewGroup.LayoutParams.MATCH_PARENT else ViewGroup.LayoutParams.WRAP_CONTENT
            marginStart = if (between) before * step else 0
            marginEnd = if (between) (shown - before) * step else 0
        }
        // (the seek bar gets the room when it's narrow)
        for (id in listOf(R.id.time_now, R.id.time_left)) activity.findViewById<TextView>(id).minWidth = dp(if (upright) 44 else 72)
        activity.findViewById<View>(R.id.controls_bottom).setPadding(side, 0, side, dp(26))
        panel.layoutParams = (panel.layoutParams as android.widget.FrameLayout.LayoutParams).apply { width = minOf(dp(PANEL_WIDTH_DP), dp(widthDp - 24)); marginEnd = if (upright) dp(12) else dp(56); bottomMargin = dp(if (upright) 170 else 104) }
    }

    private fun click(id: Int, action: (View) -> Unit) {
        activity.findViewById<View>(id).apply {
            setOnClickListener { action(it) }
            setOnFocusChangeListener { view, has -> if (has) lastFocus = view }
        }
    }

    override fun show() = showWithFocus(if (lastFocus.isShown) lastFocus else play)

    override fun showForSeek() = showWithFocus(line)

    private fun showWithFocus(target: View) {
        if (!visible) {
            root.visibility = View.VISIBLE
            if (clock != null) clock.visibility = View.VISIBLE
            // Subtitles sit above the controls while they're up
            playerView.subtitleView?.translationY = -dp(if (activity.resources.configuration.orientation == android.content.res.Configuration.ORIENTATION_PORTRAIT) 0 else 110).toFloat()
            paint()
            handler.post(tick)
            target.requestFocus()
        }
        poke()
    }

    /** Pressing anything keeps them up a while longer */
    override fun poke() {
        handler.removeCallbacks(hide)
        handler.postDelayed(hide, HIDE_AFTER_MS)
    }

    override fun hide() {
        dismissPanel()
        root.visibility = View.GONE
        clock?.visibility = View.GONE
        playerView.subtitleView?.translationY = 0f
        handler.removeCallbacks(tick)
        handler.removeCallbacks(hide)
        playerView.requestFocus()
    }

    override fun release() {
        borrowed?.onStateChanged = null
        exo.removeListener(trackListener)
        tracks.release()
        handler.removeCallbacksAndMessages(null)
    }

    fun paint() {
        play.setImageResource(if (exo.playWhenReady) R.drawable.ic_pause else R.drawable.ic_play)
        val duration = exo.duration.takeIf { it != C.TIME_UNSET && it > 0 } ?: 0L
        val place = drag.at?.let { (duration * it).toLong() } ?: exo.currentPosition
        timeNow.text = time(place)
        timeLeft.text = if (duration > 0) "-" + time(duration - place) else "--:--"
        line.played = if (duration > 0) place.toFloat() / duration else 0f
        line.loaded = if (duration > 0) exo.bufferedPosition.toFloat() / duration else 0f
        stats?.let { it.text = statsText() }
    }

    private fun time(ms: Long): String {
        val total = (ms.coerceAtLeast(0) / 1000).toInt()
        val h = total / 3600
        val m = total / 60 % 60
        val s = total % 60
        return if (h > 0) "%d:%02d:%02d".format(h, m, s) else "%d:%02d".format(m, s)
    }

    /** The remote stays inside an open menu: up and down move through it, sideways does nothing */
    override fun panelKey(code: Int): Boolean {
        if (!panelOpen) return false
        val rows = (0 until panelRows.childCount).map { panelRows.getChildAt(it) }.filter { it.isFocusable }
        val at = rows.indexOf(panelRows.findFocus())
        when (code) {
            KeyEvent.KEYCODE_DPAD_UP -> rows.getOrNull(at - 1)?.requestFocus()
            KeyEvent.KEYCODE_DPAD_DOWN -> rows.getOrNull(at + 1)?.requestFocus()
            KeyEvent.KEYCODE_DPAD_LEFT, KeyEvent.KEYCODE_DPAD_RIGHT -> {}
            else -> return false
        }
        return true
    }

    /** Back: a page further in goes back to its menu first (the remote back on the row that opened it), then the menu closes */
    override fun closePanel(): Boolean {
        if (!panelOpen) return false
        trackPage?.let { page ->
            showTracks(page.from ?: return@let, focus = page.key)
            poke()
            return true
        }
        return dismissPanel()
    }

    /** Closes the menu whatever it shows, the remote back on the button that opened it */
    private fun dismissPanel(): Boolean {
        if (!panelOpen) return false
        panel.visibility = View.GONE
        stats = null
        trackPage = null
        rowKeys.clear()
        panelRows.removeAllViews()
        opener?.requestFocus()
        poke()
        return true
    }

    private fun openPanel(from: View, title: String) {
        opener = from
        panelTitle.text = title
        trackPage = null
        lastTrackSignature = null
        rowKeys.clear()
        rowLanguage.clear()
        panelRows.removeAllViews()
        panel.visibility = View.VISIBLE
    }

    private fun heading(text: String) = TextView(activity).apply {
        this.text = text
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 13f)
        setTextColor(Color.argb(153, 255, 255, 255))
        setPadding(dp(12), dp(12), dp(12), dp(4))
        panelRows.addView(this)
    }

    /** A line to read in a menu (not a choice) */
    private fun note(text: String) = TextView(activity).apply {
        this.text = text
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 14f)
        setTextColor(Color.argb(140, 255, 255, 255))
        setPadding(dp(12), dp(8), dp(12), dp(8))
        panelRows.addView(this)
    }

    /**
     * A choice: a tick when it's the one, its name, and (Vera) what it is on a second, smaller line ("1080p",
     * then "Ready to play · 4.2 GB · 12 Mbps"). [key] names it, so a menu drawn again can put the remote back.
     */
    private fun row(text: String, on: Boolean, detail: String = "", keepOpen: Boolean = false, key: String? = null, action: () -> Unit): TextView = TextView(activity).apply {
        fun paintRow(focused: Boolean) {
            val color = if (focused) Color.BLACK else if (on) Color.WHITE else Color.argb(204, 255, 255, 255)
            val name = if (on) "✓  $text" else text
            setTextColor(color)
            this.text = if (detail.isEmpty()) name else SpannableStringBuilder(name).apply {
                append('\n')
                val start = length
                append(if (on) "     $detail" else detail)
                setSpan(RelativeSizeSpan(0.8f), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
                setSpan(ForegroundColorSpan(if (focused) Color.argb(170, 0, 0, 0) else Color.argb(150, 255, 255, 255)), start, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
            }
        }
        setTextSize(TypedValue.COMPLEX_UNIT_SP, 16f)
        gravity = Gravity.CENTER_VERTICAL
        minHeight = dp(42)
        setPadding(dp(12), dp(6), dp(12), dp(6))
        setBackgroundResource(R.drawable.panel_row)
        paintRow(false)
        isFocusable = true
        setOnFocusChangeListener { _, has -> paintRow(has) }
        setOnClickListener { action(); if (!keepOpen) dismissPanel() }
        panelRows.addView(this, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        tag = if (on) "on" else null
        if (key != null) rowKeys[key] = this
    }

    private fun dp(v: Int) = (v * activity.resources.displayMetrics.density).toInt()

    private fun focusFirst() {
        val rows = (0 until panelRows.childCount).map { panelRows.getChildAt(it) }.filter { it.isFocusable }
        (rows.firstOrNull { it.tag == "on" } ?: rows.firstOrNull())?.requestFocus()
    }

    private var partyCode = ""
    private var partyPeople = emptyList<String>()

    /** Vera (REV 128): Next comes and goes while playing (PlayerActivity decides: a late next episode, a party guest) */
    override fun setHasNext(hasNext: Boolean, title: String) {
        if (nextAvailable == hasNext) return
        nextAvailable = hasNext
        val button = activity.findViewById<View>(R.id.ctl_next)
        val hadFocus = button.hasFocus()
        button.visibility = if (hasNext) View.VISIBLE else View.GONE
        // (the remote's focus doesn't stay on a button that's gone)
        if (hadFocus && !hasNext) play.requestFocus()
        activity.refit()
    }

    /** The Party button shows while this viewer is in a watch party */
    override fun party(on: Boolean, code: String, people: List<String>) {
        speed.party(on)
        partyCode = code
        partyPeople = people
        val button = activity.findViewById<View>(R.id.ctl_party)
        val shown = if (on) View.VISIBLE else View.GONE
        if (button.visibility != shown) {
            button.visibility = shown
            activity.refit()
        }
    }

    private fun showParty(from: View) {
        openPanel(from, "Watch party · $partyCode")
        heading(if (partyPeople.isEmpty()) "Waiting for friends" else "Watching with")
        for (name in partyPeople) row(name, false, keepOpen = true) {}
        row("Leave the party", false) { leaveParty() }
        focusFirst()
    }

    private fun showSpeed(from: View) {
        openPanel(from, "Playback speed")
        if (speed.party) {
            note(VeraPlaySpeed.PARTY_NOTE)
            row("Normal", true) {}
        } else for (s in listOf(0.5f, 0.75f, 1f, 1.25f, 1.5f, 1.75f, 2f)) {
            row(if (s == 1f) "Normal" else "${s}x", exo.playbackParameters.speed == s) { speed.pick(s) }
        }
        focusFirst()
    }

    private fun showPicture(from: View) {
        openPanel(from, "Picture & sound")
        heading("Picture")
        val modes = listOf(
            "Fit" to AspectRatioFrameLayout.RESIZE_MODE_FIT,
            "Crop" to AspectRatioFrameLayout.RESIZE_MODE_ZOOM,
            "Stretch" to AspectRatioFrameLayout.RESIZE_MODE_FILL,
        )
        for ((name, mode) in modes) row(name, playerView.resizeMode == mode) { playerView.resizeMode = mode; prefs.fit = mode }
        heading("Zoom")
        val zooms = listOfNotNull("off" to "Off", ("auto" to "Remove black bars").takeIf { zoom.canMeasure }, "1.1" to "110%", "1.25" to "125%", "1.33" to "133%")
        for ((value, name) in zooms) row(name, zoom.mode == value) { zoom.set(value); prefs.zoom = value }
        heading("Sound")
        for (mode in SoundMode.MODES) row(mode.label, sound.mode === mode) { sound.mode = mode; prefs.sound = mode.label }
        focusFirst()
    }

    // -----------------------------------------------------------------------------------------------
    // Vera: Quality

    /** Another stream for this episode, from this second: the player closes with PlaybackBus.veraSwitch set and
     * the page plays that one (dxbi-tv.js's closeHandoff), as a phone's Quality does */
    private fun showQuality(from: View) {
        openPanel(from, "Quality")
        for ((i, q) in qualities.withIndex()) {
            row(q.label, q.current, detail = VeraQualities.detail(q), keepOpen = true, key = "quality$i") {
                if (q.current) {
                    dismissPanel()
                    return@row
                }
                PlaybackBus.veraSwitch = q.link
                leave(false)
            }
        }
        note("Another stream starts from this same moment.")
        focusFirst()
    }

    // -----------------------------------------------------------------------------------------------
    // Vera: Subtitles and Audio, shared with PhoneControls via PlayerTrackController

    // One row a language, as in the phone's player: OK plays its best version, OK on the one that plays opens its versions.
    // The menu stays open, so the next version is one press away.

    private enum class TrackPage(val title: String, val from: TrackPage? = null, val key: String? = null) {
        SUBTITLES("Subtitles"), MORE_SUBTITLES("Subtitles · More languages", SUBTITLES, KEY_MORE), TIMING("Subtitles · Timing", SUBTITLES, KEY_TIMING),
        AUDIO("Audio"), MORE_AUDIO("Audio · More languages", AUDIO, KEY_MORE),
    }

    private fun openTracks(from: View, page: TrackPage) {
        opener = from
        languages = LanguageMenu(if (page == TrackPage.AUDIO) tracks.audioMenuLanguages() else tracks.subtitleMenuLanguages())
        openLanguage = null
        lastTrackSignature = null
        if (page == TrackPage.AUDIO) borrowed?.look()
        showTracks(page)
    }

    private fun showTracks(page: TrackPage, focus: String? = null) {
        // (the same rows again would only say themselves twice to a screen reader)
        val looks = if (page == TrackPage.AUDIO || page == TrackPage.MORE_AUDIO) currentAudioSignature(page) else null
        if (looks != null && trackPage == page && looks == lastTrackSignature) return
        // (of a version that's gone, its language: read before the rows are)
        val near = focus?.let(rowLanguage::get)
        openPanel(opener ?: return, page.title)
        trackPage = page
        lastTrackSignature = looks
        when (page) {
            TrackPage.SUBTITLES, TrackPage.MORE_SUBTITLES -> subtitleRows(page)
            TrackPage.AUDIO, TrackPage.MORE_AUDIO -> audioRows(page)
            TrackPage.TIMING -> timingRows()
        }
        (rowKeys[focus] ?: rowKeys[near])?.requestFocus() ?: focusFirst()
    }

    /** The open page as things are now, the remote where it was */
    private fun redrawTracks() {
        val page = trackPage ?: return
        // (while the video is made anew it has no tracks for a moment: the rows stay, or the remote would have none to be on)
        if (!rowsThere(page)) return
        // (nothing on it changes with the tracks, and − and + are pressed many times in a row)
        if (page != TrackPage.TIMING) showTracks(page, rowKeys.entries.firstOrNull { it.value.isFocused }?.key)
    }

    private fun rowsThere(page: TrackPage) =
        if (page == TrackPage.AUDIO || page == TrackPage.MORE_AUDIO) {
            tracks.audioOptions().isNotEmpty() || borrowed?.let { it.possible && (it.looking || it.others().isNotEmpty()) } == true
        } else subtitleChoices().isNotEmpty()

    private fun loading() = askedAt > 0L && SystemClock.elapsedRealtime() - askedAt < ASKED_MS

    /** null: none, with subtitles off. (What was being loaded may still be: the rows stay for it.) */
    private fun ask(id: String?) {
        askedSubtitle = id
        if (id != null) askedAt = SystemClock.elapsedRealtime()
    }

    private fun subtitleChoices(): List<SubtitleChoice> {
        val now = tracks.subtitleChoices()
        if (!loading() || now.size >= shownSubtitles.size) shownSubtitles = now
        return shownSubtitles
    }

    private fun subtitleRows(page: TrackPage) {
        val all = VeraLanguageMenu.subtitles(subtitleChoices(), languages.wanted, dubLanguage = tracks.dubLanguage())
        val asked = askedSubtitle.takeIf { loading() }
        val on = asked != null || tracks.subtitlesOn()
        val listed = asked != null && shownSubtitles.any { it.id == asked }
        if (all.isEmpty()) { row("No subtitles found", false) {}; return }
        val main = page == TrackPage.SUBTITLES
        if (main) trackRow("Show subtitles", KEY_SWITCH, end = PanelMark.Kind.SWITCH, lit = on, said = if (on) "On" else "Off", names = false) {
            openLanguage = null
            val back = askedThenOff?.let { id -> shownSubtitles.firstOrNull { it.id == id } }
            askedThenOff = asked.takeIf { listed }
            ask(if (on) null else back?.id ?: "")
            if (on) tracks.disableSubtitles()
            else if (back != null) tracks.pickSubtitle(back)
            // (none in the viewer's languages: on is on, so the first on the menu)
            else if (tracks.toggleSubtitles() == PlayerTrackController.ToggleSubtitleResult.NONE_AVAILABLE) languages.main(all).firstOrNull()?.let { tracks.pickSubtitle(it.versions.first().of) }
        }
        languageRows(all, page, TrackPage.MORE_SUBTITLES, plays = { if (listed) it.id == asked else on && !tracks.replayingSubtitles && it.isSelected }, can = { true }, id = { it.id }) {
            // (first: an HLS video is made anew at once, and the menu drawn with it)
            ask(it.id)
            askedThenOff = null
            tracks.pickSubtitle(it)
        }
        if (main) {
            line()
            trackRow("Timing", KEY_TIMING, value = seconds(subtitleDelay(0)), end = PanelMark.Kind.ONWARD, names = false) { showTracks(TrackPage.TIMING) }
        }
    }

    private fun currentAudioLanguages(): List<MenuLanguage<AudioVersion>> = TvAudioMenu.build(
        own = tracks.audioOptions(),
        hasBorrowed = borrowed?.has != null,
        others = if (borrowed?.possible == true) borrowed.others() else emptyList(),
        wanted = languages.wanted,
    )

    private fun currentAudioSignature(page: TrackPage): String = TvAudioMenu.signature(
        pageName = page.name,
        all = currentAudioLanguages(),
        openLanguage = openLanguage,
        looking = borrowed?.looking == true,
        getting = borrowed?.getting,
        failed = borrowed?.failed.orEmpty(),
        has = borrowed?.has,
        note = borrowed?.note().orEmpty() + (borrowed?.offer?.language?.name ?: ""),
    )

    private fun audioRows(page: TrackPage) {
        val all = currentAudioLanguages()
        val looking = borrowed?.looking == true
        if (all.isEmpty() && !looking) { row(TvAudioMenu.EMPTY, false) {}; return }
        val getting = borrowed?.getting
        val failed = borrowed?.failed.orEmpty()
        languageRows(
            all, page, TrackPage.MORE_AUDIO,
            plays = { it is AudioVersion.Track && it.option.isSelected },
            can = { it !is AudioVersion.Track || it.option.isSupported },
            id = { TvAudioMenu.versionId(it, borrowed?.has) },
            getting = getting != null,
            failed = { it is AudioVersion.Elsewhere && it.language in failed },
            value = { TvAudioMenu.statusText(it, getting, failed, borrowed?.has, borrowed?.offer?.language) },
        ) { v ->
            when (v) {
                is AudioVersion.Track -> {
                    val turn = { tracks.pickAudio(v.option); Unit }
                    // (it plays once enough of it is there, and the video goes on until then)
                    if (v.borrowed) borrowed?.pickAgain(turn) else { borrowed?.pickOwn(); turn() }
                }
                is AudioVersion.Elsewhere -> borrowed?.pick(v.language)
            }
        }
        // (last: that's where they come, so no row moves when it's gone)
        if (page == TrackPage.AUDIO || looking) borrowed?.note()?.takeIf { it.isNotEmpty() }?.let(::note)
    }

    private fun timingRows() {
        val shown = { ms: Long -> panelTitle.text = "${TrackPage.TIMING.title} · ${seconds(ms)}" }
        shown(subtitleDelay(0))
        row("Show 0.25 s earlier", false, keepOpen = true) { shown(subtitleDelay(-250)) }
        row("Show 0.25 s later", false, keepOpen = true) { shown(subtitleDelay(+250)) }
        row("Reset timing", false, keepOpen = true) { shown(subtitleDelay(-subtitleDelay(0))) }
    }

    private fun seconds(ms: Long) = if (ms == 0L) "0.00 s" else "%+.2f s".format(ms / 1000f)

    private fun <T> languageRows(
        all: List<MenuLanguage<T>>, page: TrackPage, morePage: TrackPage,
        plays: (T) -> Boolean, can: (T) -> Boolean, id: (T) -> String?,
        getting: Boolean = false, failed: (T) -> Boolean = { false }, value: (T) -> String = { "" },
        pick: (T) -> Unit,
    ) {
        val more = page == morePage
        val playing = all.firstOrNull { l -> l.versions.any { plays(it.of) } }?.key
        languages.look(all, playing)
        for (language in if (more) languages.more(all) else languages.main(all)) {
            val on = language.key == playing
            val open = on && openLanguage == language.key
            val best = VeraLanguageMenu.best(language.versions, failed)
            val count = language.versions.size
            // (a sound track that can't play stays listed, so it's clear why there's no sound)
            val status = TvAudioMenu.rowStatus(language.versions.map { value(it.of) }, on)
            val several = can(best) && on && count > 1
            val shownValue = when {
                status.isNotEmpty() -> status
                !can(best) -> "Can't play here"
                several -> "$count"
                else -> ""
            }
            val said = when {
                status.isNotEmpty() -> status
                !several -> ""
                open -> "Versions shown"
                else -> "$count versions"
            }
            trackRow(
                language.name, TvAudioMenu.languageKey(language.key), on, value = shownValue, can = can(best),
                end = if (several) PanelMark.Kind.VERSIONS else null, lit = open, said = said,
            ) {
                when (VeraLanguageMenu.tap(on, getting, count)) {
                    VeraLanguageMenu.Tap.PLAY -> if (can(best)) {
                        openLanguage = null
                        languages.look(all, language.key)
                        pick(best)
                    }
                    VeraLanguageMenu.Tap.KEEP -> language.versions.firstOrNull { plays(it.of) }?.let { pick(it.of) }
                    VeraLanguageMenu.Tap.VERSIONS -> openLanguage = if (open) null else language.key
                    VeraLanguageMenu.Tap.NOTHING -> {}
                }
            }
            if (open) language.versions.forEachIndexed { i, v ->
                val chosen = plays(v.of)
                val vStatus = value(v.of)
                val key = "version ${id(v.of) ?: i}"
                rowLanguage[key] = TvAudioMenu.languageKey(language.key)
                trackRow(v.title, key, on = chosen, value = vStatus, detail = v.detail, version = true, can = can(v.of)) {
                    if ((!chosen || getting) && can(v.of)) pick(v.of)
                }
            }
        }
        val under = languages.more(all).size
        if (!more && under > 0) trackRow("More languages", KEY_MORE, value = "$under", end = PanelMark.Kind.ONWARD) {
            languages.sort(all)
            showTracks(morePage)
        }
    }

    /** A row of Subtitles or Audio: the tick, its name, what it is ([detail]) and, at the end, [value] and a mark ([end], [lit]).
     *  [names]: among the languages, whose names all start at one place. [version]: under its language, the tick at the end.
     *  Pressing it draws the page anew, unless that opened another. */
    private fun trackRow(
        text: String, key: String, on: Boolean = false, value: String = "", detail: String = "", end: PanelMark.Kind? = null, lit: Boolean = false, said: String = "",
        names: Boolean = true, version: Boolean = false, can: Boolean = true, action: () -> Unit,
    ) {
        fun words(t: CharSequence, sp: Float) = TextView(activity).apply { this.text = t; setTextSize(TypedValue.COMPLEX_UNIT_SP, sp) }
        val size = if (version) 14.5f else 16f
        val tick = words(if (on) "✓" else "", size)
        val name = words("", size).apply { maxLines = 2; ellipsize = TextUtils.TruncateAt.END }
        val about = words(value, 14f).apply { setPadding(dp(10), 0, 0, 0) }
        val mark = end?.let { PanelMark(activity, it, lit) }
        val row = LinearLayout(activity).apply {
            gravity = Gravity.CENTER_VERTICAL
            minimumHeight = dp(if (version) 38 else 42)
            setPadding(dp(12), dp(6), dp(12), dp(6))
            setBackgroundResource(R.drawable.panel_row)
            if (names) addView(if (version) View(activity) else tick, LinearLayout.LayoutParams(dp(26), if (version) 1 else ViewGroup.LayoutParams.WRAP_CONTENT))
            addView(name, LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f))
            addView(if (version) tick else about)
            if (mark != null) addView(mark)
            isFocusable = true
            isSelected = on
            contentDescription = listOf(text, detail, said.ifEmpty { value }).filter { it.isNotEmpty() }.joinToString(", ")
            tag = if (on && !version) "on" else null
        }
        fun paintRow(focused: Boolean) {
            val ink = if (focused) Color.BLACK else if (!can) Color.argb(115, 255, 255, 255) else if (row.isSelected || !names) Color.WHITE else Color.argb(204, 255, 255, 255)
            val quiet = if (focused) Color.argb(170, 0, 0, 0) else Color.argb(150, 255, 255, 255)
            tick.setTextColor(ink)
            name.setTextColor(ink)
            name.text = if (detail.isEmpty()) text else SpannableStringBuilder("$text · $detail").apply { setSpan(ForegroundColorSpan(quiet), text.length, length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE) }
            about.setTextColor(quiet)
            mark?.focused = focused
        }
        paintRow(false)
        row.setOnFocusChangeListener { _, has -> paintRow(has) }
        row.setOnClickListener {
            val page = trackPage
            action()
            poke()
            if (trackPage == page) redrawTracks()
        }
        panelRows.addView(row, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
        rowKeys[key] = row
    }

    /** Between the languages and what isn't one */
    private fun line() = panelRows.addView(
        View(activity).apply { setBackgroundColor(Color.argb(30, 255, 255, 255)) },
        LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(1)).apply { setMargins(dp(12), dp(6), dp(12), dp(6)) },
    )

    override fun chaptersUpdated(list: List<VeraChapter>, durationMs: Long) {
        chapters = list
        line.chapterMarks = VeraChapters.cutFractions(list, durationMs)
        val button = activity.findViewById<View>(R.id.ctl_chapters)
        val show = list.isNotEmpty()
        val hadFocus = button.hasFocus()
        val visibility = if (show) View.VISIBLE else View.GONE
        if (button.visibility != visibility) {
            button.visibility = visibility
            if (hadFocus && !show) play.requestFocus()
            activity.refit()
        }
    }

    private fun showChapters(from: View) {
        openPanel(from, "Chapters")
        val active = VeraChapters.indexAt(chapters, exo.currentPosition)
        for ((i, ch) in chapters.withIndex()) {
            row(VeraChapters.displayTitle(ch, i), i == active, detail = time(ch.startMs), key = "ch$i") {
                exo.veraJump(ch.startMs, VeraSeekMode.PART_MS)
                paint()
            }
        }
        focusFirst()
    }

    private fun showStats(from: View) {
        openPanel(from, "Stream stats")
        val text = TextView(activity).apply {
            setTextColor(Color.WHITE)
            setTextSize(TypedValue.COMPLEX_UNIT_SP, 15f)
            setLineSpacing(0f, 1.35f)
            setPadding(dp(12), 0, dp(12), dp(10))
            isFocusable = true
        }
        panelRows.addView(text)
        stats = text
        text.requestFocus()
        paint()
    }

    private fun statsText(): String {
        val video = exo.videoFormat
        val audio = exo.audioFormat
        fun codec(mime: String?) = mime?.substringAfter('/')?.removePrefix("x-")?.uppercase() ?: "—"
        val lines = mutableListOf<String>()
        lines += "Picture  " + (if (video != null) "${video.width} × ${video.height}" else "—")
        lines += "Video  " + codec(video?.sampleMimeType) + (video?.frameRate?.takeIf { it > 0 }?.let { " · %.0f fps".format(it) } ?: "")
        lines += "Audio  " + codec(audio?.sampleMimeType) + (audio?.channelCount?.let { PlayerTrackController.channelName(it) }?.let { " · $it" } ?: "")
        (video?.bitrate?.takeIf { it > 0 })?.let { lines += "Bitrate  %.1f Mbps".format(it / 1_000_000f) }
        lines += "Buffered  %.0f s".format(exo.totalBufferedDuration / 1000f)
        return lines.joinToString("\n")
    }

    private companion object {
        const val HIDE_AFTER_MS = 6000L
        // (wide enough for a subtitle's or a stream's second line at 10 feet)
        const val PANEL_WIDTH_DP = 380
        const val KEY_SWITCH = "switch"
        /** A subtitle that isn't there by then won't be */
        const val ASKED_MS = 15_000L
        const val KEY_MORE = "more"
        const val KEY_TIMING = "timing"
    }
}

/** What the TV's Audio menu ([PlayerControls]) says, in the phone's words, and how its rows are named. Pure. */
internal object TvAudioMenu {
    const val LOOKING = com.notdxbi.dxbi.tv.playback.BorrowNote.LOOKING
    const val GETTING = "Getting it…"
    const val FAILED = "Couldn't get it"
    /** Only another stream has it: the player starts anew with that one */
    const val OFFER = "In another stream · pick again to switch"
    const val EMPTY = "No other audio"

    fun build(
        own: List<com.notdxbi.dxbi.tv.playback.AudioTrackOption>,
        hasBorrowed: Boolean,
        others: List<BorrowLanguage>,
        wanted: List<String>,
    ): List<MenuLanguage<AudioVersion>> = VeraLanguageMenu.audio(
        own.filter { it.id != BorrowTrack.ID || hasBorrowed },
        BorrowTrack.ID,
        others,
        wanted,
    )

    /** [has]: the language that's borrowed now. Picked again, it's got ready like the first time. */
    fun statusText(version: AudioVersion, getting: BorrowLanguage?, failed: Set<BorrowLanguage>, has: BorrowLanguage?, offer: BorrowLanguage? = null): String =
        when (if (version is AudioVersion.Track && version.borrowed) has else (version as? AudioVersion.Elsewhere)?.language) {
            null -> ""
            getting -> GETTING
            offer -> OFFER
            in failed -> FAILED
            else -> ""
        }

    fun rowStatus(statuses: List<String>, on: Boolean): String = when {
        GETTING in statuses -> GETTING
        OFFER in statuses -> OFFER
        !on && FAILED in statuses -> FAILED
        else -> ""
    }

    /** Names a version's row. Another copy's keeps its name when it comes to play and when it's lost, so the remote stays on it.
     *  [has]: the language that's borrowed now. */
    fun versionId(version: AudioVersion, has: BorrowLanguage?): String? = when (version) {
        is AudioVersion.Track -> if (version.borrowed && has != null) elsewhere(has) else version.option.id
        is AudioVersion.Elsewhere -> elsewhere(version.language)
    }

    private fun elsewhere(l: BorrowLanguage) = "elsewhere:${l.code}:${l.region}"

    fun languageKey(key: String): String = "language $key"

    fun signature(
        pageName: String,
        all: List<MenuLanguage<AudioVersion>>,
        openLanguage: String?,
        looking: Boolean,
        getting: BorrowLanguage?,
        failed: Set<BorrowLanguage>,
        has: BorrowLanguage? = null,
        note: String = "",
    ): String = buildString {
        append(pageName).append('|').append(openLanguage.orEmpty()).append('|').append(looking).append('|').append(note).append('|')
        for (l in all) {
            append(l.key).append(':').append(l.name).append('[')
            for (v in l.versions) {
                val selected = v.of is AudioVersion.Track && v.of.option.isSelected
                val supported = v.of !is AudioVersion.Track || v.of.option.isSupported
                append(versionId(v.of, null).orEmpty()).append('=').append(v.title).append('/').append(v.detail).append('/')
                    .append(selected).append('/').append(supported).append('/')
                    .append(statusText(v.of, getting, failed, has)).append(',')
            }
            append("];")
        }
    }
}
