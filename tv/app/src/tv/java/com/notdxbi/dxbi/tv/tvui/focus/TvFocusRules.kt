package com.notdxbi.dxbi.tv.tvui.focus

import kotlin.math.abs
import kotlin.math.max
import kotlin.math.min

/** Where a control is on the screen, in its pixels. */
data class TvBox(val left: Float, val top: Float, val right: Float, val bottom: Float) {
    val centreX: Float get() = (left + right) / 2
}

enum class TvDir {
    LEFT, RIGHT, UP, DOWN;

    val sideways: Boolean get() = this == LEFT || this == RIGHT
}

/** How a group's controls stand: a row, a list, or a grid. */
enum class TvAxis { X, Y, GRID }

/** One control. [selected]: the one that is on (the tab you're in). [first]: the group's own first choice. */
data class TvItem(val id: String, val box: TvBox? = null, val selected: Boolean = false, val first: Boolean = false)

/**
 * Controls that belong together, in the order the eye reads them. [remembers]: coming back into it goes to the one you
 * left. [nav]: the top bar. [pane]: Up and Down stay among the groups of the same pane. [left], [right], [up] and
 * [down] name the group a direction goes to when this one has nothing more that way.
 */
data class TvGroup(
    val id: String,
    val axis: TvAxis,
    val items: List<TvItem>,
    val remembers: Boolean = false,
    val nav: Boolean = false,
    val pane: String? = null,
    val left: String? = null,
    val right: String? = null,
    val up: String? = null,
    val down: String? = null,
)

/** What the remote can reach: one screen, or the top layer over it. */
data class TvPage(val groups: List<TvGroup> = emptyList(), val layer: Boolean = false) {
    val ids: Set<String> by lazy { groups.flatMapTo(HashSet()) { g -> g.items.map { it.id } } }

    fun groupOf(id: String?): TvGroup? = id?.let { groups.firstOrNull { g -> g.items.any { it.id == id } } }
    fun group(id: String?): TvGroup? = id?.let { groups.firstOrNull { g -> g.id == id && g.items.isNotEmpty() } }

    /** The page's own first control: not the top bar's while there is another. */
    val first: String?
        get() = (groups.filter { !it.nav }.firstNotNullOfOrNull { it.items.firstOrNull() }
            ?: groups.firstNotNullOfOrNull { it.items.firstOrNull() })?.id
}

/**
 * Where the remote is on one page. [wanted]: where the viewer put it, which only a key changes. [shown]: where the ring
 * is. [last]: the last control of each group. [body]: the last one outside the top bar.
 */
data class TvFocus(
    val wanted: String? = null,
    val shown: String? = null,
    val last: Map<String, String> = emptyMap(),
    val body: String? = null,
) {
    /** The viewer moved to [id]. */
    fun moved(page: TvPage, id: String): TvFocus {
        val group = page.groupOf(id) ?: return this
        return copy(wanted = id, shown = id, last = last + (group.id to id), body = if (group.nav) body else id)
    }

    /** OK on the control with the ring: from then on it's the viewer's own choice, also when it only stood in. */
    fun chosen(page: TvPage): TvFocus = shown?.let { moved(page, it) } ?: this

    /** Coming back to its group goes to [id]; the ring stays where it is. */
    fun kept(page: TvPage, id: String): TvFocus = page.groupOf(id)?.let { copy(last = last + (it.id to id)) } ?: this

    /**
     * The ring after the page changed from [before] to [after]: on the wanted control if it's there, else it stays, else
     * on what stands in the same place now, else on [start] (the screen's first choice), else on the first control. So
     * a page with anything on it always has it somewhere (vera/proofs/TvNavSpec.lean, settle_on_page).
     */
    fun settle(before: TvPage, after: TvPage, start: String?): TvFocus {
        fun String?.there() = takeIf { it in after.ids }
        val to = wanted.there() ?: shown.there() ?: neighbour(before, after, shown).there() ?: start.there() ?: after.first
        return if (to == shown) this else copy(shown = to)
    }

    private fun neighbour(before: TvPage, after: TvPage, id: String?): String? {
        val was = before.groupOf(id) ?: return null
        val now = after.group(was.id) ?: return null
        return now.items[min(was.items.indexOfFirst { it.id == id }, now.items.lastIndex)].id
    }
}

/** Where a direction goes (vera/proofs/TvNavSpec.lean, `move`). */
object TvFocusRules {

