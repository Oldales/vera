package com.notdxbi.dxbi.tv.phone.ui.stats

import android.content.Context
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.lifecycle.SavedStateHandle
import androidx.lifecycle.ViewModel
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.ViewModelStoreOwner
import androidx.lifecycle.createSavedStateHandle
import androidx.lifecycle.viewModelScope
import androidx.lifecycle.viewmodel.CreationExtras
import com.notdxbi.dxbi.tv.diagnostics.VeraLab
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.ui.StatsAnswers
import com.notdxbi.dxbi.tv.phone.ui.StatsDecadeTitles
import com.notdxbi.dxbi.tv.phone.ui.StatsEdit
import com.notdxbi.dxbi.tv.phone.ui.StatsHeld
import com.notdxbi.dxbi.tv.phone.ui.StatsHistory
import com.notdxbi.dxbi.tv.phone.ui.StatsLine
import com.notdxbi.dxbi.tv.phone.ui.StatsPage
import com.notdxbi.dxbi.tv.phone.ui.StatsRefusal
import com.notdxbi.dxbi.tv.phone.ui.StatsRow
import com.notdxbi.dxbi.tv.phone.ui.StatsTitle
import com.notdxbi.dxbi.tv.phone.ui.StatsWords
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraNotice
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.util.Calendar

/**
 * What Your stats and its lists show, kept while the page is on the back stack: a title, a person or a list opened from it
 * leaves it where it was. Its changes are sent from here, also when the page is left first (StatsHeld).
 */
