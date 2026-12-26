#!/bin/bash
# Builds the iPhone app for the simulator, tests it on one device and leaves pictures of every screen. Needs a Mac with
# Xcode 26, xcodegen, Java 21, and the page's bundles in vera/dist/mobile (ios/README.md).
#
#   ios/Tests/lab.sh iphone         an iPhone 15 (the owner's), the unit tests too
#   ios/Tests/lab.sh small|ipad     an iPhone SE, an iPad Pro
#   ios/Tests/lab.sh iphone full    also in the largest text, and a clip of the motion
#   ios/Tests/lab.sh iphone units   only the unit tests: no pictures
#
# Leaves ios/build/lab/: <device>/*.png, motion.mp4, and a .log (every step's time) and .xcresult for each part. And
# units-passed and pictures-passed, each only when that did: one of them failing doesn't make the other run again (ios.yml).
set -uo pipefail
cd "$(dirname "$0")/.."
name=${1:-iphone}
full=${2:-}
units=
if [ "$full" = units ]; then units=yes; full=; fi
lab="$PWD/build/lab"
rm -rf "$lab"
mkdir -p "$lab/$name"

source Tests/simulator.sh
step() { echo "== $1 ($((SECONDS / 60))m$((SECONDS % 60))s)"; }

common=(-project Dxbi.xcodeproj -scheme Dxbi -configuration Debug -derivedDataPath build -clonedSourcePackagesDirPath build/SourcePackages)
pretty() { if command -v xcbeautify >/dev/null; then xcbeautify ${GITHUB_ACTIONS:+--renderer github-actions}; else cat; fi; }

step "the shared engine"
bash engine.sh simulator || exit 1

step build
xcodegen generate || exit 1
xcodebuild build-for-testing "${common[@]}" -destination 'generic/platform=iOS Simulator' ARCHS=arm64 \
  COMPILER_INDEX_STORE_ENABLE=NO DEBUG_INFORMATION_FORMAT=dwarf | pretty || exit 1

