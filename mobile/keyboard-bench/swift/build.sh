#!/usr/bin/env bash
# Builds the benchmark against the keyboard's own decoder and layout sources, unchanged.
# Usage: build.sh <out-dir>; prints the binary's path.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
typing="$here/../../targets/transcript-keyboard/Typing"
out="${1:?out dir}"
mkdir -p "$out"
sources=(
  "$typing/TypingDecoder.swift" "$typing/PersonalSpellings.swift" "$typing/SwipeDecoder.swift" "$typing/KeyboardLayout.swift"
  "$typing/KeyboardLayout+CommaPeriod.swift" "$typing/KeyboardPadRows.swift" "$typing/KeyboardNumberPad.swift"
  "$typing/KeyboardLanguage.swift" "$typing/KeyboardFieldKind.swift" "$typing/KeyboardFlicks.swift"
)
# The strip's metrics the layout needs sit in a UIKit view's file: take that one extension as it is.
{ echo "import CoreGraphics"; awk '/^nonisolated extension KeyboardMetrics \{/{p=1} p{print} p&&/^}/{exit}' "$typing/KeyboardStripView.swift"; } > "$out/StripMetrics.swift"
grep -q stripBarHeight "$out/StripMetrics.swift" || { echo "KeyboardStripView.swift no longer has the KeyboardMetrics extension" >&2; exit 1; }
# Swipe typing's English contractions come from autocorrect's word lists: take that extension too.
{ echo "import Foundation"; awk '/^extension AutocorrectEngine \{/{p=1} p{print} p&&/^}/{exit}' "$typing/Autocorrect/AutocorrectEngine+Dictionaries.swift"; } > "$out/Dictionaries.swift"
grep -q unambiguousFixes "$out/Dictionaries.swift" || { echo "AutocorrectEngine+Dictionaries.swift no longer has unambiguousFixes first" >&2; exit 1; }
flags=(-swift-version 6 -O -parse-as-library)
if [[ "$(uname)" != Darwin ]]; then
  for shim in CoreGraphics Darwin; do
    swiftc -swift-version 6 -O -emit-library -emit-module -module-name "$shim" -module-link-name "$shim" \
      "$here/linux/$shim.swift" -o "$out/lib$shim.so" -emit-module-path "$out/$shim.swiftmodule"
  done
  flags+=(-I "$out" -L "$out" -Xlinker -rpath -Xlinker "$out")
fi
swiftc "${flags[@]}" "${sources[@]}" "$here/Stand-ins.swift" "$out/StripMetrics.swift" "$out/Dictionaries.swift" "$here/Bench.swift" -o "$out/bench"
echo "$out/bench"
