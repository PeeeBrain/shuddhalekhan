// The benchmark's inputs: each source pinned by URL and SHA-256 with its licence, fetched once
// into the cache, and read into tokenised sentences split by a hash of their document id, so the
// same inputs always give the same train, dev and test sentences.
import { createHash } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, renameSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const cache = process.env.KEYBOARD_BENCH_CACHE ?? join(homedir(), '.cache', 'shuddhalekhan-keyboard-bench');
export const here = dirname(fileURLToPath(import.meta.url));
export const stockModel = join(here, '..', 'targets', 'transcript-keyboard', 'Typing', 'Resources', 'en.typingmodel');

type Source = { url: string; sha256: string; licence: string; note: string };

/** Fetched 2026-12-17. A file whose checksum differs is refused. */
export const sources = {
  oasst1: {
    url: 'https://huggingface.co/datasets/OpenAssistant/oasst1/resolve/main/2023-04-12_oasst_ready.messages.jsonl.gz',
    sha256: '286a6e9a5a413b3272ae9c0b5a20d327983dea1c24342ae28cb244a6da65185c',
    licence: 'Apache-2.0 (OpenAssistant/oasst1 dataset card and LICENSE)',
    note: 'English prompter (user) turns only; assistant turns are model-like prose, not typing.',
  },
  dakshina: {
    url: 'https://storage.googleapis.com/gresearch/dakshina/dakshina_dataset_v1.0.tar',
    sha256: '83530bec211893d9df429298f42e63c350c25ad56f9f5172f85edb0575ee5b03',
    licence: 'CC BY-SA 4.0 (dakshina_dataset_v1.0/README.md); a model built from it is ShareAlike',
    note: 'hi and mr: romanized sentences with their native text, romanization lexicons and native-script Wikipedia; 2 GB tar, twelve files kept.',
  },
  hexEnglish: {
    url: 'https://raw.githubusercontent.com/anomalyco/hex/f38e9fc469927ea6c742f8856004f5734ce67665/ios/HEXKeyboard/TypingModel/en.hextm',
    sha256: 'c23e9c546d620fa6d8d395b9dae72cb7825b39050fc1782b548b829729a6df30',
    licence: 'Google Books Ngram v3 counts, CC BY 3.0; SCOWL word list (Typing/NOTICE.md)',
    note: 'Hex\'s English model, which the bundled en.typingmodel must equal byte for byte.',
  },
} satisfies Record<string, Source>;

/** Hashes in 1 MiB chunks: the Dakshina archive is about 2 GB. */
function sha256(path: string) {
  const hash = createHash('sha256');
  const chunk = Buffer.alloc(1 << 20);
  const fd = openSync(path, 'r');
  try {
    for (let n; (n = readSync(fd, chunk)) > 0; ) hash.update(chunk.subarray(0, n));
  } finally {
    closeSync(fd);
  }
  return hash.digest('hex');
}

/** `name`'s file in the cache, downloaded once and checked against its SHA-256. */
export async function fetchSource(name: keyof typeof sources): Promise<string> {
  const { url, sha256: expected } = sources[name];
  const path = join(cache, name, url.split('/').pop()!);
  if (!existsSync(path)) {
    mkdirSync(dirname(path), { recursive: true });
    const curl = Bun.spawnSync(['curl', '-sSfL', '--retry', '5', '-o', `${path}.part`, url], { stdout: 'inherit', stderr: 'inherit' });
    if (!curl.success) throw new Error(`download failed: ${url}`);
    renameSync(`${path}.part`, path);
  }
  const actual = sha256(path);
  if (actual !== expected) throw new Error(`${path}: SHA-256 ${actual}, expected ${expected}`);
  return path;
}

/** Checks the bundled model is Hex's Google Books English model, unchanged. */
export async function verifyStockProvenance() {
  await fetchSource('hexEnglish');
  if (sha256(stockModel) !== sources.hexEnglish.sha256) throw new Error('bundled en.typingmodel differs from Hex\'s en.hextm');
}

