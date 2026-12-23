#!/bin/bash
# Pictures of the main screens in a simulator, filled with made-up sightings
# (DownUnderBirdCollector/App/DemoScreens.swift; debug builds only).
#
#     scripts/ios-screenshots.sh <simulator udid> <path to .app> <output folder>
set -euo pipefail
udid=$1 app=$2 out=$3
mkdir -p "$out"
xcrun simctl boot "$udid" 2>/dev/null || true
xcrun simctl bootstatus "$udid"
xcrun simctl install "$udid" "$app"
id=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$app/Info.plist")
xcrun simctl privacy "$udid" grant location "$id"
xcrun simctl location "$udid" set -33.8688,151.2093
xcrun simctl status_bar "$udid" override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 || true

shot() { # name, seconds to wait, launch arguments…
  local name=$1 wait=$2
  shift 2
  xcrun simctl launch --terminate-running-process "$udid" "$id" "$@" >/dev/null
  sleep "$wait"
  xcrun simctl io "$udid" screenshot "$out/$name.png" 2>/dev/null
}

shot splash 1.6
for screen in birds sightings capture nearby badges species settings listen card; do
  shot "$screen" 7 -screen "$screen"
done
shot hatch 3.2 -screen hatch
shot birds-rarity 7 -screen birds -collection.groupBy rarity -collection.layout list
xcrun simctl ui "$udid" appearance dark
for screen in birds species card; do shot "$screen-dark" 7 -screen "$screen"; done
xcrun simctl ui "$udid" appearance light
