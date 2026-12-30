// Measures learning how you spell (`Typing/PersonalSpellings.swift`) on Marathi and Hindi chat:
//
//     bun mobile/keyboard-bench/personal.ts [dev|test] [spelled|posts] [arm...]
//
// The same simulated people type the same taps on today's keyboard ("off") and with each arm's
// settings. `dev` chooses the settings; `test` is only scored. "spelled" gives each person one way
// of spelling; "posts" keeps every post's own spelling, so nobody is consistent.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { join } from 'node:path';
import { cache, here } from './data';
import { streams } from './personal-text';

/** What ships: `PersonalSpellings.Parameters`' defaults. */
const shipped = 'prior=3000,discount=0.5';
const [split = 'test', text = 'spelled', ...given] = process.argv.slice(2);
const arms = ['off', ...(given.length ? given : [shipped])];
const out = join(cache, 'personal');
mkdirSync(out, { recursive: true });
if (process.platform !== 'darwin') for (const f of ['libCoreGraphics.so', 'libDarwin.so', 'CoreGraphics.swiftmodule', 'Darwin.swiftmodule']) await Bun.write(join(out, f), Bun.file(join(cache, 'out', 'swift', f)));
const built = Bun.spawnSync([join(here, 'swift', 'personal', 'build.sh'), out], { stderr: 'pipe' });
if (!built.success) throw new Error(built.stderr.toString());

type Tally = { words: number; wrong: number; clean: number; broken: number; mistyped: number; fixed: number; unknown: number; unknownWrong: number };
type Line = { person: string; arm: string; phases: Tally[]; p50us: number; p95us: number };
const people = Map.groupBy((await streams(12, 400, text === 'spelled')).filter((m) => m.split === split), (m) => m.person);
const jobs = [...people].flatMap(([person, messages]) => {
  const file = join(out, `${text}.${person}.tsv`);
  writeFileSync(file, messages.filter((m) => m.words.length).map((m) => `${person}\t${m.words.join(' ')}\n`).join(''));
  return ['typical', 'sloppy'].flatMap((noise) => arms.map((arm, i) => ({ noise, arm, log: join(out, `${split}.${text}.${person}.${noise}.${i}.jsonl`), file })));
});
// The longest streams first, so no core waits on one at the end.
jobs.sort((a, b) => Bun.file(a.file).size - Bun.file(b.file).size);
const lines: Record<string, Line[]> = { typical: [], sloppy: [] };
await Promise.all(Array.from({ length: Math.max(1, cpus().length - 2) }, async () => {
  for (let job; (job = jobs.pop()); ) {
    const run = Bun.spawn([join(out, 'personal'), join(here, '..', 'targets', 'transcript-keyboard', 'Typing', 'Resources'), job.file, job.noise, job.log, job.arm], { stderr: 'inherit', env: { ...process.env, SWIFT_DETERMINISTIC_HASHING: '1' } });
    if (await run.exited) throw new Error(`the replay failed on ${job.file}`);
    lines[job.noise].push(JSON.parse(readFileSync(job.log, 'utf8')));
  }
}));

const fields = ['words', 'wrong', 'clean', 'broken', 'mistyped', 'fixed', 'unknown', 'unknownWrong'] as const;
const add = (ts: Tally[]) => Object.fromEntries(fields.map((k) => [k, ts.reduce((n, t) => n + t[k], 0)])) as Tally;
const pct = (a: number, b: number) => (100 * a / b).toFixed(2);
/** 95% interval of the words saved per 100, resampling people. */
function interval(pairs: [Tally, Tally][]) {
  let state = 1;
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const saved = Array.from({ length: 4000 }, () => {
    const s = pairs.map(() => pairs[Math.floor(next() * pairs.length)]), a = add(s.map((p) => p[0])), b = add(s.map((p) => p[1]));
    return 100 * (a.wrong / a.words - b.wrong / b.words);
  }).sort((a, b) => a - b);
  return `${saved[100].toFixed(2)} to ${saved[3899].toFixed(2)}`;
}
console.log(`${split} people, ${text}\n\n| Taps | Writes in | Words typed | Arm | Words | Wrong % | Saved per 100 (95%) | Rewrote a right word % | Fixed a typo % | Wrong %, words the list lacks | p50/p95 ms |\n| --- | --- | --- | --- | ---: | ---: | --- | ---: | ---: | ---: | --- |`);
for (const noise of ['typical', 'sloppy']) for (const kind of ['mr', 'hi', 'both', 'all']) for (const [label, phases] of [['all', [0, 1, 2]], ...(kind === 'all' ? [['first 500', [0]], ['500-2,000', [1]], ['after 2,000', [2]]] : [])] as [string, number[]][]) for (const arm of arms) {
  const of = (a: string) => lines[noise].filter((l) => l.arm === a && (kind === 'all' || l.person.startsWith(`${kind}-`))).sort((a, b) => a.person.localeCompare(b.person));
  const tally = (l: Line) => add(phases.map((p) => l.phases[p])), mine = of(arm), t = add(mine.map(tally)), off = of('off').map(tally);
  const median = (k: 'p50us' | 'p95us') => (mine.map((l) => l[k]).sort((a, b) => a - b)[mine.length >> 1] / 1000).toFixed(2);
  const o = add(off), saved = arm === 'off' ? '' : `${(100 * (o.wrong / o.words - t.wrong / t.words)).toFixed(2)} (${interval(off.map((x, i) => [x, tally(mine[i])]))})`;
  console.log(`| ${noise} | ${kind} | ${label} | ${arm} | ${t.words} | ${pct(t.wrong, t.words)} | ${saved} | ${pct(t.broken, t.clean)} | ${pct(t.fixed, t.mistyped)} | ${pct(t.unknownWrong, t.unknown)} | ${median('p50us')}/${median('p95us')} |`);
}
