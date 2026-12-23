package com.notdxbi.dxbi.tv.tvui.focus

enum class TvScreen { START, SIGN_IN, WHO, HOME, SEARCH, DISCOVER, LIBRARY, PARTY, SETTINGS }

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
 * instead while Vera isn't open yet (starting, sign in, a viewer to pick); what's under it waits.
 */
data class TvNav<L>(
    val gate: TvRoute? = null,
    val route: TvRoute = HOME,
    val back: List<TvRoute> = emptyList(),
    val layers: List<TvLayer<L>> = emptyList(),
    val focus: Map<TvRoute, TvFocus> = emptyMap(),
    private val nextKey: Int = 1,
) {
    val page: TvRoute get() = gate ?: route
    val top: TvLayer<L>? get() = layers.lastOrNull()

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
        else copy(route = to, back = back + route, layers = emptyList(), focus = if (to == HOME) focus else focus - to)

    /** A tab of the top bar: nothing is under it, so Back goes Home. The remote stays on the tab. */
    fun tab(to: TvRoute): TvNav<L> {
        if (to == route) return copy(layers = emptyList())
        val here = current
        return copy(route = to, back = emptyList(), layers = emptyList(), focus = focus + (to to TvFocus(wanted = here.shown, shown = here.shown)))
    }

    /** Another viewer: nothing of the one before is kept. */
    fun enterViewer(): TvNav<L> = TvNav(gate = gate, nextKey = nextKey)

    fun gated(to: TvRoute?): TvNav<L> = when {
        to == gate -> this
        to == null -> copy(gate = null, layers = emptyList())
        else -> copy(gate = to, layers = emptyList(), focus = focus - to)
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

    /** Home from another tab, on its Play button. */
    fun home(): TvNav<L> = copy(route = HOME, back = emptyList(), layers = emptyList(), focus = focus - HOME)

    companion object {
        val HOME = TvRoute(TvScreen.HOME)
    }
}
