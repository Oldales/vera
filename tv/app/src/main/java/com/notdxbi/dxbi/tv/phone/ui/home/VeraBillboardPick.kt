package com.notdxbi.dxbi.tv.phone.ui.home

import com.notdxbi.dxbi.tv.phone.Title

// Vera: which title Home's billboard card shows as its list is replaced (no Compose here: JVM unit tests)

/** Returns the index of the first billboard slide not in [continueIds], or 0 when none match. */
internal fun freshBillboardStart(slides: List<Title>, continueIds: Set<String>): Int {
    if (slides.isEmpty() || continueIds.isEmpty()) return 0
    val idx = slides.indexOfFirst { it.id !in continueIds }
    return if (idx >= 0) idx else 0
}

/** How the billboard card knows a title across new lists */
internal fun billboardKey(t: Title): String = t.type + ":" + t.id

/** The title the card shows, and where it is in [slides] (-1: the list no longer has it, it stays on screen) */
internal data class BillboardPick(val shown: Title, val at: Int)

/**
 * The title kept as [shownKey]: where the list has it now, else the one shown before ([seen]) until the next turn,
 * else the one at [anchor] (its place when the key isn't known). [slides] isn't empty.
 */
internal fun billboardPick(slides: List<Title>, shownKey: String?, anchor: Int, seen: Map<String, Title>): BillboardPick {
    val at = if (shownKey == null) -1 else slides.indexOfFirst { billboardKey(it) == shownKey }
    if (at >= 0) return BillboardPick(slides[at], at)
    val kept = shownKey?.let { seen[it] }
    if (kept != null) return BillboardPick(kept, -1)
    val i = anchor.mod(slides.size)
    return BillboardPick(slides[i], i)
}

/** The place [step] titles on from the one shown at [at]; one the list dropped sat just before [anchor] */
internal fun billboardStep(size: Int, at: Int, anchor: Int, step: Int): Int = when {
    at >= 0 -> (at + step).mod(size)
    step > 0 -> (anchor + step - 1).mod(size)
    else -> (anchor + step).mod(size)
}

/**
 * Where a sideways swipe of the billboard or the Spotlight goes: 1 the next card, -1 the one before, 0 back to its
 * place. [dx] dragged and [vx] the finger's speed when it let go. Past [swipe], or thrown that way faster than
 * [flick]; a throw back the other way undoes it.
 */
internal fun veraCardStep(dx: Float, vx: Float, swipe: Float, flick: Float): Int {
    if (dx == 0f) return 0
    val step = if (dx < 0f) 1 else -1
    val along = -vx * step
    return when {
        along <= -flick -> 0
        kotlin.math.abs(dx) >= swipe || along >= flick -> step
        else -> 0
    }
}

/**
 * Pure guard for Home's billboard auto-rotation (D5 calmer Home):
 * rotation runs only when not paused, not covered by a sheet, not under reduced motion,
 * not while scrolling, with at least half of the card on screen, multiple slides, and a positive interval.
 */
internal fun billboardCanRotate(
    paused: Boolean,
    covered: Boolean,
    calm: Boolean,
    scrolling: Boolean,
    showingFraction: Float,
    slideCount: Int,
    intervalSeconds: Int,
): Boolean =
    !paused &&
        !covered &&
        !calm &&
        !scrolling &&
        showingFraction >= 0.5f &&
        slideCount > 1 &&
        intervalSeconds > 0

/**
 * Effective wait interval for Home's billboard without mutating the synced `billboardInterval` setting:
 * uses [rawSeconds] when positive, or resumes for this visit using [lastPositiveSeconds] (fallback 9 s) when
 * [sessionResume] is active while the saved setting is 0.
 */
internal fun billboardEffectiveInterval(
    rawSeconds: Int,
    sessionResume: Boolean,
    lastPositiveSeconds: Int,
    fallbackSeconds: Int = 9,
): Int = when {
    rawSeconds > 0 -> rawSeconds
    sessionResume -> if (lastPositiveSeconds > 0) lastPositiveSeconds else fallbackSeconds
    else -> 0
}

/**
 * The seconds the billboard waits before it turns by itself; null: nothing to wait for, so no timer at all (it starts
 * again when one of these changes). Never 0. Only asked while Home is on screen (vera/proofs/BillboardTurnSpec.lean).
 */
internal fun billboardTurnWait(
    turns: Boolean,
    slideCount: Int,
    rawSeconds: Int,
    sessionResume: Boolean,
    lastPositiveSeconds: Int,
): Int? = billboardEffectiveInterval(rawSeconds, sessionResume, lastPositiveSeconds)
    .takeIf { turns && slideCount > 1 && it > 0 }

/**
 * Outcome of a single tap on the billboard Pause/Play toggle given the live saved interval ([liveSeconds]):
 * - When currently still ([billboardStill]): always clears [paused] and enables
 *   [sessionResume] iff [liveSeconds] <= 0 (so resuming never takes two taps even if the setting became 0 while paused).
 * - When currently rotating: pauses for this visit without touching Settings.
 */
internal data class BillboardToggleResult(
    val paused: Boolean,
    val intervalZero: Boolean,
    val sessionResume: Boolean,
    val showSessionResumeNotice: Boolean,
) {
    /** The viewer's own choice it leaves (one pause state with TalkBack's Pause/Resume action, UX audit #1): a
     * Resume is [BillboardRotation.Playing], so it keeps turning under a screen reader too */
    val choice: BillboardRotation get() = if (paused) BillboardRotation.Paused else BillboardRotation.Playing
}

internal fun billboardToggleTransition(
    currentlyStill: Boolean,
    liveSeconds: Int,
): BillboardToggleResult = if (currentlyStill) {
    val zero = liveSeconds <= 0
    BillboardToggleResult(
        paused = false,
        intervalZero = zero,
        sessionResume = zero,
        showSessionResumeNotice = zero,
    )
} else {
    BillboardToggleResult(
        paused = true,
        intervalZero = liveSeconds <= 0,
        sessionResume = false,
        showSessionResumeNotice = false,
    )
}

/**
 * How the billboard's Pause/Play button, its menu and TalkBack's Pause/Resume action left its turning (WCAG 2.2.2):
 * [Auto] follows the screen reader (still while touch exploration is on), [Paused] and [Playing] are the viewer's own
 * choice.
 */
internal enum class BillboardRotation { Auto, Paused, Playing }

/** Whether the viewer has it still: their own Pause, or a screen reader on with no Resume asked for */
internal fun billboardHeldStill(choice: BillboardRotation, touchExploration: Boolean): Boolean =
    choice == BillboardRotation.Paused || (choice == BillboardRotation.Auto && touchExploration)

/**
 * Whether the billboard turns to the next title by itself. Never while it has keyboard or accessibility focus,
 * a sheet covers it, or Android's animations are off; otherwise as [billboardHeldStill] says.
 */
internal fun billboardTurns(
    choice: BillboardRotation,
    touchExploration: Boolean,
    focused: Boolean,
    covered: Boolean,
    calm: Boolean,
): Boolean = !focused && !covered && !calm && !billboardHeldStill(choice, touchExploration)

/** Still as the button shows it: held by the viewer (or TalkBack's default), or "Don't rotate" not resumed this visit */
internal fun billboardStill(heldStill: Boolean, intervalZero: Boolean, sessionResume: Boolean): Boolean =
    heldStill || (intervalZero && !sessionResume)

/** The page indicator's place, 1-based ("2 / 5"); null with one title, or one the list has dropped ([at] -1) */
internal fun billboardPage(at: Int, size: Int): Int? = if (size <= 1 || at < 0 || at >= size) null else at + 1
