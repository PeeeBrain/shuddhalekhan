// How people write a Devanagari word in Roman letters, learned from Dakshina's annotators: each
// letter gives a few Roman ones depending on its neighbours, so words nobody romanized get
// spellings too. `train` aligns the lexicon by EM; `speller` lists a word's likeliest spellings.

/** The longest Roman string one Devanagari letter gives: the "chha" of छ. */
const longest = 4;
const pad = '#';
type Table = Map<string, Map<string, number>>;

/** Contexts from the widest to the letter alone; each backs off to the next. */
function contexts(w: string, i: number) {
  const at = (j: number) => w[j] ?? pad, c = at(i);
  return [`4${at(i - 2)}${at(i - 1)}${c}${at(i + 1)}${at(i + 2)}`, `3${at(i - 1)}${c}${at(i + 1)}${at(i + 2)}`, `2${at(i - 1)}${c}${at(i + 1)}`, `1${c}${at(i + 1)}`, `0${c}`];
}
const bump = (t: Table, k: string, r: string, n: number) => {
  let m = t.get(k);
  if (!m) t.set(k, (m = new Map()));
  m.set(r, (m.get(r) ?? 0) + n);
};
const sum = (m: Map<string, number>) => { let s = 0; for (const n of m.values()) s += n; return s; };

/** Emission counts by context, from [native word, spelling, votes]. */
export function train(pairs: Iterable<[string, string, number]>): Table {
  const list = [...pairs].filter(([n, r]) => r.length <= longest * n.length && n.length <= 24);
  let p = new Map<string, Map<string, number>>();
  const chance = (c: string, r: string) => p.get(c)?.get(r) ?? 1e-7;
  for (const [n, r, votes] of list) for (let i = 0; i < n.length; i++) {
    // To start, a letter gives the Roman ones at about its own place in the word.
    const mid = Math.round((i / n.length) * r.length);
    for (let a = Math.max(0, mid - 1); a <= Math.min(r.length, mid + 1); a++) for (let k = 0; k <= 2 && a + k <= r.length; k++) bump(p, n[i], r.slice(a, a + k), votes);
  }
  const normalized = (t: Table) => new Map([...t].map(([c, m]) => { const s = sum(m); return [c, new Map([...m].map(([r, n]) => [r, n / s]))]; }));
  p = normalized(p);
  let out: Table = new Map();
  for (let round = 0; round < 6; round++) {
    const last = round === 5, next: Table = new Map();
    if (last) out = new Map();
    for (const [n, r, votes] of list) {
      const W = r.length + 1, f = new Float64Array((n.length + 1) * W), b = new Float64Array((n.length + 1) * W);
      f[0] = 1; b[n.length * W + r.length] = 1;
      for (let i = 0; i < n.length; i++) for (let j = 0; j < W; j++) if (f[i * W + j]) for (let k = 0; k <= longest && j + k < W; k++) f[(i + 1) * W + j + k] += f[i * W + j] * chance(n[i], r.slice(j, j + k));
      for (let i = n.length - 1; i >= 0; i--) for (let j = 0; j < W; j++) for (let k = 0; k <= longest && j + k < W; k++) b[i * W + j] += b[(i + 1) * W + j + k] * chance(n[i], r.slice(j, j + k));
      const total = f[n.length * W + r.length];
      if (!(total > 0)) continue;
      for (let i = 0; i < n.length; i++) {
        const keys = last ? contexts(n, i) : undefined;
        for (let j = 0; j < W; j++) if (f[i * W + j]) for (let k = 0; k <= longest && j + k < W; k++) {
          const s = r.slice(j, j + k), g = f[i * W + j] * chance(n[i], s) * b[(i + 1) * W + j + k] / total;
          if (g < 1e-3) continue;
          if (keys) for (const key of keys) bump(out, key, s, g * votes); else bump(next, n[i], s, g * votes);
        }
      }
    }
    if (!last) p = normalized(next);
  }
  return out;
}

/** Spells a native word: up to `limit` spellings with their chances, the likeliest first. */
export function speller(table: Table, limit = 6, beam = 32) {
  const totals = new Map([...table].map(([k, m]) => [k, sum(m)]));
  /** What a letter gives here, each context's counts beside the next wider one's by how many kinds it saw. */
  const cache = new Map<string, [string, number][]>();
  const emissions = (w: string, i: number) => {
    const keys = contexts(w, i), widest = keys[0], found = cache.get(widest);
    if (found) return found;
    let p = new Map<string, number>();
    for (const key of keys.reverse()) {
      const m = table.get(key);
      if (!m) continue;
      const n = totals.get(key)!, own = n / (n + m.size), mixed = new Map([...p].map(([r, q]) => [r, q * (1 - own)]));
      const scale = p.size ? own / n : 1 / n;
      for (const [r, c] of m) mixed.set(r, (mixed.get(r) ?? 0) + c * scale);
      p = mixed;
    }
    const best = [...p].sort((a, b) => b[1] - a[1]).slice(0, 8);
    cache.set(widest, best);
    return best;
  };
  return (native: string): [string, number][] => {
    let at = new Map<string, number>([['', 1]]);
    for (let i = 0; i < native.length; i++) {
      const next = new Map<string, number>(), given = emissions(native, i);
      if (!given.length) return [];
      for (const [r, p] of at) for (const [s, q] of given) next.set(r + s, (next.get(r + s) ?? 0) + p * q);
      at = new Map([...next].sort((a, b) => b[1] - a[1]).slice(0, beam));
    }
    const kept = [...at].filter(([r]) => r.length > 1).slice(0, limit), all = kept.reduce((n, [, p]) => n + p, 0);
    return kept.map(([r, p]) => [r, p / all]);
  };
}
