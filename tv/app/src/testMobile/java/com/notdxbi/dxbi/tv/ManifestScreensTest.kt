package com.notdxbi.dxbi.tv

import java.io.File
import java.lang.reflect.Modifier
import javax.xml.parsers.DocumentBuilderFactory
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/**
 * Android makes each screen in the manifest by itself, so an abstract one crashes the app when it opens. Google's cast
 * controls (ExpandedControllerActivity) are abstract, and were listed as they are: every cast crashed once connected.
 */
class ManifestScreensTest {

    @Test
    fun everyScreenInTheManifestCanBeMade() {
        val screens = listOf("main", "mobile").flatMap { flavor ->
            val nodes = DocumentBuilderFactory.newInstance().newDocumentBuilder()
                .parse(File("src/$flavor/AndroidManifest.xml")).getElementsByTagName("activity")
            (0 until nodes.length).map { nodes.item(it).attributes.getNamedItem("android:name").nodeValue }
        }.map { if (it.startsWith(".")) "com.notdxbi.dxbi.tv$it" else it }.distinct()

        assertTrue("the manifest's screens were read: $screens", screens.any { it.endsWith(".PlayerActivity") })
        assertEquals(emptyList<String>(), screens.filter {
            Modifier.isAbstract(Class.forName(it, false, javaClass.classLoader).modifiers)
        })
    }
}
