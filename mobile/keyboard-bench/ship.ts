// Puts the multilingual model and its tap reranker in the keyboard: copies the word list to
// `Typing/Resources`, packs the reranker (its net, letter costs and language table) beside it as
// `TapReranker.swift` maps it, and writes the scores `native-checks/neural-typing` holds that
// Swift code to.
//
//     bun mobile/keyboard-bench/build.ts && bun mobile/keyboard-bench/train.ts && bun mobile/keyboard-bench/ship.ts
import { copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { out } from './build';
import { here } from './data';
import { inputCount, score, spellingCosts, type Word } from './rerank';
import { loadModel, loadReranker } from './train';

const resources = join(here, '..', 'targets', 'transcript-keyboard', 'Typing', 'Resources');
const { model, read } = loadModel('multilingual'), { threshold, tap } = loadReranker();
const languages = readFileSync(join(out, 'multilingual.languages'));

const head = new DataView(new ArrayBuffer(28));
[0x5254_4853, 1, model.words.length, model.pairWords.length, tap.hidden, inputCount].forEach((n, i) => head.setUint32(4 * i, n, true));
head.setFloat32(24, threshold, true);
const spelling = spellingCosts(model);
writeFileSync(join(resources, 'multilingual.reranker'), Buffer.concat([new Uint8Array(head.buffer), new Uint8Array(tap.weights.buffer), new Uint8Array(spelling.buffer), languages]));
copyFileSync(join(out, 'multilingual.typingmodel'), join(resources, 'multilingual.typingmodel'));

/** Typed letters among the words before them, with readings and costs like the decoder's. */
const cases: Omit<Word, 'pos'>[] = [
  { words: ['main', 'ghar', 'ja'], typed: 'rhaa', valid: false, candidates: [['rhaa', 34], ['raha', 17], ['rha', 21]] },
  { words: ['aaj', 'mi', 'ghari'], typed: 'jatp', valid: false, candidates: [['jatp', 35], ['jato', 18.5], ['jata', 24]] },
  { words: ['i', 'will', 'see'], typed: 'yoi', valid: false, candidates: [['yoi', 36], ['you', 8], ['toi', 27]] },
  { words: ['see'], typed: 'ofthe', valid: false, candidates: [['ofthe', 33], ['of the', 14], ['ofte', 29]] },
  { words: ['please', 'call', 'qzxv'], typed: 'form', valid: true, candidates: [['form', 13], ['from', 12.5], ['firm', 20]] },
  { words: [], typed: 'nahi', valid: true, candidates: [['nahi', 14], ['nhi', 13.5]] },
  { words: ['tumhi', 'kay', 'kela', 'mag', 'tula'], typed: 'kasw', valid: false, candidates: [['kasw', 35], ['kase', 15], ['kasa', 16], ['laser', 30]] },
];
const y = new Float32Array(4);
const lines = cases.map((c) => {
  const word: Word = { ...c, words: [...c.words, c.typed!], pos: c.words.length };
  score(tap, read(word), word.candidates.length, y);
  const readings = c.candidates.slice(1).map(([text, cost], i) => `${text},${cost},${(y[i + 1] - y[0]).toFixed(4)}`);
  return [c.words.join(' '), c.typed, c.valid ? 1 : 0, c.candidates[0][1], readings.join('|')].join('\t');
});
writeFileSync(join(here, '..', 'native-checks', 'neural-typing', 'margins.tsv'), `${lines.join('\n')}\n`);
