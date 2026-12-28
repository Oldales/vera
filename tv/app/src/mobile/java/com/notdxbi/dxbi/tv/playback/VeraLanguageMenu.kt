package com.notdxbi.dxbi.tv.playback

import java.util.Locale

/** One language of the player's Subtitles or Audio menu, with its versions, best first */
data class MenuLanguage<T>(val key: String, val name: String, val versions: List<MenuVersion<T>>)

/** [title]: what sets it apart ("SDH", "5.1"). [detail]: the rest, such as where it's from */
data class MenuVersion<T>(val of: T, val title: String, val detail: String)

/** What the menu itself has, and what is under More languages */
data class MenuPages<T>(val main: List<MenuLanguage<T>>, val more: List<MenuLanguage<T>>)

/** A version of a language in the Audio menu */
sealed interface AudioVersion {
    /** One the player has; [borrowed]: its sound comes from another copy */
    data class Track(val option: AudioTrackOption, val borrowed: Boolean) : AudioVersion
    /** One another copy says it has */
    data class Elsewhere(val language: BorrowLanguage) : AudioVersion
}

/**
 * Vera: the phone player's Subtitles and Audio menus list languages, each once. A tap plays the language's best version,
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

    /** [wanted]: the viewer's languages (tags), most wanted first. [stay]: the keys of the one that plays and those picked
     *  since the menu opened: a pick adds its row at the end and moves none */
    fun <T> pages(all: List<MenuLanguage<T>>, wanted: List<String>, stay: Set<String>): MenuPages<T> {
        val first = wanted.map(VeraSubtitleStart::spoken).filter { it.isNotEmpty() }.distinct().mapNotNull { key -> all.firstOrNull { it.key == key } }
        fun without(some: List<MenuLanguage<T>>) = some.map { it.key }.let { keys -> all.filter { it.key !in keys } }
        if (all.size <= ONE_PAGE) return MenuPages(first + without(first), emptyList())
        val top = first.ifEmpty { all }.take(FIRST_ROWS)
        val rest = without(top)
        return MenuPages(top + rest.filter { it.key in stay }, rest)
    }

    // ---- Subtitles

    /** A whole one before signs only, then the file's own, the stream's and the addons' */
    fun <T : VeraSubtitleInfo> subtitles(all: List<T>, wanted: List<String>): List<MenuLanguage<T>> {
        val tags = (wanted + all.mapNotNull { it.lang }).filter { VeraSubtitleStart.spoken(it).isNotEmpty() }.distinctBy(VeraSubtitleStart::spoken)
        // (files often leave their one subtitle track untagged and name it "English")
        fun key(c: T) = VeraSubtitleStart.spoken(c.lang).ifEmpty { VeraSubtitleStart.spoken(tags.firstOrNull { VeraSubtitles.inLanguage(Untagged(c), it) }) }
        return languages(all.groupBy(::key), { it.lang }, { it.label }) { key, c ->
            val signs = VeraSubtitles.isSigns(c)
            val source = VeraSubtitles.SOURCE_NAMES.getOrElse(c.source) { VeraSubtitles.SOURCE_NAMES[VeraSubtitles.IN_FILE] }
            val title = extra(key, c.lang, c.label) ?: if (signs) "Signs only" else region(c.lang)
            Sorted(MenuVersion(c, title ?: source, if (title != null) source else ""), if (signs) 1 else 0, c.source)
        }
    }

    private class Untagged(c: VeraSubtitleInfo) : VeraSubtitleInfo by c {
        override val lang: String? = null
    }

    // ---- Audio

    /** One this phone can play before one it can't, then the dialogue before a commentary, then the video's own before
     *  another copy's. [borrowed]: the id of the player's track that is another copy's */
    fun audio(own: List<AudioTrackOption>, borrowed: String, others: List<BorrowLanguage>): List<MenuLanguage<AudioVersion>> {
        val all = own.map { AudioVersion.Track(it, borrowed = it.id == borrowed) } + others.map { AudioVersion.Elsewhere(it) }
        return languages(all.groupBy { VeraSubtitleStart.spoken(lang(it)) }, ::lang, { (it as? AudioVersion.Track)?.option?.label }) { key, v ->
            when (v) {
                is AudioVersion.Track -> {
                    val o = v.option
                    val aside = o.isCommentary || BorrowRules.described(o.label)
                    val title = extra(key, o.lang, o.label) ?: if (o.isCommentary) "Commentary" else region(o.lang)
                    val about = o.detail.split(" · ").filter { it.isNotEmpty() && !it.equals(title, ignoreCase = true) }
                    val line = listOfNotNull(title) + about + listOfNotNull(ELSEWHERE.takeIf { v.borrowed })
                    Sorted(
                        MenuVersion(v, line.firstOrNull() ?: "In the file", line.drop(1).joinToString(" · ")),
                        (if (o.isSupported) 0 else 2) + (if (aside) 1 else 0), if (v.borrowed) 1 else 0,
                    )
                }
                is AudioVersion.Elsewhere -> {
                    val title = when (v.language.region) { "latin" -> country("419"); "brazil" -> country("BR"); else -> null }
                    Sorted(MenuVersion(v, title ?: ELSEWHERE, if (title != null) ELSEWHERE else ""), 0, 1)
                }
            }
        }
    }

    private fun lang(v: AudioVersion): String? = when (v) {
        is AudioVersion.Track -> v.option.lang
        is AudioVersion.Elsewhere -> v.language.code
    }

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

    private fun country(code: String): String = Locale.Builder().setRegion(code).build().displayCountry
}
