import java.text.Normalizer

plugins { kotlin("multiplatform") version "2.2.21" }

val android = layout.projectDirectory.dir("../app/src")
val pkg = "java/com/notdxbi/dxbi/tv"
fun listed(name: String) = file(name).readLines().map { it.trim() }.filter { it.isNotEmpty() && !it.startsWith("#") }
val shared = listed("files.txt")
val tests = listed("tests.txt")

/** What the JVM gives each package without an import (src/nativeMain/perPackage.txt), for the packages of the shared files */
val packageStandIns by tasks.registering {
    val sources = shared.map { android.file("main/$pkg/$it").asFile }
    val testSources = tests.map { android.file("test/$pkg/$it").asFile }
    val template = file("src/nativeMain/perPackage.txt")
    val out = layout.buildDirectory.dir("generated/packages")
    inputs.files(sources, testSources, template)
    outputs.dir(out)
    doLast {
        val text = template.readText()
        val named = Regex("(?m)^package (\\S+)")
        val dir = out.get().asFile.apply { deleteRecursively(); mkdirs() }
        (sources + testSources).map { named.find(it.readText())!!.groupValues[1] }.toSortedSet().forEach { name ->
            dir.resolve(name.replace('.', '_') + ".kt").writeText(text.replace("{package}", name))
        }
    }
}

/** Java's own Unicode tables, for the tests on Linux and Windows. An iPhone has its own */
val unicodeTables by tasks.registering {
    val out = layout.buildDirectory.dir("generated/unicode")
    outputs.dir(out)
    doLast {
        fun n(p: Int) = p.toString(36)
        fun of(form: Normalizer.Form) = (0x80..0x10FFFF).asSequence()
            .filter { it !in 0xD800..0xDFFF && it !in 0xAC00..0xD7A3 && Character.isDefined(it) }
            .mapNotNull { p ->
                val s = String(Character.toChars(p))
                Normalizer.normalize(s, form).takeIf { it != s }?.let { to -> n(p) + "=" + to.codePoints().toArray().joinToString(",") { n(it) } }
            }.joinToString(" ")
        // Marks in groups that keep their order among themselves, the groups in the order the marks go
        val marks = (0x300..0x10FFFF).filter { p ->
            val type = Character.getType(p)
            type == Character.NON_SPACING_MARK.toInt() || type == Character.COMBINING_SPACING_MARK.toInt() || type == Character.ENCLOSING_MARK.toInt()
        }.filter { Normalizer.normalize(String(Character.toChars(it)), Normalizer.Form.NFD).codePointCount(0, Normalizer.normalize(String(Character.toChars(it)), Normalizer.Form.NFD).length) == 1 }
        fun swaps(a: Int, b: Int): Boolean { // a after b, normalized puts a first
            val s = "a" + String(Character.toChars(b)) + String(Character.toChars(a))
            return Normalizer.normalize(s, Normalizer.Form.NFD) != s
        }
        // (one that never moves has no order at all; the others are told apart by the ones already placed)
        val groups = ArrayList<ArrayList<Int>>()
        val probes = listOf(0x334, 0x301, 0x323, 0x345)
        for (m in marks) {
            if (probes.none { swaps(m, it) || swaps(it, m) }) continue
            var lo = 0
            var hi = groups.size
            var same = -1
            while (lo < hi) {
                val mid = (lo + hi) / 2
                val g = groups[mid][0]
                if (swaps(m, g)) hi = mid else if (swaps(g, m)) lo = mid + 1 else { same = mid; break }
            }
            if (same >= 0) groups[same].add(m) else groups.add(lo, arrayListOf(m))
        }
        fun text(name: String, value: String) = "internal val $name = " + value.chunked(8000).joinToString(" +\n    ", "listOf(", ").joinToString(\"\")") { "\"$it\"" }.replace(" +\n    ", ",\n    ") + "\n"
        out.get().asFile.apply { mkdirs() }.resolve("Unicode.kt").writeText(
            "package standin\n\n" + text("UNICODE_NFD", of(Normalizer.Form.NFD)) + text("UNICODE_NFKD", of(Normalizer.Form.NFKD)) +
                text("UNICODE_MARKS", groups.joinToString(" ") { it.joinToString(",") { p -> n(p) } }),
        )
    }
}

