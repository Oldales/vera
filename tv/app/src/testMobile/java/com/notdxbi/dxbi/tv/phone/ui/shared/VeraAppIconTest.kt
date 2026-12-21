package com.notdxbi.dxbi.tv.phone.ui.shared

import android.content.pm.PackageManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import org.w3c.dom.Element
import java.io.File
import javax.xml.parsers.DocumentBuilderFactory

class VeraAppIconTest {

    @Test
    fun optionsAreUniqueAndContainDefault() {
        val ids = VeraAppIcon.OPTIONS.map { it.id }
        val aliases = VeraAppIcon.OPTIONS.map { it.aliasClassName }
        assertEquals(13, ids.size)
        assertEquals(ids.size, ids.toSet().size)
        assertEquals(aliases.size, aliases.toSet().size)
        assertTrue(VeraAppIcon.DEFAULT_ID in ids)
        assertTrue(ids.indexOf("luminous_lumi") < ids.indexOf("lumi"))
    }

    @Test
    fun resolveIdFallsBackToDefault() {
        assertEquals("default", VeraAppIcon.resolveId(null))
        assertEquals("default", VeraAppIcon.resolveId(""))
        assertEquals("default", VeraAppIcon.resolveId("unknown"))
        for (opt in VeraAppIcon.OPTIONS) {
            assertEquals(opt.id, VeraAppIcon.resolveId(opt.id))
        }
    }

    @Test
    fun transitionPlanEnablesTargetFirstThenDisablesAllOthers() {
        for (opt in VeraAppIcon.OPTIONS) {
            val plan = VeraAppIcon.transitionPlan(opt.id)
            assertEquals(VeraAppIcon.OPTIONS.size, plan.size)
            assertEquals(opt.aliasClassName to true, plan.first())
            val rest = plan.drop(1)
            assertTrue(rest.all { !it.second })
            assertEquals(
                VeraAppIcon.OPTIONS.map { it.aliasClassName }.toSet(),
                plan.map { it.first }.toSet(),
            )
        }
    }

    @Test
    fun transitionPlanUnknownIdTargetsDefault() {
        val plan = VeraAppIcon.transitionPlan("bogus")
        assertEquals(
            VeraAppIcon.OPTIONS.first { it.id == VeraAppIcon.DEFAULT_ID }.aliasClassName to true,
            plan.first(),
        )
        assertTrue(plan.drop(1).all { !it.second })
    }

    @Test
    fun resolveActiveIdPrefersExplicitlyEnabledOtherwiseDefault() {
        val allDefault = VeraAppIcon.OPTIONS.associate {
            it.aliasClassName to PackageManager.COMPONENT_ENABLED_STATE_DEFAULT
        }
        assertEquals(VeraAppIcon.DEFAULT_ID, VeraAppIcon.resolveActiveId(allDefault))

        for (opt in VeraAppIcon.OPTIONS) {
            val active = allDefault + (opt.aliasClassName to PackageManager.COMPONENT_ENABLED_STATE_ENABLED)
            assertEquals(opt.id, VeraAppIcon.resolveActiveId(active))
        }
    }

