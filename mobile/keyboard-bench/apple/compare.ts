// Our keyboard beside Apple's on the same taps: `bun apple/compare.ts <folder>`.
//
// The folder holds, for each of mr, hi and both and each of typical and sloppy, `<kind>.<noise>.tsv`
// (taps.ts) and `<kind>.<noise>.<arm>.flags` (score.ts): none (no autocorrect), shipped, personal, apple.
// Only messages Apple's run reached are counted, for every arm.
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const folder = process.argv[2];
const flags = (name: string) => new Map(readFileSync(join(folder, name), 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t') as [string, string]));
const pct = (a: number, b: number) => (100 * a / b).toFixed(2);
const arms = ['none', 'apple', 'shipped', 'personal'] as const;
type Message = Record<(typeof arms)[number], string>;

/** Apple's wrong words per 100 less an arm's, 95% interval, resampling messages. */
function interval(messages: Message[], arm: 'shipped' | 'personal') {
  let state = 1;
  const next = () => (state = (state * 48271) % 2147483647) / 2147483647;
  const zeros = (s: string) => s.split('0').length - 1, sums = messages.map((m) => [zeros(m.apple) - zeros(m[arm]), m.apple.length]);
  const draws = Array.from({ length: 4000 }, () => {
    let less = 0, words = 0;
    for (let i = 0; i < sums.length; i++) { const [d, n] = sums[Math.floor(next() * sums.length)]; less += d; words += n; }
    return 100 * less / words;
  }).sort((a, b) => a - b);
  return `${draws[100].toFixed(2)} to ${draws[3899].toFixed(2)}`;
}

console.log('| Taps | Posts | Words | No autocorrect | Apple | Ours today | Ours, personal | Apple minus ours today (95%) | Apple minus personal (95%) | Right words broken: Apple / today / personal | Typos fixed: Apple / today / personal |\n| --- | --- | ---: | ---: | ---: | ---: | ---: | --- | --- | --- | --- |');
for (const noise of ['typical', 'sloppy']) {
  const all: Message[] = [];
  for (const kind of ['mr', 'hi', 'both', 'all']) {
    let messages: Message[] = all;
    if (kind !== 'all') {
      if (!existsSync(join(folder, `${kind}.${noise}.apple.flags`))) { console.log(`| ${noise} | ${kind} | no Apple run |`); continue; }
      const by = Object.fromEntries(arms.map((arm) => [arm, flags(`${kind}.${noise}.${arm}.flags`)]));
      messages = [...by.apple.keys()].map((id) => Object.fromEntries(arms.map((arm) => [arm, by[arm].get(id)!])) as Message);
      all.push(...messages);
    }
    if (!messages.length) continue;
    const joined = Object.fromEntries(arms.map((arm) => [arm, messages.map((m) => m[arm]).join('')])) as Message, words = joined.none.length;
    if (arms.some((arm) => joined[arm].length !== words)) throw new Error(`${kind} ${noise}: the arms scored different words`);
    const wrong = (arm: keyof Message, typed?: '0' | '1') => [...joined[arm]].filter((c, i) => c === '0' && (!typed || joined.none[i] === typed)).length;
    const clean = words - wrong('none'), slips = wrong('none'), three = ['apple', 'shipped', 'personal'] as const;
    const minus = (arm: 'shipped' | 'personal') => `${(100 * (wrong('apple') - wrong(arm)) / words).toFixed(2)} (${interval(messages, arm)})`;
    console.log(`| ${noise} | ${kind} | ${words} | ${pct(wrong('none'), words)}% | ${three.map((a) => `${pct(wrong(a), words)}%`).join(' | ')} | ${minus('shipped')} | ${minus('personal')} | ${three.map((a) => `${pct(wrong(a, '1'), clean)}%`).join(' / ')} | ${three.map((a) => `${pct(slips - wrong(a, '0'), slips)}%`).join(' / ')} |`);
  }
}
