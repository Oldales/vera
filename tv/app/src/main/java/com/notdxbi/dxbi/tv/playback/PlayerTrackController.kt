package com.notdxbi.dxbi.tv.playback

import java.util.Locale
import com.notdxbi.dxbi.tv.LateSubtitle

/**
 * Vera: one audio track option in the player's track snapshot (pure Kotlin, shared by TV and Phone).
 */
data class AudioTrackOption(
    val id: String?,
    val groupIndex: Int,
    val trackIndex: Int,
    val lang: String?,
    val label: String?,
    val channels: Int = -1,
    val mimeType: String? = null,
    val bitrate: Int = -1,
    val isCommentary: Boolean = false,
    val isSelected: Boolean = false,
    val detail: String = PlayerTrackController.audioDetail(channels, mimeType, isSupported = true),
    val isSupported: Boolean = true,
)

/**
 * Vera: one subtitle choice — either already attached to the player or a late addon/stream subtitle
 * that attaches on selection (pure Kotlin, implements [VeraSubtitleInfo] so [VeraSubtitles] ranks it).
 */
data class SubtitleChoice(
    val id: String?,
    val groupIndex: Int = -1,
    val trackIndex: Int = -1,
    override val lang: String?,
    override val label: String?,
    val url: String? = null,
    val isForced: Boolean = false,
    val isLate: Boolean = false,
    val isSelected: Boolean = false,
    override val source: Int = VeraSubtitles.IN_FILE,
    val late: LateSubtitle? = null,
    /** The file marks it as the one to start with */
    val isDefault: Boolean = false,
    val isCommentary: Boolean = false,
    val isCaption: Boolean = false,
    val isBorrowed: Boolean = false,
) : VeraSubtitleInfo {
    override val forced: Boolean get() = isForced
    override val caption: Boolean get() = isCaption
    override val borrowed: Boolean get() = isBorrowed
}

/**
 * Immutable snapshot of the player's current tracks and text-track enabled state.
 * [hasAnyTracks] reflects whether the media has exposed any track groups yet (including video-only).
 */
data class TrackSnapshot(
    val audio: List<AudioTrackOption>,
    val subtitles: List<SubtitleChoice>,
    val subtitlesOn: Boolean,
    val hasAnyTracks: Boolean = audio.isNotEmpty() || subtitles.isNotEmpty(),
)

/** Per-profile, per-title remembered track choices. */
data class TrackPrefs(
    val audioLanguage: String? = null,
    val subtitles: String? = null,
)

/**
 * What a title remembers about subtitles: `"off"`, or `"on:<lang>"` with where the viewer last picked one
 * (`file`, `stream`, `addon`) and whether it was signs-only: `"on:eng|addon"`, `"on:eng|file|signs"`.
 * Older values are just `"on:eng"` (no kind) or `"on:"` (language not known). Off keeps what showed before, for when they
 * are turned on again: `"off|on:fre|file"`.
 */
data class SavedSubtitles(val off: Boolean, val lang: String = "", val source: Int? = null, val signs: Boolean = false) {
    companion object {
        private val KINDS = listOf("file", "stream", "addon", "copy") // VeraSubtitles.IN_FILE, WITH_STREAM, FROM_ADDON, FROM_OTHER_COPY

        fun parse(value: String?): SavedSubtitles? = when {
            value == null -> null
            value == "off" -> SavedSubtitles(off = true)
            value.startsWith("off|") -> parse(value.removePrefix("off|"))?.copy(off = true)
            value.startsWith("on:") -> {
                val parts = value.removePrefix("on:").split('|')
                SavedSubtitles(
                    off = false,
                    lang = parts[0],
                    source = parts.getOrNull(1)?.let { k -> KINDS.indexOf(k).takeIf { it >= 0 } },
                    signs = parts.drop(2).contains("signs"),
                )
            }
            else -> null
        }

        fun on(choice: VeraSubtitleInfo): String =
            "on:" + (choice.lang ?: "") + "|" + (KINDS.getOrNull(choice.source) ?: KINDS[0]) +
                (if (VeraSubtitles.isSigns(choice)) "|signs" else "")

        /** Turned off while [shown] showed, or, with none, while the title remembered [before] */
        fun off(shown: VeraSubtitleInfo?, before: String?): String {
            val on = shown?.let(::on) ?: before?.removePrefix("off|")
            return if (parse(on)?.lang.isNullOrEmpty()) "off" else "off|$on"
        }
    }
}

/** Vera: the subtitle a TV showed, when the video comes back from there: the track's [id], or null when they were off.
 *  [late]: its id when the player doesn't have the file as a track of its own ([VeraSubtitles.lateId]) */
data class SubtitleFromTv(val id: String?, val late: String? = null)

/** How well a subtitle fits what the viewer wants (vera/proofs/SubtitleAutoSpec.lean's `Fit`): the player
 *  only ever moves up this order on its own. SIGNS is a signs-only track in the wanted language when the
 *  viewer didn't pick signs (it shows at once, but a full track in the second language beats it); PART is a
 *  full track in the wanted language of another kind or source than remembered. */
enum class SubtitleFit(val rank: Int) { NONE(0), SIGNS(1), SECOND(2), PART(3), GOOD(4) }