    @Test
    fun mobileManifestDeclaresEveryAliasMatchingOptions() {
        val manifestFile = listOf(
            File("src/mobile/AndroidManifest.xml"),
            File("app/src/mobile/AndroidManifest.xml"),
            File("tv/app/src/mobile/AndroidManifest.xml"),
        ).firstOrNull { it.exists() } ?: error("Could not locate mobile AndroidManifest.xml")
        val manifest = DocumentBuilderFactory.newInstance().newDocumentBuilder().parse(manifestFile).documentElement
        fun Element.elements(tag: String): List<Element> {
            val nodes = getElementsByTagName(tag)
            return List(nodes.length) { nodes.item(it) as Element }
        }
        val launchers = manifest.elements("intent-filter").filter { filter ->
            filter.elements("category").any { it.getAttribute("android:name") == "android.intent.category.LAUNCHER" }
        }
        assertEquals(VeraAppIcon.OPTIONS.size, launchers.size)
        val expectedIcons = mapOf(
            "default" to "@mipmap/ic_launcher",
            "luminous_lumi" to "@mipmap/ic_luminous_lumi",
            "lumi" to "@mipmap/ic_lumi",
            "alt1" to "@mipmap/ic_ticket_red_charcoal",
            "ticket_red_cream" to "@mipmap/ic_ticket_red_cream",
            "ticket_amber_navy" to "@mipmap/ic_ticket_amber_navy",
            "ticket_mint_pine" to "@mipmap/ic_ticket_mint_pine",
            "ticket_pink_plum" to "@mipmap/ic_ticket_pink_plum",
            "alt2" to "@mipmap/ic_roll_red_charcoal",
            "roll_red_cream" to "@mipmap/ic_roll_red_cream",
            "roll_amber_navy" to "@mipmap/ic_roll_amber_navy",
            "roll_mint_pine" to "@mipmap/ic_roll_mint_pine",
            "roll_pink_plum" to "@mipmap/ic_roll_pink_plum",
        )
        assertEquals(VeraAppIcon.OPTIONS.map { it.id }.toSet(), expectedIcons.keys)
        for (opt in VeraAppIcon.OPTIONS) {
            val name = "." + opt.aliasClassName.substringAfterLast('.')
            val filter = launchers.single { (it.parentNode as Element).getAttribute("android:name") == name }
            assertTrue(name, filter.elements("action").any { it.getAttribute("android:name") == "android.intent.action.MAIN" })
            val alias = filter.parentNode as Element
            assertEquals(name, "activity-alias", alias.tagName)
            assertEquals(name, ".MainActivity", alias.getAttribute("android:targetActivity"))
            assertEquals(name, "true", alias.getAttribute("android:exported"))
            val isDefault = opt.id == VeraAppIcon.DEFAULT_ID
            assertEquals(name, isDefault.toString(), alias.getAttribute("android:enabled"))
            assertEquals(name, expectedIcons.getValue(opt.id), alias.getAttribute("android:icon"))
        }
        val palettes = listOf("red_charcoal", "red_cream", "amber_navy", "mint_pine", "pink_plum")
        val tickets = palettes.flatMap { listOf("ic_ticket_$it", "ic_roll_$it") }
        val res = requireNotNull(manifestFile.parentFile).resolve("res")
        for (ticket in tickets) {
            assertTrue(ticket, res.resolve("mipmap-xxxhdpi/$ticket.webp").isFile)
            assertTrue(ticket, res.resolve("mipmap-anydpi-v26/$ticket.xml").isFile)
        }
        assertTrue("ic_luminous_lumi.png", res.resolve("mipmap-xxxhdpi/ic_luminous_lumi.png").isFile)
        assertTrue("ic_luminous_lumi.xml", res.resolve("mipmap-anydpi-v26/ic_luminous_lumi.xml").isFile)
        assertTrue("ic_luminous_lumi_foreground.xml", res.resolve("drawable/ic_luminous_lumi_foreground.xml").isFile)
        assertTrue("ic_luminous_lumi_monochrome.xml", res.resolve("drawable/ic_luminous_lumi_monochrome.xml").isFile)
        assertTrue("ic_lumi.png", res.resolve("mipmap-xxxhdpi/ic_lumi.png").isFile)
        assertTrue("ic_lumi.xml", res.resolve("mipmap-anydpi-v26/ic_lumi.xml").isFile)
        val mainRes = requireNotNull(manifestFile.parentFile?.parentFile).resolve("main/res")
        assertTrue("ic_ticket_amber_charcoal_art.webp", mainRes.resolve("drawable-xxxhdpi/ic_ticket_amber_charcoal_art.webp").isFile)
    }

