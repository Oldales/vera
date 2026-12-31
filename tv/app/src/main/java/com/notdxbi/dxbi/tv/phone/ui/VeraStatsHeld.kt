package com.notdxbi.dxbi.tv.phone.ui

/** A change in History that can be taken back while its message shows */
internal sealed interface StatsEdit {
    /** These lines go, for good */
    data class Delete(val lines: Set<String>) : StatsEdit

    /** This title leaves the stats, and comes back from Hidden from stats */
    data class Hide(val title: StatsTitle) : StatsEdit
}

/**
 * The changes on their way (StatsHeldSpec.lean): off the page at once, sent only when their Undo has gone. Each has its
 * number [Held.n]; one that isn't here any more was taken back, refused, or is no longer in the rows.
 */
internal data class StatsHeld(val all: List<Held> = emptyList(), private val next: Int = 1) {
    enum class Phase { WAITING, SENDING, SAVED }
    data class Held(val n: Int, val edit: StatsEdit, val phase: Phase = Phase.WAITING)

    /** What's left of it, and what has to be sent now */
    data class Step(val held: StatsHeld, val send: List<Held> = emptyList())

    /** A new change. Its message takes the place of the one that shows, so what waited goes out. [Step.held]'s last is the new one */
    fun add(edit: StatsEdit): Step = push().let { Step(StatsHeld(it.held.all + Held(next, edit), next + 1), it.send) }

    fun undo(n: Int): StatsHeld = copy(all = all.filterNot { it.n == n && it.phase == Phase.WAITING })

    /** The message of [n] has gone; without a number: the page or the app was left */
    fun push(n: Int? = null): Step {
        fun goes(held: Held) = held.phase == Phase.WAITING && (n == null || held.n == n)
        return Step(copy(all = all.map { if (goes(it)) it.copy(phase = Phase.SENDING) else it }), all.filter(::goes))
    }

    /** What the page said about [n]. No: its rows come back */
    fun answered(n: Int, ok: Boolean): StatsHeld = copy(
        all = all.mapNotNull { if (it.n != n || it.phase != Phase.SENDING) it else if (ok) it.copy(phase = Phase.SAVED) else null },
    )

    /** The saved ones when rows are asked for: that answer is without them */
    fun saved(): Set<Int> = all.filter { it.phase == Phase.SAVED }.map { it.n }.toSet()

    /** The rows that were asked for with [saved] are there */
    fun rows(saved: Set<Int>): StatsHeld = copy(all = all.filterNot { it.phase == Phase.SAVED && it.n in saved })

    val lines: Set<String> get() = all.flatMap { (it.edit as? StatsEdit.Delete)?.lines.orEmpty() }.toSet()
    val titles: Set<String> get() = all.mapNotNull { (it.edit as? StatsEdit.Hide)?.title?.id }.toSet()
}
