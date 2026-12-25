#!/bin/bash
# The simulators ios/Tests/lab.sh tests on. A new one spends its first four minutes setting iOS up (Health, News, widgets,
# lock screens…) on every core the Mac has. So one that has done that is kept (.github/workflows/ios-simulator.yml), and a
# new simulator started from its files is ready in half the time.
#
#   ios/Tests/simulator.sh key iphone    what the kept one is called: the device, this Mac's iOS and Xcode, and this file
#   ios/Tests/simulator.sh keep iphone   makes it: ios/build/simulator/iphone.tzst

kept="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/build/simulator"

# The newest iOS this Mac has: "identifier build"
newest_ios() {
  xcrun simctl list runtimes -j | python3 -c '
import json, sys
found = [r for r in json.load(sys.stdin)["runtimes"] if r["isAvailable"] and r["platform"] == "iOS"]
newest = max(found, key=lambda r: [int(n) for n in r["version"].split(".")])
print(newest["identifier"], newest["buildversion"])'
}

# Makes a simulator for iphone, small or ipad and starts it. Sets $device. From the kept one if there is one; when that
# one doesn't work, a new one: a bad copy must not stop every pull request
start_simulator() {
  if [ -f "$kept/$1.tzst" ]; then
    if make_simulator "$1" "$kept/$1.tzst"; then return 0; fi
    echo "::warning::The kept simulator didn't work: starting a new one"
    # (it may never have started: shutdown fails then)
    if [ -n "$device" ]; then xcrun simctl shutdown "$device" 2>/dev/null || true; xcrun simctl delete "$device" || true; fi
  fi
  make_simulator "$1"
}

# make_simulator <iphone|small|ipad> [kept files]
make_simulator() {
  local name=$1 from=${2:-} kind kinds ios files
  device=""
  case $name in
    iphone) kinds=("iPhone 15" "iPhone 17 Pro") ;;
    small) kinds=("iPhone SE (3rd generation)") ;;
    ipad) kinds=("iPad Pro 13-inch (M5)" "iPad Pro 13-inch (M4)") ;;
    *) echo "iphone, small or ipad"; return 2 ;;
  esac
  ios=$(newest_ios) || return 1
  for kind in "${kinds[@]}"; do
    device=$(xcrun simctl create "vera-$name" "$kind" "${ios% *}" 2>/dev/null) && break
  done
  if [ -z "$device" ]; then echo "::error::No simulator for $name (${kinds[*]})"; return 1; fi
  echo "$name: $kind, iOS ${ios#* }"
  if [ -n "$from" ]; then
    echo "from the kept one"
    files="$HOME/Library/Developer/CoreSimulator/Devices/$device"
    rm -rf "$files/data"
    zstd -dc "$from" | tar -C "$files" -xf - || { echo "It didn't unpack"; return 1; }
  fi
  # (bootstatus waits without end for one that never gets there. macOS has no `timeout`. A kept one takes under a minute)
  local limit=900
  if [ -n "$from" ]; then limit=240; fi
  xcrun simctl boot "$device" || { echo "The simulator didn't start"; return 1; }
  perl -e 'alarm shift; exec @ARGV' $limit xcrun simctl bootstatus "$device" >/dev/null || { echo "The simulator never got ready"; return 1; }
}

# Waits until the Mac has a fifth of its time free twice in a row, six minutes at most
quiet() {
  local calm=0 idle
  for _ in $(seq 24); do
    idle=$(top -l 2 -s 12 -n 0 | sed -nE 's/^CPU usage.* ([0-9]+)[0-9.]*% idle.*/\1/p' | tail -1)
    echo "idle: $idle%"
    if [ "${idle:-0}" -ge 20 ]; then calm=$((calm + 1)); else calm=0; fi
    if [ $calm -ge 2 ]; then return 0; fi
  done
}

if [ "${BASH_SOURCE[0]}" = "$0" ]; then
  set -euo pipefail
  name=${2:-iphone}
  case ${1:-} in
    key)
      ios=$(newest_ios)
      xcode=$(xcodebuild -version | sed -n 's/^Build version //p')
      echo "simulator-$name-${ios#* }-$xcode-$(shasum -a 256 "$0" | cut -c1-8)"
      ;;
    keep)
      rm -rf "$kept"
      mkdir -p "$kept"
      start_simulator "$name"
      quiet
      xcrun simctl shutdown "$device"
      tar -C "$HOME/Library/Developer/CoreSimulator/Devices/$device" -cf - data | zstd -T0 -3 -q -o "$kept/$name.tzst"
      xcrun simctl delete "$device"
      ls -lh "$kept"
      ;;
    *) echo "key or keep, then iphone, small or ipad"; exit 2 ;;
  esac
fi
