package com.notdxbi.dxbi.tv.tvui.settings

import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.runtime.Composable
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import com.notdxbi.dxbi.tv.phone.HomeLayout
import com.notdxbi.dxbi.tv.phone.ui.home.VERA_HOME_FOR_YOU_MOVIE
import com.notdxbi.dxbi.tv.phone.ui.home.VERA_HOME_FOR_YOU_SERIES
import com.notdxbi.dxbi.tv.phone.ui.home.VERA_HOME_NEW_FOR_YOU
import com.notdxbi.dxbi.tv.phone.ui.home.veraArrangeHome
import com.notdxbi.dxbi.tv.phone.ui.home.veraMergeHomeOrder
import com.notdxbi.dxbi.tv.phone.ui.home.veraMoodRowKey
import com.notdxbi.dxbi.tv.phone.ui.search.veraOrderedMoodSpecs
import com.notdxbi.dxbi.tv.phone.veraName
import com.notdxbi.dxbi.tv.phone.veraRank
import com.notdxbi.dxbi.tv.tvui.LocalTvShell
import com.notdxbi.dxbi.tv.tvui.focus.TvAxis
import com.notdxbi.dxbi.tv.tvui.focus.TvBack
import com.notdxbi.dxbi.tv.tvui.focus.TvCluster
import com.notdxbi.dxbi.tv.tvui.focus.TvColumn
import com.notdxbi.dxbi.tv.tvui.focus.TvDir
import com.notdxbi.dxbi.tv.tvui.focus.TvHere
import com.notdxbi.dxbi.tv.tvui.focus.TvLand
import com.notdxbi.dxbi.tv.tvui.focus.TvOver
import com.notdxbi.dxbi.tv.tvui.focus.TvPlace
import com.notdxbi.dxbi.tv.tvui.focus.TvRowOf
import com.notdxbi.dxbi.tv.tvui.focus.TvStep
import com.notdxbi.dxbi.tv.tvui.parts.TvDrawer
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons
import com.notdxbi.dxbi.tv.tvui.parts.TvLine
import com.notdxbi.dxbi.tv.tvui.px
import kotlinx.coroutines.CancellationException
import org.json.JSONObject

/** Right-side Home rows drawer (Scene 18: Settings → Home → Order and hide rows). */
internal data object TvHomeRowsDrawer : TvOver {
    @Composable
    override fun Layer(key: Int, leaving: Boolean) = HomeRowsDrawer(key, leaving)
}

