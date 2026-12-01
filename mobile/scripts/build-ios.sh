#!/usr/bin/env bash
set -euo pipefail

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "Build the iOS IPA on macOS with Xcode." >&2
  exit 1
fi

for tool in bun pod xcodebuild swiftc node zip unzip curl openssl; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Required build tool not found: $tool" >&2
    exit 1
  fi
done

xcode_version="$(xcodebuild -version | awk '/^Xcode / { print $2 }')"
if [[ ! "$xcode_version" =~ ^([0-9]+)\.([0-9]+) ]]; then
  echo "Could not read the Xcode version: $xcode_version" >&2
  exit 1
fi
xcode_major="${BASH_REMATCH[1]}"
xcode_minor="${BASH_REMATCH[2]}"
if (( xcode_major < 26 || (xcode_major == 26 && xcode_minor < 4) )); then
  echo "Expo SDK 58 requires Xcode 26.4 or newer; found $xcode_version." >&2
  exit 1
fi

mobile_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd)"
ios_dir="$mobile_dir/ios"
speech_ios="$mobile_dir/modules/shuddhalekhan-speech/ios"
artifact_dir="$mobile_dir/build/ipa"
ipa_path="$artifact_dir/Shuddhalekhan-unsigned.ipa"
expected_bundle_id="com.shuddhalekhan.mobile"

build_dir="$(mktemp -d "${TMPDIR:-/tmp}/shuddhalekhan-ios.XXXXXX")"
trap 'rm -rf -- "$build_dir"' EXIT
archive_path="$build_dir/Shuddhalekhan.xcarchive"

