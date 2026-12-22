#!/usr/bin/env bash
# Types on Apple's own keyboard in Xcode's simulator (macOS only) and records what it does.
# Usage: run.sh <english|trilingual-ui|trilingual-direct> <out-dir>
set -euo pipefail
arm="$1"; mkdir -p "$2"; out="$(cd "$2" && pwd)"
cd "$(dirname "$0")"
xcodebuild -version | tee "$out/versions.txt"
defaults write com.apple.iphonesimulator ConnectHardwareKeyboard -bool false
runtime="$(xcrun simctl list runtimes -j | jq -r '[.runtimes[] | select(.platform == "iOS" and .isAvailable)] | last | .identifier')"
root="$(xcrun simctl list runtimes -j | jq -r --arg id "$runtime" '.runtimes[] | select(.identifier == $id) | .runtimeRoot')"
echo "$runtime $root" | tee -a "$out/versions.txt"
# What the simulator ships for Hindi and Marathi.
{
  find "$root/System/Library" "$root/usr/share" \( -path '*TextInput*' -o -path '*Linguistic*' -o -path '*Keyboard*' \) \
    \( -iname '*hi[-_.]*' -o -iname '*mr[-_.]*' -o -iname '*translit*' -o -iname '*latn*' -o -iname '*hindi*' -o -iname '*marathi*' \) 2>/dev/null | head -300
  echo "--- bundles"; ls "$root/System/Library/TextInput" 2>/dev/null
  echo "--- linguistic data"; ls "$root/System/Library/LinguisticData" 2>/dev/null
  data="$root/System/Library/LinguisticData"
  for b in hi hi-Translit mr mul_IN en; do echo "--- $b"; (cd "$data/RequiredAssets_$b.bundle" && find . -type f -exec ls -l {} + | awk '{print $5, $9}'; plutil -p Info.plist); done
  for l in hi mr; do plutil -p "$root/System/Library/TextInput/TextInput_$l.bundle/InputMode_$l.plist"; done
} > "$out/language-data.txt" 2>&1 || true
phone="$(xcrun simctl create probe com.apple.CoreSimulator.SimDeviceType.iPhone-17 "$runtime")"
trap 'xcrun simctl delete "$phone" || true' EXIT
xcrun simctl bootstatus "$phone" -b
sim() { xcrun simctl spawn "$phone" "$@"; }
if [[ "$arm" == trilingual-* ]]; then
  sim defaults write -g AppleLanguages -array en-IN
  sim defaults write -g AppleLocale en_IN
  xcrun simctl shutdown "$phone"; xcrun simctl bootstatus "$phone" -b
fi
sim defaults write com.apple.keyboard.preferences DidShowContinuousPathIntroduction -bool true
xcodegen generate
xcodebuild build-for-testing -quiet -project AppleKeyboard.xcodeproj -scheme Probe -destination "id=$phone" -derivedDataPath build
probe() { TEST_RUNNER_OUT="$out" xcodebuild test-without-building -project AppleKeyboard.xcodeproj -scheme Probe -destination "id=$phone" -derivedDataPath build -only-testing:"Probe/Probe/$1" 2>&1 | tail -40 || true; }
keyboards() { { echo "--- $1"; sim defaults read -g AppleKeyboards; sim defaults read com.apple.keyboard.preferences; } >> "$out/keyboards.txt" 2>&1 || true; }
keyboards before
if [[ "$arm" == trilingual-* ]]; then
  data="$HOME/Library/Developer/CoreSimulator/Devices/$phone/data"
  assets() { { echo "--- $1"; find "$data" -type f -ipath '*Linguistic*' -size +20k -exec ls -l {} + 2>/dev/null | awk '{print $5, $NF}' | sed "s#$data##"; } >> "$out/downloads.txt"; }
  assets before
  if [[ "$arm" == trilingual-ui ]]; then probe testAddKeyboards; else
    sim defaults write -g AppleKeyboards -array 'en_IN@sw=QWERTY;hw=Automatic;ml=100' 'hi_Latn@sw=QWERTY;hw=Automatic;ml=100' \
      'hi-Translit@sw=QWERTY-Hindi;hw=Automatic;ml=100' 'mr_Latn@sw=QWERTY;hw=Automatic;ml=100' 'mr-Translit@sw=QWERTY-Marathi;hw=Automatic;ml=100' 'emoji@sw=Emoji'
    xcrun simctl shutdown "$phone"; xcrun simctl bootstatus "$phone" -b
    probe testWarmUp
  fi
  keyboards after
  # iOS downloads each language's data once its keyboard is on.
  for _ in $(seq 30); do
    [[ -n "$(find "$data" -path '*mr.lm/model.dat' -print -quit 2>/dev/null)" && -n "$(find "$data" -path '*hi_Latn.lm/lm.dat' -print -quit 2>/dev/null)" ]] && break
    sleep 10
  done
  sleep 15; assets after
  find "$data" -path '*mr*' \( -name '*.dat' -o -name '*.idx' -o -name '*.bin' \) 2>/dev/null | sed 's#.*AssetsV2/##' >> "$out/downloads.txt"
fi
probe testTypeFast
probe testType
