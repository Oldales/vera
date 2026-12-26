#!/bin/bash
# Builds the shared engine (Android's Kotlin, tv/engine-ios) for the iPhone app to link. Needs a Mac with Xcode, and Java 21.
#
#   ios/engine.sh simulator    before a build for the simulator (ios/Tests/lab.sh does it)
#   ios/engine.sh device       before a build for an iPhone
#
# Leaves ios/build/VeraEngine/<iphonesimulator|iphoneos>/VeraEngine.framework, where project.yml looks for it. What it was
# made from is kept next to it: with nothing changed since, there's nothing to do.
set -euo pipefail
cd "$(dirname "$0")/.."
case "${1:-}" in
  simulator) sdk=iphonesimulator target=iosSimulatorArm64 task=linkReleaseFrameworkIosSimulatorArm64 ;;
  device) sdk=iphoneos target=iosArm64 task=linkReleaseFrameworkIosArm64 ;;
  *) echo "engine.sh simulator|device" >&2; exit 2 ;;
esac
out="ios/build/VeraEngine/$sdk"

made_from() {
  {
    xcodebuild -version
    cat ios/engine.sh tv/gradle/wrapper/gradle-wrapper.properties
    find tv/engine-ios \( -name build -o -name .gradle -o -name .kotlin \) -prune -o -type f -print | sort | while read -r file; do shasum "$file"; done
    grep -v '^#' tv/engine-ios/files.txt | grep . | while read -r file; do shasum "tv/app/src/main/java/com/notdxbi/dxbi/tv/$file"; done
  } | shasum | cut -d ' ' -f 1
}
now=$(made_from)
if [ -d "$out/VeraEngine.framework" ] && [ "$(cat "$out/made-from" 2>/dev/null)" = "$now" ]; then
  echo "The shared engine for $sdk is up to date"
  exit 0
fi

# (without a daemon: one stays in memory afterwards, and GitHub's Macs have none to spare for it while the tests run)
(cd tv && ./gradlew -p engine-ios ":framework:$task" --console=plain --no-daemon)
rm -rf "$out"
mkdir -p "$out"
cp -R "tv/engine-ios/framework/build/bin/$target/releaseFramework/VeraEngine.framework" "$out/"
echo "$now" > "$out/made-from"
du -sh "$out/VeraEngine.framework"
