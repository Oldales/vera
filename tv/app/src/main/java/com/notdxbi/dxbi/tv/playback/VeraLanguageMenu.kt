package com.notdxbi.dxbi.tv.playback

import java.util.Locale

/** One language of the player's Subtitles or Audio menu, with its versions, best first */
data class MenuLanguage<T>(val key: String, val name: String, val versions: List<MenuVersion<T>>)

/** [title]: what sets it apart ("SDH", "5.1"). [detail]: the rest, such as where it's from */
data class MenuVersion<T>(val of: T, val title: String, val detail: String)

/** Which languages (keys) have a row on the menu itself, in order, and which under More languages. [base]: those of [main]
 *  that aren't under More languages too */
data class MenuRows(val main: List<String> = emptyList(), val base: List<String> = emptyList(), val more: List<String> = emptyList())

/** A sound track, as far as the menu goes. [facts]: what it is ("5.1 · Dolby Digital+"). [kind]: which kind of the language it
 *  is, when its tag doesn't say ("Brazil"). [elsewhere]: its sound is another copy's */
data class MenuAudio(
    val lang: String?, val label: String?, val facts: String = "", val commentary: Boolean = false, val plays: Boolean = true,
    val kind: String? = null, val elsewhere: Boolean = false,
)

/** A menu since it opened: [wanted] are the viewer's languages as they were then, and its rows move for nothing. (The rows
 *  aren't Compose state: looking again at the same languages gives the same rows, so any redraw may do it.) */
class LanguageMenu(val wanted: List<String>) {
    var rows = MenuRows()
        private set

    /** [keep]: the key of the language that plays, or was just picked */
    fun look(all: List<MenuLanguage<*>>, keep: String?) { rows = VeraLanguageMenu.look(rows, all, wanted, keep) }
    /** As More languages opens */
    fun sort(all: List<MenuLanguage<*>>) { rows = VeraLanguageMenu.sorted(rows, all) }
    fun <T> main(all: List<MenuLanguage<T>>) = VeraLanguageMenu.of(rows.main, all)
    fun <T> more(all: List<MenuLanguage<T>>) = VeraLanguageMenu.of(rows.more, all)
}

/**
 * Vera: the players' and the cast sheet's Subtitles and Audio menus list languages, each once. A tap plays the language's best version,
 * and a tap on the one that plays opens its versions. Pure, as proved in `vera/proofs/LanguageMenuSpec.lean`.
 */
object VeraLanguageMenu {
    /** Up to this many languages are all on the menu itself */
    const val ONE_PAGE = 5
    /** With more, this many of the viewer's own are */
    const val FIRST_ROWS = 3

    /** Where a version from another copy is from */
    const val ELSEWHERE = "From another copy"

    enum class Tap { PLAY, VERSIONS, KEEP, NOTHING }

    /** [plays]: it's the language that plays. [getting]: another one's sound is on its way. [count]: its versions */
    fun tap(plays: Boolean, getting: Boolean, count: Int): Tap = when {
        !plays -> Tap.PLAY
        getting -> Tap.KEEP
        count > 1 -> Tap.VERSIONS
        else -> Tap.NOTHING
    }

    /** The rows for the languages there are now, from [rows] as they were ([MenuRows] of nothing as the menu opens). A
     *  language keeps the place it got when it was first seen: what comes in late, a pick or subtitles going off move no
     *  row, they only add some at the end. [wanted]: the viewer's languages (tags), most wanted first. [keep]: the one that
     *  plays, or was just picked, which has a row on the menu itself. */
    fun look(rows: MenuRows, all: List<MenuLanguage<*>>, wanted: List<String>, keep: String?): MenuRows {
        val there = all.map { it.key }
        val first = wanted.map(VeraSubtitleStart::spoken).filter { it.isNotEmpty() && it in there }.distinct()
        val belong = when {
            rows.more.isEmpty() && there.size <= ONE_PAGE -> first + there
            first.isEmpty() && rows.base.isEmpty() -> there.take(FIRST_ROWS)
            else -> first.take(FIRST_ROWS)
        }
        val base = (rows.base + belong.filter { it !in rows.more }).distinct()
        return MenuRows((rows.main + base + listOfNotNull(keep).filter { it in there }).distinct(), base, (rows.more + there.filter { it !in base }).distinct())
    }

