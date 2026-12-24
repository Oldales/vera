package com.notdxbi.dxbi.tv.phone.ui

import com.notdxbi.dxbi.tv.phone.StreamOption

internal enum class StreamSort(val label: String) { Match("Best match"), Best("Best quality"), Seeds("Most seeds"), Largest("Largest first"), Smallest("Smallest first"), Addon("Addon order") }

/** The streams a list shows, in order: [quality] and [provider] null for any */
internal fun List<StreamOption>.sortedAs(sort: StreamSort, quality: String?, provider: String?, instantOnly: Boolean): List<StreamOption> {
    val kept = filter { (quality == null || it.quality == quality) && (provider == null || it.provider == provider) && (!instantOnly || it.instant) }
    return when (sort) {
        // (Vera: canonical Best match order already places eligible preferred streams first; fallback for legacy lists without veraRank)
        StreamSort.Match -> if (kept.any { it.veraRank != 0.0 }) kept.sortedByDescending { it.veraRank } else kept.sortedWith(StreamOption.BEST).let { list ->
            val first = list.filter { it.veraPrefer }
            if (first.isNotEmpty() && (first.any { it.instant } || list.none { it.instant })) first + list.filterNot { it.veraPrefer } else list
        }
        StreamSort.Best -> kept.sortedWith(StreamOption.BEST)
        StreamSort.Seeds -> kept.sortedByDescending { it.seeds }
        StreamSort.Largest -> kept.sortedByDescending { it.size }
        StreamSort.Smallest -> kept.sortedBy { if (it.size > 0) it.size else Double.MAX_VALUE }
        StreamSort.Addon -> kept
    }
}

/** With a TV connected: [first] on top, and no other filter than the one that list offers */
internal fun List<StreamOption>.forTv(sort: StreamSort, quality: String?, first: StreamOption?): List<StreamOption> {
    val sorted = sortedAs(sort, quality, provider = null, instantOnly = false)
    return if (first == null || first !in sorted) sorted else listOf(first) + (sorted - first)
}

/** What there is to filter by, best quality first */
internal fun List<StreamOption>.qualities(): List<String> = map { it.quality }.distinct().sortedByDescending { q -> first { it.quality == q }.res }
internal fun List<StreamOption>.providers(): List<String> = map { it.provider }.filter { it.isNotBlank() }.distinct()

/** A stream's second line: size, seeds, languages, and the addon it came through */
internal fun StreamOption.facts(): List<String> = listOfNotNull(
    sizeText,
    seeds.takeIf { it >= 0 }?.let { "$it seeds" },
    langs.filterNot { it.startsWith("Not listed") }.takeIf { it.isNotEmpty() }?.joinToString(", "),
    addon.takeIf { it.isNotBlank() && it != provider },
)
