import com.android.build.api.artifact.SingleArtifact
import com.android.build.api.variant.FilterConfiguration
import java.io.File
import java.util.Properties
import javax.inject.Inject
import org.gradle.api.DefaultTask
import org.gradle.api.file.ConfigurableFileCollection
import org.gradle.api.file.DirectoryProperty
import org.gradle.api.file.RegularFileProperty
import org.gradle.api.provider.Property
import org.gradle.api.tasks.Input
import org.gradle.api.tasks.InputFile
import org.gradle.api.tasks.InputFiles
import org.gradle.api.tasks.Internal
import org.gradle.api.tasks.Optional
import org.gradle.api.tasks.OutputDirectory
import org.gradle.api.tasks.OutputFile
import org.gradle.api.tasks.PathSensitive
import org.gradle.api.tasks.PathSensitivity
import org.gradle.api.tasks.TaskAction
import org.gradle.process.ExecOperations
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("org.jetbrains.kotlin.plugin.compose")
}

// Release signing: tv/keystore.properties (not in git) or the DXBI_TV_KEYSTORE* environment variables in CI
val keystoreFile = rootProject.layout.projectDirectory.file("keystore.properties")
val keystoreProps = Properties().apply {
    val raw = providers.fileContents(keystoreFile).asText.orNull
    if (raw != null) load(raw.reader())
}
fun signingValue(key: String, env: String): String? =
    keystoreProps.getProperty(key) ?: providers.environmentVariable(env).orNull

// Beta builds (.-PveraBetaBuild=<run_number>, optional -PveraBetaName="...") configure mobileRelease and tvRelease natively in Gradle
val betaBuild = providers.gradleProperty("veraBetaBuild").orNull?.trim()?.takeIf { it.isNotEmpty() }
if (betaBuild != null) {
    require(betaBuild.all { it.isDigit() }) { "veraBetaBuild must be digits, got '$betaBuild'" }
}
val betaCode = betaBuild?.let { b ->
    val code = 1_000_000_000L + b.toLong()
    require(code <= 2_100_000_000L) { "veraBetaBuild too large for Android versionCode: $b" }
    code.toInt()
}
val betaAppName = providers.gradleProperty("veraBetaName").orNull?.trim()?.takeIf { it.isNotEmpty() } ?: "Vera Beta"
val betaTvAppName = providers.gradleProperty("veraBetaTvName").orNull?.trim()?.takeIf { it.isNotEmpty() } ?: "Vera TV Beta"
// The TV app's own native screens instead of Stremio's page: on in Vera TV Beta, off in released TV apps until they're
// finished. -PveraNativeTv=true|false chooses it for any other TV build (a debug build on an emulator).
val nativeTv = providers.gradleProperty("veraNativeTv").orNull?.trim()?.lowercase()?.let { it in setOf("1", "true", "yes") } ?: (betaBuild != null)
val previewAppName = providers.gradleProperty("veraPreviewName").orNull?.trim()?.takeIf { it.isNotEmpty() }
val previewAppId = providers.gradleProperty("veraPreviewAppId").orNull?.trim()?.takeIf { it.isNotEmpty() }
// Main releases always use full R8 optimization (proguard-android-optimize.txt). Local preview and beta CI
// builds default to proguard-android.txt for faster iteration; pass -PveraR8Optimize=true for full R8 parity.
val forceR8Optimize = providers.gradleProperty("veraR8Optimize").orNull?.trim()?.lowercase() in setOf("1", "true", "yes")
val releaseUseR8Optimize = betaBuild == null || forceR8Optimize

// Where the app looks for its updates: the repository it was built from (GitHub Actions says which), so
// a fork's TVs follow the fork's own releases rather than being offered builds signed with another key
val updateRepo = "Oldales/vera"

