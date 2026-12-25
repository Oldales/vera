#!/bin/bash
# Builds the iPhone app for the simulator, tests it on one device and leaves pictures of every screen. Needs a Mac with
# Xcode 26, xcodegen, and the page's bundles in vera/dist/mobile (ios/README.md).
#
#   ios/Tests/lab.sh iphone         an iPhone 15 (the owner's), the unit tests too
#   ios/Tests/lab.sh small|ipad     an iPhone SE, an iPad Pro
#   ios/Tests/lab.sh iphone full    also in the largest text, and a clip of the motion
#
# Leaves ios/build/lab/: <device>/*.png, motion.mp4, and a .xcresult for each part.
set -uo pipefail
cd "$(dirname "$0")/.."
name=${1:-iphone}
full=${2:-}
lab="$PWD/build/lab"
rm -rf "$lab"
mkdir -p "$lab/$name"

case $name in
  iphone) kinds=("iPhone 15" "iPhone 17 Pro") ;;
  small) kinds=("iPhone SE (3rd generation)") ;;
  ipad) kinds=("iPad Pro 13-inch (M5)" "iPad Pro 13-inch (M4)") ;;
  *) echo "iphone, small or ipad"; exit 2 ;;
esac

# The newest iOS this Mac has
runtime=$(xcrun simctl list runtimes -j | python3 -c '
import json, sys
found = [r for r in json.load(sys.stdin)["runtimes"] if r["isAvailable"] and r["platform"] == "iOS"]
print(max(found, key=lambda r: [int(n) for n in r["version"].split(".")])["identifier"])') || exit 1

device=""
for kind in "${kinds[@]}"; do
  device=$(xcrun simctl create "vera-$name" "$kind" "$runtime" 2>/dev/null) && break
done
if [ -z "$device" ]; then echo "::error::No simulator for $name (${kinds[*]})"; exit 1; fi
echo "$name: $kind, $runtime"
trap 'xcrun simctl shutdown "$device"; xcrun simctl delete "$device"' EXIT

step() { echo "== $1 ($((SECONDS / 60))m$((SECONDS % 60))s)"; }

# (a new simulator's first start is slow: it goes on while the app builds)
( xcrun simctl boot "$device" && xcrun simctl bootstatus "$device" >/dev/null && step "simulator started" ) &
booting=$!

common=(-project Dxbi.xcodeproj -scheme Dxbi -configuration Debug -derivedDataPath build -clonedSourcePackagesDirPath build/SourcePackages)
pretty() { if command -v xcbeautify >/dev/null; then xcbeautify ${GITHUB_ACTIONS:+--renderer github-actions}; else cat; fi; }

step build
xcodegen generate || exit 1
xcodebuild build-for-testing "${common[@]}" -destination 'generic/platform=iOS Simulator' ARCHS=arm64 \
  COMPILER_INDEX_STORE_ENABLE=NO DEBUG_INFORMATION_FORMAT=dwarf | pretty || exit 1

step "app built"
wait "$booting" || { echo "::error::The simulator didn't start"; exit 1; }
xcrun simctl status_bar "$device" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3

failed=0
# (the test runner gets TEST_RUNNER_X as X)
run() {
  step "$1"
  TEST_RUNNER_VERA_SHOTS="$lab/$name" TEST_RUNNER_VERA_FULL="$full" xcodebuild test-without-building "${common[@]}" \
    -destination "id=$device" -parallel-testing-enabled NO -resultBundlePath "$lab/$name-${1#*/}.xcresult" "-only-testing:$1" | pretty || failed=1
}

if [ "$name" = iphone ]; then run DxbiTests; fi
run DxbiUITests/ScreenTests
if [ "$name" = iphone ] && [ -n "$full" ]; then
  xcrun simctl io "$device" recordVideo --codec h264 --force "$lab/motion.mp4" &
  camera=$!
  run DxbiUITests/MotionTests
  kill -INT "$camera"
  wait "$camera"
fi

step finished
ls "$lab/$name"
exit $failed
