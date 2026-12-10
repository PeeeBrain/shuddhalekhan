import { DEFAULT_MANAGED_LOCAL } from '../../shared/managed-local-selection';
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import {
  validateProviderReadiness,
} from '../transcription';
import { loadRomanizer } from '@shuddhalekhan/shared/romanize';
import type { AppConfig } from '../../types/ipc';
import { installElectronMock, resetElectronMock } from '../../test/electron-mock';
import { getTranscriptionDictionaryError, resolveRecognitionSettings } from '../../shared/transcription-features';

const vi = { fn: mock };

installElectronMock();
// Provider tests receive config explicitly and do not use the native settings store.
mock.module('electron-store', () => ({ default: class {
  get() { return undefined; }
  set() {}
} }));

function createVault(keys: Partial<Record<string, string>> = {}) {
  return { read: (id: string) => keys[id] ?? null };
}

const BASE_CONFIG: AppConfig = {
  managedLocal: structuredClone(DEFAULT_MANAGED_LOCAL),
  whisperUrl: 'http://localhost:8080/inference',
  transcription: {
    activeProvider: 'openai',
    providers: {
      localWhisperCpp: { endpoint: 'http://localhost:8080/inference' },
      openai: { baseUrl: 'https://api.openai.com/v1', model: 'whisper-1' },
      sarvam: { model: 'saaras:v4', mode: 'transcribe' },
      azureSpeech: { endpoint: '', region: '' },
      googleCloudSpeech: { project: '', location: 'global', model: '', credentialSource: 'service-account' },
      nvidiaSpeechNim: { endpoint: '', model: '', auth: 'none', headerName: '', supportsAutomaticLanguageDetection: false, supportsTranslation: false, supportsDictionaryHints: false },
      customOpenAiCompatible: { endpoint: 'http://localhost:8000/v1/audio/transcriptions', model: 'whisper-1', auth: 'none', headerName: '' },
      whisperLiveKit: { baseUrl: 'http://localhost:8000', auth: 'none' },
    },
  },
  selectedDeviceId: null,
  removeFillerWords: true,
  language: 'auto',
  task: 'transcribe', script: 'native',
  dictionary: [],
  pasteStrategy: { default: 'ctrl-v', overrides: {} },
  recordingSounds: true,
  warmMicrophone: false,
  dictationHistoryDays: 30,
  setupChecklistDismissed: false,
  onboarding: { status: 'complete' },
  shortcuts: {
    dictation: { binding: { keyCode: null, modifiers: ['ctrl', 'win'] }, activationMode: 'push-to-talk' },
    agent: { binding: { keyCode: null, modifiers: ['alt', 'win'] }, activationMode: 'push-to-talk' },
  },
  dictation: { mode: 'batch', formatter: null },
  agent: {
    enabled: false,
    provider: { baseUrl: '', model: '', apiKeyEnvVar: '', thinkingEnabled: true },
    mcpServers: [],
  },
};

describe('existing local vocabulary', () => {
  it('keeps an incompatible saved list without blocking local recording or sending invalid hotwords', () => {
    const dictionary = ['Node.js/TypeScript', 'C:', 'x'.repeat(129), ...Array.from({ length: 70 }, (_, i) => `term${i}`)];
    const config: AppConfig = { ...BASE_CONFIG,
      transcription: { ...BASE_CONFIG.transcription, activeProvider: 'managed-local' }, dictionary };
    expect(getTranscriptionDictionaryError(config)).toBeTruthy();
    expect(validateProviderReadiness('managed-local', config, createVault())).toEqual([]);
    expect(resolveRecognitionSettings(config).dictionary).toEqual([]);
    expect(config.dictionary).toEqual(dictionary);
  });
});

describe('OpenAI transcriber provider', () => {
  beforeEach(() => {
    resetElectronMock();
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
  });

  it('sends audio to the OpenAI endpoint with Bearer auth', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'transcribed from openai' }),
    } as Response);

    const { getTranscriber } = await import('../providers');
    const vault = createVault({ 'openai-api-key': 'sk-test-key-12345' });
    const transcriber = getTranscriber(BASE_CONFIG, vault);

    const result = await transcriber.transcribe({
      audio: new Uint8Array([1, 2, 3]),
      recognition: { language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    });

    expect(result).toBe('transcribed from openai');
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/audio/transcriptions',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          Authorization: 'Bearer sk-test-key-12345',
        }),
      }),
    );
  });

  it('normalizes HTTP failures without exposing response material', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: false,
      status: 401,
      text: async () => 'api_key=super-secret',
    } as Response);

    const { getTranscriber } = await import('../providers');
    const vault = createVault({ 'openai-api-key': 'sk-test-key' });
    const transcriber = getTranscriber(BASE_CONFIG, vault);

    const error = await transcriber.transcribe({
      audio: new Uint8Array([1]),
      recognition: { language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    }).catch((e) => e);

    expect(error).toMatchObject({ category: 'authentication', status: 401 });
    expect(error.message).not.toContain('super-secret');
  });
});

