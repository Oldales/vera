package com.notdxbi.dxbi.tv.tvui.settings

import androidx.compose.ui.graphics.vector.ImageVector
import com.notdxbi.dxbi.tv.phone.Setting
import com.notdxbi.dxbi.tv.tvui.parts.TvIcons

internal class TvSettingGroup(val name: String?, val keys: List<String>)

internal class TvSettingSection(
    val id: String,
    val name: String,
    val icon: ImageVector,
    val subtitle: String,
    val groups: List<TvSettingGroup>,
) {
    val keys: List<String> get() = groups.flatMap { it.keys }
}

/**
 * The 14 TV Settings sections in the mockup's order.
 * Only settings that something in the native TV app, shared engine, or player follows are listed.
 */
internal val TV_SETTINGS_SECTIONS: List<TvSettingSection> = listOf(
    TvSettingSection(
        id = "look",
        name = "Look & sound",
        icon = TvIcons.Look,
        subtitle = "Accent, video loading screen, Lumi",
        groups = listOf(
            TvSettingGroup("Look", listOf("look.accent", "look.startScreen")),
            TvSettingGroup("Lumi", listOf("go.lumiCustomise")),
        ),
    ),
    TvSettingSection(
        id = "home",
        name = "Home",
        icon = TvIcons.Home,
        subtitle = "Rows, billboard, Because you watched",
        groups = listOf(
            TvSettingGroup("Rows", listOf("go.customise", "airingRow", "forYou")),
            TvSettingGroup("Billboard", listOf("billboard", "billboardSource", "billboardInterval")),
        ),
    ),
    TvSettingSection(
        id = "library",
        name = "Library",
        icon = TvIcons.Library,
        subtitle = "Categories",
        groups = listOf(
            TvSettingGroup("Categories", listOf("go.libraryCategories")),
        ),
    ),
    TvSettingSection(
        id = "streams",
        name = "Streams",
        icon = TvIcons.Streams,
        subtitle = "Just press Play, quality, filters, torrents",
        groups = listOf(
            TvSettingGroup("Playing", listOf("quickPlay", "quickPlayMemory", "quickPlayFallback", "gesture.resumeSame")),
            TvSettingGroup(
                "Choosing a stream",
                listOf("quickPlayQuality", "veraTargetRes", "veraMaxRate", "veraAdaptiveRate", "veraHdrScreen", "veraStreamPrefer", "veraStreamHide"),
            ),
            TvSettingGroup("Torrents", listOf("tvTorrents", "go.server")),
            TvSettingGroup("Reset", listOf("go.forgetSpeeds", "go.forgetFails")),
        ),
    ),
    TvSettingSection(
        id = "player",
        name = "Player",
        icon = TvIcons.Play,
        subtitle = "Clock, subtitles on jump back",
        groups = listOf(
            TvSettingGroup("Player", listOf("playerClock", "gesture.replaySubs", "veraMatchRate")),
        ),
    ),
    TvSettingSection(
        id = "episodes",
        name = "Episodes",
        icon = TvIcons.Next,
        subtitle = "Up next, skipping, anime filler",
        groups = listOf(
            TvSettingGroup("Up next", listOf("upNext", "veraUpNextCard")),
            TvSettingGroup("Skipping", listOf("skipButtons", "autoSkip", "veraSkipCredits")),
            TvSettingGroup("Anime", listOf("fillerGuide")),
        ),
    ),
    TvSettingSection(
        id = "subtitles",
        name = "Subtitles & audio",
        icon = TvIcons.Subtitles,
        subtitle = "Languages, subtitle size and colours",
        groups = listOf(
            TvSettingGroup("Audio", listOf("st.audioLanguage", "st.secondaryAudioLanguage", "veraOriginalAudio")),
            TvSettingGroup("Subtitles", listOf("veraSubtitlesStart", "st.subtitlesLanguage", "st.secondarySubtitlesLanguage")),
            TvSettingGroup(
                "Subtitle style",
                listOf("st.subtitlesSize", "st.subtitlesBold", "st.subtitlesTextColor", "st.subtitlesBackgroundColor", "st.subtitlesOutlineColor"),
            ),
        ),
    ),
    TvSettingSection(
        id = "party",
        name = "Watch party",
        icon = TvIcons.Party,
        subtitle = "Watch in sync with friends",
        groups = listOf(
            TvSettingGroup(null, listOf("watchParty")),
            TvSettingGroup("In a party", listOf("partyFollow", "partyActivity", "partySounds")),
        ),
    ),
    TvSettingSection(
        id = "reviews",
        name = "Reviews & ratings",
        icon = TvIcons.Star,
        subtitle = "Critics' scores",
        groups = listOf(
            TvSettingGroup("Reviews", listOf("reviews")),
        ),
    ),
    TvSettingSection(
        id = "profile",
        name = "Profile",
        icon = TvIcons.Person,
        subtitle = "Who's watching, adult titles",
        groups = listOf(
            TvSettingGroup("Profile", listOf("whoIsWatching", "viewer.adultContent")),
        ),
    ),
    TvSettingSection(
        id = "addons",
        name = "Addons",
        icon = TvIcons.Addon,
        subtitle = "Where titles and streams come from",
        groups = emptyList(),
    ),
    TvSettingSection(
        id = "ai",
        name = "AI & API keys",
        icon = TvIcons.Key,
        subtitle = "Your keys, key sync, AI picks and matching",
        groups = listOf(
            TvSettingGroup("Keys", listOf("tmdbKey", "tvdbKey", "mdblistKey", "veraOpenRouterKey", "go.syncVault")),
            TvSettingGroup("AI", listOf("veraAiModel", "veraAiRerank", "veraAiBillboard", "veraAiPosterCheck", "veraAiStreamCheck", "look.searchAi")),
            TvSettingGroup("Similar story & taste", listOf("veraVectorMoods", "veraVectorMoreLike", "veraVectorForYou")),
        ),
    ),
    TvSettingSection(
        id = "privacy",
        name = "Privacy & sync",
        icon = TvIcons.Lock,
        subtitle = "Cloud sync, watch stats, problem logs",
        groups = listOf(
            TvSettingGroup("Sync", listOf("profileSync", "go.syncServer", "watchStats", "go.deleteHistory", "veraProblemLog")),
            TvSettingGroup("Help", listOf("go.reportProblem")),
        ),
    ),
    TvSettingSection(
        id = "about",
        name = "About",
        icon = TvIcons.Info,
        subtitle = "Version, updates, sign out",
        groups = listOf(
            TvSettingGroup("Vera", listOf("about.version")),
            TvSettingGroup("Account", listOf("about.signout")),
        ),
    ),
)

/** Includes any newly added plugin setting under a trailing "More" section so nothing real is silently hidden. */
internal fun tvSettingsSectionsWith(loaded: List<Setting>): List<TvSettingSection> {
    val placed = TV_SETTINGS_SECTIONS.flatMapTo(HashSet()) { it.keys }
    val extra = loaded.filter { it.key !in placed && it.key !in TV_SETTINGS_LEAVE_OUT }
    if (extra.isEmpty()) return TV_SETTINGS_SECTIONS
    return TV_SETTINGS_SECTIONS + TvSettingSection(
        id = "more",
        name = "More",
        icon = TvIcons.More,
        subtitle = "Everything else",
        groups = listOf(TvSettingGroup(null, extra.map { it.key })),
    )
}
