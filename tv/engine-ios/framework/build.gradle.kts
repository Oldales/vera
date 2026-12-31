// What the iPhone app links: VeraEngine.framework, with only VeraEngine.kt to be seen of it. ios/engine.sh builds it (a Mac)
plugins { kotlin("multiplatform") }

kotlin {
    listOf(iosArm64(), iosSimulatorArm64()).forEach {
        it.binaries.framework(listOf(org.jetbrains.kotlin.gradle.plugin.mpp.NativeBuildType.RELEASE)) {
            baseName = "VeraEngine"
            // (part of the app's own program: nothing more to load when it opens)
            isStatic = true
            binaryOption("bundleId", "com.oldales.vera.engine")
        }
    }
    compilerOptions { optIn.add("kotlinx.cinterop.ExperimentalForeignApi") }
    sourceSets { iosMain.dependencies { implementation(project(":")) } }
}