android {
    namespace = "com.notdxbi.dxbi.tv"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.oldales.vera.tv"
        testInstrumentationRunner = "androidx.test.runner.AndroidJUnitRunner"
        minSdk = 24
        targetSdk = 35
        resourceConfigurations += listOf("en")
        // Vera's version (dx.bi X.Y.Z with Vera revision R is X.Y.(Z*100+R)); the code counts up with it
        versionName = "2.38.636"
        versionCode = 2380636
        buildConfigField("String", "UPDATE_REPO", "\"$updateRepo\"")
        // Released builds keep themselves current; test builds run the plugin they were built with
        buildConfigField("boolean", "SELF_UPDATE", "true")
        buildConfigField("boolean", "IS_BETA", "false")
        buildConfigField("boolean", "DEV_GALLERY", "false")
        buildConfigField("boolean", "NATIVE_TV", "false")
        resValue("string", "app_name", "Vera")
    }

    // Two apps from this code, each released and updated on its own:
    //  - tv: dx.bi TV for Android TV, Google TV and Fire TV (Stremio's page, worked by remote; native screens behind NATIVE_TV)
    //  - mobile: dx.bi for Android phones and tablets (native screens over Stremio's page)
    flavorDimensions += "device"
    productFlavors {
        create("tv") {
            dimension = "device"
            buildConfigField("boolean", "PHONE_UI", "false")
            buildConfigField("boolean", "NATIVE_TV", "$nativeTv")
            buildConfigField("String", "APK_NAME", "\"Vera-TV.apk\"")
        }
        create("mobile") {
            dimension = "device"
            applicationId = "com.oldales.vera"
            buildConfigField("boolean", "PHONE_UI", "true")
            buildConfigField("String", "APK_NAME", "\"Vera-Android.apk\"")
            proguardFiles("proguard-mobile.pro")
        }
    }

    buildFeatures {
        buildConfig = true
        // The native screens: the phone app's, and the TV's behind NATIVE_TV
        compose = true
    }

    // Vera's own step of the FFmpeg sound decoder (src/main/cpp). ndk-build comes with the NDK, so nothing else has to be installed.
    ndkVersion = "27.2.12479018"
    externalNativeBuild {
        ndkBuild { path = file("src/main/cpp/Android.mk") }
    }

    splits {
        abi {
            isEnable = true
            reset()
            include("armeabi-v7a", "arm64-v8a")
            isUniversalApk = true
        }
    }

    signingConfigs {
        create("release") {
            val store = signingValue("storeFile", "DXBI_TV_KEYSTORE")
            if (store != null) {
                storeFile = File(store).let { if (it.isAbsolute) it else rootProject.layout.projectDirectory.file(store).asFile }
                storePassword = signingValue("storePassword", "DXBI_TV_KEYSTORE_PASSWORD")
                keyAlias = signingValue("keyAlias", "DXBI_TV_KEY_ALIAS")
                keyPassword = signingValue("keyPassword", "DXBI_TV_KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            buildConfigField("boolean", "DEV_GALLERY", "true")
            // Every debug build (phone and TV) runs the plugin it was built with: no release checks
            // (a TV debug build on an emulator logged "Update check: no release response" over and over)
            buildConfigField("boolean", "SELF_UPDATE", "false")
        }
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                getDefaultProguardFile(if (releaseUseR8Optimize) "proguard-android-optimize.txt" else "proguard-android.txt"),
                "proguard-rules.pro",
            )
            if (signingValue("storeFile", "DXBI_TV_KEYSTORE") != null) signingConfig = signingConfigs.getByName("release")
        }
        // A shrunk, non-debuggable test build signed with the debug key and installed beside the released app.
        // Uses proguard-android.txt by default for faster iteration; pass -PveraR8Optimize=true for full release-parity R8.
        create("preview") {
            initWith(getByName("release"))
            proguardFiles.clear()
            proguardFiles(
                getDefaultProguardFile(if (forceR8Optimize) "proguard-android-optimize.txt" else "proguard-android.txt"),
                "proguard-rules.pro",
            )
            signingConfig = signingConfigs.getByName("debug")
            applicationIdSuffix = ".dev"
            versionNameSuffix = "-preview"
            matchingFallbacks += "release"
            buildConfigField("boolean", "SELF_UPDATE", "false")
            buildConfigField("boolean", "DEV_GALLERY", "true")
        }
        // The phone app on made-up data (src/lab), for the pictures of every screen (tools/android-screens.py): its own
        // app beside the others, never released
        create("lab") {
            initWith(getByName("debug"))
            matchingFallbacks += "debug"
        }
    }
    testBuildType = "lab"

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    // The torrent engine's native code compressed in the APK: a smaller download for updates
    packaging {
        jniLibs { useLegacyPackaging = true }
    }

    val forwardedUnitProps = listOf("vera.searchSetReport", "vera.searchSetSave", "vera.searchSetDir", "vera.fixturesDir", "vera.heroSimDir")
        .mapNotNull { key -> providers.systemProperty(key).orNull?.let { key to it } }
    testOptions {
        unitTests.all { test ->
            for ((key, value) in forwardedUnitProps) test.systemProperty(key, value)
            // (the log says what a failed test expected: GitHub keeps nothing else of it)
            test.testLogging.exceptionFormat = org.gradle.api.tasks.testing.logging.TestExceptionFormat.FULL
            // The data files the tests read (search set answers/baseline, shared fixtures): editing one reruns
            // the tests instead of reporting UP-TO-DATE. (Relative paths resolve from tv/app, the tests' own
            // working directory, as the tests resolve them.)
            for ((key, default, name) in listOf(
                Triple("vera.searchSetDir", "../../vera/test/search-set", "veraSearchSet"),
                Triple("vera.fixturesDir", "../../vera/test/fixtures", "veraFixtures"),
            )) {
                val dir = project.file(forwardedUnitProps.firstOrNull { it.first == key }?.second ?: default)
                test.inputs.dir(dir).withPathSensitivity(PathSensitivity.RELATIVE).withPropertyName(name).optional()
            }
            if (forwardedUnitProps.any { (k, v) -> k == "vera.searchSetReport" && v.trim().lowercase() in setOf("1", "true", "yes") }) {
                test.testLogging.showStandardStreams = true
            }
        }
    }

    // The phone app's cast screens with a TV that isn't there, for checking them (src/castLab): in its two test builds
    // only, never in a released or beta one
    for (build in listOf("mobileDebug", "mobilePreview", "mobileLab")) sourceSets.maybeCreate(build).apply {
        java.srcDir("src/castLab/java")
        res.srcDir("src/castLab/res")
        manifest.srcFile("src/castLab/AndroidManifest.xml")
    }

    // (the iPhone's made-up account: both apps' pictures show the same films)
    sourceSets.getByName("lab").assets.srcDir("../../ios/Tests/Fixtures")

    // A call an old Android (minSdk) doesn't have stops the build. The debug lint CI runs checks only that; release
    // builds keep all their fatal checks.
    lint {
        fatal += setOf("NewApi", "InlinedApi")
        if (gradle.startParameter.taskNames.any { Regex("(^|:)lint(Mobile|Tv)Debug$").containsMatchIn(it) }) {
            checkOnly += setOf("NewApi", "InlinedApi")
        }
    }
}

