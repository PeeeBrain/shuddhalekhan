// The messages and taps both keyboards get: `bun taps.ts <mr|hi|both> <typical|sloppy> <words> <out.tsv>`.
//
// Real posts of `personal-text.ts`' held-out people, each post once, spelled as its author did. A line is
// the message's number, its words, and for each word its taps as offsets from the meant key's centre,
// in key pitches, so each keyboard is tapped at the same places on its own keys.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { streams } from '../personal-text';

const [kind, noise, words, out] = process.argv.slice(2);
const spread = noise === 'sloppy' ? [0.3, 0.27] : [0.2, 0.18];
const people = Map.groupBy((await streams(12, 400, false)).filter((m) => m.split === 'test' && m.person.startsWith(`${kind}-`)), (m) => m.person);
const seen = new Set<string>(), lines: string[] = [];
let count = 0;
for (let at = 0; at < 400 && count < Number(words); at++) for (const messages of people.values()) {
  const message = messages[at].words, text = message.join(' ');
  if (seen.has(text) || count >= Number(words)) continue;
  seen.add(text);
  count += message.length;
  const digest = (key: string) => createHash('sha256').update(`${noise}/${text}/${key}`).digest();
  const taps = message.map((word, pos) => [...word].map((letter, i) => {
    const d = digest(`${pos}/${i}`), unit = (o: number) => (d.readUInt32LE(o) + 0.5) / 2 ** 32;
    const r = Math.sqrt(-2 * Math.log(unit(0))), a = 2 * Math.PI * unit(4);
    let x = r * Math.cos(a) * spread[0], y = r * Math.sin(a) * spread[1];
    // Kept on the letters: a tap on space, shift or delete would test the layouts, not autocorrect.
    if ('qwertyuiop'.includes(letter)) y = Math.max(y, -0.45);
    if ('zxcvbnm'.includes(letter)) y = Math.min(y, 0.45);
    if ('qz'.includes(letter)) x = Math.max(x, -0.55);
    if ('pm'.includes(letter)) x = Math.min(x, 0.55);
    return `${x.toFixed(4)},${y.toFixed(4)}`;
  }).join(';'));
  lines.push(`${lines.length}\t${text}\t${taps.join(' ')}\n`);
}
writeFileSync(out, lines.join(''));
console.log(`${kind} ${noise}: ${lines.length} messages, ${count} words`);
