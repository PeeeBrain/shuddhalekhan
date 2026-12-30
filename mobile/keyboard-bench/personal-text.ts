// The messages of simulated people for `personal.ts`: real romanized Marathi-English and
// Hindi-English social posts (L3Cube's MeLID and HingLID), each person's Marathi and Hindi words
// respelled one consistent way. The posts have no authors, so the spelling is simulated: a person
// draws each word's spelling once from the ways the posts and Dakshina's annotators write it.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cache, dakshinaLexicon, dakshinaWikipedia, type Indic } from './data';
import { speller, train } from './spell';

const l3cube = 'https://raw.githubusercontent.com/l3cube-pune';
/** Evaluation only: CC BY-NC-SA 4.0, so never committed and never trained on. Fetched 2026-12-22. */
const posts = {
  mr: { url: `${l3cube}/MarathiNLP/main/MeEval/L3Cube-MeLID/lid_all.csv`, sha256: 'f9b3c9f63fc217e902027fc89d6b2b2d6f7368fd0232b993503668a266d16eb8' },
  hi: { url: `${l3cube}/code-mixed-nlp/main/L3Cube-HingLID/all.txt`, sha256: '76b83c91a679604fbec5753af1da8f2dfcf51db39c26fed68ce81eccaedaf58f' },
} satisfies Record<Indic, object>;

type Token = { word: string; indic: boolean };
function read(lang: Indic): Token[][] {
  const { url, sha256 } = posts[lang], path = join(cache, 'l3cube', `${lang}.${sha256.slice(0, 8)}`);
  if (!existsSync(path)) {
    mkdirSync(join(cache, 'l3cube'), { recursive: true });
    const curl = Bun.spawnSync(['curl', '-sSfL', '--retry', '5', '-o', `${path}.part`, url], { stderr: 'inherit' });
    if (!curl.success) throw new Error(`download failed: ${url}`);
    renameSync(`${path}.part`, path);
  }
  const bytes = readFileSync(path);
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) throw new Error(`${path} differs from the file this was measured with`);
  const lines = bytes.toString('utf8').split(/\r?\n/), groups = new Map<string, Token[]>();
  let group = 0;
  for (const line of lang === 'mr' ? lines.slice(1) : lines) {
    if (!line.trim()) { group++; continue; }
    const f = line.split(lang === 'mr' ? ',' : '\t'), [id, word, label] = lang === 'mr' ? f : [String(group), f[0], f[1]];
    if (!groups.has(id)) groups.set(id, []);
    // "hahahaha", "sooo" and digits are not words anyone spells one way.
    if (/^[a-z]+$/i.test(word) && !/(.)\1\1|(..)\2\2/i.test(word)) groups.get(id)!.push({ word: word.toLowerCase(), indic: label === (lang === 'mr' ? 'MAR' : 'HI') });
  }
  const seen = new Set<string>();
  return [...groups.values()].filter((m) => {
    const key = m.map((t) => t.word).join(' ');
    if (m.length < 4 || m.length > 40 || 2 * m.filter((t) => t.indic).length < m.length || seen.has(key)) return false;
    return !!seen.add(key);
  });
}

const unit = (key: string) => (createHash('sha256').update(key).digest().readUInt32LE(0) + 0.5) / 2 ** 32;

/** Each romanized word's likeliest native word, and the ways that one is written. */
async function variants(lang: Indic, messages: Token[][]) {
  const lexicon = await dakshinaLexicon(lang), spell = speller(train(lexicon)), native = await dakshinaWikipedia(lang);
  const best = new Map<string, [string, number]>(), votes = new Map<string, Map<string, number>>();
  const vote = (n: string, r: string, k: number) => { if (!votes.has(n)) votes.set(n, new Map()); const m = votes.get(n)!; m.set(r, (m.get(r) ?? 0) + k); };
  const offer = (r: string, n: string, score: number) => { if (score > (best.get(r)?.[1] ?? 0)) best.set(r, [n, score]); };
  const common = [...native.words].sort((a, b) => b[1] - a[1]).slice(0, 40_000);
  for (const [n, count] of common) for (const [r, p] of spell(n)) offer(r, n, count * p);
  for (const [n, r, k] of lexicon) { offer(r, n, (native.words.get(n) ?? 1) * k / 4); vote(n, r, k); }
  for (const m of messages) for (const t of m) if (t.indic && best.has(t.word)) vote(best.get(t.word)![0], t.word, 1);
  return { best, votes };
}

/** One in ten times a person writes a word some other way. */
const slip = 0.1;
export type Message = { person: string; split: 'dev' | 'test'; words: string[] };
/** `people` of each kind ("mr", "hi" and "both", who switches between messages), a third for tuning, whose
 * posts nobody measured shares. `respell` false keeps every post as its own author wrote it. */
export async function streams(people: number, messages: number, respell: boolean): Promise<Message[]> {
  const path = join(cache, `personal-${people}-${messages}-${respell}.json`);
  if (existsSync(path)) return JSON.parse(readFileSync(path, 'utf8'));
  const all = { mr: read('mr'), hi: read('hi') };
  const none = { best: new Map<string, [string, number]>(), votes: new Map<string, Map<string, number>>() };
  const ways = respell ? { mr: await variants('mr', all.mr), hi: await variants('hi', all.hi) } : { mr: none, hi: none };
  const out: Message[] = [];
  for (const kind of ['mr', 'hi', 'both'] as const) for (let i = 0; i < people; i++) {
    const person = `${kind}-${i}`, split = i < people / 3 ? 'dev' as const : 'test' as const, chosen = new Map<string, string>();
    const draw = (m: Map<string, number>, key: string) => [...m].map(([r, k]) => [r, Math.log(k) - Math.log(-Math.log(unit(`${key}/${r}`)))] as const).sort((a, b) => b[1] - a[1])[0][0];
    const pools = Object.fromEntries((['mr', 'hi'] as const).map((lang) => [lang, all[lang]
      .filter((_, at) => (unit(`split/${lang}/${at}`) < 1 / 3) === (split === 'dev'))
      .map((m, at) => [m, unit(`${person}/${lang}/${at}`)] as const).sort((a, b) => a[1] - b[1]).slice(0, messages).map(([m]) => m)])) as Record<Indic, Token[][]>;
    for (let at = 0; at < messages; at++) {
      const lang: Indic = kind === 'both' ? (unit(`${person}/turn/${at}`) < 0.5 ? 'mr' : 'hi') : kind, { best, votes } = ways[lang];
      out.push({ person, split, words: pools[lang][at].map(({ word, indic }, pos) => {
        const known = indic && respell && word.length > 1 ? best.get(word)?.[0] : undefined;
        if (!known) return word;
        const key = `${lang}/${known}`;
        if (!chosen.has(key)) chosen.set(key, draw(votes.get(known)!, `${person}/${key}`));
        return unit(`${person}/${at}/${pos}/slip`) < slip ? draw(votes.get(known)!, `${person}/${at}/${pos}`) : chosen.get(key)!;
      }) });
    }
  }
  writeFileSync(path, JSON.stringify(out));
  return out;
}
