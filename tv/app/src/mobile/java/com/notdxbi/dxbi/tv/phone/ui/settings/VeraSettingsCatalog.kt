package com.notdxbi.dxbi.tv.phone.ui.settings

import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.runtime.Composable
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import com.notdxbi.dxbi.tv.phone.Setting
import java.util.Locale
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraRadius
import com.notdxbi.dxbi.tv.phone.ui.shared.VeraUiIcons

internal object VeraSettingsMemory {
    /** dx.bi's settings as last read, and for which profile (each profile has its own) */
    var list: List<Setting>? = null
    var viewer: String? = null
    var vaultConfigured: Boolean = false
    fun clear() {
        list = null
        viewer = null
        vaultConfigured = false
    }
}

/** A heading in a section and the settings under it (by key); no name: at the top, without a heading */
internal class Group(val name: String?, val keys: List<String>)

/** The page's sections, in order: its icon, a line about what's in it, and its groups */
internal class Section(val name: String, val icon: ImageVector, val summary: String, vararg val groups: Group) {
    val keys: List<String> get() = groups.flatMap { it.keys }
}

internal const val SUBTITLE_STYLE = "Subtitle style"

internal val SECTIONS = listOf(
    Section("Look & sound", VeraUiIcons.Palette, "Theme, accent, poster colour, labels, loading screen, Lumi, app logo, tab bar, sounds",
        Group(null, listOf("look.theme", "look.accent", "look.posterColour", "look.posterLabels", "look.rating", "look.startScreen", "go.lumiCustomise", "look.appIcon", "look.bar", "soundVolume"))),
    Section("Home", VeraUiIcons.HomeOff, "Rows, billboard, search, For you",
        Group(null, listOf("go.customise", "airingRow", "whoIsWatching", "look.searchAi")),
        Group("This profile", listOf("viewer.adultContent")),
        Group("Billboard", listOf("billboard", "billboardSource", "billboardInterval", "veraAiBillboard", "veraAiPosterCheck")),
        Group("For you", listOf("forYou", "veraOpenRouterKey", "veraAiModel", "veraAiRerank")),
        Group("Similar story & taste", listOf("veraVectorMoods", "veraVectorMoreLike", "veraVectorForYou"))),
    Section("Library", VeraUiIcons.Tag, "Selecting titles, categories",
        Group(null, listOf("look.librarySelect", "look.libraryAddTo", "go.libraryCategories"))),
    Section("Streams", VeraUiIcons.StreamWaves, "Just press Play, quality, filters, torrents",
        Group("Playing", listOf("quickPlay", "quickPlayMemory", "quickPlayFallback", "gesture.resumeSame")),
        Group("Choosing a stream", listOf("quickPlayQuality", "veraTargetRes", "veraMaxRate", "veraAdaptiveRate", "go.forgetSpeeds", "go.forgetFails", "veraHdrScreen", "veraStreamPrefer", "veraStreamHide", "veraAiStreamCheck")),
        Group("Torrents", listOf("tvTorrents", "go.server"))),
    Section("Player", VeraUiIcons.PlayCircle, "Where videos play, gestures, clock",
        Group(null, listOf("playIn", "playerClock")),
        Group("Gestures", listOf("gesture.brightness", "gesture.volume", "gesture.doubleTap", "gesture.seek", "gesture.hold", "gesture.pinch", "go.gestureGuide"))),
    Section("Episodes", VeraUiIcons.SkipNext, "Up next, skipping, anime filler",
        Group("Up next", listOf("upNext", "veraUpNextCard")),
        Group("Skipping", listOf("skipButtons", "autoSkip", "veraSkipCredits")),
        Group("Anime", listOf("fillerGuide"))),
    Section("Subtitles & audio", VeraUiIcons.Subtitles, "Languages, subtitle size and colours",
        Group("Audio", listOf("st.audioLanguage", "st.secondaryAudioLanguage", "veraOriginalAudio")),
        Group("Subtitles", listOf("veraSubtitlesAutoStart", "st.subtitlesLanguage", "st.secondarySubtitlesLanguage")),
        Group(SUBTITLE_STYLE, listOf("st.subtitlesSize", "st.subtitlesBold", "st.subtitlesTextColor", "st.subtitlesBackgroundColor", "st.subtitlesOutlineColor"))),
    Section("Watch party", VeraUiIcons.WatchParty, "Watch in sync with friends",
        Group(null, listOf("watchParty")),
        Group("In a party", listOf("partyFollow", "partyActivity", "partySounds"))),
    Section("Reviews & ratings", VeraUiIcons.Star, "Critics' scores, TMDB, TVDB and MDBList keys",
        Group(null, listOf("reviews")),
        Group("More sources", listOf("tmdbKey", "tvdbKey", "mdblistKey"))),
    Section("Privacy & sync", VeraUiIcons.Lock, "Cloud sync, sync server, key sync, watch stats, problem logs",
        Group(null, listOf("profileSync", "go.syncServer", "go.syncVault", "watchStats", "veraProblemLog"))),
)

