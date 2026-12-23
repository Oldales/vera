package com.notdxbi.dxbi.tv.tvui.focus

enum class TvScreen {
    START, SIGN_IN, WHO,
    HOME, SEARCH, DISCOVER, LIBRARY, PARTY, SETTINGS, TITLE, STATS,
    /** Finding a stream, until the player opens */
    FINDING,
}

/** A page of the app. [arg] tells two of the same kind apart (a title's id). */
data class TvRoute(val screen: TvScreen, val arg: String = "")

/** Something open over the screen: a menu, a panel, a dialog. [key] is never used twice, so its controls are its own. */
data class TvLayer<L>(val key: Int, val what: L, val focus: TvFocus = TvFocus())

/** What Back needs to know of the screen it's pressed on, in the order it's asked. */
data class TvHere(
    /** a row picked up to move it */
    val lifted: Boolean = false,
    /** the email and password form over the sign-in code */
    val typing: Boolean = false,
    /** the player, or finding a stream */
    val playing: Boolean = false,
    /** in the results of something typed */
    val results: Boolean = false,
    /** in a settings panel */
    val panel: Boolean = false,
    /** in a poster grid, below its first row */
    val deep: Boolean = false,
    /** History opened from a bar of Your stats */
    val fromDay: Boolean = false,
    /** on Your stats, away from its top */
    val below: Boolean = false,
    /** on a title page, away from its buttons */
    val offButtons: Boolean = false,
    /** on Home, away from Play */
    val offPlay: Boolean = false,
    /** "Press Back again to leave Vera" is on the screen */
    val told: Boolean = false,
)

enum class TvStep {
    DROP_LIFTED, CLOSE_LAYER, TO_CODE, STOP_PLAYING, TO_KEYBOARD, TO_LIST, TO_FIRST_ROW, TO_BAR, TO_TOP,
    TO_BUTTONS,
    PREVIOUS, TO_PLAY, TELL, HOME, LEAVE,
}

/**
 * Which page is up, the ones under it, and what's open over it, each with where the remote was. [gate]: the page shown
 * instead while Vera isn't open yet (starting, sign in, a viewer to pick); what's under it waits. [visits]: a page that
 * starts anew gets a new number, so nothing of its last visit is kept (how far it was scrolled).
 */
data class TvNav<L>(
    val gate: TvRoute? = null,
    val route: TvRoute = HOME,
    val back: List<TvRoute> = emptyList(),
    val layers: List<TvLayer<L>> = emptyList(),
    val focus: Map<TvRoute, TvFocus> = emptyMap(),
    private val nextKey: Int = 1,
    private val visits: Map<TvRoute, Int> = emptyMap(),
    private val since: Int = 0,
) {
    val page: TvRoute get() = gate ?: route
    val top: TvLayer<L>? get() = layers.lastOrNull()

    /** The visit of the page that's up. */
    val visit: String get() = visitOf(page)
    fun visitOf(route: TvRoute): String = "${route.screen}:${route.arg}:${visits[route] ?: since}"

    /** The visits Back or a tab can still come to: what was kept of any other can go. */
    val kept: Set<String> get() = (back + route + page + TABS).mapTo(HashSet(), ::visitOf)

    /** Where the remote is on what's in front. */
    val current: TvFocus get() = top?.focus ?: focus[page] ?: TvFocus()

    fun focused(to: TvFocus): TvNav<L> {
        val layer = top ?: return if (focus[page] == to) this else copy(focus = focus + (page to to))
        return if (layer.focus == to) this else copy(layers = layers.dropLast(1) + layer.copy(focus = to))
    }

    fun open(what: L): TvNav<L> = copy(layers = layers + TvLayer(nextKey, what), nextKey = nextKey + 1)
    fun close(): TvNav<L> = copy(layers = layers.dropLast(1))

    /** A page opened from this one: Back comes back here. It starts at its own first control, Home where you left it. */
    fun go(to: TvRoute): TvNav<L> =
        if (to == route) copy(layers = emptyList())
        else (if (to == HOME) this else anew(to)).copy(route = to, back = back + route, layers = emptyList())

    /** [route] starts at its own first control, scrolled to its top. */
    private fun anew(route: TvRoute): TvNav<L> = copy(focus = focus - route, visits = visits + (route to nextKey), nextKey = nextKey + 1)

    /**
     * A tab of the top bar: nothing is under it, so Back goes Home. The remote stays on the tab, and under it is what
     * was left there: its rows are where they were. Discover starts anew, as it does with its choices.
     */
    fun tab(to: TvRoute): TvNav<L> {
        if (to == route) return copy(layers = emptyList())
        val here = current
        val next = if (to in TABS) this else anew(to)
        val there = next.focus[to] ?: TvFocus()
        return next.copy(route = to, back = emptyList(), layers = emptyList(), focus = next.focus + (to to there.copy(wanted = here.shown, shown = here.shown)))
    }

    /** Another viewer: nothing of the one before is kept. What is up instead of the app ([gate]) stays as it is. */
    fun enterViewer(): TvNav<L> = TvNav(
        gate = gate, nextKey = nextKey + 1, since = nextKey,
        layers = if (gate == null) emptyList() else layers,
        focus = focus.filterKeys { it == gate },
        visits = if (gate == null) emptyMap() else mapOf(gate to (visits[gate] ?: since)),
    )

    fun gated(to: TvRoute?): TvNav<L> = when {
        to == gate -> this
        to == null -> copy(gate = null, layers = emptyList())
        else -> anew(to).copy(gate = to, layers = emptyList())
    }

    /** What Back does, first match wins (vera/proofs/TvNavSpec.lean, `back`). */
    fun step(here: TvHere): TvStep = when {
        here.lifted -> TvStep.DROP_LIFTED
        layers.isNotEmpty() -> TvStep.CLOSE_LAYER
        here.typing -> TvStep.TO_CODE
        gate != null -> TvStep.LEAVE
        here.playing -> TvStep.STOP_PLAYING
        here.results -> TvStep.TO_KEYBOARD
        here.panel -> TvStep.TO_LIST
        here.deep -> TvStep.TO_FIRST_ROW
        here.fromDay -> TvStep.TO_BAR
        here.below -> TvStep.TO_TOP
        here.offButtons -> TvStep.TO_BUTTONS
        back.isNotEmpty() -> TvStep.PREVIOUS
        route != HOME -> TvStep.HOME
        here.offPlay -> TvStep.TO_PLAY
        here.told -> TvStep.LEAVE
        else -> TvStep.TELL
    }

    /** The page under this one, where it was left. */
    fun previous(): TvNav<L> = copy(route = back.lastOrNull() ?: HOME, back = back.dropLast(1), layers = emptyList())

    /** Home from another tab, on its Play button. Its rows are where they were. */
    fun home(): TvNav<L> = copy(
        route = HOME, back = emptyList(), layers = emptyList(),
        focus = focus + (HOME to (focus[HOME] ?: TvFocus()).copy(wanted = null, shown = null, body = null)),
    )

    companion object {
        val HOME = TvRoute(TvScreen.HOME)

        /** The tabs that keep what was done on them until another viewer comes */
        private val TABS = setOf(HOME, TvRoute(TvScreen.SEARCH), TvRoute(TvScreen.LIBRARY))
    }
}
