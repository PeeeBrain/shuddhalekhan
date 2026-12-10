import { describe, expect, it } from 'bun:test';
import {
  getDictationConfigError,
  getFormatterProfileError,
  getFormatterCredentialError,
} from '../dictation-runtime';

describe('Dictation config normalization', () => {

  it('accepts local HTTP and remote HTTPS formatter profiles but rejects unsafe endpoints', () => {
    const baseProfile = {
      model: 'formatter',
      apiKeyEnvVar: '',
      apiKeySource: 'environment' as const,
      processingConsent: true,
    };
    expect(getFormatterProfileError({
      baseUrl: 'http://127.0.0.1:11434/v1',
      ...baseProfile,
    })).toBeNull();
    expect(getFormatterProfileError({
      baseUrl: 'https://formatter.example.com/v1',
      ...baseProfile,
    })).toBeNull();
    expect(getFormatterProfileError({
      baseUrl: 'http://formatter.example.com/v1',
      ...baseProfile,
    })).toBe('Remote Corrected Dictation formatters must use HTTPS.');
    expect(getFormatterProfileError({
      baseUrl: 'http://127.0.0.1.example.com/v1',
      ...baseProfile,
    })).toBe('Remote Corrected Dictation formatters must use HTTPS.');
    expect(getFormatterProfileError({
      baseUrl: 'https://secret@example.com/v1',
      ...baseProfile,
    })).toBe('Corrected Dictation formatter URLs cannot contain credentials.');
  });

  it('requires processing consent and remote credential references for Corrected Dictation', () => {
    const formatter = {
      baseUrl: 'https://formatter.example.com/v1',
      model: 'formatter',
      apiKeyEnvVar: '',
      apiKeySource: 'environment' as const,
      processingConsent: false,
    };
    expect(getDictationConfigError({ mode: 'corrected', formatter })).toBe('Corrected Dictation requires explicit processing consent.');

    expect(getDictationConfigError({ mode: 'corrected', formatter: { ...formatter, processingConsent: true } })).toBe('Remote Corrected Dictation requires an API key environment variable.');

    expect(getFormatterCredentialError({
      baseUrl: 'http://127.0.0.1:11434/v1',
      model: 'formatter',
      apiKeyEnvVar: 'sk-test-key',
      apiKeySource: 'environment',
      processingConsent: true,
    })).toBe('Enter the environment variable name for the formatter API key, not the key value.');
  });
});
