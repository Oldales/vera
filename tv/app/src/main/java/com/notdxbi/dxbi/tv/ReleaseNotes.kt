package com.notdxbi.dxbi.tv

internal enum class NotesDevice { PHONE, TV }

private enum class NotesSection { ALL, PHONE, TV, OTHER }

private val WHATS_NEW_HEADING = Regex("^##\\s+what['\u2019]s\\s+new$", RegexOption.IGNORE_CASE)
private val TOP_LEVEL_HEADING = Regex("^#{1,2}\\s+.*$")
private val SUB_HEADING = Regex("^###\\s+(.+)$")
private val DEEPER_HEADING = Regex("^#{4,6}\\s+.*$")
private val BULLET_LINE = Regex("^[-*]\\s+(.+)$")

/**
 * Extracts user-facing release notes for [device] from a GitHub release body.
 *
 * Reads only the `## What's new` section and keeps bullets under `### All devices`
 * followed by the heading matching [device] (`### Android phone and tablet` or `### TV`).
 * Returns `null` when there are no bullets for this device (including older release formats).
 */
internal fun releaseNotesFor(body: String?, device: NotesDevice): String? {
    if (body.isNullOrBlank()) return null

    val allBullets = mutableListOf<String>()
    val deviceBullets = mutableListOf<String>()
    val targetSection = when (device) {
        NotesDevice.PHONE -> NotesSection.PHONE
        NotesDevice.TV -> NotesSection.TV
    }

    var inWhatsNew = false
    var currentSection: NotesSection? = null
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
            activeList = when (currentSection) {
                NotesSection.ALL -> allBullets
                targetSection -> deviceBullets
                else -> null
            }
            inBullet = false
            continue
        }

        if (DEEPER_HEADING.matches(trimmed)) {
            currentSection = NotesSection.OTHER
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

    val combined = allBullets + deviceBullets
    return if (combined.isEmpty()) null else combined.joinToString("\n")
}
