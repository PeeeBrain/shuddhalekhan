// scripts/build-ios.sh bundles this as ios/romanizer.js, so native Dictation (Romanizer.swift) writes Roman text with
// the same romanizer as the app.
import { createRomanizer } from '@shuddhalekhan/shared/romanize';
import { ROMANIZED_WORDS } from '@shuddhalekhan/shared/romanize-words';

Object.assign(globalThis, { romanize: createRomanizer(ROMANIZED_WORDS) });
