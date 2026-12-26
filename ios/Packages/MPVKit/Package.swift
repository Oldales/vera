// swift-tools-version:5.9

import PackageDescription

// Local SwiftPM wrapper for streamyfin/MPVKit 1.1.1-av1 (mpv 0.42.0 + FFmpeg 9.1, LGPL-3.0-or-later).
// Upstream's Package.swift at tag 1.1.1-av1 serves mpvkit/MPVKit without vo=avfoundation; Streamyfin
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
            url: "https://github.com/streamyfin/MPVKit/releases/download/1.1.1-av1/MPVKit.xcframework.zip",
            checksum: "6a377a3dfa45986febf3e1b3032bf735158a036938a9952c1d88a7eb9aecda1d"
        ),
    ]
)