# Release recovery runs this helper on older tags, which predate IndicConformer.
indic_conformer=false
[[ -f "$speech_ios/IndicConformer.swift" ]] && indic_conformer=true
if $indic_conformer; then
  # Native Dictation romanizes with the app's own TypeScript romanizer, run in JavaScriptCore.
  bun build "$mobile_dir/modules/shuddhalekhan-speech/romanizer.ts" --target browser --format iife --minify \
    --outfile "$speech_ios/romanizer.js"

  # IndicConformer runs on ONNX Runtime's C API. Microsoft's NuGet package carries the iOS xcframework; its CocoaPods
  # host no longer serves it. The framework has no module map, so Swift gets one that exposes the C API.
  ort_package="$build_dir/onnxruntime.nupkg"
  curl -fsSL --retry 3 -o "$ort_package" \
    https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/1.32.0/microsoft.ml.onnxruntime.1.32.0.nupkg
  if [[ "$(openssl dgst -sha256 -r "$ort_package" | cut -d' ' -f1)" != a9150bc2992cbbb6722070da9910e1ffa989a8bfc67bdd5bb8e745ca755641db ]]; then
    echo "ONNX Runtime package hash mismatch." >&2
    exit 1
  fi
  unzip -q -o -j "$ort_package" runtimes/ios/native/onnxruntime.xcframework.zip -d "$build_dir"
  # The framework is linked statically, so its license and third-party notices ship in the app bundle.
  unzip -p "$ort_package" LICENSE > "$speech_ios/ONNXRuntime-LICENSE.txt"
  unzip -p "$ort_package" ThirdPartyNotices.txt > "$speech_ios/ONNXRuntime-ThirdPartyNotices.txt"
  rm -rf "$speech_ios/onnxruntime.xcframework"
  unzip -q "$build_dir/onnxruntime.xcframework.zip" -d "$speech_ios"
  for framework in "$speech_ios"/onnxruntime.xcframework/*/onnxruntime.framework; do
    mkdir -p "$framework/Modules"
    printf '%s\n' 'framework module onnxruntime {' '  header "onnxruntime_c_api.h"' '  header "onnxruntime_error_code.h"' \
      '  header "onnxruntime_ep_c_api.h"' '  export *' '}' > "$framework/Modules/module.modulemap"
  done
fi

cd "$mobile_dir"
bunx expo prebuild --platform ios --no-install
cd "$ios_dir"
pod install

workspace="$(find "$ios_dir" -maxdepth 1 -type d -name '*.xcworkspace' -print -quit)"
if [[ -z "$workspace" ]]; then
  echo "Expo prebuild did not create an Xcode workspace." >&2
  exit 1
fi

scheme="$(xcodebuild -list -json -workspace "$workspace" | node -e '
  let input = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", chunk => { input += chunk; });
  process.stdin.on("end", () => {
    const details = JSON.parse(input);
    const schemes = details.workspace?.schemes ?? details.project?.schemes ?? [];
    const appScheme = "Shuddhalekhan";
    if (!schemes.includes(appScheme)) {
      throw new Error(`Expected app scheme ${appScheme}; found: ${schemes.join(", ")}`);
    }
    process.stdout.write(appScheme);
  });
')"

swiftc -swift-version 6 -emit-library -emit-module -module-name UIKit \
  "$mobile_dir/native-checks/activity-publication/UIKit.swift" \
  -emit-module-path "$build_dir/UIKit.swiftmodule" -o "$build_dir/libUIKit.dylib"
swiftc -swift-version 6 -I "$build_dir" -L "$build_dir" -lUIKit \
  -Xlinker -rpath -Xlinker "$build_dir" \
  "$mobile_dir/modules/shuddhalekhan-agent-activity/ios/ActivityPublication.swift" \
  "$mobile_dir/native-checks/activity-publication/ActivityPublicationCheck.swift" \
  -o "$build_dir/check-activity-publication"
"$build_dir/check-activity-publication"

swiftc -swift-version 6 \
  "$mobile_dir/modules/shuddhalekhan-agent-activity/ios/AgentRunRecord.swift" \
  "$mobile_dir/native-checks/AgentRunCheck.swift" \
  -o "$build_dir/check-agent-run"
"$build_dir/check-agent-run"
swiftc \
  "$speech_ios/DictationStyle.swift" \
  "$mobile_dir/targets/transcript-keyboard/KeyboardSessionProtocol.swift" \
  "$mobile_dir/native-checks/KeyboardSessionCheck.swift" \
  -o "$build_dir/check-keyboard-session"
"$build_dir/check-keyboard-session"
swiftc -swift-version 6 \
  "$speech_ios/DictationStyle.swift" \
  "$speech_ios/DictationPreferences.swift" \
  "$speech_ios/DictationFormatter.swift" \
  "$speech_ios/DictationCleanupGuard.swift" \
  "$speech_ios/KeyboardInsertion.swift" \
  "$speech_ios/MicrophoneOwnership.swift" \
  "$speech_ios/ControlDictationLaunch.swift" \
  "$mobile_dir/native-checks/DictationCheck.swift" \
  -o "$build_dir/check-dictation"
"$build_dir/check-dictation"
swiftc -swift-version 6 \
  "$mobile_dir/targets/transcript-keyboard/Typing/DictationUndo.swift" \
  "$mobile_dir/native-checks/DictationUndoCheck.swift" \
  -o "$build_dir/check-dictation-undo"
"$build_dir/check-dictation-undo"
swiftc -swift-version 6 \
  "$mobile_dir/modules/shuddhalekhan-speech/ios/RecordingCue.swift" \
  "$mobile_dir/native-checks/RecordingCueCheck.swift" \
  -o "$build_dir/check-recording-cues"
"$build_dir/check-recording-cues"
swiftc -swift-version 6 \
  "$mobile_dir/modules/shuddhalekhan-speech/ios/KeyboardUtteranceSink.swift" \
  "$mobile_dir/native-checks/KeyboardUtteranceCheck.swift" \
  -o "$build_dir/check-recording-window"
"$build_dir/check-recording-window"
swiftc -swift-version 6 \
  "$mobile_dir/modules/shuddhalekhan-speech/ios/SpeechWorkQueue.swift" \
  "$mobile_dir/modules/shuddhalekhan-speech/ios/TemporaryAudioStore.swift" \
  "$mobile_dir/native-checks/SpeechWorkCheck.swift" \
  -o "$build_dir/check-speech-work"
"$build_dir/check-speech-work"
swiftc -swift-version 6 \
  "$speech_ios/DictationStyle.swift" \
  "$mobile_dir/targets/transcript-keyboard/KeyboardSessionProtocol.swift" \
  "$mobile_dir/targets/transcript-keyboard/KeyboardSessionChannel.swift" \
  "$mobile_dir/modules/shuddhalekhan-speech/ios/KeyboardSessionServer.swift" \
  "$mobile_dir/native-checks/KeyboardBridgeCheck.swift" \
  -o "$build_dir/check-keyboard-bridge"
"$build_dir/check-keyboard-bridge"
# Compile the real listener owner against controlled callbacks; keep transport coverage on Network.framework above.
swiftc -swift-version 6 -emit-library -emit-module -module-name Network \
  "$mobile_dir/native-checks/listener/Network.swift" \
  -emit-module-path "$build_dir/Network.swiftmodule" -o "$build_dir/libNetwork.dylib"
swiftc -swift-version 6 -I "$build_dir" -L "$build_dir" -lNetwork \
  -Xlinker -rpath -Xlinker "$build_dir" \
  "$speech_ios/DictationStyle.swift" \
  "$mobile_dir/targets/transcript-keyboard/KeyboardSessionProtocol.swift" \
  "$mobile_dir/modules/shuddhalekhan-speech/ios/KeyboardSessionServer.swift" \
  "$mobile_dir/native-checks/listener/ListenerStartupCheck.swift" \
  -o "$build_dir/check-listener-startup"
"$build_dir/check-listener-startup"
local_speech=()
$indic_conformer && local_speech=("$speech_ios/LocalSpeech.swift")
swiftc \
  "$mobile_dir/modules/shuddhalekhan-speech/ios/ParakeetConfiguration.swift" \
  ${local_speech[@]+"${local_speech[@]}"} \
  "$mobile_dir/native-checks/ParakeetConfigurationCheck.swift" \
  -o "$build_dir/check-parakeet-configuration"
"$build_dir/check-parakeet-configuration"
if $indic_conformer; then
  swiftc -swift-version 6 \
    "$speech_ios/IndicConformerFeatures.swift" \
    "$mobile_dir/native-checks/IndicConformerFeaturesCheck.swift" \
    -o "$build_dir/check-indicconformer-features"
  "$build_dir/check-indicconformer-features"
fi
# A throwaway PKCS#8 key, like a Google service-account export; OpenSSL produces the reference RS256 signature.
openssl genpkey -algorithm RSA -pkeyopt rsa_keygen_bits:2048 -out "$build_dir/google-check.pem" 2>/dev/null
jwt_input="eyJhbGciOiJSUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJjaGVja0BleGFtcGxlLmNvbSJ9"
jwt_expected="$(printf '%s' "$jwt_input" | openssl dgst -sha256 -sign "$build_dir/google-check.pem" | base64 | tr -d '\n=' | tr '+/' '-_')"
swiftc \
  "$mobile_dir/modules/shuddhalekhan-speech/ios/GoogleJwt.swift" \
  "$mobile_dir/native-checks/GoogleJwtCheck.swift" \
  -o "$build_dir/check-google-jwt"
"$build_dir/check-google-jwt" "$build_dir/google-check.pem" "$jwt_input" "$jwt_expected"

xcodebuild \
  -workspace "$workspace" \
  -scheme "$scheme" \
  -configuration Release \
  -sdk iphoneos \
  -destination 'generic/platform=iOS' \
  -archivePath "$archive_path" \
  -derivedDataPath "$build_dir/DerivedData" \
  archive \
  CODE_SIGNING_ALLOWED=NO \
  CODE_SIGNING_REQUIRED=NO \
  CODE_SIGN_IDENTITY=""

shopt -s nullglob
app_bundles=("$archive_path"/Products/Applications/*.app)
if [[ ${#app_bundles[@]} -ne 1 ]]; then
  echo "Expected one app bundle in the Xcode archive; found ${#app_bundles[@]}." >&2
  exit 1
fi
app_bundle="${app_bundles[0]}"
info_plist="$app_bundle/Info.plist"

bundle_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$info_plist")"
if [[ "$bundle_id" != "$expected_bundle_id" ]]; then
  echo "Unexpected app bundle identifier: $bundle_id" >&2
  exit 1
fi

executable_name="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$info_plist")"
if [[ ! -x "$app_bundle/$executable_name" ]]; then
  echo "Release app bundle is missing its executable: $executable_name" >&2
  exit 1
fi

if [[ ! -s "$app_bundle/main.jsbundle" ]]; then
  echo "Release app bundle is missing the embedded main.jsbundle." >&2
  exit 1
fi

/usr/libexec/PlistBuddy -c 'Print :NSMicrophoneUsageDescription' "$info_plist" >/dev/null
/usr/libexec/PlistBuddy -c 'Print :NSLocalNetworkUsageDescription' "$info_plist" >/dev/null
# Keyboard sessions keep recording while another app is in front.
if ! /usr/libexec/PlistBuddy -c 'Print :UIBackgroundModes' "$info_plist" | grep -qx '[[:space:]]*audio'; then
  echo "The app is missing the audio background mode that keyboard sessions need." >&2
  exit 1
fi

extension_bundles=("$app_bundle"/PlugIns/*.appex)
if [[ ${#extension_bundles[@]} -ne 2 ]]; then
  echo "Expected the dictation keyboard and agent activity; found ${#extension_bundles[@]} extensions." >&2
  exit 1
fi
keyboard_found=false
activity_found=false
for extension in "${extension_bundles[@]}"; do
  extension_plist="$extension/Info.plist"
  extension_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$extension_plist")"
  extension_type="$(/usr/libexec/PlistBuddy -c 'Print :NSExtension:NSExtensionPointIdentifier' "$extension_plist")"
  if [[ "$extension_id" == "$expected_bundle_id.transcript-keyboard" && "$extension_type" == "com.apple.keyboard-service" ]]; then
    keyboard_found=true
  elif [[ "$extension_id" == "$expected_bundle_id.agent-activity" && "$extension_type" == "com.apple.widgetkit-extension" ]]; then
    activity_found=true
  else
    echo "Unexpected embedded extension: $extension_id ($extension_type)." >&2
    exit 1
  fi
done
if [[ "$keyboard_found" != true || "$activity_found" != true ]]; then
  echo "A required iOS extension is missing." >&2
  exit 1
fi
if [[ "$(/usr/libexec/PlistBuddy -c 'Print :NSSupportsLiveActivities' "$info_plist")" != true ]]; then
  echo "The app is missing Live Activity support." >&2
  exit 1
fi
if [[ "$(/usr/libexec/PlistBuddy -c 'Print :BGTaskSchedulerPermittedIdentifiers:0' "$info_plist")" != "$expected_bundle_id.agent.*" ]]; then
  echo "The app is missing the continued-processing task identifier." >&2
  exit 1
fi

package_dir="$build_dir/package"
mkdir -p "$package_dir/Payload" "$artifact_dir"
ditto "$app_bundle" "$package_dir/Payload/$(basename "$app_bundle")"
(
  cd "$package_dir"
  zip -0 -X -y -r "$build_dir/Shuddhalekhan-unsigned.ipa" Payload
)
mv "$build_dir/Shuddhalekhan-unsigned.ipa" "$ipa_path"

if [[ ! -s "$ipa_path" ]]; then
  echo "IPA packaging failed." >&2
  exit 1
fi

echo "Created unsigned IPA at $ipa_path. Sideloadly must sign it before installation."
