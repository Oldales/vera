package com.notdxbi.dxbi.tv.phone

// Vera: the phone's navigation rules, kept free of Compose and Android so JVM tests can check them
// (VeraNavTest.kt)

/**
 * Whether a tab tap brings back that tab's saved stack. Home's never does: Home is the start
 * destination, so leaving any stack for Home saves it under Home too, and restoring it would bring
 * straight back the screen just left (Search reached from Home, or Title → cast → Library → Home
 * bringing back the cast search). A route with its own arguments ("search?focus=true") is a fresh
 * start, not the saved stack.
 */
internal fun veraRestoresTab(tabRoute: String, route: String, homeRoute: String = "home"): Boolean =
    route == tabRoute && tabRoute != homeRoute

/**
 * The navigation's generation once the viewer is [viewer]: one more when another profile takes over
 * from [last] (that profile's tab stacks and title pages go), the same while it's still that profile
 * or there's none yet (starting, or signing out in between). Returns (the profile now kept, generation).
 */
internal fun veraNavGeneration(last: String?, viewer: String?, generation: Int): Pair<String?, Int> = when {
    viewer == null -> last to generation
    last != null && last != viewer -> viewer to generation + 1
    else -> viewer to generation
}

/**
 * Whether a series page moves its season to the one [videoId] is in. The first episode the page
 * settles on doesn't overrule a season the viewer already tapped; after that, a new episode (one
 * picked, or the next one back from the player) shows in its season. [shownFor] is the episode the
 * season last followed (null: none yet), kept with the page so coming back doesn't move it again.
 */
internal fun veraSeasonFollows(shownFor: String?, videoId: String?, seasonTapped: Boolean): Boolean = when {
    videoId == null || videoId == shownFor -> false
    shownFor == null -> !seasonTapped
    else -> true
}

/**
 * Series merge (REV 205): whether opening title page [type]/[id] may open the merged show instead, when it's a split
 * series (a season of a longer show Cinemeta also lists under one id). Play and Continue Watching's resume ([play],
 * [resumeToken]) stay on the split's own page and library item, so its saved position and stream still apply.
 */
internal fun veraSplitRedirects(type: String, id: String, play: Boolean, resumeToken: Int): Boolean =
    type == "series" && VERA_IMDB_ID.matches(id) && !play && resumeToken == 0

/** What a title page opened by id does about a possible split series ([veraSplitOpen]) */
internal enum class VeraSplitOpen {
    /** a known split: the merged show's page replaces this entry at once */
    Redirect,
    /** this title's own page (not a split, a merged show itself, or an open that never redirects) */
    Open,
    /** not known yet: this title's own page at once, judged meanwhile; a split found in time replaces the entry */
    OpenAndJudge,
}

/**
 * Series merge (REV 205, the redirect rule): [cached] is the verdict already in memory (true: a split, false: not
 * one, null: unknown), [knownParent] whether [id] is a merged show itself. The page is never held back for the
 * network: only a verdict already known redirects before the page shows.
 */
internal fun veraSplitOpen(type: String, id: String, play: Boolean, resumeToken: Int, cached: Boolean?, knownParent: Boolean): VeraSplitOpen = when {
    !veraSplitRedirects(type, id, play, resumeToken) -> VeraSplitOpen.Open
    cached == true -> VeraSplitOpen.Redirect
    cached == false || knownParent -> VeraSplitOpen.Open
    else -> VeraSplitOpen.OpenAndJudge
}

/**
 * Series merge (REV 205): the merged show's episode a split's page opens on: the one an episode link asked for
 * ([resumeVideoId]), else the split's own saved episode (a Library item's `state.video_id`, [savedVideoId]), mapped
 * through the verdict; the split's first episode when neither maps.
 */
internal fun veraSplitTarget(v: com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge.Verdict, resumeVideoId: String?, savedVideoId: String?): String {
    val asked = resumeVideoId?.let { v.map[it] }
    return asked ?: com.notdxbi.dxbi.tv.ranking.VeraSeriesMerge.parentVideoFor(v, savedVideoId)
}

/**
 * Series merge (REV 205): the episode a title page opened from a card starts on: an episode asked for
 * ([resumeVideoId]), else the merged card's season start ([openVideoId], "Season N" cards), for Play too, so Play on
 * a season card starts that season rather than the show's next episode.
 */
internal fun veraOpenEpisode(resumeVideoId: String?, openVideoId: String?): String? = resumeVideoId ?: openVideoId

/** How long a late split verdict waits for its page to come to rest at normal speed (a title page's way in is held at most 720 ms: VeraTitlePage.kt) */
internal const val SPLIT_REST_WAIT_MS = 1_000L