/** Lowercase words as the keyboard's model spells them, a sentence broken where punctuation
 * other than an apostrophe sits between two words (no pair is counted across it). */
export function tokenize(text: string): string[][] {
  const out: string[][] = [];
  for (const clause of text.toLowerCase().replace(/[’‘]/g, "'").split(/[^a-z'\s]+|\n+/)) {
    const words = clause.split(/\s+/).map((w) => w.replace(/^'+|'+$/g, '')).filter((w) => /^[a-z]+(?:'[a-z]+)*$/.test(w));
    if (words.length) out.push(words);
  }
  return out;
}

export type Split = 'train' | 'dev' | 'test';
/** One in ten documents is test and one dev, by a hash of its id. */
export const split = (id: string): Split => {
  const bucket = createHash('sha256').update(id).digest()[0] % 10;
  return bucket === 0 ? 'test' : bucket === 1 ? 'dev' : 'train';
};

/** `fold`: which cross-fitting part a train sentence is in, by its document, so a reranker can be
 * trained on the decisions of a model that never read the sentence. */
export type Sentence = { id: string; split: Split; text: string; fold?: number };
export const folds = 4;
const fold = (id: string) => createHash('sha256').update(id).digest()[1] % folds;

/** A hash of each sentence's split and the words it gives, so the bench refuses models built
 * from another split or another tokenisation. */
export const splitFingerprint = (sentences: Sentence[]) =>
  createHash('sha256').update(sentences.map((s) => `${s.id}\t${s.split}\t${JSON.stringify(tokenize(s.text))}`).sort().join('\n')).digest('hex');

/** A hash of the romanization variants as `dakshinaVariants` reads them. */
export const variantsFingerprint = (variants: Map<string, number>) =>
  createHash('sha256').update([...variants].map(([w, c]) => `${w}\t${c}`).sort().join('\n')).digest('hex');

/**
 * `sentences` without a train or dev sentence that repeats a held-out message's words or shares
 * any run of six words with held-out text, across punctuation too, so no held-out clause of six
 * words or more sits in training; train is checked against dev the same way.
 * OpenAssistant users paste one prompt ("i want you to act as a linux terminal") into several
 * conversations, and Dakshina repeats Wikipedia sentences across its files.
 */
function withoutLeaks(sentences: Sentence[]) {
  const runs = (s: Sentence) => {
    const words = tokenize(s.text).flat();
    const out = [words.join(' ')];
    for (let i = 0; i + 6 <= words.length; i++) out.push(words.slice(i, i + 6).join(' '));
    return out;
  };
  const held = (split: Split) => new Set(sentences.filter((s) => s.split === split).flatMap(runs));
  const test = held('test'), dev = held('dev');
  return sentences.filter((s) => s.split === 'test'
    || !runs(s).some((r) => test.has(r) || (s.split === 'train' && dev.has(r))));
}

/** English user turns: reviewed, not deleted, no code blocks or links, split by conversation. */
export async function oasstTurns(): Promise<Sentence[]> {
  const path = await fetchSource('oasst1');
  const lines = new TextDecoder().decode(Bun.gunzipSync(readFileSync(path))).split('\n');
  const out: Sentence[] = [];
  for (const line of lines) {
    if (!line) continue;
    const m = JSON.parse(line) as { message_id: string; message_tree_id: string; role: string; lang: string; text: string; deleted: boolean; review_result: boolean | null };
    if (m.role !== 'prompter' || m.lang !== 'en' || m.deleted || m.review_result === false) continue;
    if (/```|https?:\/\/|<\/?[a-z]+>/.test(m.text)) continue;
    out.push({ id: m.message_id, split: split(m.message_tree_id), text: m.text, fold: fold(m.message_tree_id) });
  }
  return withoutLeaks(out);
}

/** The romanized languages the keyboard's model learns beside English, by Dakshina's codes. */
export const indic = ['hi', 'mr'] as const;
export type Indic = (typeof indic)[number];

const dakshinaRoot = () => join(cache, 'dakshina', 'x');

/** The files kept from Dakshina's tar, checked again every time they are read. */
const dakshinaFiles: Record<string, string> = {
  'hi/romanized/hi.romanized.rejoined.dev.roman.txt': '106fbc342d19587a9a7a7687e6bd8a0312669c238511618148c01b49f1c6f881',
  'hi/romanized/hi.romanized.rejoined.dev.native.txt': '01bc13b653f8ffa3ec0ddfb4cb91c22c908e4d3a40afd39d2bfe48743b57e2b1',
  'hi/romanized/hi.romanized.rejoined.test.roman.txt': 'c49ebf67a0f7fdcc69f7f421dd21f6b48491b8db5fe3ef641078d660ce6bf1e7',
  'hi/romanized/hi.romanized.rejoined.test.native.txt': '507ad672e15f0d01e44245c89980e3a8370c1c581497d15f3302a1904c20110a',
  'hi/lexicons/hi.translit.sampled.train.tsv': '4b3f872d3363a91f949dfb640acab6a968ed7d2d65829a22af662c3e99ef7803',
  'hi/native_script_wikipedia/hi.wiki-filt.train.text.shuf.txt.gz': 'd0f79390554bb901fe879c2bca46cd7b150eea16205b360c656bc94316e6dfde',
  'mr/romanized/mr.romanized.rejoined.dev.roman.txt': 'fad8a55417336df82e8b0432f2b9b7d5cf40f6ddb2e040b554828cba1b77414e',
  'mr/romanized/mr.romanized.rejoined.dev.native.txt': '439dfcf026ff53a9dae62a92446bf40a02e7b4df2cb9110ff4e653a601bffdd9',
  'mr/romanized/mr.romanized.rejoined.test.roman.txt': '5f88171c57b71b8b873516486e2554b92a7b42799707ae6fe82c5da464f87466',
  'mr/romanized/mr.romanized.rejoined.test.native.txt': '0e4ae67077d73295bdaf5c6ca2a1ff60b34d196d49b04b3a19063c10b2a849ad',
  'mr/lexicons/mr.translit.sampled.train.tsv': 'ea920a85f4324d4277b171cdf78b8afc9130a6009a9d7414ee043470f45f73f4',
  'mr/native_script_wikipedia/mr.wiki-filt.train.text.shuf.txt.gz': 'f941629357c7f92b08617cb8dd312f16b8d1b248012c7039d1e6d0150c58b3ec',
} as const;

let dakshinaTar: Promise<string> | undefined;
async function dakshinaBytes(relative: string) {
  const tar = await (dakshinaTar ??= fetchSource('dakshina'));
  const path = join(dakshinaRoot(), 'dakshina_dataset_v1.0', relative);
  if (!existsSync(path)) {
    mkdirSync(dakshinaRoot(), { recursive: true });
    const run = Bun.spawnSync(['tar', '-xf', tar, '-C', dakshinaRoot(), `dakshina_dataset_v1.0/${relative}`]);
    if (!run.success) throw new Error(`could not extract ${relative}: ${run.stderr}`);
  }
  if (sha256(path) !== dakshinaFiles[relative]) throw new Error(`${path} differs from the file in Dakshina's tar`);
  return readFileSync(path);
}
const dakshinaLines = async (relative: string) => (await dakshinaBytes(relative)).toString('utf8').split('\n').filter(Boolean);

/** Dakshina's romanized sentences (Wikipedia text, romanized by annotators). Its dev file
 * is split by line for training and tuning; its test file is only evaluated. */
export async function dakshinaSentences(lang: Indic = 'hi'): Promise<Sentence[]> {
  const dev = await dakshinaLines(`${lang}/romanized/${lang}.romanized.rejoined.dev.roman.txt`);
  const test = await dakshinaLines(`${lang}/romanized/${lang}.romanized.rejoined.test.roman.txt`);
  return withoutLeaks([
    ...dev.map((text, i) => ({ id: `dev-${i}`, split: (split(`dakshina-dev-${i}`) === 'train' ? 'train' : 'dev') as Split, text, fold: fold(`dakshina-dev-${i}`) })),
    ...test.map((text, i) => ({ id: `test-${i}`, split: 'test' as Split, text })),
  ]);
}

/** Dakshina's train lexicon: [native word, a spelling annotators wrote, how many wrote it]. */
export async function dakshinaLexicon(lang: Indic): Promise<[string, string, number][]> {
  const out: [string, string, number][] = [];
  for (const line of await dakshinaLines(`${lang}/lexicons/${lang}.translit.sampled.train.tsv`)) {
    const [native, roman, count] = line.split('\t');
    if (roman && /^[a-z]+$/i.test(roman) && Number.isFinite(Number(count))) out.push([native, roman.toLowerCase(), Number(count)]);
  }
  return out;
}

/** The lexicon's romanization variants: each spelling, with how many annotators wrote it. */
export async function dakshinaVariants(lang: Indic = 'hi'): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const [, word, count] of await dakshinaLexicon(lang)) out.set(word, (out.get(word) ?? 0) + count);
  return out;
}

/** Devanagari words by clause, broken at punctuation, digits and other scripts. */
export const nativeClauses = (text: string) =>
  text.replace(/[\u200c\u200d]/g, '').split(/[^\u0900-\u0963\u0970-\u097f\s]+/).map((c) => c.split(/\s+/).filter(Boolean)).filter((c) => c.length);

/** `sentences`' words beside their native ones, where the two have as many. */
export async function dakshinaAligned(lang: Indic, sentences: Sentence[]): Promise<[string, string][]> {
  const native = await dakshinaLines(`${lang}/romanized/${lang}.romanized.rejoined.dev.native.txt`);
  return sentences.flatMap((s) => {
    const a = nativeClauses(native[Number(s.id.slice('dev-'.length))]).flat(), b = tokenize(s.text).flat();
    return a.length === b.length ? a.map((n, i) => [n, b[i]] as [string, string]) : [];
  });
}

export type NativeCounts = { words: Map<string, number>; pairs: Map<string, number> };
/** Word and pair counts of Dakshina's native-script Wikipedia (its train part). */
export const dakshinaWikipedia = async (lang: Indic) => {
  const bytes = await dakshinaBytes(`${lang}/native_script_wikipedia/${lang}.wiki-filt.train.text.shuf.txt.gz`);
  return nativeCounts(lang, [() => new TextDecoder().decode(Bun.gunzipSync(bytes))], 3, lang === 'hi' ? 5 : 3);
};

/** Words seen `minWord` times and pairs seen `minPair` times in `texts`, without any line that
 * shares a run of six words with the native text of the dev or test sentences. */
async function nativeCounts(lang: Indic, texts: (() => string)[], minWord: number, minPair: number): Promise<NativeCounts> {
  const run = (w: string[], i: number) => w.slice(i, i + 6).join(' ');
  const held = new Set<string>();
  for (const part of ['dev', 'test'] as const) for (const line of await dakshinaLines(`${lang}/romanized/${lang}.romanized.rejoined.${part}.native.txt`)) {
    const w = nativeClauses(line).flat();
    for (let i = 0; i + 6 <= w.length; i++) held.add(run(w, i));
  }
  // Pairs are listed by word id, then sorted and counted: a map of them would take gigabytes.
  const ids = new Map<string, number>(), names: string[] = [], counts: number[] = [];
  let listed = new Float64Array(2 ** 22), n = 0;
  const stride = 2 ** 22;
  for (const read of texts) {
    const text = read();
    for (let at = 0, end = 0; at < text.length; at = end + 1) {
      end = text.indexOf('\n', at);
      if (end < 0) end = text.length;
      const clauses = nativeClauses(text.slice(at, end)), w = clauses.flat();
      if (w.some((_, i) => i + 6 <= w.length && held.has(run(w, i)))) continue;
      for (const clause of clauses) {
        let previous = -1;
        for (const word of clause) {
          let id = ids.get(word);
          if (id === undefined) { id = names.length; ids.set(word, id); names.push(word); counts.push(0); }
          counts[id]++;
          if (previous >= 0) {
            if (n === listed.length) { const more = new Float64Array(2 * n); more.set(listed); listed = more; }
            listed[n++] = previous * stride + id;
          }
          previous = id;
        }
      }
    }
  }
  if (names.length >= stride) throw new Error('too many native words for the pair key');
  const sorted = listed.subarray(0, n).sort(), pairs = new Map<string, number>();
  for (let i = 0, end = 0; i < n; i = end) {
    while (end < n && sorted[end] === sorted[i]) end++;
    if (end - i >= minPair) pairs.set(`${names[Math.floor(sorted[i] / stride)]} ${names[sorted[i] % stride]}`, end - i);
  }
  return { words: new Map(names.map((w, i) => [w, counts[i]] as const).filter(([, c]) => c >= minWord)), pairs };
}

/** Marathi web and news text, CC0: six 60 MiB stretches spread over IndicCorp v2's 14.6 GB file. */
export const indicCorp = {
  url: 'https://huggingface.co/datasets/ai4bharat/IndicCorpV2/resolve/main/data/mr.txt',
  licence: 'CC0 (IndicCorp v2 dataset card)',
  bytes: 14_553_660_884,
  stretch: 60 * 2 ** 20,
  sha256: [
    '55a3b7339e63b9a8a5ef01e9bbd980949912750ad6c2acae9899fa31ef3f3720',
    'f8939b96d414c2b75aa5522f96aefac5f8b52051e0f086fca1319cf6785316ff',
    '29e88fe877e300e2ccab1e4a813e485def007645a31665871ead858087b6eacf',
    '400a5c3dbebd9e1badb41332463cd93f8a4c142e57d5764d0a98702e97bbe59d',
    '896da22bbfcd548f8abfcf12002eef5587d700924ee1cf44ab1b30d770ab5848',
    '1e469d7678d3539b5dd302e9b4b693678723866013063c872d9ae3e4c9581df0',
  ],
};
export async function marathiWeb(): Promise<NativeCounts> {
  const { url, bytes, stretch, sha256: expected } = indicCorp;
  const step = Math.floor(bytes / expected.length);
  mkdirSync(join(cache, 'indicCorp'), { recursive: true });
  const texts = expected.map((sum, i) => {
    const path = join(cache, 'indicCorp', `mr.${i}`);
    if (!existsSync(path)) {
      const curl = Bun.spawnSync(['curl', '-sSfL', '--retry', '5', '-r', `${i * step}-${i * step + stretch - 1}`, '-o', `${path}.part`, url], { stdout: 'inherit', stderr: 'inherit' });
      if (!curl.success) throw new Error(`download failed: ${url}`);
      renameSync(`${path}.part`, path);
    }
    if (sha256(path) !== sum) throw new Error(`${path} differs from the text this was built with`);
    return () => new TextDecoder().decode(readFileSync(path));
  });
  return nativeCounts('mr', texts, 5, 5);
}

/** An authored eval set in `fixtures/`, one message a line. */
export const curated = (name: 'curated-tech' | 'curated-hinglish'): Sentence[] =>
  readFileSync(join(here, 'fixtures', `${name}.txt`), 'utf8').split('\n')
    .filter((line) => line && !line.startsWith('#'))
    .map((text, i) => ({ id: `${name}-${i}`, split: 'test', text }));
