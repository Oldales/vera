#!/bin/bash
# Builds the iPhone app for the simulator and tests it on a small iPhone, a new iPhone and an iPad, with pictures of every
# screen and one clip. Needs a Mac with Xcode 26, xcodegen, and the page's bundles in vera/dist/mobile (ios/README.md).
#
#   ios/Tests/lab.sh          everything (GitHub: .github/workflows/ios.yml)
#   ios/Tests/lab.sh quick    the unit tests and the new iPhone only
#
# Leaves ios/build/lab/: <device>/*.png, motion.mp4, and a .xcresult for each part.
set -uo pipefail
cd "$(dirname "$0")/.."
lab="$PWD/build/lab"
rm -rf "$lab"
mkdir -p "$lab"

common=(-project Dxbi.xcodeproj -scheme Dxbi -configuration Debug -derivedDataPath build -clonedSourcePackagesDirPath build/SourcePackages)
pretty() { if command -v xcbeautify >/dev/null; then xcbeautify ${GITHUB_ACTIONS:+--renderer github-actions}; else cat; fi; }

xcodegen generate || exit 1
xcodebuild build-for-testing "${common[@]}" -destination 'generic/platform=iOS Simulator' ARCHS=arm64 | pretty || exit 1

# The newest iOS this Mac has
runtime=$(xcrun simctl list runtimes -j | python3 -c '
import json, sys
found = [r for r in json.load(sys.stdin)["runtimes"] if r["isAvailable"] and r["platform"] == "iOS"]
print(max(found, key=lambda r: [int(n) for n in r["version"].split(".")])["identifier"])') || exit 1
echo "$runtime"

failed=0
# A fresh simulator of the first of these kinds there is, started, with a still status bar. Its id is left in $device
start() {
  local name=$1 kind; shift
  device=""
  for kind in "$@"; do
    device=$(xcrun simctl create "vera-$name" "$kind" "$runtime" 2>/dev/null) && break
  done
  if [ -z "$device" ]; then echo "::error::No simulator for $name ($*)"; return 1; fi
  echo "$name: $kind"
  xcrun simctl boot "$device" && xcrun simctl bootstatus "$device" >/dev/null || return 1
  xcrun simctl status_bar "$device" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3
}
stop() { xcrun simctl shutdown "$device"; xcrun simctl delete "$device"; }

# (the test runner gets TEST_RUNNER_X as X)
run() {
  local name=$1; shift
  mkdir -p "$lab/$name"
  TEST_RUNNER_VERA_SHOTS="$lab/$name" xcodebuild test-without-building "${common[@]}" -destination "id=$device" \
    -parallel-testing-enabled NO -resultBundlePath "$lab/$name-${1#*/}.xcresult" "-only-testing:$1" | pretty || failed=1
}

if start iphone "iPhone 17 Pro" "iPhone 16 Pro"; then
  run iphone DxbiTests
  run iphone DxbiUITests/ScreenTests
  if [ "${1:-}" != quick ]; then
    xcrun simctl io "$device" recordVideo --codec h264 --force "$lab/motion.mp4" &
    camera=$!
    run iphone DxbiUITests/MotionTests
    kill -INT "$camera"
    wait "$camera"
  fi
  stop
else failed=1; fi

if [ "${1:-}" != quick ]; then
  if start small "iPhone SE (3rd generation)"; then run small DxbiUITests/ScreenTests; stop; else failed=1; fi
  if start ipad "iPad Pro 13-inch (M5)" "iPad Pro 13-inch (M4)"; then run ipad DxbiUITests/ScreenTests; stop; else failed=1; fi
fi

ls "$lab"/*/ | head -100
exit $failed