/** The longest that wait gets with slowed animations */
internal const val SPLIT_REST_WAIT_MAX_MS = 8_000L

/**
 * Series merge (REV 206, `restWait` in SeriesMergeSpec.lean): the rest wait for an animator duration scale of
 * [scaleTenths] / 10 (Developer options or accessibility slow the title page's way in by that much): 1 s at normal
 * speed or with animations off, longer when slowed, at most 8 s, which still covers it at 10x.
 */
internal fun veraSplitRestWaitMs(scaleTenths: Int): Long =
    minOf(SPLIT_REST_WAIT_MAX_MS, maxOf(SPLIT_REST_WAIT_MS, SPLIT_REST_WAIT_MS * scaleTenths.coerceAtLeast(0) / 10))

/**
 * Series merge (REV 206, `playerBlocks`): whether an open player ([open]) keeps a late verdict from replacing the
 * split's page: a full-screen player (not [pip]), or a small window playing this split ([splitId]), its merged show
 * ([parentId]), another split of that show ([playingParent], REV 207) or a title not known ([playing] null). Another
 * title's picture-in-picture window doesn't.
 */
internal fun veraSplitPlayerBlocks(
    open: Boolean, pip: Boolean, playing: String?, playingParent: String?, splitId: String, parentId: String,
): Boolean =
    open && (!pip || playing == null || playing == splitId || playing == parentId || playingParent == parentId)

/**
 * Series merge (REV 205, `mayReplace`): whether a split verdict that came in late may still replace the split's own
 * page with the merged show: only while that page is the screen on top, never covered by another page while it waited
 * ([left], REV 207: Back before the page left the screen comes back to it unchanged), and in front ([resumed]: no player activity
 * over it), with no Play starting ([starting]) and no player in the way ([playerBlocks], [veraSplitPlayerBlocks]).
 * Otherwise the page stays as it is: the verdict is kept, so the next open goes to the show at once.
 */
internal fun veraSplitMayReplace(onTop: Boolean, left: Boolean, resumed: Boolean, starting: Boolean, playerBlocks: Boolean): Boolean =
    onTop && !left && resumed && !starting && !playerBlocks

/** Where a split page's late judgement is (REV 206, `Judge`), kept with the page (rememberSaveable) */
internal enum class VeraSplitJudge {
    /** not decided yet: a recreated page (the activity destroyed while the app was away, or the process ended) runs it again */
    Pending,
    /** decided (replaced, may not replace, or no split): never again for this entry */
    Done,
}

/**
 * Series merge (REV 206, `judgeRuns`): whether a split page's (re)started judgement runs: still [VeraSplitJudge.Pending],
 * the entry not [left] (see [veraSplitLeftOnCancel]) and the page on top.
 */
internal fun veraSplitJudgeRuns(judge: VeraSplitJudge, left: Boolean, onTop: Boolean): Boolean =
    judge == VeraSplitJudge.Pending && !left && onTop

/**
 * Series merge (REV 206, `leftOnCancel`): a judgement cancelled while another page is on top was left (the viewer went
 * on), so coming back never replaces the page the viewer returned to. One cancelled while still on top is the page
 * being recreated, and runs again.
 */
internal fun veraSplitLeftOnCancel(onTopAtCancel: Boolean): Boolean = !onTopAtCancel

/**
 * Series merge (REV 207, `leftOnStart`): a judgement starting with another page on top marks the entry left: the
 * viewer never saw the split's page before going on, so coming back to it never replaces it.
 */
internal fun veraSplitLeftOnStart(onTop: Boolean): Boolean = !onTop

/**
 * The key a title entry's saved state marks a left late judgement with (REV 206). On the entry, not in the page's
 * remembered state: a cancelled run's last step comes after the leaving page's remembered state is written, but before
 * the activity saves the entries; it survives the process ending and goes away with the entry.
 */
internal const val VERA_SPLIT_LEFT_KEY = "veraSplitLeft"

private val VERA_IMDB_ID = Regex("^tt\\d+$")

/**
 * The episode a title page opened by a failed direct resume (Continue Watching's fallback) opens on:
 * [resumeVideoId], its nav argument, only the first time that back-stack entry opens. [consumed] is kept
 * with the entry (rememberSaveable), so coming back to the page (Back from a cast search or another title)
 * opens it as any title page: dx.bi's own episode, the next one after a finished episode, no addon reload.
 */
internal fun veraActiveResumeId(resumeVideoId: String?, consumed: Boolean): String? =
    resumeVideoId?.takeIf { !consumed }

