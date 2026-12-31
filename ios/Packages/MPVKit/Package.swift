// swift-tools-version:5.9

import PackageDescription

// Local SwiftPM wrapper for Vera's fork of streamyfin/MPVKit, 1.1.1-av1-vera1 (mpv 0.42.0 + FFmpeg 9.1, LGPL-3.0-or-later).
// Upstream's Package.swift at tag 1.1.1-av1 serves mpvkit/MPVKit without vo=avfoundation; the fork
// publishes its combined vo=avfoundation framework as MPVKit.xcframework.zip on the release.
let package = Package(
    name: "MPVKit",
    platforms: [.iOS(.v15), .tvOS(.v15)],
    products: [
        .library(
            name: "MPVKitAV",
            targets: ["_MPVKitAV"]
        ),
    ],
    targets: [
        .target(
            name: "_MPVKitAV",
            dependencies: ["MPVKit"],
            path: "Sources/_MPVKitAV",
            linkerSettings: [
                .linkedFramework("AVFoundation"),
                .linkedFramework("AudioToolbox"),
                .linkedFramework("CoreAudio"),
                .linkedFramework("CoreVideo"),
                .linkedFramework("CoreFoundation"),
                .linkedFramework("CoreMedia"),
                .linkedFramework("Metal"),
                .linkedFramework("QuartzCore"),
                .linkedFramework("VideoToolbox"),
                .linkedLibrary("bz2"),
                .linkedLibrary("iconv"),
                .linkedLibrary("expat"),
                .linkedLibrary("resolv"),
                .linkedLibrary("xml2"),
                .linkedLibrary("z"),
                .linkedLibrary("c++"),
            ]
        ),
        .binaryTarget(
            name: "MPVKit",
            url: "https://github.com/Oldales/MPVKit/releases/download/1.1.1-av1-vera1/MPVKit.xcframework.zip",
            checksum: "692ff67f53a4e629de0cbab84144507f09a4832b6de0fc734671c2f849ad411e"
        ),
    ]
)
