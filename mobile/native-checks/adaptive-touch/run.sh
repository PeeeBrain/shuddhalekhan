#!/usr/bin/env bash
# Replays simulated typists through the keyboard's Spatial autocorrect with and without
# Adaptive touch's learned key centres, on macOS or Linux (Swift 6). Burns about a minute of
# CPU per seed and scenario, so it runs only by hand:
#   mobile/native-checks/adaptive-touch/run.sh [learnWords] [testWords] [seeds] [noisePitches]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
typing="$here/../../targets/transcript-keyboard/Typing"
speech="$here/../../modules/shuddhalekhan-speech/ios"
build="$(mktemp -d "${TMPDIR:-/tmp}/adaptive-touch-replay.XXXXXX")"
trap 'rm -rf -- "$build"' EXIT

flags=()
if [[ "$(uname)" != "Darwin" ]]; then
  for module in Darwin CoreGraphics QuartzCore; do
    swiftc -swift-version 6 -parse-as-library -emit-library -emit-module -module-name "$module" \
      "$here/linux/$module.swift" -emit-module-path "$build/$module.swiftmodule" -o "$build/lib$module.so"
    flags+=(-l"$module")
  done
  flags+=(-I "$build" -L "$build" -Xlinker -rpath -Xlinker "$build")
fi
# The strip's metrics live beside its UIKit view; only that pure extension is needed.
{ echo "import CoreGraphics"; awk '/^nonisolated extension KeyboardMetrics \{/{p=1} p{print} p&&/^\}/{exit}' "$typing/KeyboardStripView.swift"; } \
  > "$build/StripMetrics.swift"

swiftc -O -swift-version 6 -parse-as-library "${flags[@]}" \
  "$typing/KeyboardLayout.swift" "$typing/KeyboardLanguage.swift" "$typing/KeyboardFieldKind.swift" \
  "$typing/KeyboardPadRows.swift" "$typing/KeyboardLayout+CommaPeriod.swift" "$typing/KeyboardNumberPad.swift" \
  "$typing/KeyboardFlicks.swift" "$typing/TypingDecoder.swift" "$typing/PersonalSpellings.swift" "$typing/AdaptiveTouch.swift" \
  "$typing/AdaptiveTouchLabels.swift" "$typing/AdaptiveTouchReport.swift" "$typing/KeyboardPrivateFile.swift" "$build/StripMetrics.swift" \
  "$speech/KeyboardSessionProtocol.swift" "$speech/DictationStyle.swift" "$here/Stubs.swift" "$here/AdaptiveTouchReplay.swift" \
  -o "$build/replay"
"$build/replay" "$typing/Resources/en.typingmodel" "$@"