/**
 * Back held on a title page (`steps` in HoldBackSpec.lean): how many screens it takes off, for [routes], the back stack
 * from its bottom up to that page. Titles opened from other titles (More Like This, an actor's search) stack up; a hold
 * goes to the screen the first of them was opened from. 1: the first title's page, where it's an ordinary Back. 0: no
 * title page, or nothing under it.
 */
internal fun veraHoldBackSteps(routes: List<String?>): Int {
    val first = routes.indexOfFirst(::veraIsTitleRoute)
    return if (first <= 0) 0 else routes.size - first
}

/** How many title pages deep the tip about holding Back comes up */
private const val VERA_HOLD_BACK_TIP_TITLES = 3

/** Whether to say that Back can be held (`tip`): on the third title page of a stack, until it was said or done once ([seen]) */
internal fun veraHoldBackTip(routes: List<String?>, seen: Boolean): Boolean =
    !seen && routes.count(::veraIsTitleRoute) >= VERA_HOLD_BACK_TIP_TITLES

/** The ring around a held Back arrow shows nothing for this long, so a tap never flashes it */
private const val VERA_HOLD_BACK_QUIET_MS = 100L

/** How long Back is held: Android's own time ([system]), but long enough to see the ring fill (`holdTime`) */
internal fun veraHoldBackMs(system: Long): Long = maxOf(system, 550L)

/** How full the ring is, 0 to 1, after [held] of [hold] ms: full just as the hold counts (`ring`) */
internal fun veraHoldBackRing(held: Float, hold: Long): Float =
    ((held - VERA_HOLD_BACK_QUIET_MS) / (hold - VERA_HOLD_BACK_QUIET_MS)).coerceIn(0f, 1f)

private fun veraIsTitleRoute(route: String?): Boolean = route?.startsWith("title/") == true

/** What a tap on a tab in the bar does (main quest phase 1; double taps phase 4) */
internal enum class VeraBarTap {
    /** Another tab: switch to it */
    Switch,
    /** Home, while Home shows: its page glides back to the top */
    ScrollTop,
    /** Search, while Search shows (or a double tap on Search): its search box takes the keyboard */
    FocusSearch,
    /** Library, while Library shows (or a double tap on Library): its Filter, Sort and Group sheet opens, on the tab used last */
    LibrarySheet,
    /** Profile's circle, while Profile shows (or a double tap on it): Settings opens over Profile (Back comes back to Profile) */
    OpenSettings,
}

/** How close two taps on one tab are to count as a double tap. A single tap never waits for this: it acts at once. */
internal const val VERA_BAR_DOUBLE_MS = 300L

/**
 * Whether a tap on [tapped] at [now] (ms) is the second of a double tap: [last] is the tab and time of the tap
 * before (null: none, or that one already finished a double tap, so a third tap starts again).
 */
internal fun veraBarDouble(last: Pair<String, Long>?, tapped: String, now: Long): Boolean =
    last != null && last.first == tapped && now - last.second in 0..VERA_BAR_DOUBLE_MS

/**
 * The bar's answer to a tap on the tab whose route is [tapped], with [showing] the tab on screen (null: a
 * pushed screen, where the bar slides away and nothing is switched from under it). Search, Library and Profile
 * work alike: a tap from another tab opens the tab, a tap on the tab showing opens what it holds (Search's box
 * takes the keyboard, Library's sheet, Settings over Profile), and a double tap from another tab does both. The
 * first tap of a double tap has already switched, so a [double] asks for the second step even if the switch
 * hasn't reached the screen yet. Home's second tap is its glide to the top.
 */
internal fun veraBarTap(
    tapped: String,
    showing: String?,
    searchRoute: String = "search",
    double: Boolean = false,
    libraryRoute: String = "library",
    profileRoute: String = "profile",
): VeraBarTap? = when {
    showing == null -> null
    double && tapped == libraryRoute -> VeraBarTap.LibrarySheet
    double && tapped == profileRoute -> VeraBarTap.OpenSettings
    double && tapped == searchRoute -> VeraBarTap.FocusSearch
    tapped != showing -> VeraBarTap.Switch
    tapped == searchRoute -> VeraBarTap.FocusSearch
    tapped == libraryRoute -> VeraBarTap.LibrarySheet
    tapped == profileRoute -> VeraBarTap.OpenSettings
    else -> VeraBarTap.ScrollTop
}

/**
 * Where the Search tab opens: its Home with the box not focused and no keyboard (a tap), or straight into
 * typing ([focus]: a long press). Both are a fresh Search, never the saved stack (veraRestoresTab).
 */
internal fun veraSearchTabRoute(focus: Boolean): String = if (focus) "search?focus=true" else "search?focus=false"
