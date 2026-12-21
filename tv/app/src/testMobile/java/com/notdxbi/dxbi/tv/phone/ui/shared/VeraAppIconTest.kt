package com.notdxbi.dxbi.tv.phone.ui.shared

import android.content.pm.PackageManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

class VeraAppIconTest {

    @Test
    fun optionsAreUniqueAndContainDefault() {
        val ids = VeraAppIcon.OPTIONS.map { it.id }
        val aliases = VeraAppIcon.OPTIONS.map { it.aliasClassName }
        assertTrue(VeraAppIcon.OPTIONS.size >= 2)
        assertEquals(ids.size, ids.toSet().size)
        assertEquals(aliases.size, aliases.toSet().size)
        assertTrue(VeraAppIcon.DEFAULT_ID in ids)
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

        val alt1 = VeraAppIcon.OPTIONS.first { it.id == "alt1" }
        val alt1Active = allDefault + (alt1.aliasClassName to PackageManager.COMPONENT_ENABLED_STATE_ENABLED)
        assertEquals("alt1", VeraAppIcon.resolveActiveId(alt1Active))
    }

    @Test
    fun mobileManifestDeclaresEveryAliasMatchingOptions() {
        val manifestFile = listOf(
            File("src/mobile/AndroidManifest.xml"),
            File("app/src/mobile/AndroidManifest.xml"),
            File("tv/app/src/mobile/AndroidManifest.xml"),
        ).firstOrNull { it.exists() } ?: error("Could not locate mobile AndroidManifest.xml")
        val xml = manifestFile.readText()
        val aliasBlockRe = Regex("""<activity-alias\b([^>]*)>""", RegexOption.DOT_MATCHES_ALL)
        val attrsByShortName = aliasBlockRe.findAll(xml).associate { m ->
            val attrs = m.groupValues[1]
            val name = Regex("""android:name="([^"]+)"""").find(attrs)?.groupValues?.get(1).orEmpty()
            name to attrs
        }
        for (opt in VeraAppIcon.OPTIONS) {
            val shortName = "." + opt.aliasClassName.substringAfterLast('.')
            val attrs = attrsByShortName[shortName]
                ?: error("Missing <activity-alias android:name=\"$shortName\"> in mobile AndroidManifest.xml")
            assertTrue("Alias $shortName must target .MainActivity", attrs.contains("""android:targetActivity=".MainActivity""""))
            assertTrue("Alias $shortName must be exported", attrs.contains("""android:exported="true""""))
            val expectedEnabled = opt.id == VeraAppIcon.DEFAULT_ID
            assertTrue(
                "Alias $shortName should have android:enabled=\"$expectedEnabled\"",
                attrs.contains("""android:enabled="$expectedEnabled""""),
            )
            assertFalse(
                "Alias $shortName should not omit android:icon",
                !attrs.contains("""android:icon=""""),
            )
        }
    }
}