internal class StatsModel(
    private val app: Context, private val stremio: Stremio, private val viewer: String?, private val kept: SavedStateHandle,
) : ViewModel() {
    private val weekStart = Calendar.getInstance().firstDayOfWeek - Calendar.SUNDAY // (0 Sunday … 6)

    private var chosen by mutableStateOf(kept[YEAR] ?: NOW)
    /** The chosen chip: [NOW], [ALL] or a finished year. Kept when Android closes the app meanwhile */
    var year: String
        get() = chosen
        private set(to) {
            chosen = to
            kept[YEAR] = to
        }
    private val pages = mutableStateMapOf<String, StatsPage>()

    /** The year shown; null while there is nothing of it yet */
    val page: StatsPage? get() = pages[year]
    val thisYear: StatsPage? get() = pages[NOW]

    /** The last answer for the year shown never came */
    var failed by mutableStateOf(false)
        private set
    private val lines = StatsPages(viewModelScope, ::historyFrom)
    val history: StatsHistory? get() = lines.all
    val historyFailed: Boolean get() = lines.failed
    var held by mutableStateOf(StatsHeld())
        private set

    /** Ratings given here, until the rows say the same */
    private val rated = mutableStateMapOf<String, String>()
    private val decades = mutableStateMapOf<Int, StatsDecadeTitles>()

    private var visiting: Job? = null
    private var choosing: Job? = null
    private var notice: VeraNotice.Notice? = null

    /** The page is on screen (again): what it has is asked again, and once more when the server and the lookups have had their time */
    fun visit() {
        visiting?.cancel()
        visiting = viewModelScope.launch {
            askPage(NOW, opening = true)
            if (year != NOW) askPage(year)
            askHistory()
            var waited = 0L
            while (thisYear?.flags?.loading == true && waited < FIRST_LOOK_MS) {
                delay(LOOK_AGAIN_MS)
                waited += LOOK_AGAIN_MS
                askPage(NOW)
                if (thisYear?.flags?.loading != true) askHistory()
            }
            for (wait in LATER_MS) {
                delay(wait)
                again()
            }
        }
    }

    /** Off the screen, or the app is: nothing asks on, and what waits for its Undo goes out now */
    fun leave() {
        visiting?.cancel()
        sendHeld()
    }

    /** What waits for its Undo goes out now, and the page stays as it is */
    fun sendHeld() {
        send(held.push())
        notice?.close()
        notice = null
    }

    override fun onCleared() = leave()

    fun choose(to: String) {
        if (to == year) return
        year = to
        failed = false
        choosing?.cancel()
        choosing = viewModelScope.launch { askPage(to) }
    }

    fun retry() {
        failed = false
        lines.tryAgain()
        visit()
    }

    private suspend fun again() {
        askPage(NOW)
        // (the last of a finished year was deleted: it has no chip any more)
        if (year != NOW && year != ALL && thisYear?.years?.contains(year.toInt()) == false) year = NOW
        if (year != NOW) askPage(year)
        askHistory()
    }

    private suspend fun askPage(of: String, opening: Boolean = false) {
        val args = JSONObject().put("v", 3).put("weekStart", weekStart)
        when (of) {
            ALL -> args.put("year", ALL)
            // (without a year it's the page being opened: the server is asked too. Today's own year, not the last answer's: that
            // one can be from before midnight)
            NOW -> if (!opening) args.put("year", Calendar.getInstance().apply { timeInMillis = VeraLab.now() }.get(Calendar.YEAR))
            else -> args.put("year", of.toInt())
        }
        val answer = stremio.veraStatsV3(args.toString(), viewer)
        val page = withContext(Dispatchers.Default) { StatsAnswers.page(answer, weekStart) }
        if (page != null) pages[of] = page
        if (of == year) failed = page == null
    }

    private suspend fun askHistory() {
        val saved = held.saved()
        if (!lines.again()) return
        held = held.rows(saved)
        val now = history?.rows.orEmpty().associate { it.title.id to it.rating }
        rated.toMap().forEach { (id, kind) -> if (now[id] == kind) rated.remove(id) }
    }

    /** The end of the list is near */
    fun more() = lines.more()

    suspend fun reach(day: String) = lines.reach(day)

    private suspend fun historyFrom(before: String): StatsHistory? {
        val args = JSONObject().apply { if (before.isNotEmpty()) put("before", before) }
        val answer = stremio.veraStatsHistory(args.toString(), viewer)
        return withContext(Dispatchers.Default) { StatsAnswers.history(answer) }
    }

    /** The list pages can be there without the page under them (Android closed the app meanwhile) */
    fun wanted() {
        if (history == null || pages.isEmpty()) visit()
    }

    // ---------------------------------------------------------------- changes

    /** A row of History, or one [line] of it. The phone holds it until its Undo is gone */
    fun delete(row: StatsRow, line: StatsLine?) =
        change(StatsEdit.Delete(line?.let { setOf(it.id) } ?: row.lines.map { it.id }.toSet()), StatsWords.deleted(row, line.takeIf { row.lines.size > 1 }))

    fun hide(title: StatsTitle) = change(StatsEdit.Hide(title), StatsWords.hidden(title))

    private fun change(edit: StatsEdit, words: String) {
        // (the notice before goes too: what it told of was just sent)
        val n = hold(edit)
        notice = VeraNotice.offer(app, words, "Undo", onGone = { go(n) }) { undo(n) }
    }

    /** A change that isn't sent yet; one that still waited is. Its number, for [undo] and [go] */
    fun hold(edit: StatsEdit): Int {
        val step = held.add(edit)
        held = step.held
        step.send.forEach(::send)
        return step.held.all.last().n
    }

    fun undo(n: Int) {
        held = held.undo(n)
    }

    /** It can't be taken back any more: it's sent */
    fun go(n: Int) = send(held.push(n))

    private fun send(step: StatsHeld.Step) {
        held = step.held
        step.send.forEach(::send)
    }

    private fun send(one: StatsHeld.Held) {
        // (not the page's own scope: it may be gone before the answer)
        sender.launch {
            val answer = when (val edit = one.edit) {
                is StatsEdit.Delete -> stremio.veraStatsDeleteLine(JSONObject().put("ids", JSONArray(edit.lines.toList())).toString(), viewer)
                is StatsEdit.Hide -> stremio.veraStatsHide(title(edit.title).put("hidden", true).toString(), viewer)
            }
            val refusal = StatsAnswers.refusal(answer)
            held = held.answered(one.n, refusal == null)
            when {
                refusal == null -> changed()
                one.edit is StatsEdit.Delete -> say("Vera couldn't delete it. Try again in a moment.")
                refusal == StatsRefusal.FULL -> say("Too many titles are hidden. Show one again first.")
                else -> say("Vera couldn't hide it. Try again in a moment.")
            }
        }
    }

    /** "like", "dislike" or "", as the rows say it or as it was just given; null: it can't have one here */
    fun rating(row: StatsRow): String? = if (row.rating == null) null else rated[row.title.id] ?: history?.rows?.firstOrNull { it.title.id == row.title.id }?.rating ?: row.rating

    /** A tap on a thumb: the one that's on goes off */
    fun rate(row: StatsRow, kind: String) {
        val was = rating(row) ?: return
        val now = if (was == kind) "" else kind
        val id = row.title.id
        rated[id] = now
        sender.launch {
            val asked = title(row.title).put("kind", if (now.isNotEmpty()) now else if (kind == "like") "clearLike" else "clearDislike")
            if (StatsAnswers.refusal(stremio.veraStatsSetOpinion(asked.toString(), viewer)) == null) changed()
            else if (rated[id] == now) {
                rated.remove(id)
                say("Vera couldn't save your rating. Try again in a moment.")
            }
        }
    }

    /** Hidden from stats › Show again: true when it worked */
    suspend fun showAgain(title: StatsTitle): Boolean {
        val done = StatsAnswers.refusal(stremio.veraStatsHide(title(title).put("hidden", false).toString(), viewer)) == null
        if (done) lines.change { all -> all.copy(hidden = all.hidden.filterNot { it.id == title.id }) }.also { changed() }
        else say("Vera couldn't bring it back. Try again in a moment.")
        return done
    }

    /** The page's answer, for deleteHistoryError */
    suspend fun deleteAll(): String? = stremio.veraStatsDeleteAll("{}", viewer).also {
        if (StatsAnswers.refusal(it) != null) return@also
        rated.clear()
        year = NOW
        changed()
    }

    suspend fun removeImport(): Boolean {
        val done = StatsAnswers.refusal(stremio.veraStatsRemoveImport("{}", viewer)) == null
        // (off the page at once: the answer without them is a moment away)
        if (done) lines.change { it.copy(imported = emptyList()) }.also { changed() }
        else say("Vera couldn't remove them. Try again in a moment.")
        return done
    }

    fun turnOn() {
        viewModelScope.launch {
            stremio.saveSetting("watchStats", true)
            again()
        }
    }

    private fun changed() {
        // (each year counts anew when it's looked at)
        pages.keys.toList().forEach { if (it != year && it != NOW) pages.remove(it) }
        viewModelScope.launch { again() }
    }

    private fun say(words: String) = VeraNotice.say(app, words)
    private fun title(title: StatsTitle) = JSONObject().put("id", title.id).put("type", title.type).put("name", title.name)

    // ---------------------------------------------------------------- a decade's films

    fun decade(decade: Int): StatsDecadeTitles? = decades[decade]

    /** false: it didn't answer */
    suspend fun askDecade(decade: Int): Boolean {
        val answer = stremio.veraStatsDecadeTitles(JSONObject().put("decade", decade).toString(), viewer)
        decades[decade] = withContext(Dispatchers.Default) { StatsAnswers.decade(answer) } ?: return false
        return true
    }

    companion object {
        const val NOW = ""
        const val ALL = "all"
        private const val YEAR = "year"
        private const val LOOK_AGAIN_MS = 1500L
        private const val FIRST_LOOK_MS = 20_000L
        private val LATER_MS = listOf(4_000L, 10_000L)
        private val sender = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

        /** The one of [owner], Your stats' place on the back stack. Another profile gets its own */
        fun of(owner: ViewModelStoreOwner, context: Context, stremio: Stremio, viewer: String?): StatsModel {
            val factory = object : ViewModelProvider.Factory {
                @Suppress("UNCHECKED_CAST")
                override fun <T : ViewModel> create(modelClass: Class<T>, extras: CreationExtras): T =
                    StatsModel(context.applicationContext, stremio, viewer, extras.createSavedStateHandle()) as T
            }
            return ViewModelProvider(owner, factory)["stats $viewer", StatsModel::class.java]
        }
    }
}
