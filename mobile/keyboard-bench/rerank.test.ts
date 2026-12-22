// Protects the reranker reading the language being typed: the same tapped letters with the same
// decoder costs must become the Hindi word after Hindi words and stay English after English ones.
// Context read from the wrong words leaves it unable to tell the two apart.
import { expect, test } from 'bun:test';
import { build } from './hxtm';
import { fit, pack, reader, tapReranker, type Word } from './rerank';

test('the words before decide which language a mistyped word is corrected to', () => {
  const words = ['aap', 'kaise', 'kya', 'you', 'are', 'key'];
  const model = build('en', new Map(words.map((w) => [w, 1 / words.length])), new Map());
  const read = reader(model, Int8Array.from(model.words.flatMap((w) => (words.indexOf(w) < 3 ? [100, 0] : [-100, 0]))));
  const word = (before: string[], best: string, other: string): Word => ({ typed: 'kez', candidates: [['kez', 30], [best, 12], [other, 12]], words: [...before, 'x'], pos: before.length });
  const seen = ([[['aap', 'kaise'], 'kya'], [['you', 'are'], 'key']] as const).flatMap(([before, target]) => [['kya', 'key'], ['key', 'kya']].map((order) => ({ word: word([...before], order[0], order[1]), target: order.indexOf(target) + 1 })));
  const kept = { word: { typed: 'key', valid: true, candidates: [['key', 12], ['kya', 14]], words: ['you', 'key'], pos: 1 } as Word, target: 0 };
  const net = fit([pack(read, Array.from({ length: 200 }, () => [...seen, kept]).flat())]);
  const decide = tapReranker(read, net, 1);
  // One word of context each, in an order of candidates the net has seen no context of this length with.
  expect(decide(word(['kaise'], 'key', 'kya'))).toBe('kya');
  expect(decide(word(['are'], 'kya', 'key'))).toBe('key');
  expect(decide(kept.word)).toBe('key');
});