/** Narrow port to the underlying player (Media3 ExoPlayer in production, fake in JVM unit tests). */
interface TrackPlayerPort {
    fun snapshot(): TrackSnapshot
    fun selectAudio(option: AudioTrackOption)
    fun selectSubtitle(choice: SubtitleChoice)
    fun disableSubtitles()
    /** Whether the player may turn on a subtitle by itself (one that is forced, say) */
    fun subtitlesAllowed(): Boolean = false
    /** It may again. False while the one that was turned off isn't gone yet: ask again when the tracks change. */
    fun allowSubtitles(): Boolean = true
    fun attachLateSubtitle(choice: SubtitleChoice, allLate: List<LateSubtitle>)
    fun onUserSubtitleAction() {}
    fun onStateChanged() {}
    /** The video has no subtitles in [language] (after the wait for addons); the phone says so briefly. */
    fun onNoSubtitles(language: String) {}
}

/** Narrow port to per-profile, per-title track preferences ([VeraPlayerPrefs] in production). */
interface TrackPrefsPort {
    fun read(): TrackPrefs
    fun saveAudio(lang: String?)
    fun saveSubtitles(value: String?)
}

/** Monotonic elapsed-time clock (backed by `SystemClock.elapsedRealtime()` on Android). */
interface TrackClock {
    fun elapsedMs(): Long
}

/** Single-shot delayed callback scheduler for the late-subtitle restoration wait window. */
interface TrackScheduler {
    fun scheduleOnce(delayMs: Long, action: () -> Unit)
    fun cancel()
}

/**
 * Vera: unified TV + Phone track restoration and audio/subtitle selection controller.
 *
 * Pure Kotlin (zero Android/Media3/Compose dependencies) so every state transition and edge case
 * runs directly in JVM unit tests. Handles:
 *  - remembered audio language + commentary-track avoidance
 *  - subtitles that start in the viewer's language (vera/proofs/SubtitleAutoSpec.lean), always or only when the
 *    audio that plays is in another one: the language and kind
 *    remembered for this title ([SavedSubtitles]), else Stremio's subtitle language; only ever switching to a
 *    better-fitting track ([SubtitleFit]), never to another language than wanted, and off (with a note once
 *    the 15-second wait for addon subtitles is over) when the video has none in it
 *  - user-action precedence (`subsTouched`) and re-entrancy protection while a late subtitle is being attached
 *  - shared subtitle/audio menu lists, ranking, and formatting for both TV ([PlayerControls]) and Phone ([PhoneControls]).
 */
