#!/usr/bin/env bash
# Builds the Apple comparison's replay against the keyboard's own sources, unchanged.
# Usage: build.sh <out-dir>; prints the binary's path. Run ../build.sh first (its Linux shims).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
typing="$here/../../../targets/transcript-keyboard/Typing"
out="${1:?out dir}"
# Nothing it is built from changed since: keep it.
if [[ -x "$out/replay" && -z "$(find "$typing" "$here/.." -name '*.swift' -newer "$out/replay" -print -quit)" ]]; then echo "$out/replay"; exit; fi
{ echo "import CoreGraphics"; awk '/^nonisolated extension KeyboardMetrics \{/{p=1} p{print} p&&/^}/{exit}' "$typing/KeyboardStripView.swift"; } > "$out/StripMetrics.swift"
awk "/^\/\/\/ Autocorrect's engine/{exit} {print}" "$here/../Stand-ins.swift" > "$out/PersonalStand-ins.swift"
flags=(-swift-version 6 -O -parse-as-library)
[[ "$(uname)" == Darwin ]] || flags+=(-I "$out" -L "$out" -Xlinker -rpath -Xlinker "$out")
swiftc "${flags[@]}" \
  "$typing/TypingDecoder.swift" "$typing/PersonalSpellings.swift" "$typing/TapReranker.swift" "$typing/Autocorrect/AutocorrectEngine+Reranking.swift" \
  "$typing/KeyboardLayout.swift" "$typing/KeyboardLayout+CommaPeriod.swift" "$typing/KeyboardPadRows.swift" "$typing/KeyboardNumberPad.swift" \
  "$typing/KeyboardLanguage.swift" "$typing/KeyboardFieldKind.swift" "$typing/KeyboardFlicks.swift" \
  "$out/PersonalStand-ins.swift" "$out/StripMetrics.swift" "$here/Replay.swift" -o "$out/replay"
echo "$out/replay"
