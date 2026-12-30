#!/usr/bin/env bash
# Checks the keyboard's neural typing (Hindi and Marathi Typing) and Learn My Spellings on macOS or Linux (Swift 6).
# Usage: run.sh [replay <swipes.tsv> <out.tsv>]
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
typing="$here/../../targets/transcript-keyboard/Typing"
shims="$here/../../keyboard-bench/swift"
speech="$here/../../modules/shuddhalekhan-speech/ios"
build="$(mktemp -d "${TMPDIR:-/tmp}/neural-typing.XXXXXX")"
trap 'rm -rf -- "$build"' EXIT

flags=(-swift-version 6 -O -j 4 -parse-as-library)
if [[ "$(uname)" != Darwin ]]; then
  shim() {
    swiftc -swift-version 6 -O -emit-library -emit-module -module-name "$1" -module-link-name "$1" \
      "$shims/linux/$1.swift" -o "$build/lib$1.so" -emit-module-path "$build/$1.swiftmodule"
  }
  shim CoreGraphics & graphics=$!
  shim Darwin
  wait "$graphics"
  flags+=(-I "$build" -L "$build" -Xlinker -rpath -Xlinker "$build")
fi
# The strip's metrics live beside its UIKit view, and the benchmark's stand-ins beside its own
# AutocorrectEngine; only the rest of each is needed.
{ echo "import CoreGraphics"; awk '/^nonisolated extension KeyboardMetrics \{/{p=1} p{print} p&&/^}/{exit}' "$typing/KeyboardStripView.swift"; } > "$build/StripMetrics.swift"
awk "/^\/\/\/ Autocorrect's engine/{exit} {print}" "$shims/Stand-ins.swift" > "$build/Stand-ins.swift"
swiftc "${flags[@]}" \
  "$typing/TypingDecoder.swift" "$typing/PersonalSpellings.swift" "$typing/SpellingEvidence.swift" "$typing/SpellingLearning.swift" "$typing/KeyboardPrivateFile.swift" \
  "$speech/KeyboardSessionProtocol.swift" "$speech/DictationStyle.swift" "$typing/SwipeDecoder.swift" "$typing/SwipeNet.swift" "$typing/LetterSearch.swift" \
  "$typing/TapReranker.swift" "$typing/Autocorrect/AutocorrectEngine+Reranking.swift" \
  "$typing/KeyboardLayout.swift" "$typing/KeyboardLayout+CommaPeriod.swift" "$typing/KeyboardPadRows.swift" \
  "$typing/KeyboardNumberPad.swift" "$typing/KeyboardLanguage.swift" "$typing/KeyboardFieldKind.swift" "$typing/KeyboardFlicks.swift" \
  "$build/Stand-ins.swift" "$build/StripMetrics.swift" "$here/NeuralTypingCheck.swift" "$here/SpellingLearningCheck.swift" -o "$build/check"
if [[ "${1:-}" == replay ]]; then
  "$build/check" replay "$typing/Resources" "$2" "$3"
else
  "$build/check" "$typing/Resources" "$here/margins.tsv" "$here/swipes.tsv"
fi