@Composable
private fun HomeRowsDrawer(key: Int, leaving: Boolean) {
    val shell = LocalTvShell.current
    val host = shell.host
    val stremio = shell.stremio
    val all by stremio.allRows.collectAsState()
    val savedLayout by stremio.layout.collectAsState()
    val viewer by stremio.viewer.collectAsState()
    val viewerId = viewer?.id
    val kids = viewer?.kids == true

    // Flush any debounced save when closing so Home & phone sync never race an in-flight edit
    DisposableEffect(Unit) {
        onDispose { stremio.veraFlushLayoutSave() }
    }

    var moodsState by remember(viewerId) { mutableStateOf<JSONObject?>(null) }
    var forYouEnabled by remember(viewerId) { mutableStateOf(true) }
    LaunchedEffect(viewerId) {
        val v = viewerId ?: return@LaunchedEffect
        moodsState = try {
            stremio.veraCallForViewer(v, "phone.veraMoodsState") as? JSONObject
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            null
        }
        val settings = try {
            stremio.settings()
        } catch (e: Exception) {
            if (e is CancellationException) throw e
            null
        }
        val fy = settings?.firstOrNull { it.key == "forYou" }?.value
        if (fy is Boolean) forYouEnabled = fy
    }

    val pinnedMoods = remember(kids, moodsState) {
        val st = moodsState ?: return@remember emptyList()
        val byId = veraOrderedMoodSpecs(kids, st).associateBy { it.id }
        val arr = st.optJSONArray("pinnedHome") ?: return@remember emptyList()
        (0 until arr.length()).mapNotNull { i -> byId[arr.optString(i)] }
    }

    var layout by remember(viewerId) { mutableStateOf(savedLayout) }

    val baseRows = remember(all, kids, pinnedMoods, forYouEnabled, layout.names) {
        val veraRows = buildList {
            if (!kids) {
                val fyNote = if (forYouEnabled) "Vera" else "Vera · Off in Settings"
                add(TvHomeRowItem(VERA_HOME_FOR_YOU_MOVIE, "Films for you", "Films · $fyNote", isVera = true))
                add(TvHomeRowItem(VERA_HOME_FOR_YOU_SERIES, "Series for you", "Series · $fyNote", isVera = true))
                add(TvHomeRowItem(VERA_HOME_NEW_FOR_YOU, "New for you", "Films & Series · $fyNote", isVera = true))
            }
            pinnedMoods.forEach { m ->
                val kind = when (m.pinnedType ?: m.defaultType) {
                    "movie" -> "Films"
                    "series" -> "Series"
                    else -> "All"
                }
                add(TvHomeRowItem(veraMoodRowKey(m.id), m.name, "Mood · $kind · Vera", isVera = true))
            }
        }
        val catalogRows = all.distinctBy { it.key }.map { r ->
            val kind = when (r.type) {
                "movie" -> "Films"
                "series" -> "Series"
                else -> r.type.replaceFirstChar { it.uppercase() }
            }
            TvHomeRowItem(r.key, layout.names[r.key] ?: veraName(r.name), "$kind · ${r.addon}", isVera = false, catalogIndex = r.index)
        }
        (veraRows + catalogRows).distinctBy { it.key }
    }

    val canonicalVeraKeys = remember(baseRows) { baseRows.filter { it.isVera }.map { it.key } }
    val orderedRows = remember(baseRows, savedLayout, canonicalVeraKeys) {
        veraArrangeHome(
            items = baseRows,
            layout = savedLayout,
            keyOf = { it.key },
            catalogRankOf = { item, _ -> veraRank(item.name) * 1000 + item.catalogIndex },
            canonicalVeraOrder = canonicalVeraKeys,
            filterHidden = false,
        )
    }

    var state by remember(viewerId) { mutableStateOf(TvHomeRowsState(orderedRows, savedLayout.hidden, lifted = null)) }
    var pendingLayout by remember(viewerId) { mutableStateOf<HomeLayout?>(null) }

    // Incoming sync updates never move rows while a row is lifted, and catch up cleanly once dropped
    // (TvSettingsSpec.lean: sync_does_not_move_rows_while_lifted, drop_applies_pending_sync_via_ok/back)
    LaunchedEffect(orderedRows, savedLayout, viewerId, state.lifted == null) {
        if (state.lifted == null) {
            pendingLayout = null
            layout = savedLayout
            if (state.rows != orderedRows || state.hidden != savedLayout.hidden) {
                state = tvStepHomeRows(state, TvHomeRowsEvent.Sync(orderedRows, savedLayout.hidden)).state
            }
        } else if (savedLayout != layout || orderedRows != state.rows) {
            pendingLayout = savedLayout
            state = tvStepHomeRows(state, TvHomeRowsEvent.Sync(orderedRows, savedLayout.hidden)).state
        }
    }

    fun apply(event: TvHomeRowsEvent) {
        val wasLifted = state.lifted != null
        val outcome = tvStepHomeRows(state, event)
        state = outcome.state
        if (outcome.changedLayout) {
            val baseLayout = pendingLayout ?: layout
            pendingLayout = null
            if (viewerId != null && stremio.viewer.value?.id == viewerId) {
                val mergedOrder = veraMergeHomeOrder(baseLayout.order, outcome.state.rows.map { it.key })
                val nextLayout = baseLayout.copy(order = mergedOrder, hidden = outcome.state.hidden)
                layout = nextLayout
                stremio.veraSaveLayoutQuiet(nextLayout)
            }
        } else if (wasLifted && outcome.state.lifted == null) {
            pendingLayout?.let {
                layout = it
                pendingLayout = null
            }
        }
        if (outcome is TvHomeRowsOutcome.Close) host.close()
    }

    val of = remember(state.rows) { TvRowOf("rw", state.rows) { rowSlug(it.key) } }
    val startId = of.names.firstOrNull()?.id ?: "rw-empty"
    val sub = if (state.lifted != null) "Up and Down move it. OK puts it down." else "OK shows or hides a row. Hold OK to pick it up."

    TvPlace(
        key = key,
        start = startId,
        back = TvBack({ TvHere(lifted = state.lifted != null) }) { step ->
            if (step == TvStep.DROP_LIFTED) apply(TvHomeRowsEvent.Back)
        },
        steer = { dir ->
            if (state.lifted == null) {
                false
            } else {
                when (dir) {
                    TvDir.UP -> apply(TvHomeRowsEvent.Move(TvHomeRowsMoveDir.UP))
                    TvDir.DOWN -> apply(TvHomeRowsEvent.Move(TvHomeRowsMoveDir.DOWN))
                    TvDir.LEFT, TvDir.RIGHT -> Unit
                }
                true
            }
        },
    ) {
        TvDrawer(leaving = leaving, out = host::close, title = "Home rows", sub = sub, long = true) {
            if (state.rows.isEmpty()) {
                TvCluster("rw", TvAxis.Y) {
                    TvLine(
                        id = "rw-empty",
                        text = "No rows to order yet",
                        press = host::close,
                        sub = "Rows from your addons appear here once loaded.",
                    )
                }
            } else {
                TvColumn(
                    id = "rw-col",
                    land = TvLand.Within(24.px, 24.px),
                    padding = PaddingValues(start = 48.px, end = 48.px, top = 6.px, bottom = 60.px),
                ) {
                    lines(of) { row, id ->
                        val isLifted = state.lifted == row.key
                        val isHidden = row.key in state.hidden
                        TvLine(
                            id = id,
                            text = row.name,
                            press = { apply(TvHomeRowsEvent.Ok(row.key)) },
                            hold = { apply(TvHomeRowsEvent.Hold(row.key)) },
                            icon = when {
                                isLifted -> TvIcons.Move
                                isHidden -> TvIcons.Hide
                                else -> TvIcons.Seen
                            },
                            sub = row.subtitle,
                            value = if (isHidden && !isLifted) "Hidden" else null,
                            dim = isHidden && !isLifted,
                            lifted = isLifted,
                        )
                    }
                }
            }
        }
    }
}

private fun rowSlug(key: String): String {
    val clean = key.lowercase().replace(Regex("[^a-z0-9]+"), "-").trim('-').take(24)
    val hash = key.hashCode().toUInt().toString(36)
    return if (clean.isEmpty()) hash else "$clean-$hash"
}