    /** The control [dir] goes to from the ring, or null: there's nothing that way and the ring stays. */
    fun move(page: TvPage, focus: TvFocus, start: String?, dir: TvDir): String? {
        val from = focus.shown ?: return null
        val group = page.groupOf(from) ?: return null
        val item = group.items.first { it.id == from }
        val answers = sequence {
            yield(inGroup(group, item, dir))
            yield(page.group(group.way(dir))?.let { enter(it, focus.last) })
            if (dir.sideways) return@sequence
            if (group.nav && dir == TvDir.DOWN) {
                yield(focus.body)
                // (a page with nothing of its own yet starts on its tab: that's the bar again)
                yield(start.takeIf { page.groupOf(it)?.nav == false })
                yield(page.groups.filter { !it.nav }.firstNotNullOfOrNull { it.items.firstOrNull() }?.id)
                return@sequence
            }
            // (nothing is above the bar, also when the page has been scrolled up behind it)
            if (group.nav) return@sequence
            yield(nearest(page, group, item, dir)?.let { to ->
                val into = page.groupOf(to)!!
                if (into.remembers) enter(into, focus.last) else to
            })
            if (dir == TvDir.UP && !page.layer) {
                yield(page.groups.firstOrNull { it.nav && it.items.isNotEmpty() }?.let { nav -> (nav.items.firstOrNull { it.selected } ?: nav.items.first()).id })
            }
        }
        return answers.firstOrNull { it != null && it in page.ids }
    }

    /** Coming into a group: its last control, else the one that is on, else its first choice, else its first. */
    fun enter(group: TvGroup, last: Map<String, String>): String? =
        (group.items.firstOrNull { it.id == last[group.id] }
            ?: group.items.firstOrNull { it.selected }
            ?: group.items.firstOrNull { it.first }
            ?: group.items.firstOrNull())?.id

    private fun TvGroup.way(dir: TvDir) = when (dir) {
        TvDir.LEFT -> left
        TvDir.RIGHT -> right
        TvDir.UP -> up
        TvDir.DOWN -> down
    }

    private fun inGroup(group: TvGroup, item: TvItem, dir: TvDir): String? {
        val step = if (dir == TvDir.LEFT || dir == TvDir.UP) -1 else 1
        val next = group.items.getOrNull(group.items.indexOf(item) + step)
        return when (group.axis) {
            TvAxis.X -> next.takeIf { dir.sideways }
            TvAxis.Y -> next.takeIf { !dir.sideways }
            // (at the end of a line of a grid, on to the next line, as reading goes; not where Right has its own way out)
            TvAxis.GRID -> best(group.items - item, item.box, dir, straight = dir.sideways)
                ?: next.takeIf { dir.sideways && group.way(dir) == null }
        }?.id
    }

    private fun nearest(page: TvPage, group: TvGroup, item: TvItem, dir: TvDir): String? {
        val others = page.groups.filter { it.id != group.id && !it.nav && (group.pane == null || it.pane == group.pane) }
        return best(others.flatMap { it.items }, item.box, dir, straight = false)?.id
    }

    /**
     * The nearest control that way: the gap to it, and more the further it is to the side. [straight]: only those in the
     * same line. The approved mockup's own numbers (`best`), at 1920 wide.
     */
    private fun best(items: List<TvItem>, from: TvBox?, dir: TvDir, straight: Boolean): TvItem? {
        if (from == null) return null
        var found: TvItem? = null
        var lowest = Float.MAX_VALUE
        for (item in items) {
            val to = item.box ?: continue
            val gap = when (dir) {
                TvDir.LEFT -> from.left - to.right
                TvDir.RIGHT -> to.left - from.right
                TvDir.UP -> from.top - to.bottom
                TvDir.DOWN -> to.top - from.bottom
            }
            if (gap < -OVERLAP) continue
            val aside = if (dir.sideways) max(0f, max(to.top - from.bottom, from.top - to.bottom))
            else max(0f, max(to.left - from.right, from.left - to.right))
            if (straight && aside > 0) continue
            val middle = if (dir.sideways) 0f else abs(to.centreX - from.centreX)
            val score = gap + aside * .6f + middle * .02f
            if (score < lowest) {
                lowest = score
                found = item
            }
        }
        return found
    }

    /** Neighbours may lie over each other this much and still count as next to each other. */
    private const val OVERLAP = 6f
}
