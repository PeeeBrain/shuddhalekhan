// The small neural candidate reranker: one hidden layer of 8 tanh units scoring each of a
// decision's candidates from its features, trained with softmax cross-entropy over the
// candidates (the target among them) by seeded SGD, so the same inputs give the same net.

export type Candidate = { text: string; cost: number; literal: boolean; trigramCost: number; features: number[] };
/** One decision: its candidates (a tap's literal first) and the target's index, or -1. */
export type Instance = { target: number; valid: boolean; candidates: Candidate[] };
export type Net = { w1: number[][]; b1: number[]; w2: number[]; b2: number; parameters: number };

const hidden = 8;

function forward(net: Net, x: number[]) {
  const h = net.w1.map((row, j) => Math.tanh(row.reduce((s, w, i) => s + w * x[i], net.b1[j])));
  return { h, y: h.reduce((s, v, j) => s + v * net.w2[j], net.b2) };
}

export const score = (net: Net, inst: Instance) => inst.candidates.map((c) => forward(net, c.features).y);

export function fit(instances: Instance[], seed: number, epochs = 40, rate = 0.03): Net {
  let state = seed;
  const rand = () => ((state = (state * 1103515245 + 12345) % 2147483648) / 2147483648);
  const inputs = instances[0]?.candidates[0].features.length ?? 1;
  const net: Net = {
    w1: Array.from({ length: hidden }, () => Array.from({ length: inputs }, () => (rand() - 0.5) * 0.5)),
    b1: Array(hidden).fill(0), w2: Array.from({ length: hidden }, () => (rand() - 0.5) * 0.5), b2: 0,
    parameters: hidden * inputs + hidden + hidden + 1,
  };
  const order = instances.map((_, i) => i);
  for (let epoch = 0; epoch < epochs; epoch++) {
    for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(rand() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
    for (const k of order) {
      const inst = instances[k];
      if (inst.candidates.length < 2) continue;
      const passes = inst.candidates.map((c) => forward(net, c.features));
      const top = Math.max(...passes.map((p) => p.y));
      const e = passes.map((p) => Math.exp(p.y - top));
      const z = e.reduce((a, b) => a + b, 0);
      passes.forEach((p, c) => {
        const g = e[c] / z - (c === inst.target ? 1 : 0);
        const x = inst.candidates[c].features;
        for (let j = 0; j < hidden; j++) {
          const gh = g * net.w2[j] * (1 - p.h[j] * p.h[j]);
          net.w2[j] -= rate * g * p.h[j];
          net.b1[j] -= rate * gh;
          for (let i = 0; i < x.length; i++) net.w1[j][i] -= rate * gh * x[i];
        }
        net.b2 -= rate * g;
      });
    }
  }
  return net;
}
