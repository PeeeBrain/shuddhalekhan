import { expect, test } from 'bun:test';
import { right } from './score';

const score = (meant: string, got: string) => right(meant.split(' '), got.split(' ')).map(Number).join('');

test('a word the keyboard split or joined does not shift the blame onto its neighbours', () => {
  expect(score('tu kasa ahe mala sang', 'tu ka sa ahe mala sang')).toBe('10111');
  expect(score('tu kasa ahe mala sang', 'tukasa ahe mala sang')).toBe('00111');
  expect(score('mala mahit nahi', 'mala mahir nahi')).toBe('101');
});
