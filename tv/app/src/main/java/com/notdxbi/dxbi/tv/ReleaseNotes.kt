package com.notdxbi.dxbi.tv

internal enum class NotesDevice { PHONE, TV }

private enum class NotesSection { ALL, PHONE, TV, OTHER }

private enum class NotesCategory(val label: String?) {
    GENERAL(null),
    NEW("New"),
    IMPROVED("Improved"),
    FIXED("Fixed"),
}

private class CategoryBuckets {
    val general = mutableListOf<String>()
    val newItems = mutableListOf<String>()
    val improved = mutableListOf<String>()
    val fixed = mutableListOf<String>()

    fun listFor(category: NotesCategory): MutableList<String> = when (category) {
        NotesCategory.GENERAL -> general
        NotesCategory.NEW -> newItems
        NotesCategory.IMPROVED -> improved
        NotesCategory.FIXED -> fixed
    }
}

private val WHATS_NEW_HEADING = Regex("^##\\s+what['\u2019]s\\s+new$", RegexOption.IGNORE_CASE)
private val TOP_LEVEL_HEADING = Regex("^#{1,2}\\s+.*$")
private val SUB_HEADING = Regex("^###\\s+(.+)$")
private val CATEGORY_HEADING = Regex("^####\\s+(.+)$")
private val DEEPER_HEADING = Regex("^#{5,6}\\s+.*$")
private val BULLET_LINE = Regex("^[-*]\\s+(.+)$")

private fun parseCategory(heading: String): NotesCategory? = when (heading.trim().lowercase()) {
    "new" -> NotesCategory.NEW
    "improved" -> NotesCategory.IMPROVED
    "fixed" -> NotesCategory.FIXED
    else -> null
}

/**
 * Extracts user-facing release notes for [device] from a GitHub release body or `whats-new.md`.
 *
 * Reads only the `## What's new` section and merges `### All devices` followed by the heading
 * matching [device] (`### Android phone and tablet` or `### TV`), grouping optional `#### New`,
 * `#### Improved`, and `#### Fixed` categories in canonical order (proved in
 * `vera/proofs/ReleaseNotesSpec.lean`). Returns `null` when there are no bullets for this device.
 */
internal fun releaseNotesFor(body: String?, device: NotesDevice): String? {
    if (body.isNullOrBlank()) return null

    val allBuckets = CategoryBuckets()
    val deviceBuckets = CategoryBuckets()
    val targetSection = when (device) {
        NotesDevice.PHONE -> NotesSection.PHONE
        NotesDevice.TV -> NotesSection.TV
    }

    var inWhatsNew = false
    var currentSection: NotesSection? = null
    var activeBuckets: CategoryBuckets? = null
    var activeList: MutableList<String>? = null
    var inBullet = false

    val normalized = body.replace("\r\n", "\n").replace("\r", "\n")
    for (rawLine in normalized.split("\n")) {
        val trimmed = rawLine.trim()

        if (!inWhatsNew) {
            if (WHATS_NEW_HEADING.matches(trimmed)) {
                inWhatsNew = true
            }
            continue
        }

        if (TOP_LEVEL_HEADING.matches(trimmed)) {
            break
        }

        val subMatch = SUB_HEADING.matchEntire(trimmed)
        if (subMatch != null) {
            val heading = subMatch.groupValues[1].trim().lowercase()
            currentSection = when (heading) {
                "all devices" -> NotesSection.ALL
                "android phone and tablet" -> NotesSection.PHONE
                "tv" -> NotesSection.TV
                else -> NotesSection.OTHER
            }
            activeBuckets = when (currentSection) {
                NotesSection.ALL -> allBuckets
                targetSection -> deviceBuckets
                else -> null
            }
            activeList = activeBuckets?.general
            inBullet = false
            continue
        }

        val catMatch = CATEGORY_HEADING.matchEntire(trimmed)
        if (catMatch != null) {
            val category = parseCategory(catMatch.groupValues[1])
            activeList = if (category != null && activeBuckets != null) {
                activeBuckets.listFor(category)
            } else {
                null
            }
            inBullet = false
            continue
        }

        if (DEEPER_HEADING.matches(trimmed)) {
            activeList = null
            inBullet = false
            continue
        }

        if (trimmed.isEmpty()) {
            inBullet = false
            continue
        }

        val target = activeList ?: continue
        val bulletMatch = BULLET_LINE.matchEntire(trimmed)
        if (bulletMatch != null) {
            val text = bulletMatch.groupValues[1].trim()
            if (text.isNotEmpty()) {
                target.add("- $text")
                inBullet = true
            } else {
                inBullet = false
            }
        } else if (inBullet && target.isNotEmpty()) {
            target[target.lastIndex] = "${target.last()} $trimmed"
        }
    }

    val general = allBuckets.general + deviceBuckets.general
    val groups = listOf(
        NotesCategory.NEW to (allBuckets.newItems + deviceBuckets.newItems),
        NotesCategory.IMPROVED to (allBuckets.improved + deviceBuckets.improved),
        NotesCategory.FIXED to (allBuckets.fixed + deviceBuckets.fixed),
    ).filter { it.second.isNotEmpty() }

    if (general.isEmpty() && groups.isEmpty()) return null
    if (groups.isEmpty()) return general.joinToString("\n")

    val blocks = mutableListOf<String>()
    if (general.isNotEmpty()) blocks.add(general.joinToString("\n"))
    for ((category, items) in groups) {
        blocks.add("#### ${category.label}\n${items.joinToString("\n")}")
    }
    return blocks.joinToString("\n\n")
}