/** Every pattern written out in the shared files, to be read once by the iPhone's own regular expressions (PatternsTest) */
val patterns by tasks.registering {
    val sources = shared.map { android.file("main/$pkg/$it").asFile }
    val out = layout.buildDirectory.dir("generated/patterns")
    inputs.files(sources)
    outputs.dir(out)
    doLast {
        val literal = Regex("Regex\\(\\s*(\"\"\"[\\s\\S]*?\"\"\"|\"(?:\\\\.|[^\"\\\\])*\")")
        val found = sources.flatMap { f -> literal.findAll(f.readText()).map { f.name to it.groupValues[1] } }.filter { "$" !in it.second.replace(Regex("\\$(?![A-Za-z{])"), "") }
        check(found.size > 50) { "Only ${found.size} patterns found: is the search for them out of date?" }
        out.get().asFile.apply { mkdirs() }.resolve("Patterns.kt").writeText(
            "package standin\n\ninternal val PATTERNS = listOf(\n" + found.distinct().joinToString("") { (file, text) -> "    \"$file\" to $text,\n" } + ")\n",
        )
    }
}

kotlin {
    iosArm64()
    iosSimulatorArm64()
    linuxX64()
    mingwX64()
    applyDefaultHierarchyTemplate()
    // (optimised, as the app's own is: finding a subtitle's timing takes minutes otherwise)
    targets.withType<org.jetbrains.kotlin.gradle.plugin.mpp.KotlinNativeTarget>().configureEach {
        binaries.withType<org.jetbrains.kotlin.gradle.plugin.mpp.TestExecutable>().configureEach { optimized = true; debuggable = false }
    }
    compilerOptions { optIn.addAll("kotlinx.cinterop.ExperimentalForeignApi", "kotlinx.cinterop.BetaInteropApi") }
    sourceSets {
        nativeMain {
            kotlin.srcDir(packageStandIns)
            kotlin.srcDir(android.dir("main/$pkg"))
            kotlin.include { e ->
                e.isDirectory || e.file.invariantSeparatorsPath.let { p -> "/app/src/main/" !in p || shared.any { p.endsWith("/$pkg/$it") } }
            }
            dependencies {
                implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.10.2")
                implementation("org.jetbrains.kotlinx:atomicfu:0.29.0")
                implementation("com.squareup.okio:okio:3.16.4")
            }
        }
        val otherMain by creating {
            dependsOn(nativeMain.get())
            kotlin.srcDir(unicodeTables)
        }
        linuxMain { dependsOn(otherMain) }
        mingwMain { dependsOn(otherMain) }
        nativeTest {
            kotlin.srcDir(patterns)
            kotlin.srcDir(android.dir("test/$pkg"))
            kotlin.include { e ->
                e.isDirectory || e.file.invariantSeparatorsPath.let { p -> "/app/src/test/" !in p || tests.any { p.endsWith("/$pkg/$it") } }
            }
            dependencies { implementation(kotlin("test")) }
        }
    }
}

tasks.withType<org.jetbrains.kotlin.gradle.targets.native.tasks.KotlinNativeTest>().configureEach {
    val fixtures = file("../../vera/test/fixtures").absolutePath
    environment("VERA_FIXTURES", fixtures, false)
    // (a simulator hands on only what's named so)
    environment("SIMCTL_CHILD_VERA_FIXTURES", fixtures, false)
    val searchSet = file("../../vera/test/search-set").absolutePath
    environment("VERA_SEARCH_SET", searchSet, false)
    environment("SIMCTL_CHILD_VERA_SEARCH_SET", searchSet, false)
    val speech = android.file("mobile/assets/speech.bin").asFile.absolutePath
    environment("VERA_SPEECH", speech, false)
    environment("SIMCTL_CHILD_VERA_SPEECH", speech, false)
}
