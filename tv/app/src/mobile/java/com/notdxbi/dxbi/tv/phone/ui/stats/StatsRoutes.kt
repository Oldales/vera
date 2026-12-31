package com.notdxbi.dxbi.tv.phone.ui.stats

import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.platform.LocalContext
import androidx.navigation.NavBackStackEntry
import androidx.navigation.NavController
import androidx.navigation.NavGraphBuilder
import androidx.navigation.compose.composable
import com.notdxbi.dxbi.tv.phone.Stremio
import com.notdxbi.dxbi.tv.phone.Title
import com.notdxbi.dxbi.tv.phone.net.veraNet
import com.notdxbi.dxbi.tv.phone.ui.search.VeraSearchFocus
import com.notdxbi.dxbi.tv.phone.ui.search.veraGridOf
import com.notdxbi.dxbi.tv.phone.ui.search.veraPersonGrid
import com.notdxbi.dxbi.tv.phone.ui.story.StoryScreen
import org.json.JSONObject

/** Your stats and the pages opened from it. They share one model, kept with Your stats on the back stack */
internal fun NavGraphBuilder.statsScreens(stremio: Stremio, nav: NavController, onOpen: (Title) -> Unit) {
    val back: () -> Unit = { nav.popBackStack() }

    // (a second tap while the page slides in opens nothing)
    fun go(route: String) {
        if (nav.currentBackStackEntry?.destination?.route == STATS_ROUTE) nav.navigate(route)
    }

    // (Search over it, as from a title page: Back comes back here)
    fun search(grid: JSONObject) {
        if (nav.currentBackStackEntry?.destination?.route != STATS_ROUTE) return
        VeraSearchFocus.open.value = grid
        nav.navigate("search?focus=false")
    }

    @Composable
    fun model(e: NavBackStackEntry): StatsModel {
        val context = LocalContext.current
        val owner = remember(e) { nav.getBackStackEntry(STATS_ROUTE) }
        // (after Android closed the app the profile isn't known at once: until then it's nobody's, and has nothing kept)
        val viewer by stremio.viewer.collectAsState()
        return remember(owner, viewer?.id) { StatsModel.of(owner, context, stremio, viewer?.id) }
    }

    composable(STATS_ROUTE) { e ->
        val context = LocalContext.current
        val goes = remember(e) {
            StatsGoes(
                open = onOpen,
                list = { go("statsList/${it.name}") },
                decade = { go("statsDecade/$it") },
                genre = { type, genre -> search(veraGridOf(type).put("genres", JSONObject().put(genre, 1))) },
                person = if (veraNet(context).tmdb.keyed) ({ name, photo -> search(veraPersonGrid(null, name, null, photo)) }) else null,
                hidden = { go("statsHidden") },
                story = { go("story/$it") },
            )
        }
        StatsScreen(stremio, model(e), goes, back)
    }
    composable("statsList/{list}") { e -> StatsListScreen(model(e), StatsList.valueOf(e.arguments?.getString("list") ?: StatsList.TOP.name), back, onOpen) }
    composable("statsDecade/{decade}") { e -> StatsDecadeScreen(model(e), e.arguments?.getString("decade")?.toIntOrNull() ?: 0, back, onOpen) }
    composable("statsHidden") { e -> StatsHiddenScreen(model(e), back) }
    composable("story/{year}") { e -> StoryScreen(stremio, e.arguments?.getString("year")?.toIntOrNull() ?: 0, back) }
}

private const val STATS_ROUTE = "stats"
