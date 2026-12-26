#!/bin/bash
# Only to measure, on one Mac: every screen alone, then on two simulators at once
set -uo pipefail
cd "$(dirname "$0")/.."
lab="$PWD/build/lab"; rm -rf "$lab"; mkdir -p "$lab"
source Tests/simulator.sh
step() { echo "== $1 ($((SECONDS / 60))m$((SECONDS % 60))s)"; }
common=(-project Dxbi.xcodeproj -scheme Dxbi -configuration Debug -derivedDataPath build -clonedSourcePackagesDirPath build/SourcePackages)
sysctl hw.ncpu hw.memsize; df -h / | tail -1
step engine; bash engine.sh simulator || exit 1
step build
xcodegen generate || exit 1
xcodebuild build-for-testing "${common[@]}" -destination 'generic/platform=iOS Simulator' ARCHS=arm64 \
  COMPILER_INDEX_STORE_ENABLE=NO DEBUG_INFORMATION_FORMAT=dwarf | xcbeautify --quiet || exit 1
runs=$(ls build/Build/Products/*.xctestrun | head -1); echo "$runs"
load() { while :; do echo "$1 $(date +%H:%M:%S) $(top -l 2 -s 5 -n 0 | grep -E '^CPU usage|^PhysMem' | tail -2 | tr '\n' ' ')"; sleep 10; done; }
screens() { # name device
  mkdir -p "$lab/$1"
  TEST_RUNNER_VERA_SHOTS="$lab/$1" xcodebuild test-without-building -xctestrun "$runs" -destination "id=$2" \
    -parallel-testing-enabled NO -collect-test-diagnostics never -resultBundlePath "$lab/$1.xcresult" \
    -only-testing:DxbiUITests/ScreenTests > "$lab/$1.log" 2>&1
  echo "$1: rc=$? $(grep -E 'Executed [0-9]+ tests' "$lab/$1.log" | tail -1)"
}
ready() { xcrun simctl status_bar "$1" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3; }
step "first simulator"; start_simulator iphone; one=$device; ready "$one"
load alone > "$lab/load.log" & l=$!
step alone; screens alone "$one"
kill $l
step "second simulator"; start_simulator iphone; two=$device; ready "$two"
load pair >> "$lab/load.log" & l=$!
step pair
screens pair-1 "$one" & a=$!
screens pair-2 "$two" & b=$!
wait $a $b; kill $l
step finished
cat "$lab/load.log"
