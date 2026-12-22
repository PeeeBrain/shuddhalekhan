import { expect, test } from 'bun:test';
import { speller, train } from './spell';

// Protects the dictionary's coverage: Marathi inflects most words, so forms no annotator spelled
// must still get the spelling people use, built from the pieces of the ones they did.
test('spells an inflected word from its parts', () => {
  const spell = speller(train([
    ['घर', 'ghar', 3], ['घरी', 'ghari', 3], ['गाव', 'gaav', 1], ['गाव', 'gav', 2], ['गावाला', 'gavala', 3],
    ['मला', 'mala', 3], ['तुला', 'tula', 3], ['राम', 'ram', 3], ['रामाला', 'ramala', 3], ['गार', 'gar', 2],
  ]));
  const spellings = spell('घराला');
  expect(spellings.map(([s]) => s)).toContain('gharala');
  expect(spellings.reduce((n, [, p]) => n + p, 0)).toBeCloseTo(1);
  expect(spell('ळ')).toEqual([]);
});