    /** More languages as it opens: by name again, also those that came in late */
    fun sorted(rows: MenuRows, all: List<MenuLanguage<*>>): MenuRows =
        all.map { it.key }.let { there -> rows.copy(more = rows.more.sortedBy { key -> there.indexOf(key).let { if (it < 0) there.size else it } }) }

    fun <T> of(keys: List<String>, all: List<MenuLanguage<T>>): List<MenuLanguage<T>> = keys.mapNotNull { key -> all.firstOrNull { it.key == key } }

    /** The version a tap plays: one that couldn't be had makes way for the next, until none is left */
    fun <T> best(versions: List<MenuVersion<T>>, failed: (T) -> Boolean): T = (versions.firstOrNull { !failed(it.of) } ?: versions.first()).of

    // ---- Subtitles

    /** A whole one before signs only, then the one known to fit this video [best], then by [rank] (by default
     *  [VeraSubtitles.subtitleFar], which puts dub-matching tracks first when [dubLanguage] matches the row's language:
     *  borrowed copy, then explicit dub/CC/SDH, then regular full tracks; `LanguageMenuSpec.lean`). [from]: where one is from, in words */
    fun <T : VeraSubtitleInfo> subtitles(
        all: List<T>,
        wanted: List<String>,
        best: (T) -> Boolean = { false },
        from: (T) -> String = ::source,
        dubLanguage: String? = null,
        rank: (T, Boolean) -> Int = VeraSubtitles::subtitleFar,
    ): List<MenuLanguage<T>> {
        val key = keys(wanted + all.mapNotNull { it.lang })
        val dubKey = VeraSubtitleStart.spoken(dubLanguage)
        return languages(all.groupBy { key(it.lang, it.label) }, { it.lang }, { it.label }) { key, c ->
            val signs = VeraSubtitles.isSigns(c)
            val title = extra(key, c.lang, c.label) ?: when {
                signs -> "Signs only"
                c.caption -> "SDH"
                else -> region(c.lang)
            }
            val dub = dubKey.isNotEmpty() && key == dubKey
            val origin = if (c.borrowed) ELSEWHERE else from(c)
            Sorted(
                MenuVersion(c, title ?: origin, if (title != null) origin else ""),
                if (signs) 1 else 0,
                if (best(c)) -1 else rank(c, dub),
            )
        }
    }

    private fun source(c: VeraSubtitleInfo) = VeraSubtitles.SOURCE_NAMES.getOrElse(c.source) { VeraSubtitles.SOURCE_NAMES[VeraSubtitles.IN_FILE] }

    /** What a track is grouped by. Files often leave a track untagged and name it "English": it goes with those of the
     *  language among [tags] that it names; "" when it says none */
    private fun keys(tags: List<String>): (String?, String?) -> String {
        val known = tags.filter { VeraSubtitleStart.spoken(it).isNotEmpty() }.distinctBy(VeraSubtitleStart::spoken)
        return { lang, label -> VeraSubtitleStart.spoken(lang).ifEmpty { VeraSubtitleStart.spoken(known.firstOrNull { VeraSubtitles.inLanguage(Named(label), it) }) } }
    }

    private class Named(override val label: String?) : VeraSubtitleInfo {
        override val lang: String? = null
        override val source = VeraSubtitles.IN_FILE
        override val forced = false
    }

    // ---- Audio

    private val DESCRIBED = Regex("""comment|coment|kommentar|descri|\bAD\b""", RegexOption.IGNORE_CASE)

    /** A track that talks about the picture or the film, by its name */
    fun described(label: String?) = DESCRIBED.containsMatchIn(label.orEmpty())

    /** One this device can play before one it can't, then the dialogue before a commentary, then the video's own before another
     *  copy's */
    fun <T> audio(all: List<T>, wanted: List<String>, info: (T) -> MenuAudio): List<MenuLanguage<T>> {
        val of = all.associateWith(info)
        val key = keys(wanted + of.values.mapNotNull { it.lang })
        return languages(all.groupBy { of.getValue(it).let { a -> key(a.lang, a.label) } }, { of.getValue(it).lang }, { of.getValue(it).label }) { key, v ->
            val a = of.getValue(v)
            val title = extra(key, a.lang, a.label) ?: if (a.commentary) "Commentary" else a.kind ?: region(a.lang)
            val about = a.facts.split(" · ").filter { it.isNotEmpty() && !it.equals(title, ignoreCase = true) }
            val line = listOfNotNull(title) + about + listOfNotNull(ELSEWHERE.takeIf { a.elsewhere })
            Sorted(
                MenuVersion(v, line.firstOrNull() ?: "In the file", line.drop(1).joinToString(" · ")),
                (if (a.plays) 0 else 2) + (if (a.commentary || described(a.label)) 1 else 0), if (a.elsewhere) 1 else 0,
            )
        }
    }