/** The index's named groups: sections that belong together under one calm heading */
/** Where Profile's "Support Vera" button goes: the owner's Ko-fi page (also in .github/FUNDING.yml) */
internal const val VERA_SUPPORT_URL = "https://ko-fi.com/oldales"

internal val INDEX_GROUPS = listOf(
    "Look & Home" to listOf("Look & sound", "Home", "Library"),
    "Watching & playback" to listOf("Streams", "Player", "Episodes", "Subtitles & audio"),
    "Social, data & privacy" to listOf("Watch party", "Reviews & ratings", "Privacy & sync", "More"),
)

/** dx.bi's settings for the big screen only (the phone has no hover cards, keyboard or Stremio page to style) */
internal val NOT_ON_PHONE = setOf(
    "liteMode", "builtInTheme", "previews", "ratings", "animeTitles", "wideContinue", "librarySort", "trailers",
    "addonTools", "posterAccent", "crispPosters", "streamTools", "streamRows", "splash", "introSound",
    "uiSounds", "focusColour", "videoRowsOnly", "newEpisodes", "accent", "trailerDelay", "watchedTitles",
    // (My List on Home is dx.bi's; the phone's Home has no My List row, Library has it)
    "myList",
)

/** What a switch or a link does, in a line (its whole explanation is behind ⓘ, or in its sheet) */
internal val SHORT = mapOf(
    "airingRow" to "Upcoming episodes from your library, with countdowns",
    "whoIsWatching" to "Choose who's watching when the app starts",
    "look.searchAi" to "Slower: can take 20 seconds or more",
    "viewer.adultContent" to "Adult titles in Browse, Search, Moods and For you",
    "billboard" to "A large rotating banner at the top of Home",
    "veraAiBillboard" to "AI picks recent releases that fit your taste",
    "veraAiPosterCheck" to "AI skips posters with titles printed on them",
    "forYou" to "A row picked from what you watched last",
    "veraAiRerank" to "AI reranks For you, Moods and More Like This",
    "veraVectorMoods" to "For your own Moods, once a profile says yes in the Mood editor",
    "veraVectorMoreLike" to "Adds titles with a similar story and feel",
    "veraVectorForYou" to "Sends top watched, saved, liked and dropped/disliked IDs to Vera's catalog server",
    "quickPlay" to "Play starts the best stream straight away",
    "veraAiStreamCheck" to "Checks uncertain stream titles in the background with OpenRouter",
    "veraAdaptiveRate" to "Puts lighter files of the same quality first when Wi-Fi, mobile data or VPN is slower",
    "gesture.resumeSame" to "Plays the stream you used last time",
    "tvTorrents" to "Off: debrid or a streaming server plays them",
    "playerClock" to "The time, and when the video ends",
    "skipButtons" to "Skip Intro and Next Episode buttons",
    "veraSkipCredits" to "Off: the credits play on, Up next still shows",
    "fillerGuide" to "Marks filler in long anime and dims it",
    "veraOriginalAudio" to "Anime, and Japanese or Korean titles",
    "watchParty" to "Watch in sync with friends, end-to-end encrypted",
    "partyFollow" to "Open whatever the host plays",
    "partyActivity" to "Messages and reactions over the video",
    "partySounds" to "Chimes when people join, leave or chat",
    "reviews" to "Rotten Tomatoes, Metacritic and what critics said",
    "profileSync" to "Keep profiles, library and non-secret settings synced across devices",
    "watchStats" to "How long you watch, in Profile → Your stats",
    "veraProblemLog" to "Off by default; sends diagnostics when enabled on your sync server",
    "go.customise" to "Order and hide Home's rows",
    "go.libraryCategories" to "Order, rename and delete categories",
    "go.syncServer" to "Built-in default, custom self-hosted URL, or local-only",
    "go.syncVault" to "The same API keys on all your devices (required to sync API keys)",
    "go.forgetSpeeds" to "Start fresh: learn each network again from your next videos",
    "go.forgetFails" to "Play again the kinds of stream this phone couldn't decode",
)