    @Test
    fun applyPlanRollsBackAllChangesOnPartialFailure() {
        val defaultAlias = VeraAppIcon.OPTIONS.first { it.id == VeraAppIcon.DEFAULT_ID }.aliasClassName
        val initial = VeraAppIcon.OPTIONS.associate { opt ->
            opt.aliasClassName to if (opt.aliasClassName == defaultAlias) {
                PackageManager.COMPONENT_ENABLED_STATE_DEFAULT
            } else {
                PackageManager.COMPONENT_ENABLED_STATE_DISABLED
            }
        }
        val states = initial.toMutableMap()
        val errors = mutableListOf<String>()

        val ok = VeraAppIcon.applyPlan(
            targetId = "roll_red_cream",
            getState = { states.getValue(it) },
            setState = { alias, state ->
                if (alias == defaultAlias && state == PackageManager.COMPONENT_ENABLED_STATE_DISABLED) {
                    throw SecurityException("simulated PM failure")
                }
                states[alias] = state
            },
            onError = { msg, _ -> errors += msg },
        )

        assertFalse(ok)
        assertEquals(initial, states)
        assertTrue(errors.isNotEmpty())
    }

    private fun alias(id: String) = VeraAppIcon.OPTIONS.first { it.id == id }.aliasClassName

    /** alt1 is the active icon: Default explicitly disabled, alt1 enabled, the rest at manifest default. */
    private fun alt1ActiveStates(): Map<String, Int> = VeraAppIcon.OPTIONS.associate { opt ->
        opt.aliasClassName to when (opt.id) {
            VeraAppIcon.DEFAULT_ID -> PackageManager.COMPONENT_ENABLED_STATE_DISABLED
            "alt1" -> PackageManager.COMPONENT_ENABLED_STATE_ENABLED
            else -> PackageManager.COMPONENT_ENABLED_STATE_DEFAULT
        }
    }

    @Test
    fun applyPlanRestoresManyChangesInReverseOrder() {
        val initial = alt1ActiveStates()
        val states = initial.toMutableMap()
        val calls = mutableListOf<Pair<String, Int>>()
        val lastAlias = VeraAppIcon.OPTIONS.last().aliasClassName

        val ok = VeraAppIcon.applyPlan(
            targetId = "roll_red_cream",
            getState = { states.getValue(it) },
            setState = { a, state ->
                if (a == lastAlias && state == PackageManager.COMPONENT_ENABLED_STATE_DISABLED) {
                    throw SecurityException("simulated PM failure")
                }
                calls += a to state
                states[a] = state
            },
        )

        assertFalse(ok)
        assertEquals(initial, states)
        // Forward changes: enable the target, then disable alt1 and every alias left at manifest
        // default except the last (which throws). Rollback undoes them in reverse order.
        val half = calls.size / 2
        assertTrue("several changes must be rolled back", half >= 3)
        assertEquals(calls.take(half).map { it.first }.reversed(), calls.drop(half).map { it.first })
        assertEquals(alias("roll_red_cream") to PackageManager.COMPONENT_ENABLED_STATE_ENABLED, calls.first())
        assertEquals(alias("roll_red_cream") to PackageManager.COMPONENT_ENABLED_STATE_DEFAULT, calls.last())
    }

    @Test
    fun applyPlanKeepsTargetEnabledWhenARestoreFails() {
        val states = alt1ActiveStates().toMutableMap()
        val lastAlias = VeraAppIcon.OPTIONS.last().aliasClassName
        val errors = mutableListOf<String>()

        val ok = VeraAppIcon.applyPlan(
            targetId = "roll_red_cream",
            getState = { states.getValue(it) },
            setState = { a, state ->
                val forwardFailure = a == lastAlias && state == PackageManager.COMPONENT_ENABLED_STATE_DISABLED
                val restoreFailure = a == alias("alt1") && state == PackageManager.COMPONENT_ENABLED_STATE_ENABLED
                if (forwardFailure || restoreFailure) throw SecurityException("simulated PM failure")
                states[a] = state
            },
            onError = { msg, _ -> errors += msg },
        )

        assertFalse(ok)
        assertEquals(PackageManager.COMPONENT_ENABLED_STATE_ENABLED, states[alias("roll_red_cream")])
        assertTrue(
            "app must keep an enabled launcher alias",
            states.values.any { it == PackageManager.COMPONENT_ENABLED_STATE_ENABLED },
        )
        assertEquals(2, errors.size)
    }
}