kotlin {
    compilerOptions {
        jvmTarget.set(JvmTarget.JVM_17)
    }
}

abstract class BundleVeraAssetsTask @Inject constructor(
    private val execOps: ExecOperations,
) : DefaultTask() {
    @get:Internal
    abstract val workingDir: DirectoryProperty

    @get:Input
    abstract val targetName: Property<String>

    @get:Input
    abstract val syncEndpoint: Property<String>

    @get:InputFile
    @get:Optional
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val whatsNewFile: RegularFileProperty

    @get:InputFile
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val scriptFile: RegularFileProperty

    @get:InputFiles
    @get:PathSensitive(PathSensitivity.RELATIVE)
    abstract val sourceInputs: ConfigurableFileCollection

    @get:OutputDirectory
    abstract val outputDir: DirectoryProperty

    @TaskAction
    fun run() {
        val outDir = outputDir.get().asFile
        outDir.deleteRecursively()
        outDir.mkdirs()
        val repoDir = workingDir.get().asFile
        val scriptPath = scriptFile.get().asFile.absolutePath
        val target = targetName.get()
        val endpoint = syncEndpoint.get()
        val whatsNewPath = whatsNewFile.orNull?.asFile?.absolutePath ?: ""
        execOps.exec {
            workingDir(repoDir)
            environment("VERA_SYNC_ENDPOINT", endpoint)
            environment("VERA_WHATS_NEW_FILE", whatsNewPath)
            commandLine("node", scriptPath, "--target", target, "--out", outDir.absolutePath)
        }
    }
}

abstract class StampBetaManifestVersionTask : DefaultTask() {
    @get:InputFile
    @get:PathSensitive(PathSensitivity.NONE)
    abstract val mergedManifest: RegularFileProperty

    @get:Input
    abstract val versionName: Property<String>

    @get:Input
    abstract val versionCode: Property<Int>

    @get:OutputFile
    abstract val updatedManifest: RegularFileProperty

