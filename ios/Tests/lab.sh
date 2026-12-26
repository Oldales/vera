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
# Xcode's -retry-tests-on-failure with relaunch re-runs the whole test suite on Xcode 26, pushing jobs over their time
# limit; instead, retry only the failed test(s) once here, and still fail if any fails twice or a suite never finishes.)
xcode_test() {
  local tag=$1; shift
  local only=()
  for test in "$@"; do only+=("-only-testing:$test"); done
  TEST_RUNNER_VERA_SHOTS="$lab/$name" TEST_RUNNER_VERA_FULL="$full" xcodebuild test-without-building "${common[@]}" \
    -destination "id=$device" -parallel-testing-enabled NO -collect-test-diagnostics never \
    -resultBundlePath "$lab/$name-$tag.xcresult" "${only[@]}" 2>&1 | tee "$lab/$name-$tag.log" | pretty
}

# Prints each failed test from an xcodebuild log as Target/Class/method (what -only-testing takes).
# Exits 1 if any requested suite never finished, so an aborted run is never hidden behind a partial retry.
failed_tests() {
  python3 - "$@" <<'PY'
import re, sys

log_path, targets = sys.argv[1], sys.argv[2:]
text = open(log_path, encoding="utf-8", errors="replace").read()

for target in targets:
    parts = target.split("/")
    suite = parts[1] if len(parts) >= 2 else f"{parts[0]}.xctest"
    if not re.search(rf"^Test Suite '{re.escape(suite)}' (?:passed|failed) at ", text, re.M):
        sys.exit(1)

started, finished_ok, bad = [], set(), []
pat = re.compile(
    r"^Test Case '-\[([A-Za-z0-9_]+)\.([A-Za-z0-9_]+) ([A-Za-z0-9_]+)\]' (started\.|(?:passed|failed|skipped) \()",
    re.M,
)
for m in pat.finditer(text):
    ident = f"{m.group(1)}/{m.group(2)}/{m.group(3)}"
    state = m.group(4)
    if state == "started.":
        if ident not in started:
            started.append(ident)
    elif state.startswith(("passed", "skipped")):
        finished_ok.add(ident)
    elif ident not in bad:
        bad.append(ident)

for ident in started:
    if ident not in finished_ok and ident not in bad:
        bad.append(ident)

for ident in bad:
    print(ident)
PY
}

# Checks that every retried Target/Class/method actually passed in the retry log (guards against empty -only-testing matches).
retry_results() {
  python3 - "$@" <<'PY'
import re, sys

log_path, expected = sys.argv[1], sys.argv[2:]
text = open(log_path, encoding="utf-8", errors="replace").read()
passed = set()
for m in re.finditer(r"^Test Case '-\[([A-Za-z0-9_]+)\.([A-Za-z0-9_]+) ([A-Za-z0-9_]+)\]' passed \(", text, re.M):
    passed.add(f"{m.group(1)}/{m.group(2)}/{m.group(3)}")
for ident in expected:
    print(f"{'PASSED' if ident in passed else 'FAILED'} {ident}")
sys.exit(0 if expected and all(i in passed for i in expected) else 1)
PY
}

run() {
  local part=$1; shift
  local targets=("$@")
  step "$part"
  if xcode_test "$part" "${targets[@]}"; then return 0; fi

  local log="$lab/$name-$part.log"
  local retries_out
  if ! retries_out=$(failed_tests "$log" "${targets[@]}"); then
    echo "::error::$part did not finish cleanly on $name; not retrying"
    failed=1
    return 0
  fi

  local retries=()
  while IFS= read -r id; do
    [ -n "$id" ] && retries+=("$id")
  done <<< "$retries_out"

  if [ "${#retries[@]}" -eq 0 ]; then
    echo "::error::$part failed on $name with no failed test case to retry"
    failed=1
    return 0
  fi

  step "retry $part (${retries[*]})"
  if [ "$failed" -eq 0 ]; then rm -f "$lab/$name"/missing*.png; fi
  local retry_rc=0
  xcode_test "$part-retry" "${retries[@]}" || retry_rc=$?

  local check_out check_rc=0
  check_out=$(retry_results "$lab/$name-$part-retry.log" "${retries[@]}") || check_rc=$?
  local status ident
  while read -r status ident; do
    [ "$status" = "PASSED" ] && echo "::warning::$ident failed once on $name, then passed"
  done <<< "$check_out"

  if [ "$retry_rc" -ne 0 ] || [ "$check_rc" -ne 0 ]; then
    failed=1
  fi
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
