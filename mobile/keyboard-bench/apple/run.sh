#!/usr/bin/env bash
# Types on Apple's own keyboard in Xcode's simulator (macOS only) and records what it does.
# Usage: run.sh <hindi|marathi|marathi-first|three> <out-dir> [<mr|hi|both> <typical|sloppy> <words>]
# With a message kind it types taps.ts' messages and leaves only which words came out right.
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
phone_data="$HOME/Library/Developer/CoreSimulator/Devices/$phone/data"
reboot() { xcrun simctl shutdown "$phone"; xcrun simctl bootstatus "$phone" -b; }
keyboards() { { echo "--- $1"; sim defaults read -g AppleKeyboards; } >> "$out/keyboards.txt" 2>&1 || true; }
probe() { TEST_RUNNER_OUT="$out" xcodebuild test-without-building -project AppleKeyboard.xcodeproj -scheme Probe -destination "id=$phone" -derivedDataPath build -only-testing:"Probe/Probe/$1" 2>&1 | grep -E "error:|Test Case|Executed" || true; }
# iOS downloads a language's data once its keyboard is on.
await() {
  for _ in $(seq 40); do
    [[ -n "$(find "$phone_data" -path "*$1" -print -quit 2>/dev/null)" ]] && { echo "have $1" | tee -a "$out/downloads.txt"; return; }
    sleep 10
  done
  echo "never got $1" | tee -a "$out/downloads.txt"
}
# Apple's own names for one multilingual keyboard: every part has the same ml number.
one() { local parts=(); for m in "$@"; do case "$m" in
  *-Translit) l="$([[ $m == hi* ]] && echo Hindi || echo Marathi)"; parts+=("$m@sw=QWERTY-$l;hw=Automatic;ml=100");;
  *) parts+=("$m@sw=QWERTY;hw=Automatic;ml=100");; esac; done
  sim defaults write -g AppleKeyboards -array "${parts[@]}" 'emoji@sw=Emoji'; }

if [[ "$arm" != marathi-first ]]; then
  sim defaults write -g AppleLanguages -array en-IN
  sim defaults write -g AppleLocale en_IN
  [[ "$arm" == marathi ]] && one en_IN mr_Latn mr-Translit
  [[ "$arm" == three ]] && sim defaults write -g AppleKeyboards -array 'en_IN@sw=QWERTY;hw=Automatic' 'mr-Translit@sw=QWERTY-Marathi;hw=Automatic' 'hi-Translit@sw=QWERTY-Hindi;hw=Automatic'
  reboot
fi
sim defaults write com.apple.keyboard.preferences DidShowContinuousPathIntroduction -bool true
command -v xcodegen >/dev/null; xcodegen generate
xcodebuild build-for-testing -quiet -project AppleKeyboard.xcodeproj -scheme Probe -destination "id=$phone" -derivedDataPath build
if [[ "$arm" == marathi-first ]]; then probe testAddKeyboards; else probe testWarmUp; fi
keyboards set
[[ "$arm" == hindi ]] || await mr.lm/model.dat
[[ "$arm" == marathi ]] || await hi_Latn.lm/lm.dat
await mul_IN.lm/unilm.bundle/unilm_joint.espresso.weights
if [[ "$arm" == three ]]; then one en_IN hi_Latn hi-Translit mr_Latn mr-Translit; reboot; probe testWarmUp; keyboards three; fi
if [[ "$arm" == marathi ]]; then reboot; fi
sleep 15
probe testTypeFast
[[ -n "${3:-}" ]] || exit 0
private="$(mktemp -d)"
bun taps.ts "$3" "$4" "$5" "$private/taps.tsv" | tee "$out/taps.log"
export TEST_RUNNER_TAPS="$private/taps.tsv" TEST_RUNNER_TYPED="$private/typed.tsv"
probe testMessages
bun score.ts "$private/taps.tsv" "$private/typed.tsv" "$out/$3.$4.apple.flags"
