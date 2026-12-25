// The Android app's shared Kotlin for the iPhone, as a build of its own: the Android build (../) doesn't know it's there.
//     cd tv && ./gradlew -p engine-ios check
pluginManagement {
    repositories {
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositories { mavenCentral() }
}
rootProject.name = "engine-ios"

// (the framework the app links: a Mac only)
include("framework")