describe('Custom OpenAI transcriber provider', () => {
  beforeEach(() => {
    resetElectronMock();
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
  });

  it('sends audio to the configured endpoint without auth and sends model', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'custom transcription' }),
    } as Response);

    const { getTranscriber } = await import('../providers');
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: {
        activeProvider: 'custom-open-ai-compatible',
        providers: {
          ...BASE_CONFIG.transcription.providers,
          customOpenAiCompatible: { endpoint: 'http://localhost:8000/v1/audio/transcriptions', model: 'whisper-1', auth: 'none', headerName: '' },
        },
      },
    };
    const vault = createVault({});
    const transcriber = getTranscriber(config, vault);

    const result = await transcriber.transcribe({
      audio: new Uint8Array([1, 2, 3]),
      recognition: { language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    });

    expect(result).toBe('custom transcription');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:8000/v1/audio/transcriptions',
      expect.objectContaining({
        method: 'POST',
        headers: {},
      }),
    );
    const body = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect(body.get('model')).toBe('whisper-1');
    expect(body.has('temperature')).toBe(false);
  });

  it('uses custom header auth when configured', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'header auth' }),
    } as Response);

    const { getTranscriber } = await import('../providers');
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: {
        activeProvider: 'custom-open-ai-compatible',
        providers: {
          ...BASE_CONFIG.transcription.providers,
          customOpenAiCompatible: { endpoint: 'http://localhost:8000/v1/audio/transcriptions', model: 'whisper-1', auth: 'header', headerName: 'X-API-Key' },
        },
      },
    };
    const vault = createVault({ 'custom-open-ai-compatible-header': 'secret-value' });
    const transcriber = getTranscriber(config, vault);

    await transcriber.transcribe({
      audio: new Uint8Array([1]),
      recognition: { language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ 'X-API-Key': 'secret-value' }),
      }),
    );
  });
});

describe('Microsoft Azure Speech provider', () => {
  beforeEach(() => {
    resetElectronMock();
    globalThis.fetch = vi.fn() as unknown as typeof fetch;
  });

  function azureConfig(overrides: Partial<AppConfig['transcription']['providers']['azureSpeech']> = {}): AppConfig {
    return {
      ...BASE_CONFIG,
      language: 'en',
      transcription: {
        activeProvider: 'azure-speech',
        providers: {
          ...BASE_CONFIG.transcription.providers,
          azureSpeech: {
            endpoint: 'https://speech-resource.cognitiveservices.azure.com',
            region: '',
            ...overrides,
          },
        },
      },
    };
  }

  it('uses the synchronous Fast Transcription request contract with key auth', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ combinedPhrases: [{ text: 'Azure transcript' }], phrases: [] }),
    } as Response);
    const { getTranscriber } = await import('../providers');
    const transcriber = getTranscriber(azureConfig(), createVault({ 'azure-speech-key': 'azure-secret' }));

    await expect(transcriber.transcribe({
      audio: new Uint8Array([1, 2, 3]),
      recognition: {
        language: 'hi',
        task: 'transcribe', script: 'native',
        dictionary: ['Shuddhalekhan', 'Contoso'],
        removeFillerWords: false,
      },
    })).resolves.toBe('Azure transcript');

    expect(fetchMock).toHaveBeenCalledWith(
      'https://speech-resource.cognitiveservices.azure.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15',
      expect.objectContaining({
        method: 'POST',
        headers: { 'Ocp-Apim-Subscription-Key': 'azure-secret' },
      }),
    );
    const body = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect(body.get('audio')).toBeInstanceOf(Blob);
    expect(JSON.parse(String(body.get('definition')))).toEqual({
      locales: ['hi-IN'],
      phraseList: { phrases: ['Shuddhalekhan', 'Contoso'] },
    });
    expect(body.has('model')).toBe(false);
  });

  it('normalizes authentication, quota, endpoint, malformed response, and network failures', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    const { getTranscriber } = await import('../providers');
    const transcriber = getTranscriber(azureConfig(), createVault({ 'azure-speech-key': 'key' }));
    const request = {
      audio: new Uint8Array([1]),
      recognition: { language: 'en', task: 'transcribe' as const, script: 'native' as const, dictionary: [], removeFillerWords: false },
    };

    for (const [status, category] of [[401, 'authentication'], [429, 'rate-limit'], [404, 'endpoint']] as const) {
      fetchMock.mockResolvedValueOnce({ ok: false, status } as Response);
      await expect(transcriber.transcribe(request)).rejects.toMatchObject({ category, status });
    }
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ unexpected: 'secret' }) } as Response);
    await expect(transcriber.transcribe(request)).rejects.toMatchObject({ category: 'malformed-response' });
    fetchMock.mockRejectedValueOnce(new Error('network includes secret'));
    await expect(transcriber.transcribe(request)).rejects.toMatchObject({
      category: 'network',
      message: expect.not.stringContaining('secret'),
    });
  });
});