    fun menuAudio(o: AudioTrackOption) = MenuAudio(o.lang, o.label, o.detail, o.isCommentary, o.isSupported)

    // ---- Names

    private class Sorted<T>(val version: MenuVersion<T>, val kind: Int, val far: Int)

    /** By name; those that don't say their language last */
    private fun <T> languages(groups: Map<String, List<T>>, lang: (T) -> String?, label: (T) -> String?, version: (String, T) -> Sorted<T>): List<MenuLanguage<T>> =
        groups.map { (key, its) ->
            val seen = HashMap<Pair<String, String>, Int>()
            val versions = its.map { version(key, it) }.sortedWith(compareBy({ it.kind }, { it.far })).map { it.version }.map { v ->
                // (the same name from the same place again: numbered, so they can be told apart)
                val n = (seen[v.title to v.detail] ?: 0) + 1
                seen[v.title to v.detail] = n
                if (n > 1) v.copy(title = "${v.title} $n") else v
            }
            val name = if (key.isEmpty()) label(its.first())?.trim()?.takeIf { it.isNotEmpty() && its.size == 1 } ?: "Other"
            else (its.map(lang) + key).firstNotNullOfOrNull(::name) ?: key
            MenuLanguage(key, name, versions)
        }.sortedWith(compareBy({ it.key.isEmpty() }, { it.name.lowercase(Locale.getDefault()) }))

    /** A language's name in the phone's language; null when it doesn't know the tag */
    private fun name(tag: String?): String? {
        if (tag == null || VeraSubtitleStart.spoken(tag).isEmpty()) return null
        val locale = Locale.forLanguageTag(VeraSubtitles.playerCode(tag) ?: tag)
        return locale.displayLanguage.takeIf { it.isNotEmpty() && !it.equals(locale.language, ignoreCase = true) }
    }

    /** What a track's own name says besides its language, whichever language it says that in; null when nothing */
    private fun extra(key: String, tag: String?, label: String?): String? {
        val said = label?.trim().orEmpty()
        val locale = Locale.forLanguageTag(tag?.takeIf { VeraSubtitleStart.spoken(it).isNotEmpty() } ?: key)
        val names = listOfNotNull(name(tag), name(key), locale.getDisplayLanguage(Locale.ENGLISH), locale.getDisplayLanguage(locale)).filter { it.isNotEmpty() }
        val named = names.filter { said.startsWith(it, ignoreCase = true) && said.getOrNull(it.length)?.isLetter() != true }.maxByOrNull { it.length }
        val rest = said.drop(named?.length ?: 0).trim(' ', '·', '-', ',', ':', '/')
        val bare = WRAPPED.matchEntire(rest)?.groupValues?.get(1)?.trim() ?: rest
        // (a bare number, as addons count their files, or a language's code says nothing)
        return bare.takeIf { it.isNotEmpty() && !it.all(Char::isDigit) && !(key.isNotEmpty() && VeraSubtitleStart.spoken(it) == key) }?.replaceFirstChar { it.uppercase() }
    }

    private val WRAPPED = Regex("""[(\[]([^()\[\]]*)[)\]]""")

    /** "Brazil" of "pt-BR", "Traditional Han" of "zh-Hant"; null for a tag that has only a language */
    private fun region(tag: String?): String? = when (tag?.lowercase(Locale.ROOT)) {
        null -> null
        "pob", "pb" -> country("BR") // (what subtitle addons call Brazilian Portuguese)
        else -> Locale.forLanguageTag(tag).let { l -> listOf(l.displayScript, l.displayCountry).filter { it.isNotEmpty() }.joinToString(" · ").ifEmpty { null } }
    }

    fun country(code: String): String = Locale.Builder().setRegion(code).build().displayCountry
}
