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
    note: 'hi/romanized rejoined sentences and hi/lexicons romanization variants; 2 GB tar, three files kept.',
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

export type Sentence = { id: string; split: Split; text: string };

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
    out.push({ id: m.message_id, split: split(m.message_tree_id), text: m.text });
  }
  return withoutLeaks(out);
}

const dakshinaDir = () => join(cache, 'dakshina', 'x', 'dakshina_dataset_v1.0', 'hi');

/** The three files kept from Dakshina's tar, checked again every time they are read. */
const dakshinaFiles = {
  'romanized/hi.romanized.rejoined.dev.roman.txt': '106fbc342d19587a9a7a7687e6bd8a0312669c238511618148c01b49f1c6f881',
  'romanized/hi.romanized.rejoined.test.roman.txt': 'c49ebf67a0f7fdcc69f7f421dd21f6b48491b8db5fe3ef641078d660ce6bf1e7',
  'lexicons/hi.translit.sampled.train.tsv': '4b3f872d3363a91f949dfb640acab6a968ed7d2d65829a22af662c3e99ef7803',
};

async function dakshinaFile(relative: keyof typeof dakshinaFiles) {
  const tar = await fetchSource('dakshina');
  const path = join(dakshinaDir(), relative);
  if (!existsSync(path)) {
    mkdirSync(join(cache, 'dakshina', 'x'), { recursive: true });
    const run = Bun.spawnSync(['tar', '-xf', tar, '-C', join(cache, 'dakshina', 'x'), `dakshina_dataset_v1.0/hi/${relative}`]);
    if (!run.success) throw new Error(`could not extract ${relative}: ${run.stderr}`);
  }
  if (sha256(path) !== dakshinaFiles[relative]) throw new Error(`${path} differs from the file in Dakshina's tar`);
  return readFileSync(path, 'utf8');
}

/** Dakshina's romanized Hindi sentences (Wikipedia text, romanized by annotators). Its dev file
 * is split by line for training and tuning; its test file is only evaluated. */
export async function dakshinaSentences(): Promise<Sentence[]> {
  const dev = (await dakshinaFile('romanized/hi.romanized.rejoined.dev.roman.txt')).split('\n').filter(Boolean);
  const test = (await dakshinaFile('romanized/hi.romanized.rejoined.test.roman.txt')).split('\n').filter(Boolean);
  return withoutLeaks([
    ...dev.map((text, i) => ({ id: `dev-${i}`, split: (split(`dakshina-dev-${i}`) === 'train' ? 'train' : 'dev') as Split, text })),
    ...test.map((text, i) => ({ id: `test-${i}`, split: 'test' as Split, text })),
  ]);
}

/** Dakshina's romanization variants (train lexicon): each spelling annotators wrote, with how
 * many of them wrote it. */
export async function dakshinaVariants(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (const line of (await dakshinaFile('lexicons/hi.translit.sampled.train.tsv')).split('\n')) {
    const [, roman, count] = line.split('\t');
    if (!roman || !/^[a-z]+$/i.test(roman) || !Number.isFinite(Number(count))) continue;
    const word = roman.toLowerCase();
    out.set(word, (out.get(word) ?? 0) + Number(count));
  }
  return out;
}

/** An authored eval set in `fixtures/`, one message a line. */
export const curated = (name: 'curated-tech' | 'curated-hinglish'): Sentence[] =>
  readFileSync(join(here, 'fixtures', `${name}.txt`), 'utf8').split('\n')
    .filter((line) => line && !line.startsWith('#'))
    .map((text, i) => ({ id: `${name}-${i}`, split: 'test', text }));