describe('getTranscriber pins one recording to its starting settings', () => {
  const realFetch = globalThis.fetch;
  beforeEach(() => {
    globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ text: 'ok' }) }) as Response) as unknown as typeof fetch;
  });
  afterEach(() => { globalThis.fetch = realFetch; });
  const recognition = { language: 'auto', task: 'transcribe' as const, script: 'native' as const, dictionary: [], removeFillerWords: false };

  it('keeps the credential resolved at start when the saved key changes mid-recording', async () => {
    const { getTranscriber } = await import('../providers');
    const keys: Record<string, string | undefined> = { 'openai-api-key': 'sk-original' };
    const transcriber = getTranscriber(BASE_CONFIG, createVault(keys));
    keys['openai-api-key'] = 'sk-edited';

    await transcriber.transcribe({ audio: new Uint8Array([1]), recognition });

    const init = (fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[1] as RequestInit;
    expect(init.headers).toMatchObject({ Authorization: 'Bearer sk-original' });
  });

  it('sends local whisper.cpp audio to the endpoint configured at start, not the stored one', async () => {
    const { getTranscriber } = await import('../providers');
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: {
        ...BASE_CONFIG.transcription,
        activeProvider: 'local-whisper-cpp',
        providers: { ...BASE_CONFIG.transcription.providers, localWhisperCpp: { endpoint: 'http://pinned.test/inference' } },
      },
    };

    await getTranscriber(config, createVault()).transcribe({ audio: new Uint8Array([1]), recognition });

    expect((fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0]?.[0]).toBe('http://pinned.test/inference');
  });
});

describe('provider capabilities', () => {
  it('returns errors when OpenAI API key is missing', () => {
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: { ...BASE_CONFIG.transcription, activeProvider: 'openai' },
    };
    const errors = validateProviderReadiness('openai', config, { read: () => null });
    expect(errors.some((e) => e.includes('API key'))).toBe(true);
  });
});

describe('output script', () => {
  it('writes Devanagari in casual Latin spelling and leaves other text alone', async () => {
    const romanize = await loadRomanizer();
    expect(romanize('तू कसा आहेस?', 'mr')).toBe('tu kasa aahes?');
    expect(romanize('उद्या ३ वाजता meeting आहे।', 'auto')).toBe('udya 3 vajta meeting ahe.');
    expect(romanize('क्षमा ज्ञान ज़रूर', 'mr')).toBe('kshama dnyan zarur');
    // Hindi spells ज्ञ its own way, even written with a joiner.
    expect(romanize('ज्ञान नहीं', 'hi')).toBe('gyan nahin');
    expect(romanize('ज्\u200Dञान', 'hi')).toBe('gyan');
    expect(romanize('नहीं', 'mr')).toBe('nahin');
    expect(romanize('Call PhonePe at 5', 'mr')).toBe('Call PhonePe at 5');
    expect(romanize('कऱ्हाडला', 'mr')).toBe('karhadla');
    // A lone annotator's typo doesn't beat the rule speller in a tie.
    expect(romanize('मराठीकरण नी', 'mr')).toBe('marathikaran ni');
    // A CJK compatibility ideograph that NFC would rewrite stays exactly as written.
    expect(romanize('\uF900 मुंबई', 'mr')).toBe('\uF900 mumbai');
    // No Devanagari survives, or Corrected Dictation would stop protecting Roman dictionary spellings.
    expect(romanize('ॐ नमः शिवाय', 'mr')).toBe('om namah shivay');
    expect(romanize('আমি বাড়ি যাব। तू कसा आहेस।', 'auto')).toBe('আমি বাড়ি যাব। tu kasa aahes.');
  });
});