class PlayerTrackController(
    private val player: TrackPlayerPort,
    private val prefs: TrackPrefsPort,
    private val clock: TrackClock,
    private val scheduler: TrackScheduler,
    private val subtitleLanguage: String = "",
    private val subtitleLanguage2: String = "",
    private val audioLanguage: String = "",
    /** Stremio's subtitle language even when subtitles don't start on their own (for Best match). */
    private val subtitleMenuLanguage: String = "",
    /** "Subtitles when a video starts" is Off: a video starts without subtitles (and they stay off until the
     *  viewer acts) unless this title remembers them on. */
    private val subtitlesStartOff: Boolean = false,
    /** It's "Only for foreign audio": subtitles start in [subtitleMenuLanguage] when the audio
     *  that plays is in another one, and start off otherwise. */
    private val subtitlesForeign: Boolean = false,
    /** The language the title was made in ("" when unknown), for audio that doesn't say its own. */
    private val originalLanguage: String = "",
    /** It starts with that very subtitle rather than one that fits as well */
    private var fromTv: SubtitleFromTv? = null,
    private val defaultLanguageProvider: () -> String = { Locale.getDefault().language },
    private val subtitleWaitMs: Long = SUBTITLE_WAIT_MS,
    private val subtitleWaitGraceMs: Long = SUBTITLE_WAIT_GRACE_MS,
) {
    enum class ToggleSubtitleResult {
        TURNED_OFF,
        TURNED_ON,
        NONE_AVAILABLE,
    }

    private var lateSubs: List<LateSubtitle> = emptyList()
    /** The subtitle the player is told to show right now is one the viewer tapped, not one that turns on by itself */
    var asksForViewer = false
        private set
    private var restored = false
    private var audioRestored = false
    private var subsTouched = false
    private val replay = ReplaySubtitles()
    private var allowedBeforeReplay = false
    /** A replay is over, and the player may turn subtitles on by itself again once its subtitle is gone */
    private var allowAgain = false
    val replayingSubtitles: Boolean get() = replay.active
    private var restoreStartMs: Long? = null
    /** Id of a late subtitle the player is still getting: no step until it shows. */
    private var pendingLate: String? = null
    private var pendingLateSeen = false
    /** Files that couldn't be had: not picked by itself again, though the viewer still can */
    private val failedLate = HashSet<String>()
    /** Late subtitle currently loading as a fallback after leaving a borrowed dub's subtitle slot. */
    private var borrowFallbackLang: String? = null
    private var borrowFallbackId: String? = null
    /** How often a subtitle was turned on by itself */
    private var autoPicks = 0
    private var noted = false
    /** The page's own pick to start with had its turn */
    private var startTried = false
    /** The audio the last step was for (with [subtitlesForeign]) */
    private var spokenAudio: SpokenAudio? = null
    /** Audio just asked for, until the player's next tracks show it */
    private var audioAsked: AudioTrackOption? = null

    /** The very subtitle the viewer turned off: a file can have two in one language */
    private var turnedOff: String? = null

    /** Phone UI summary flag ("Auto · English" until the viewer picks a specific non-top track). */
    var autoSubs: Boolean = true
        private set

    fun audioOptions(): List<AudioTrackOption> = player.snapshot().audio

    fun selectedAudio(): AudioTrackOption? =
        player.snapshot().audio.firstOrNull { it.isSupported && it.isSelected }

    /** The spoken language when the playing audio is a dub (`audio != originalLanguage` or Borrow Audio); null otherwise. */
    fun dubLanguage(): String? = dubLanguage(player.snapshot())

    private fun dubLanguage(snap: TrackSnapshot): String? {
        val playing = audioAsked ?: snap.audio.firstOrNull { it.isSupported && it.isSelected }
        return VeraSubtitles.dubLanguage(playing?.lang, originalLanguage, borrowed = playing?.id == VeraStandbySlots.BORROWED_AUDIO_ID)
    }

    fun subtitlesOn(): Boolean = player.snapshot().subtitlesOn

    fun selectedSubtitle(): SubtitleChoice? {
        val snap = player.snapshot()
        return if (!snap.subtitlesOn) null else snap.subtitles.firstOrNull { !it.isLate && it.isSelected }
    }

    /** The viewer's languages, most wanted first: last chosen for this title, Stremio's primary & secondary
     *  subtitle languages (also when subtitles don't start on their own), the stream's audio language, then
     *  the device's language. */
    fun preferredLanguages(): List<String> = VeraSubtitles.preferredLanguages(
        SavedSubtitles.parse(prefs.read().subtitles)?.lang,
        subtitleLanguage,
        subtitleMenuLanguage.takeIf { subtitlesForeign },
        subtitleLanguage2,
        subtitleMenuLanguage,
        audioLanguage,
        defaultLanguageProvider(),
    )

    /** The viewer's languages by their settings alone, for a menu whose order a pick doesn't change: Stremio's subtitle
     *  languages, the audio language, then the device's. */
    fun subtitleMenuLanguages(): List<String> =
        VeraSubtitles.preferredLanguages(subtitleLanguage, subtitleMenuLanguage, subtitleLanguage2, audioLanguage, defaultLanguageProvider())

    /** The same for audio: the audio language, the one the title was made in, the device's, then those the video has itself. */
    fun audioMenuLanguages(): List<String> = VeraSubtitles.preferredLanguages(
        audioLanguage, originalLanguage, defaultLanguageProvider(), *audioOptions().filter { it.isSupported }.map { it.lang }.toTypedArray(),
    )

    /** Attached text tracks plus non-duplicate late subtitles from stream/addons. */
    fun subtitleChoices(): List<SubtitleChoice> = subtitleChoices(player.snapshot())

    fun topSubtitles(
        all: List<SubtitleChoice> = subtitleChoices(),
        langs: List<String> = preferredLanguages(),
        max: Int = 3,
    ): List<SubtitleChoice> = VeraSubtitles.top(all, langs, max)

    fun subtitlesByLanguage(
        all: List<SubtitleChoice> = subtitleChoices(),
        langs: List<String> = preferredLanguages(),
    ): List<Pair<String, List<Pair<SubtitleChoice, String>>>> = VeraSubtitles.byLanguage(all, langs)

    fun bestSubtitle(language: String? = null, automatic: Boolean = false): SubtitleChoice? {
        val snap = player.snapshot()
        return bestSubtitle(subtitleChoices(snap), language, automatic, dubLanguage(snap))
    }

    fun pickAudio(option: AudioTrackOption) {
        if (!option.isSupported) return
        player.selectAudio(option)
        prefs.saveAudio(option.lang)
        player.onStateChanged()
    }

    /** User picked a subtitle from the menu; overrides delayed auto-restoration and remembers the language. */
    fun pickSubtitle(choice: SubtitleChoice, isAutoPick: Boolean = false) {
        autoSubs = isAutoPick
        subsTouched = true
        borrowFallbackLang = null
        borrowFallbackId = null
        val wasReplaying = replay.clear()
        allowAgain = false
        player.onUserSubtitleAction()
        if (wasReplaying) player.disableSubtitles()
        applySubtitle(choice, byViewer = true)
        prefs.saveSubtitles(SavedSubtitles.on(choice))
        player.onStateChanged()
    }

    /**
     * When leaving a borrowed dub whose paired borrowed subtitle was active, switch to the best available
     * non-borrowed subtitle in [language] so subtitles stay on instead of turning off (`BorrowAudioSpec.lean` §10).
     * Returns true if a replacement track was applied.
     */
    fun fallbackForLanguage(language: String?): Boolean {
        if (language.isNullOrEmpty()) return false
        val snap = player.snapshot()
        val candidates = subtitleChoices(snap).filter {
            it.id != VeraStandbySlots.BORROWED_SUBTITLE_ID &&
                !VeraStandbySlots.isBorrowTextSlot(it.id) &&
                it.source != VeraSubtitles.FROM_OTHER_COPY &&
                !VeraSubtitles.isSigns(it) &&
                !it.isCommentary && !isCommentaryLabel(it.label) &&
                (!it.isLate || it.id !in failedLate) &&
                VeraSubtitles.inLanguage(it, language)
        }
        val pick = VeraSubtitles.best(candidates, language, null, automatic = true) { it.isLate } ?: return false
        if (pick.isLate) {
            borrowFallbackLang = language
            borrowFallbackId = pick.id
        } else {
            borrowFallbackLang = null
            borrowFallbackId = null
        }
        applySubtitle(pick)
        player.onStateChanged()
        return true
    }

    /** User turned subtitles Off from the menu; overrides delayed auto-restoration and remembers `"off"`. */
    fun disableSubtitles() {
        val replayed = replay.clear()
        allowAgain = false
        subsTouched = true
        borrowFallbackLang = null
        borrowFallbackId = null
        player.onUserSubtitleAction()
        turnOff(player.snapshot(), replayed)
    }

    /** [replayed]: what shows is a replay's. The viewer never chose that one, so it isn't what the title remembers. */
    private fun turnOff(snap: TrackSnapshot, replayed: Boolean) {
        val shown = if (snap.subtitlesOn && !replayed) snap.subtitles.firstOrNull { it.isSelected } else null
        if (shown != null) turnedOff = shown.id
        player.disableSubtitles()
        prefs.saveSubtitles(SavedSubtitles.off(shown, prefs.read().subtitles))
        player.onStateChanged()
    }

    /** Phone one-tap CC toggle: turns subtitles off if active, else picks the best available subtitle. */
    fun toggleSubtitles(): ToggleSubtitleResult {
        val replayed = replay.clear()
        allowAgain = false
        subsTouched = true
        player.onUserSubtitleAction()
        val snap = player.snapshot()
        if (snap.subtitlesOn) {
            turnOff(snap, replayed)
            return ToggleSubtitleResult.TURNED_OFF
        }
        val saved = SavedSubtitles.parse(prefs.read().subtitles)?.takeIf { !it.off || it.lang.isNotEmpty() }
        val same = turnedOff?.let { id -> snap.subtitles.firstOrNull { it.id == id } }
        val pick = same ?: ccPick(snap, saved) ?: return ToggleSubtitleResult.NONE_AVAILABLE
        applySubtitle(pick, byViewer = true)
        prefs.saveSubtitles(SavedSubtitles.on(pick))
        player.onStateChanged()
        return ToggleSubtitleResult.TURNED_ON
    }

    /**
     * The viewer jumped back: with subtitles off, one shows until the video is past [fromMs] again. Nothing is saved, and the
     * video never loads again for it. [canShowAttached]: a track of the video that shows without that; [showLate]: turns on a
     * file next to it, null when only a reload could. [hasLate]: false for one of another copy that isn't loaded, as only
     * one the viewer picks is fetched.
     */
    fun replayJump(
        fromMs: Long,
        toMs: Long,
        enabled: Boolean,
        selectionPending: Boolean,
        canShowAttached: (SubtitleChoice) -> Boolean,
        hasLate: (LateSubtitle) -> Boolean = { VeraSubtitles.lateSource(it.source) != VeraSubtitles.FROM_OTHER_COPY },
        showLate: ((LateSubtitle, Long) -> Unit)?,
    ) {
        if (!enabled || toMs >= fromMs) return
        val snap = player.snapshot()
        val choice = if (!replay.active && !snap.subtitlesOn && !selectionPending && pendingLate == null
        ) replayChoice(snap, canShowAttached, showLate != null, hasLate) else null
        val ticket = replay.onJumpBack(fromMs, toMs, enabled, casting = false, subtitlesOn = snap.subtitlesOn, hasTrack = choice != null) ?: return
        checkNotNull(choice)
        allowedBeforeReplay = allowAgain || player.subtitlesAllowed()
        allowAgain = false
        val late = choice.late
        if (late == null) player.selectSubtitle(choice) else showLate?.invoke(late, ticket)
        player.onStateChanged()
    }

    fun canShowReplay(ticket: Long, positionMs: Long): Boolean = replay.accepts(ticket, positionMs)

    fun replayPosition(positionMs: Long) {
        if (!replay.onPosition(positionMs)) return
        hideReplay()
        // (one that showed goes a moment later, and onTracksChanged goes on from there)
        goOn()
    }

    fun stopReplay() {
        if (replay.clear()) hideReplay()
    }

    private fun hideReplay() {
        player.disableSubtitles()
        allowAgain = allowedBeforeReplay
        player.onStateChanged()
    }

    /** The one the viewer turned off, else the best in one of their languages, most wanted first: never signs only, a
     *  commentary or another language */
    private fun replayChoice(
        snap: TrackSnapshot,
        canShowAttached: (SubtitleChoice) -> Boolean,
        canShowLate: Boolean,
        hasLate: (LateSubtitle) -> Boolean,
    ): SubtitleChoice? {
        val saved = SavedSubtitles.parse(prefs.read().subtitles)
        val choices = subtitleChoices(snap).filter {
            !VeraSubtitles.isSigns(it) && !it.isCommentary && !isCommentaryLabel(it.label) &&
                if (it.isLate) canShowLate && it.id !in failedLate && it.late?.let(hasLate) != false else canShowAttached(it)
        }
        val dubLang = dubLanguage(snap)
        return turnedOff?.let { id -> choices.firstOrNull { it.id == id } }
            // (within a language one that is there at once goes first, wherever the viewer last had theirs from)
            ?: preferredLanguages().firstNotNullOfOrNull { lang ->
                ranked(choices.filter { VeraSubtitles.inLanguage(it, lang) }, saved, lang, dubLang).map { it.first }.minByOrNull { it.isLate }
            }
    }

    /** Restores tracks immediately if the player already exposed tracks when controls attached. */
    fun restoreIfReady() {
        val snap = player.snapshot()
        if (restored || !snap.hasAnyTracks) return
        restoreTracks(snap)
    }

    /** Called when ExoPlayer reports updated tracks (initial load, track switch, or side-loaded tracks). */
    fun onTracksChanged() {
        audioAsked = null
        player.onStateChanged()
        goOn()
    }

    private fun goOn() {
        if (allowAgain) {
            if (!player.allowSubtitles()) return
            allowAgain = false
        }
        val snap = player.snapshot()
        if (restored && !replay.active && snap.hasAnyTracks && audioChanged(snap)) startAgain()
        if (restored || !snap.hasAnyTracks) return
        restoreTracks(snap)
    }

    /** Called when late subtitle URLs arrive from the page/addons (or are cleared when attached). */
    fun onLateSubtitlesUpdated(list: List<LateSubtitle>) {
        lateSubs = list
        player.onStateChanged()
        if (!restored && !subsTouched) {
            val snap = player.snapshot()
            if (snap.hasAnyTracks) restoreTracks(snap)
        }
    }

    /** [sub] was asked for and couldn't be had, and what showed before stays. When this controller had picked it by itself,
     *  it goes on with the others (SubtitleAutoSpec's `untried`). True when it turned one of those on. */
    fun onLateSubtitleFailed(sub: LateSubtitle): Boolean {
        val id = VeraSubtitles.lateId(sub)
        val fallbackLang = borrowFallbackLang
        if (fallbackLang != null && borrowFallbackId == id) {
            failedLate += id
            pendingLate = null
            borrowFallbackLang = null
            borrowFallbackId = null
            if (fallbackForLanguage(fallbackLang)) return true
            val snap = player.snapshot()
            val stuckOnBorrowSlot = snap.subtitlesOn && snap.subtitles.none {
                it.isSelected && it.id != VeraStandbySlots.BORROWED_SUBTITLE_ID && !VeraStandbySlots.isBorrowTextSlot(it.id)
            }
            if (stuckOnBorrowSlot) {
                player.disableSubtitles()
                player.onStateChanged()
            }
            return false
        }
        if (subsTouched) return false
        failedLate += id
        pendingLate = null
        startAgain()
        val before = autoPicks
        restoreTracks(player.snapshot())
        return autoPicks != before
    }

    fun release() {
        borrowFallbackLang = null
        borrowFallbackId = null
        replay.clear()
        scheduler.cancel()
    }

    private fun subtitleChoices(snap: TrackSnapshot): List<SubtitleChoice> {
        val attachedIds = snap.subtitles.mapNotNull { it.id }.toSet()
        val late = lateSubs.filterNot { VeraSubtitles.alreadyAttached(it, attachedIds) }.map { sub ->
            SubtitleChoice(
                id = VeraSubtitles.lateId(sub),
                groupIndex = -1,
                trackIndex = -1,
                lang = sub.lang.ifEmpty { null },
                label = sub.label.ifEmpty { null },
                url = sub.url,
                isForced = false,
                isLate = true,
                isSelected = false,
                source = VeraSubtitles.lateSource(sub.source),
                late = sub,
            )
        }
        return snap.subtitles + late
    }

    /** Those to pick from without asking: once the viewer has acted, all of them (never auto-pick another copy's track). */
    private fun autoChoices(snap: TrackSnapshot): List<SubtitleChoice> =
        subtitleChoices(snap).filter {
            (subsTouched || it.source != VeraSubtitles.FROM_OTHER_COPY) &&
                (subsTouched || !it.isLate || it.id !in failedLate)
        }

    private fun bestSubtitle(choices: List<SubtitleChoice>, language: String?, automatic: Boolean, dubLanguage: String? = null): SubtitleChoice? {
        val wanted = language?.takeIf { it.isNotEmpty() } ?: subtitleLanguage.takeIf { it.isNotEmpty() }
        val second = if (language.isNullOrEmpty()) subtitleLanguage2.takeIf { it.isNotEmpty() } else null
        return VeraSubtitles.best(choices, wanted, second, automatic, dubLanguage) { it.isLate }
    }

    private fun applySubtitle(choice: SubtitleChoice, byViewer: Boolean = false) {
        // (a menu can be behind: the file it has as a track may have made way for another since)
        val late = if (choice.isLate) choice else choice.id?.let { id -> subtitleChoices().firstOrNull { it.isLate && it.id == id } }
        if (late != null) {
            asksForViewer = byViewer
            try { player.attachLateSubtitle(late, lateSubs.toList()) } finally { asksForViewer = false }
        } else {
            player.selectSubtitle(choice)
        }
    }

    private fun isCommentary(option: AudioTrackOption): Boolean =
        option.isCommentary || isCommentaryLabel(option.label)

    private fun elapsedSinceStartMs(): Long {
        val start = restoreStartMs ?: return 0L
        return (clock.elapsedMs() - start).coerceAtLeast(0L)
    }

    /** The audio that plays (none yet: as at the last step, else as the title's own language) */
    private fun spokenAudio(snap: TrackSnapshot): SpokenAudio {
        val playing = audioAsked ?: snap.audio.firstOrNull { it.isSupported && it.isSelected }
        if (playing == null) spokenAudio?.let { return it }
        return VeraSubtitleStart.audio(subtitleMenuLanguage, playing?.lang, originalLanguage)
    }

    private fun audioChanged(snap: TrackSnapshot): Boolean =
        subtitlesForeign && !subsTouched && spokenAudio != null && spokenAudio(snap) != spokenAudio

    /** The viewer changed the audio, or a file couldn't be had: the subtitles are worked out again, waiting for addon
     *  subtitles for what's left of the first wait. */
    private fun startAgain() {
        restored = false
        val left = subtitleWaitMs - elapsedSinceStartMs()
        if (left > 0) scheduleStep(left + subtitleWaitGraceMs)
    }

    private fun scheduleStep(delayMs: Long) = scheduler.scheduleOnce(delayMs) {
        if (!restored) {
            val snap = player.snapshot()
            if (snap.hasAnyTracks) restoreTracks(snap)
        }
    }

    private fun markRestored() {
        restored = true
        scheduler.cancel()
    }

    /** Restores remembered audio & subtitle choices once tracks are known, waiting up to [subtitleWaitMs]
     *  for a remembered or auto-preferred subtitle language that may arrive late from addons. */
    private fun restoreTracks(initialSnap: TrackSnapshot) {
        if (restored || replay.active || !initialSnap.hasAnyTracks) return
        if (restoreStartMs == null) {
            restoreStartMs = clock.elapsedMs()
            scheduleStep(subtitleWaitMs + subtitleWaitGraceMs)
        }
        val currentPrefs = prefs.read()
        val supportedAudio = initialSnap.audio.filter { it.isSupported }
        if (!audioRestored && supportedAudio.isNotEmpty()) {
            audioRestored = true
            val lang = currentPrefs.audioLanguage
            val selected = supportedAudio.firstOrNull { it.isSelected }
            val want = (if (lang != null) supportedAudio.filter { VeraSubtitles.sameLanguage(it.lang, lang) } else emptyList())
                .ifEmpty {
                    if (selected != null && isCommentary(selected)) {
                        supportedAudio.filter { VeraSubtitles.sameLanguage(it.lang, selected.lang) || it.lang == selected.lang }
                    } else {
                        emptyList()
                    }
                }
                .firstOrNull { !isCommentary(it) }
            if (want != null && !want.isSelected) {
                audioAsked = want
                player.selectAudio(want)
                player.onStateChanged()
            }
        }
        val audio = if (subtitlesForeign) spokenAudio(initialSnap).also { spokenAudio = it } else null
        if (subsTouched) {
            markRestored()
            return
        }
        // (once: other audio chosen later works them out anew)
        val showed = fromTv.also { fromTv = null }
        val same = showed?.id?.let { id ->
            subtitleChoices(initialSnap).firstOrNull { it.id == id || it.id?.endsWith(":$id") == true || showed.late != null && it.id == showed.late }
        }
        if (same != null) {
            markRestored()
            if (!same.isSelected) autoApply(same)
            return
        }
        val saved = SavedSubtitles.parse(currentPrefs.subtitles)
        if (saved?.off == true || showed != null && showed.id == null) {
            markRestored()
            player.disableSubtitles()
            player.onStateChanged()
            return
        }
        val target = target(saved, audio)
        if (target.isEmpty()) {
            val startOff = subtitlesStartOff || audio != null
            // Start-off and the show remembers subtitles on without a language tag ("on:|file").
            if (startOff && saved != null) {
                restoreRememberedOn(initialSnap, saved)
                return
            }
            // No subtitle language: leave the player's own selection alone.
            if (!startOff) {
                markRestored()
                return
            }
            // Start-off: subtitles stay off until the viewer acts, even when the player selects one on a later
            // track change, so keep watching (audio above runs once only).
            if (initialSnap.subtitlesOn && !staysOn(initialSnap, audio)) {
                player.disableSubtitles()
                player.onStateChanged()
            }
            return
        }
        if (waitingForLate(initialSnap)) return
        val waited = elapsedSinceStartMs() >= subtitleWaitMs
        val shown = initialSnap.subtitles.firstOrNull { it.isSelected }?.let { fitOf(it, saved, target) } ?: SubtitleFit.NONE
        val options = ranked(initialSnap, saved, target)
        fun offered(fit: SubtitleFit) = options.firstOrNull { it.second == fit }?.first
        val good = offered(SubtitleFit.GOOD)
        val part = offered(SubtitleFit.PART)
        val second = offered(SubtitleFit.SECOND)
        val signs = offered(SubtitleFit.SIGNS)
        val start = if (startTried) null else options.firstOrNull { it.first.late?.start == true }
        startTried = true
        if (start != null && startsWith(start.second, shown, options.first().second, initialSnap.subtitles.any { it.isSelected && it.isDefault })) {
            if (start.second == SubtitleFit.GOOD) markRestored()
            autoApply(start.first)
            return
        }
        when {
            good != null -> {
                // Set restored BEFORE applying: attaching a late track synchronously invokes onLateSubtitlesUpdated(emptyList()).
                markRestored()
                if (shown != SubtitleFit.GOOD) autoApply(good)
            }
            part != null && shown.rank < SubtitleFit.PART.rank -> autoApply(part)
            waited && saved == null && second != null && shown.rank < SubtitleFit.SECOND.rank -> autoApply(second)
            signs != null && shown.rank < SubtitleFit.SIGNS.rank -> autoApply(signs)
            shown == SubtitleFit.NONE && (initialSnap.subtitlesOn || waited) -> {
                if (initialSnap.subtitlesOn) {
                    player.disableSubtitles()
                    player.onStateChanged()
                }
                // (not while the menu has one from another copy: that only starts when the viewer picks it)
                if (waited && !noted && subtitleChoices(initialSnap).none { it.source == VeraSubtitles.FROM_OTHER_COPY && VeraSubtitles.inLanguage(it, target) }) {
                    noted = true
                    player.onNoSubtitles(target)
                }
            }
        }
        // Not settled unless the wanted subtitle shows: a better one arriving later still switches in.
    }

    /** Whether the video starts with the file the page picked for that (SubtitleAutoSpec's `startsWith`), of this [fit], as
     *  Media3 did when it had the file as a track: unless there's a [best] one that fits better, the one [shown] fits as well
     *  and is what the video's file starts with ([own]), or it's in the second language and signs in the first show. */
    private fun startsWith(fit: SubtitleFit, shown: SubtitleFit, best: SubtitleFit, own: Boolean): Boolean =
        fit != SubtitleFit.NONE && best.rank <= fit.rank && when {
            shown == fit -> !own
            fit == SubtitleFit.SECOND -> shown == SubtitleFit.NONE
            else -> shown.rank < fit.rank
        }

    /** Start-off and the show remembers subtitles on without a language (SubtitleAutoSpec's `idleStep`): a
     *  subtitle the player shows stays; else an untagged one from where the viewer picked it is turned on at
     *  once; else, once the wait for addon subtitles is over (at once when that was the file, whose tracks are
     *  all there already), what the CC button would pick. Nothing yet: keep watching. */
    private fun restoreRememberedOn(snap: TrackSnapshot, saved: SavedSubtitles) {
        if (snap.subtitlesOn) {
            markRestored()
            return
        }
        val waited = saved.source == VeraSubtitles.IN_FILE || elapsedSinceStartMs() >= subtitleWaitMs
        val pick = rememberedUntagged(snap, saved) ?: (if (waited) ccPick(snap, saved) else null) ?: return
        // Set restored BEFORE applying: attaching a late track synchronously invokes onLateSubtitlesUpdated(emptyList()).
        markRestored()
        autoApply(pick)
    }

    /** An untagged subtitle from where the viewer last picked one for this show (any place for old values
     *  without one): the remembered kind (full or signs-only) first, then one the video has already. */
    private fun rememberedUntagged(snap: TrackSnapshot, saved: SavedSubtitles): SubtitleChoice? =
        autoChoices(snap)
            .filter { it.lang.isNullOrEmpty() && (saved.source == null || it.source == saved.source) }
            .sortedWith(compareBy({ if (VeraSubtitles.isSigns(it) == saved.signs) 0 else 1 }, { if (it.isLate) 1 else 0 }))
            .firstOrNull()

    /** The CC button's order: the language remembered for this show, then the settings language (Stremio's
     *  subtitle language, also when subtitles don't start on their own), then any subtitle. A signs-only one
     *  counts as the remembered language only when the viewer picked signs-only for this show (it fits SIGNS
     *  otherwise). */
    private fun ccPick(snap: TrackSnapshot, saved: SavedSubtitles?): SubtitleChoice? {
        val remembered = saved?.lang?.takeIf { it.isNotEmpty() }
        val settings = subtitleLanguage.ifEmpty { subtitleMenuLanguage }.takeIf { it.isNotEmpty() }
        remembered?.let { lang ->
            ranked(snap, saved, lang).firstOrNull { it.second != SubtitleFit.NONE && it.second != SubtitleFit.SIGNS }
        }?.let { return it.first }
        settings?.let { lang -> ranked(snap, saved, lang).firstOrNull { it.second != SubtitleFit.NONE } }?.let { return it.first }
        return bestSubtitle(autoChoices(snap), remembered ?: settings, automatic = false, dubLanguage(snap))
    }

    /** The language subtitles should be in: the one remembered for this title, else Stremio's when the setting
     *  asks for subtitles in this [audio]. */
    private fun target(saved: SavedSubtitles?, audio: SpokenAudio?): String =
        saved?.takeIf { !it.off }?.lang?.takeIf { it.isNotEmpty() }
            ?: if (audio == SpokenAudio.FOREIGN) subtitleMenuLanguage else subtitleLanguage

    /** Subtitles start off for this [audio], but the one the player shows on its own stays: signs and foreign lines
     *  in the viewer's language under their own audio, any in their languages when nobody knows what the audio is. */
    private fun staysOn(snap: TrackSnapshot, audio: SpokenAudio?): Boolean {
        val fit = snap.subtitles.firstOrNull { it.isSelected }?.let { fitOf(it, null, subtitleMenuLanguage) } ?: SubtitleFit.NONE
        return when (audio) {
            SpokenAudio.MINE -> fit == SubtitleFit.SIGNS
            SpokenAudio.UNKNOWN -> fit != SubtitleFit.NONE
            else -> false
        }
    }

    private fun fitOf(c: SubtitleChoice, saved: SavedSubtitles?, target: String): SubtitleFit = when {
        VeraSubtitles.inLanguage(c, target) -> when {
            VeraSubtitles.isSigns(c) && saved?.signs != true -> SubtitleFit.SIGNS
            VeraSubtitles.isSigns(c) == (saved?.signs == true) && (saved?.source == null || saved.source == c.source) ->
                SubtitleFit.GOOD
            else -> SubtitleFit.PART
        }
        // Only a full track counts as the second language: a signs-only one there fits nothing.
        saved == null && !VeraSubtitles.isSigns(c) && VeraSubtitles.inLanguage(c, subtitleLanguage2) -> SubtitleFit.SECOND
        else -> SubtitleFit.NONE
    }

    private fun ranked(snap: TrackSnapshot, saved: SavedSubtitles?, target: String) = ranked(autoChoices(snap), saved, target, dubLanguage(snap))

    /** Every subtitle with its fit, best first; within a fit: the remembered kind (full or signs-only, then
     *  where it came from), dub-matching tracks when audio is a dub in the same language, one the video has
     *  already (a late one has to be read first), the file's own first, and regular before CC/SDH when not a dub. */
    private fun ranked(
        choices: List<SubtitleChoice>,
        saved: SavedSubtitles?,
        target: String,
        dubLanguage: String? = null,
    ): List<Pair<SubtitleChoice, SubtitleFit>> {
        val signs = saved?.signs == true
        val dubKey = VeraSubtitleStart.spoken(dubLanguage)
        return choices.map { it to fitOf(it, saved, target) }.sortedWith(compareBy(
            { -it.second.rank },
            { if (VeraSubtitles.isSigns(it.first) == signs) 0 else 1 },
            { if (saved?.source == null || saved.source == it.first.source) 0 else 1 },
            {
                val c = it.first
                val dub = !signs && dubKey.isNotEmpty() && VeraSubtitles.inLanguage(c, dubKey)
                if (!dub) 0
                else when {
                    c.borrowed && VeraSubtitles.isDubCaption(c) -> 0
                    c.borrowed -> 1
                    VeraSubtitles.isDubCaption(c) -> 2
                    else -> 3
                }
            },
            { if (it.first.isLate) 1 else 0 },
            { it.first.source },
            {
                val c = it.first
                val dub = !signs && dubKey.isNotEmpty() && VeraSubtitles.inLanguage(c, dubKey)
                if (dub) 0 else if (VeraSubtitles.isDubCaption(c)) 1 else 0
            },
        ))
    }

    private fun autoApply(choice: SubtitleChoice) {
        autoPicks++
        if (choice.isLate && !restored) {
            pendingLate = choice.id
            pendingLateSeen = false
            // In case the video never shows it (the file failed): steps resume after another wait.
            scheduler.scheduleOnce(subtitleWaitMs + subtitleWaitGraceMs) {
                pendingLate = null
                if (!restored) {
                    val snap = player.snapshot()
                    if (snap.hasAnyTracks) restoreTracks(snap)
                }
            }
        }
        applySubtitle(choice)
        player.onStateChanged()
    }

    /** While a late subtitle is being added the tracks are in between (the old ones, then the new ones before
     *  the player selects it): wait until it shows selected, or has shown once unselected. */
    private fun waitingForLate(snap: TrackSnapshot): Boolean {
        val id = pendingLate ?: return false
        val attached = snap.subtitles.firstOrNull { it.id == id || it.id?.endsWith(":$id") == true } ?: return true
        if (!attached.isSelected && !pendingLateSeen) {
            pendingLateSeen = true
            return true
        }
        pendingLate = null
        return false
    }

    companion object {
        const val SUBTITLE_WAIT_MS = 15_000L
        const val SUBTITLE_WAIT_GRACE_MS = 200L

        fun isCommentaryLabel(label: String?): Boolean =
            (label ?: "").contains("comment", ignoreCase = true)

        fun audioKind(mime: String?): String? = when (mime) {
            "audio/ac3" -> "Dolby Digital"
            "audio/eac3", "audio/eac3-joc" -> "Dolby Digital+"
            "audio/true-hd" -> "TrueHD"
            "audio/vnd.dts", "audio/vnd.dts.hd", "audio/vnd.dts.hd;profile=lbr" -> "DTS"
            else -> null
        }

        fun channelName(count: Int): String? = when (count) {
            1 -> "Mono"
            2 -> "Stereo"
            6 -> "5.1"
            8 -> "7.1"
            in 3..32 -> "$count channels"
            else -> null
        }

        fun audioDetail(channels: Int, mimeType: String?, isSupported: Boolean = true): String =
            listOfNotNull(
                channelName(channels),
                audioKind(mimeType),
                if (!isSupported) "can't play here" else null,
            ).joinToString(" · ")

        /** Phone style: language first ("English"), then the file's label when it adds something ("English · SDH"). */
        fun trackName(lang: String?, label: String?, fallback: String): String {
            val language = lang?.let { Locale.forLanguageTag(it).displayLanguage }?.takeIf { it.isNotEmpty() }
            val cleanLabel = label?.trim()?.takeIf { it.isNotEmpty() }
            return when {
                language == null -> cleanLabel ?: fallback
                cleanLabel == null || cleanLabel.startsWith(language, ignoreCase = true) -> cleanLabel ?: language
                else -> "$language · $cleanLabel"
            }
        }

        /** TV style: track label if present, else display language, else "Track N". */
        fun tvAudioName(option: AudioTrackOption, number: Int): String =
            option.label ?: option.lang?.let { Locale.forLanguageTag(it).displayLanguage }?.takeIf { it.isNotEmpty() } ?: "Track $number"
    }
}
