import { describe, expect, it } from 'bun:test';
import {
  assessBinding,
  normalizeBinding,
} from '../shortcut-bindings';

describe('normalizeBinding', () => {
  it('drops the ordinary key when it is not supported', () => {
    expect(normalizeBinding({ keyCode: 0xff, modifiers: ['ctrl'] })).toEqual({
      keyCode: null,
      modifiers: ['ctrl'],
    });
  });
});

describe('assessBinding', () => {
  const other = { keyCode: 0x51, modifiers: ['ctrl' as const] };

  it('rejects an identical binding for the other intent as ambiguous', () => {
    const verdict = assessBinding({ keyCode: 0x51, modifiers: ['ctrl'] }, other);
    expect(verdict.status).toBe('error');
    expect(verdict).toMatchObject({ status: 'error' });
  });

  it('rejects Escape as reserved for cancelling capture', () => {
    const verdict = assessBinding({ keyCode: 0x1b, modifiers: [] }, other);
    expect(verdict.status).toBe('error');
  });

  it('warns for bare critical editing keys', () => {
    expect(assessBinding({ keyCode: 0x09, modifiers: [] }, other).status).toBe('warning');
    expect(assessBinding({ keyCode: 0x20, modifiers: [] }, other).status).toBe('warning');
  });

  it('rejects chords that would intercept our own paste keystrokes', () => {
    expect(assessBinding({ keyCode: 0x56, modifiers: ['ctrl'] }, other)).toMatchObject({ status: 'error', message: expect.stringContaining('paste') });
    expect(assessBinding({ keyCode: 0x2d, modifiers: ['shift'] }, other).status).toBe('error');
    expect(assessBinding({ keyCode: null, modifiers: ['shift', 'ctrl'] }, other).status).toBe('error');
    expect(assessBinding({ keyCode: 0x56, modifiers: ['ctrl', 'alt'] }, other).status).toBe('ok');
  });
});