    @TaskAction
    fun run() {
        val raw = mergedManifest.get().asFile.readText()
        val manifestTag = Regex("""<manifest\b[^>]*>""")
        val match = manifestTag.find(raw) ?: error("Missing <manifest> element in merged manifest")
        val header = match.value
        val codeRe = Regex("""android:versionCode="[^"]*"""")
        val nameRe = Regex("""android:versionName="[^"]*"""")
        require(codeRe.containsMatchIn(header)) { "Missing android:versionCode on <manifest>" }
        require(nameRe.containsMatchIn(header)) { "Missing android:versionName on <manifest>" }
        val updatedHeader = header
            .replaceFirst(codeRe, """android:versionCode="${versionCode.get()}"""")
            .replaceFirst(nameRe, """android:versionName="${versionName.get()}"""")
        val out = raw.substring(0, match.range.first) + updatedHeader + raw.substring(match.range.last + 1)
        updatedManifest.get().asFile.writeText(out)
    }
}

androidComponents {
    val baseVersionName = android.defaultConfig.versionName ?: error("defaultConfig.versionName missing")
    val repoDir = rootProject.layout.projectDirectory.dir("..")
    onVariants(selector().all()) { variant ->
        val flavor = variant.flavorName ?: error("Expected product flavor on variant ${variant.name}")
        val capName = variant.name.replaceFirstChar { it.uppercase() }
        val bundleTask = tasks.register("bundle${capName}VeraAssets", BundleVeraAssetsTask::class.java) {
            // (native screens keep the page out of sight as the phone does, so the TV then carries the phone's build of
            // it: the engine they talk to, and none of the page's own TV screens, intro or sounds under them)
            targetName.set(if (flavor == "tv" && nativeTv) "mobile" else flavor)
            syncEndpoint.set(providers.environmentVariable("VERA_SYNC_ENDPOINT").orElse(""))
            val whatsNewEnv = providers.environmentVariable("VERA_WHATS_NEW_FILE").orNull?.trim().orEmpty()
            if (whatsNewEnv.isNotEmpty()) {
                val f = File(whatsNewEnv)
                if (f.isFile) whatsNewFile.set(f)
            }
            workingDir.set(repoDir)
            scriptFile.set(repoDir.file("vera/build-bundles.mjs"))
            sourceInputs.from(
                repoDir.file("dxbi.plugin.js"),
                layout.projectDirectory.file("src/main/assets/dxbi-tv.js"),
                layout.projectDirectory.file("src/main/assets/dxbi-engine.js"),
                repoDir.dir("vera/bridge"),
                repoDir.dir("vera/core"),
                repoDir.dir("vera/party"),
                repoDir.dir("vera/playback"),
                repoDir.dir("vera/stats"),
                repoDir.dir("vera/notes"),
                repoDir.file("vera/UPSTREAM"),
                repoDir.file("vera/REV"),
                repoDir.file("package.json"),
                repoDir.file("package-lock.json"),
            )
        }
        variant.sources.assets?.addGeneratedSourceDirectory(bundleTask, BundleVeraAssetsTask::outputDir)
        // The lab build's made-up account gets Vera's own lists (Settings, Moods) from the plugin as it is now
        if (variant.buildType == "lab") {
            val dataTask = tasks.register("write${capName}Data", BundleVeraAssetsTask::class.java) {
                targetName.set("lab")
                syncEndpoint.set("")
                workingDir.set(repoDir)
                scriptFile.set(repoDir.file("tools/android-lab-data.mjs"))
                sourceInputs.from(
                    repoDir.file("dxbi.plugin.js"),
                    repoDir.file("vera/module-script.mjs"),
                    repoDir.file("vera/test/mood-app.mjs"),
                    repoDir.file("tools/android-lab-stats.mjs"),
                    repoDir.file("vera/test/fixtures/stats-answers.json"),
                    repoDir.file("vera/core/adult-safety.js"),
                    repoDir.dir("vera/bridge"),
                    repoDir.dir("vera/ai"),
                    repoDir.dir("vera/reco"),
                    repoDir.dir("vera/search"),
                )
            }
            variant.sources.assets?.addGeneratedSourceDirectory(dataTask, BundleVeraAssetsTask::outputDir)
        }
        // (the native screens' engine, in the shared folder: a TV app that shows Stremio's page has no use for it)
        if (flavor == "tv" && !nativeTv) variant.androidResources.ignoreAssetsPatterns.add("!dxbi-engine.js")
    }
    // The phone app's test builds install next to its released copy (a different key can't replace it),
    // with their own data, and run the plugin they were built with (a released one fetched over it would
    // hide the work being tested). dx.bi TV's test builds stay as they were.
    onVariants(selector().withFlavor("device" to "mobile").withBuildType("debug")) { variant ->
        variant.applicationId.set("com.oldales.vera.dev")
        variant.buildConfigFields!!.put("SELF_UPDATE", com.android.build.api.variant.BuildConfigField("boolean", "false", null))
        variant.outputs.forEach { it.versionName.set("2.38.636") }
    }
    if (betaBuild != null) {
        // Stamp beta versionCode/versionName into the merged manifest rather than variant.outputs so
        // BuildConfig.java stays constant across beta build numbers and Kotlin/Java/ART tasks hit the build cache.
        fun registerBetaManifestVersion(variant: com.android.build.api.variant.ApplicationVariant) {
            val capName = variant.name.replaceFirstChar { it.uppercase() }
            val stampTask = tasks.register("stamp${capName}BetaManifestVersion", StampBetaManifestVersionTask::class.java) {
                versionName.set("$baseVersionName.$betaBuild")
                versionCode.set(betaCode!!)
            }
            variant.artifacts.use(stampTask)
                .wiredWithFiles(StampBetaManifestVersionTask::mergedManifest, StampBetaManifestVersionTask::updatedManifest)
                .toTransform(SingleArtifact.MERGED_MANIFEST)
        }
        onVariants(selector().withFlavor("device" to "mobile").withBuildType("release")) { variant ->
            variant.applicationId.set("com.oldales.vera.beta")
            variant.buildConfigFields!!.put("IS_BETA", com.android.build.api.variant.BuildConfigField("boolean", "true", null))
            variant.buildConfigFields!!.put("APK_NAME", com.android.build.api.variant.BuildConfigField("String", "\"Vera-Beta.apk\"", null))
            variant.resValues.put(
                variant.makeResValueKey("string", "app_name"),
                com.android.build.api.variant.ResValue(betaAppName),
            )
            registerBetaManifestVersion(variant)
        }
        // Vera TV Beta: the TV app from the same run, beside Vera TV with its own data and sign-in, updating
        // itself from the same beta pre-releases (its own APKs there: Vera-TV-Beta*.apk)
        onVariants(selector().withFlavor("device" to "tv").withBuildType("release")) { variant ->
            variant.applicationId.set("com.oldales.vera.tv.beta")
            variant.buildConfigFields!!.put("IS_BETA", com.android.build.api.variant.BuildConfigField("boolean", "true", null))
            variant.buildConfigFields!!.put("APK_NAME", com.android.build.api.variant.BuildConfigField("String", "\"Vera-TV-Beta.apk\"", null))
            variant.resValues.put(
                variant.makeResValueKey("string", "app_name"),
                com.android.build.api.variant.ResValue(betaTvAppName),
            )
            registerBetaManifestVersion(variant)
        }
    }
    onVariants(selector().withBuildType("release")) { variant ->
        variant.packaging.jniLibs.excludes.addAll("lib/x86/**", "lib/x86_64/**")
    }
    onVariants(selector().withBuildType("preview")) { variant ->
        previewAppId?.let { variant.applicationId.set(it) }
        previewAppName?.let {
            variant.resValues.put(
                variant.makeResValueKey("string", "app_name"),
                com.android.build.api.variant.ResValue(it),
            )
        }
        variant.packaging.jniLibs.excludes.addAll("lib/x86/**", "lib/x86_64/**")
        // Local preview only needs the universal APK (works on phones and ARM-translating emulators)
        variant.outputs
            .filter { o -> o.filters.any { it.filterType == FilterConfiguration.FilterType.ABI } }
            .forEach { it.enabled.set(false) }
    }
    // (the preview build is the phone app's)
    beforeVariants(selector().withFlavor("device" to "tv").withBuildType("preview")) { it.enable = false }
    // (its lab build, to look at the native screens on the made-up account: only with -PveraTvLab=true -PveraNativeTv=true)
    val tvLab = providers.gradleProperty("veraTvLab").orNull == "true"
    beforeVariants(selector().withFlavor("device" to "tv").withBuildType("lab")) { it.enable = tvLab }
    onVariants(selector().withFlavor("device" to "tv").withBuildType("lab")) { it.applicationId.set("com.oldales.vera.tvlab") }
    onVariants(selector().withFlavor("device" to "mobile").withBuildType("lab")) { it.applicationId.set("com.oldales.vera.lab") }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.webkit:webkit:1.12.1")
    testImplementation("junit:junit:4.13.2")
    testImplementation("org.json:json:20240303")
    implementation("androidx.media3:media3-exoplayer:1.9.5")
    implementation("androidx.media3:media3-exoplayer-hls:1.9.5")
    implementation("androidx.media3:media3-exoplayer-dash:1.9.5")
    implementation("androidx.media3:media3-ui:1.9.5")
    implementation("androidx.media3:media3-session:1.9.5")
    implementation("androidx.media3:media3-datasource-okhttp:1.9.5")
    // Sound the device can't decode itself: most phones have no Dolby or DTS decoder, so those films
    // played silently. Jellyfin's build of Media3's FFmpeg extension; the hardware still goes first
    implementation("org.jellyfin.media3:media3-ffmpeg-decoder:1.9.0+1")
    // Vera: libass draws the signs of anime subtitles (VeraSignStage.kt)
    implementation("io.github.peerless2012:ass-kt:0.5.1")
    implementation("com.squareup.okhttp3:okhttp:4.12.0")
    implementation("com.squareup.okhttp3:okhttp-brotli:4.12.0")
    // Torrents played on the TV itself (no streaming server needed): libtorrent, and a small local
    // web server that hands the downloading file to the player
    implementation("org.libtorrent4j:libtorrent4j:2.1.0-39")
    implementation("org.libtorrent4j:libtorrent4j-android-arm:2.1.0-39")
    implementation("org.libtorrent4j:libtorrent4j-android-arm64:2.1.0-39")
    "debugImplementation"("org.libtorrent4j:libtorrent4j-android-x86:2.1.0-39")
    "debugImplementation"("org.libtorrent4j:libtorrent4j-android-x86_64:2.1.0-39")
    "labImplementation"("org.libtorrent4j:libtorrent4j-android-x86_64:2.1.0-39")
    // (only the lab build has tests on a device: src/androidTest)
    androidTestImplementation("androidx.test:runner:1.6.2")
    androidTestImplementation("androidx.test.ext:junit:1.2.1")
    androidTestImplementation("androidx.test.uiautomator:uiautomator:2.3.0")
    implementation("org.nanohttpd:nanohttpd:2.3.1")
    // native screens drawn with Compose, over the page that does Stremio's work (on the TV behind NATIVE_TV)
    implementation(platform("androidx.compose:compose-bom:2024.12.01"))
    implementation("androidx.compose.ui:ui")
    implementation("androidx.compose.foundation:foundation")
    implementation("androidx.compose.material3:material3")
    implementation("androidx.navigation:navigation-compose:2.8.5")
    implementation("androidx.activity:activity-compose:1.9.3")
    implementation("androidx.lifecycle:lifecycle-runtime-compose:2.8.7")
    implementation("io.coil-kt.coil3:coil-compose:3.1.0")
    implementation("io.coil-kt.coil3:coil-network-okhttp:3.1.0")
    // Vera (REV 123): QR codes (ZXing's encoder, drawn by Compose)
    implementation("com.google.zxing:core:3.5.4")
    // for phones only (the mobile flavor): the TV app has none of these
    // casting to a Chromecast or Google TV (only started when something is cast)
    "mobileImplementation"("com.google.android.gms:play-services-cast-framework:22.0.0")
    "mobileImplementation"("androidx.mediarouter:mediarouter:1.7.0")
    // when the app comes back to the front, whichever of its screens it is: a cast asks the TV where it is
    "mobileImplementation"("androidx.lifecycle:lifecycle-process:2.8.7")
    // scanning someone's Share your setup code (Google Play services' code scanner: its own camera screen, so Vera
    // asks for no camera permission)
    "mobileImplementation"("com.google.android.gms:play-services-code-scanner:16.1.0")
    // the frosted tab bar: what's behind it, blurred (Android 12 and later; a tint before that)
    "mobileImplementation"("dev.chrisbanes.haze:haze:1.1.1")
}

// Local preview skips vital lint for faster iteration; release builds keep full vital lint enabled.
tasks.named { it.startsWith("lintVital") && it.endsWith("Preview") }.configureEach {
    enabled = false
}