/** The phone's wording where dx.bi's (the computer's) doesn't fit a phone */
internal val LONG = mapOf(
    "veraAiStreamCheck" to "With an OpenRouter key, checks unconfirmed stream titles in the background without slowing Play. Leaves untitled streams and titles with the name, year and SxxEyy alone.",
    "veraAdaptiveRate" to "Learns how fast each network (Wi-Fi, mobile data, VPN) streams on this phone. Among streams of the same resolution, the files it carries come first; it never trades 4K for 1080p (Biggest stream to pick and Highest quality to pick do that). Two minutes of a file playing without a pause proves the network carries it, so its limit rises to at least that file's rate. A pause doesn't count against the network when the same video measured the network fast enough in the minute before; a server that is slow the whole time still counts.",
    "veraTargetRes" to "The resolution Best match and Just press Play look for first on this phone, then the closest above it, then below it. A preference, not a limit: the stream you picked last time for a title, your Prefer rules, Highest quality to pick, Biggest stream to pick and your languages come first. Best available picks the highest.",
    "veraHdrScreen" to "No puts normal-colour (SDR) versions ahead of HDR ones of the same quality, since HDR has to be converted for a screen without it. Auto asks this phone whether its screen shows HDR.",
    "veraAiBillboard" to "With OpenRouter and TMDB keys, AI curates the Home billboard for your taste and leans toward standout recent stream-ready releases (skipped for kids profiles; Top rated stays on acclaimed classics).",
    "veraAiPosterCheck" to "With an OpenRouter key (Home → For you), AI looks at the billboard's textless posters from TMDB and skips ones that still have a title or logo printed on them.",
    "veraOriginalAudio" to "Anime, and films and shows from Japan or South Korea, play in Japanese or Korean when the file has it, then in your audio language.",
)

/** Settings that only work with another one on: the other's key, and what the row says meanwhile */
internal val NEEDS = mapOf(
    "billboardSource" to ("billboard" to "Turn on Billboard on Home to choose"),
    "billboardInterval" to ("billboard" to "Turn on Billboard on Home to choose"),
    "veraAiBillboard" to ("billboard" to "Turn on Billboard on Home to choose"),
    "veraAiPosterCheck" to ("billboard" to "Turn on Billboard on Home to choose"),
    "autoSkip" to ("skipButtons" to "Turn on Skip intro, recap & credits to choose"),
    "veraSkipCredits" to ("skipButtons" to "Turn on Skip intro, recap & credits to choose"),
    "partyFollow" to ("watchParty" to "Turn on Watch party first"),
    "partyActivity" to ("watchParty" to "Turn on Watch party first"),
    "partySounds" to ("watchParty" to "Turn on Watch party first"),
)

/** API keys: hidden in their row and their box, unless Show is pressed */
internal val SECRET = setOf("tmdbKey", "tvdbKey", "mdblistKey", "veraOpenRouterKey")
internal const val DEFAULT_AI_MODEL = "typesafe/jev-1.14"

internal val COMMON_LANGUAGES = listOf("eng", "spa", "fre", "fra", "ger", "deu", "ita", "por", "jpn", "kor", "zho", "chi", "ara", "hin", "rus", "pol", "tur", "nld", "dut", "swe")

internal val LANGUAGES: List<Pair<String, String>> by lazy {
    Locale.getAvailableLocales()
        .mapNotNull { l -> runCatching { l.isO3Language }.getOrNull()?.takeIf { it.length == 3 }?.let { it to l.getDisplayLanguage(Locale.ENGLISH) } }
        .filter { it.second.isNotBlank() }
        .distinctBy { it.first }
        .sortedBy { it.second }
}

internal val COLOURS = listOf("#FFFFFFFF" to "White", "#FFFF00FF" to "Yellow", "#000000FF" to "Black", "#808080FF" to "Grey", "#00000000" to "None")

