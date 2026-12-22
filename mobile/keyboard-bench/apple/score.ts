// Which words came out as meant: `bun score.ts <taps.tsv> <typed.tsv> <out.tsv>`.
//
// typed.tsv: a message's number and the text a keyboard left. out.tsv: the number and a 1 or 0 for each
// word of two letters or more, and nothing of the text, whose licence is not ours to pass on.
import { readFileSync, writeFileSync } from 'node:fs';

const rows = (path: string) => readFileSync(path, 'utf8').split('\n').filter(Boolean).map((l) => l.split('\t'));
/** Capitals and apostrophes are not spelling: "Kya" is "kya", "don't" is "dont". */
const plain = (text: string) => text.toLowerCase().replace(/['’‘.]/g, '').split(/\s+/).filter(Boolean);

/** The meant words found in order in what came out, by the fewest edits. */
export function right(meant: string[], got: string[]): boolean[] {
  const cost = Array.from({ length: meant.length + 1 }, (_, i) => Array.from({ length: got.length + 1 }, (_, j) => i + j));
  for (let i = 1; i <= meant.length; i++) for (let j = 1; j <= got.length; j++)
    cost[i][j] = Math.min(cost[i - 1][j - 1] + (meant[i - 1] === got[j - 1] ? 0 : 1), cost[i - 1][j] + 1, cost[i][j - 1] + 1);
  const found = meant.map(() => false);
  for (let i = meant.length, j = got.length; i > 0 && j > 0; ) {
    const same = meant[i - 1] === got[j - 1];
    if (cost[i][j] === cost[i - 1][j - 1] + (same ? 0 : 1)) { found[i - 1] = same; i--; j--; }
    else if (cost[i][j] === cost[i - 1][j] + 1) i--;
    else j--;
  }
  return found;
}

if (import.meta.main) {
  const [taps, typed, out] = process.argv.slice(2), meant = new Map(rows(taps).map((r) => [r[0], r[1].split(' ')]));
  writeFileSync(out, rows(typed).map(([id, text = '']) => {
    const words = meant.get(id)!, flags = right(words, plain(text));
    return `${id}\t${flags.filter((_, i) => words[i].length >= 2).map(Number).join('')}\n`;
  }).join(''));
}