# (after the build, not next to it: together they take the three cores of GitHub's Macs longer)
step "start the simulator"
trap 'if [ -n "${watcher:-}" ]; then kill "$watcher" 2>/dev/null || true; fi; if [ -n "${device:-}" ]; then xcrun simctl shutdown "$device"; xcrun simctl delete "$device"; fi' EXIT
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
# Exits 1 if the run crashed/aborted, a requested suite never finished, any failure couldn't be matched, or counts don't
# match XCTest's summary and .xcresult — so an incomplete or unrecognized failure is never hidden behind a partial retry.
failed_tests() {
  python3 - "$@" <<'PY'
import json, os, re, shutil, subprocess, sys

log_path, xcresult_path, targets = sys.argv[1], sys.argv[2], sys.argv[3:]
text = open(log_path, encoding="utf-8", errors="replace").read()

if "** TEST EXECUTE FAILED **" not in text:
    sys.exit(1)

abort_markers = (
    "Restarting after unexpected exit",
    "Early unexpected exit",
    "Lost connection to testmanagerd",
    "Test session exited",
    "exceeded the maximum number of restarts",
)
if any(marker in text for marker in abort_markers):
    sys.exit(1)

reported_executed = 0
reported_failures = 0
for target in targets:
    parts = target.split("/")
    suite = parts[1] if len(parts) >= 2 else f"{parts[0]}.xctest"
    m = re.search(
        rf"^Test Suite '{re.escape(suite)}' (?:passed|failed) at .*\n"
        rf"\s*Executed (\d+) tests?, with (?:\d+ tests? skipped and )?(\d+) failures? \(\d+ unexpected\)",
        text,
        re.M,
    )
    if not m:
        sys.exit(1)
    reported_executed += int(m.group(1))
    reported_failures += int(m.group(2))

started, finished, bad = [], set(), []
case_pat = re.compile(r"^Test Case '([^']+)' (started\.|(?:passed|failed|skipped) \()", re.M)
swift_pat = re.compile(r"^-\[([A-Za-z0-9_]+)\.([A-Za-z0-9_]+) ([A-Za-z0-9_]+)\]$")
for m in case_pat.finditer(text):
    raw, state = m.group(1), m.group(2)
    if state == "started.":
        if raw not in started:
            started.append(raw)
        continue
    finished.add(raw)
    if state.startswith("failed"):
        sm = swift_pat.match(raw)
        if not sm:
            sys.exit(1)
        ident = f"{sm.group(1)}/{sm.group(2)}/{sm.group(3)}"
        if ident not in bad:
            bad.append(ident)

# Refuse recovery if any started test never reached a terminal result or counts disagree.
if any(raw not in finished for raw in started):
    sys.exit(1)
if not bad or len(bad) != reported_failures:
    sys.exit(1)

if shutil.which("xcrun"):
    if not xcresult_path or not os.path.exists(xcresult_path):
        sys.exit(1)
    res = subprocess.run(
        ["xcrun", "xcresulttool", "get", "test-results", "summary", "--path", xcresult_path],
        capture_output=True,
        text=True,
    )
    if res.returncode != 0:
        sys.exit(1)
    try:
        summary = json.loads(res.stdout)
    except Exception:
        sys.exit(1)
    if summary.get("result") != "Failed" or summary.get("failedTests") != len(bad):
        sys.exit(1)
    if any(not f.get("testName") for f in summary.get("testFailures", [])):
        sys.exit(1)
    total = summary.get("totalTestCount")
    expected = summary.get("expectedFailures", summary.get("expectedFailureTests", 0))
    counted = summary.get("passedTests", 0) + summary.get("failedTests", 0) + summary.get("skippedTests", 0) + expected
    if total != counted or total != reported_executed:
        sys.exit(1)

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
  local xcresult="$lab/$name-$part.xcresult"
  local retries_out
  if ! retries_out=$(failed_tests "$log" "$xcresult" "${targets[@]}"); then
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

if [ "$name" = iphone ]; then
  run units DxbiTests
  if [ "$failed" -eq 0 ]; then touch "$lab/units-passed"; fi
  if [ -n "$units" ]; then step finished; exit $failed; fi
fi
units_failed=$failed
failed=0
# (a unit test leaves pictures of its own)
pictures() { find "$lab/$name" -name '*.png' | wc -l; }
before=$(pictures)

watch_freeze() {
  local hot=0 sampled=0
  while true; do
    local pid cpu
    pid=$(pgrep -f 'Dxbi\.app/Dxbi' 2>/dev/null | head -n 1 || true)
    if [ -n "$pid" ]; then
      cpu=$(ps -o %cpu= -p "$pid" 2>/dev/null | awk '{print int($1+0.5)}' || echo 0)
      if [ "${cpu:-0}" -ge 90 ]; then
        hot=$((hot + 1))
        if [ "$hot" -ge 15 ] && [ "$sampled" -lt 2 ]; then
          sampled=$((sampled + 1))
          echo "::warning::Dxbi pid=$pid held ${cpu}% CPU for ${hot}s; sampling stack (#${sampled})"
          sample "$pid" 5 -file "$lab/freeze-${sampled}.log" >/dev/null 2>&1 || true
          cp "$lab/freeze-${sampled}.log" "$lab/freeze.log" 2>/dev/null || true
          cp "$lab/freeze-${sampled}.log" "$lab/$name/freeze.txt" 2>/dev/null || true
          hot=0
        fi
      else
        hot=0
      fi
    else
      hot=0
    fi
    sleep 1
  done
}

watch_freeze &
watcher=$!
run screens DxbiUITests/ScreenTests/testHomeEditLockedPinGate DxbiUITests/ScreenTests/testHomeMenusEditHomeAndMoodRows
kill "$watcher" 2>/dev/null || true
wait "$watcher" 2>/dev/null || true
watcher=""
if [ -s "$lab/freeze.log" ]; then
  echo "=== FREEZE SAMPLE (first 160 lines) ==="
  head -n 160 "$lab/freeze.log"
fi

step finished
ls "$lab/$name"
# (tests can pass and leave nothing to look at)
if [ "$(pictures)" -le "$before" ]; then echo "::error::No pictures"; failed=1; fi
if [ "$name" = iphone ] && [ -n "$full" ] && [ ! -s "$lab/motion.mp4" ]; then echo "::error::No clip"; failed=1; fi
if [ "$failed" -eq 0 ]; then touch "$lab/pictures-passed"; fi
exit $((failed || units_failed))