internal fun parseStremioColor(hex: String?, fallback: Color): Color {
    val clean = hex?.trim()?.removePrefix("#") ?: return fallback
    if (clean.length != 6 && clean.length != 8) return fallback
    val v = clean.toLongOrNull(16) ?: return fallback
    val hasAlpha = clean.length == 8
    val shift = if (hasAlpha) 8 else 0
    val r = ((v shr (16 + shift)) and 255L).toInt()
    val g = ((v shr (8 + shift)) and 255L).toInt()
    val b = ((v shr shift) and 255L).toInt()
    val a = if (hasAlpha) (v and 255L).toInt() else 255
    return Color(red = r, green = g, blue = b, alpha = a)
}

/** A label without its section's name in front ("Watch party: sounds" in Watch party is "Sounds") */
internal fun shortLabel(label: String) = label.removePrefix("Watch party: ").removePrefix("Reviews: ").replaceFirstChar { it.uppercase() }

/** The phone's names where dx.bi's wouldn't fit on a line */
internal val NAMES = mapOf(
    "profileSync" to "Cloud sync",
    "veraOriginalAudio" to "Original Japanese & Korean audio",
    "veraVectorMoods" to "Moods by description",
    "veraVectorMoreLike" to "More Like This",
    "veraVectorForYou" to "For you: similar taste",
)

/** A setting's name on the phone */
internal fun nameOf(s: Setting): String = NAMES[s.key] ?: shortLabel(s.label)

/** A setting's whole explanation, in the phone's words */
internal fun longText(s: Setting) = LONG[s.key] ?: s.description

/** A choice's name (or the value itself, when it isn't one of the choices) */
internal fun chosen(s: Setting) = s.options.firstOrNull { it.first == s.value }?.second ?: s.value?.toString().orEmpty()

/** What a row says under its name: a choice's value, a typed value (keys hidden), or what it does */
internal fun summary(s: Setting): String {
    val typed = (s.value as? String)?.trim().orEmpty()
    return when {
        s.type == "select" -> chosen(s)
        s.key in SECRET -> if (typed.isEmpty()) "Not added" else "Added"
        s.key == "veraAiModel" -> typed.ifEmpty { "Default" }
        s.key == "veraStreamHide" || s.key == "veraStreamPrefer" -> typed.ifEmpty { "None" }
        s.type == "input" -> typed.ifEmpty { "Not set" }
        s.key == "go.libraryCategories" && typed.isNotEmpty() -> typed
        else -> SHORT[s.key] ?: s.description
    }
}

internal fun aiStatusLineOf(s: Setting): String? {
    if (s.key != "veraAiModel") return null
    val d = s.description
    val idx = listOf("Last run:", "Poster check paused").map { d.indexOf(it) }.filter { it >= 0 }.minOrNull() ?: return null
    return d.substring(idx).trim().ifEmpty { null }
}

/** A switch has an ⓘ when its whole explanation says more than its line */
internal fun hasMore(s: Setting) = s.type == "toggle" && longText(s).isNotBlank() && longText(s) != summary(s)

internal val TitleStyle: TextStyle @Composable get() = MaterialTheme.typography.bodyLarge.copy(fontWeight = FontWeight.Medium)
internal val LineStyle: TextStyle @Composable get() = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.Normal)
internal val CardShape = RoundedCornerShape(VeraRadius.Sheet)

/** A subtitle colour as a choice (the outline matches on its colour, whatever its opacity; see-through is None) */
internal fun colour(key: String, label: String, options: List<Pair<String, String>>, now: String?, outline: Boolean = false): Setting {
    val clear = now != null && now.length == 9 && now.endsWith("00")
    val match = options.firstOrNull {
        if (outline && clear) it.second == "None"
        else if (outline) it.second != "None" && it.first.take(7).equals(now?.take(7), true)
        else it.first.equals(now, true)
    }
    // (a colour set elsewhere that isn't one of these stays as it is, called Custom)
    val all: List<Pair<Any?, String>> = if (match == null && now != null) options + (now to "Custom") else options
    return Setting(key, "select", label, "", "", all, match?.first ?: now)
}

internal val SETTINGS_WS_RE = Regex("\\s+")
