#!/bin/bash
# Builds the iPhone app for the simulator, tests it on one device and leaves pictures of every screen. Needs a Mac with
# Xcode 26, xcodegen, and the page's bundles in vera/dist/mobile (ios/README.md).
#
#   ios/Tests/lab.sh iphone         an iPhone 15 (the owner's), the unit tests too
#   ios/Tests/lab.sh small|ipad     an iPhone SE, an iPad Pro
#   ios/Tests/lab.sh iphone full    also in the largest text, and a clip of the motion
#
# Leaves ios/build/lab/: <device>/*.png, motion.mp4, and a .log (every step's time) and .xcresult for each part.
set -uo pipefail
cd "$(dirname "$0")/.."
name=${1:-iphone}
full=${2:-}
lab="$PWD/build/lab"
rm -rf "$lab"
mkdir -p "$lab/$name"

source Tests/simulator.sh
step() { echo "== $1 ($((SECONDS / 60))m$((SECONDS % 60))s)"; }

common=(-project Dxbi.xcodeproj -scheme Dxbi -configuration Debug -derivedDataPath build -clonedSourcePackagesDirPath build/SourcePackages)
pretty() { if command -v xcbeautify >/dev/null; then xcbeautify ${GITHUB_ACTIONS:+--renderer github-actions}; else cat; fi; }

step build
xcodegen generate || exit 1
xcodebuild build-for-testing "${common[@]}" -destination 'generic/platform=iOS Simulator' ARCHS=arm64 \
  COMPILER_INDEX_STORE_ENABLE=NO DEBUG_INFORMATION_FORMAT=dwarf | pretty || exit 1

# (after the build, not next to it: together they take the three cores of GitHub's Macs longer)
step "start the simulator"
trap 'if [ -n "${device:-}" ]; then xcrun simctl shutdown "$device"; xcrun simctl delete "$device"; fi' EXIT
start_simulator "$name" || { echo "::error::No simulator started"; exit 1; }
xcrun simctl status_bar "$device" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3

failed=0
# (the test runner gets TEST_RUNNER_X as X. Without "never", Xcode spends a minute or more gathering logs after a failure.
# A failed test gets one more try: an overloaded simulator sometimes misses a screenshot. One that needed it is named)
run() {
  local part=$1 only=(); shift
  for test in "$@"; do only+=("-only-testing:$test"); done
  step "$part"
  TEST_RUNNER_VERA_SHOTS="$lab/$name" TEST_RUNNER_VERA_FULL="$full" xcodebuild test-without-building "${common[@]}" \
    -destination "id=$device" -parallel-testing-enabled NO -collect-test-diagnostics never \
    -retry-tests-on-failure -test-iterations 2 -test-repetition-relaunch-enabled YES \
    -resultBundlePath "$lab/$name-$part.xcresult" "${only[@]}" 2>&1 | tee "$lab/$name-$part.log" | pretty || failed=1
  sed -nE "s/^Test Case '-\[[^ ]+ ([^]]+)\]' failed .*/\1/p" "$lab/$name-$part.log" | sort -u | while read -r test; do
    if grep -qE "^Test Case '.* $test\]' passed" "$lab/$name-$part.log"; then echo "::warning::$test failed once on $name, then passed"; fi
  done
}

if [ "$name" = iphone ]; then run screens DxbiTests DxbiUITests/ScreenTests; else run screens DxbiUITests/ScreenTests; fi
if [ "$name" = iphone ] && [ -n "$full" ]; then
  xcrun simctl io "$device" recordVideo --codec h264 --force "$lab/motion.mp4" &
  camera=$!
  run motion DxbiUITests/MotionTests
  kill -INT "$camera"
  wait "$camera"
fi

step finished
ls "$lab/$name"
# (tests can pass and leave nothing to look at)
if ! ls "$lab/$name"/*.png >/dev/null 2>&1; then echo "::error::No pictures"; failed=1; fi
if [ "$name" = iphone ] && [ -n "$full" ] && [ ! -s "$lab/motion.mp4" ]; then echo "::error::No clip"; failed=1; fi
exit $failed
