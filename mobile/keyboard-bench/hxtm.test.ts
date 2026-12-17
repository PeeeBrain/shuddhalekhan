// Protects the benchmark's models being ones the keyboard's decoder maps: a writer that lays out
// a section wrongly (padding, row offsets, word order) makes `TypingDecoderModel` refuse the file
// or read the wrong costs, and every result built on it is meaningless.
import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { stockModel } from './data';
import { build, costByte, lmCost, read, wordIndex, write } from './hxtm';

test('rewrites the bundled English model byte for byte', () => {
  const bytes = new Uint8Array(readFileSync(stockModel));
  expect(Buffer.compare(write(read(bytes)), bytes)).toBe(0);
});

test('a built model reads back with its pair costs and the decoder backoff', () => {
  const words = new Map([['hai', 0.4], ['kya', 0.3], ["don't", 0.2], ['tum', 0.1]]);
  const model = read(write(build('en', words, new Map([['kya hai', 0.6], ['tum kya', 0.01]]))));
  const index = wordIndex(model);
  expect(model.words).toEqual(["don't", 'hai', 'kya', 'tum']);
  expect(lmCost(model, index, 'hai', 'kya')).toBe(costByte(0.6) / 8);
  // A pair no likelier than the backoff tells nothing and is dropped; the backoff stands in.
  expect(lmCost(model, index, 'kya', 'tum')).toBe(0.92 + costByte(0.3) / 8);
});
