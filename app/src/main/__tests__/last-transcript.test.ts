import { describe, expect, it } from 'bun:test';
import {
  getLastTranscript,
  setLastTranscript,
} from '../last-transcript';

describe('last transcript store', () => {
  it('does not store empty transcripts', () => {
    setLastTranscript('probe-before-empty');
    setLastTranscript('');

    expect(getLastTranscript()?.text).toBe('probe-before-empty');
  });
});
