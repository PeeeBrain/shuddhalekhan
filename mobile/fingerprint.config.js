// Native Dictation runs a copy of the romanizer bundled into the IPA (scripts/build-ios.sh), so a romanizer change
// needs a new build, not an OTA update.
/** @type {import('@expo/fingerprint').Config} */
module.exports = {
  extraSources: ['modules/shuddhalekhan-speech/romanizer.ts', '../packages/shared/src/romanize.ts', '../packages/shared/src/romanize-words.ts']
    .map((filePath) => ({ type: 'file', filePath, reasons: ['romanizer bundled into the IPA'] })),
};
