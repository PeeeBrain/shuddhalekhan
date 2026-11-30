import { DEFAULT_MANAGED_LOCAL } from '../../shared/managed-local-selection';
import { afterEach, beforeEach, describe, expect, it, mock } from 'bun:test';
import {
  buildOpenAiEndpoint,
  validateProviderReadiness,
  withRomanization,
  type RecognitionSettings,
  type StreamingTranscriptSnapshot,
  type StreamingTranscriptionRequest,
} from '../transcription';
import { loadRomanizer } from '@shuddhalekhan/shared/romanize';
import {
  validateAzureSpeechSettings,
  validateCustomOpenAiSettings,
  validateOpenAiModel,
} from '../../shared/transcription-validation';
import type { AppConfig } from '../../types/ipc';
import { installElectronMock, resetElectronMock } from '../../test/electron-mock';
import { getTranscriptionDictionaryError, normalizeTranscriptionTransition, resolveRecognitionSettings, resolveTranscriptionFeatures, transcriptLanguage } from '../../shared/transcription-features';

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

describe('OpenAI model validation', () => {
  it('accepts standard model names', () => {
    expect(validateOpenAiModel('whisper-1')).toEqual([]);
    expect(validateOpenAiModel('gpt-4o-mini-transcribe')).toEqual([]);
    expect(validateOpenAiModel('  whisper-1  ')).toEqual([]);
  });

  it('rejects empty model names', () => {
    expect(validateOpenAiModel('')).toEqual(['Enter a model name.']);
    expect(validateOpenAiModel('   ')).toEqual(['Enter a model name.']);
  });

  it('rejects model names longer than 128 characters', () => {
    expect(validateOpenAiModel('a'.repeat(129))).toEqual(['Model name is too long (max 128 characters).']);
    expect(validateOpenAiModel('a'.repeat(128))).toEqual([]);
  });

  it('accepts shell metacharacters (only control chars are forbidden)', () => {
    expect(validateOpenAiModel('whisper-1; rm -rf /')).toEqual([]);
  });
});

describe('OpenAI endpoint building', () => {
  it('appends /audio/transcriptions to a plain base URL', () => {
    expect(buildOpenAiEndpoint('https://api.openai.com/v1')).toBe(
      'https://api.openai.com/v1/audio/transcriptions',
    );
  });

  it('handles trailing slashes', () => {
    expect(buildOpenAiEndpoint('https://api.openai.com/v1/')).toBe(
      'https://api.openai.com/v1/audio/transcriptions',
    );
  });

  it('does not double-append when URL already ends with /audio/transcriptions', () => {
    expect(buildOpenAiEndpoint('https://api.openai.com/v1/audio/transcriptions')).toBe(
      'https://api.openai.com/v1/audio/transcriptions',
    );
  });
});

describe('Custom OpenAI settings validation', () => {
  it('accepts valid custom settings', () => {
    expect(validateCustomOpenAiSettings({ endpoint: 'http://localhost:8000/v1/audio/transcriptions', model: 'whisper-1', auth: 'none' })).toEqual([]);
  });

  it('rejects invalid endpoint URL', () => {
    const errors = validateCustomOpenAiSettings({ endpoint: 'not-a-url', model: 'whisper-1', auth: 'none' });
    expect(errors.some((e) => e.includes('valid'))).toBe(true);
  });

  it('requires header name when auth is header', () => {
    const errors = validateCustomOpenAiSettings({ endpoint: 'http://localhost:8000/v1/audio/transcriptions', model: 'whisper-1', auth: 'header', headerName: '' });
    expect(errors).toContain('Header name is required when auth is set to Header.');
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

  it('throws authentication failure when no API key is saved', async () => {
    const { getTranscriber } = await import('../providers');
    const vault = createVault({});

    const transcriber = getTranscriber(BASE_CONFIG, vault);

    await expect(transcriber.transcribe({
      audio: new Uint8Array([1]),
      recognition: { language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    })).rejects.toMatchObject({
      category: 'authentication',
      message: expect.stringContaining('API key'),
    });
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

  it('sends the model parameter in the form', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'test' }),
    } as Response);

    const { getTranscriber } = await import('../providers');
    const vault = createVault({ 'openai-api-key': 'sk-test-key' });
    const transcriber = getTranscriber(BASE_CONFIG, vault);

    await transcriber.transcribe({
      audio: new Uint8Array([1]),
      recognition: { language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    });

    const body = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect(body.get('model')).toBe('whisper-1');
  });

  it('omits unsupported model prompts and rejects file translation before sending audio', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({ ok: true, json: async () => ({ text: 'hello' }) } as Response);
    const { getTranscriber } = await import('../providers');
    const config: AppConfig = { ...BASE_CONFIG, transcription: { ...BASE_CONFIG.transcription,
      providers: { ...BASE_CONFIG.transcription.providers, openai: { ...BASE_CONFIG.transcription.providers.openai,
        model: 'gpt-4o-transcribe-diarize' } } } };
    const transcriber = getTranscriber(config, createVault({ 'openai-api-key': 'test' }));
    const recognition = { language: 'en', task: 'transcribe' as const, script: 'native' as const, dictionary: ['Shuddhalekhan'], removeFillerWords: false };
    await transcriber.transcribe({ audio: new Uint8Array([1]), recognition });
    const body = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect(body.get('prompt')).toBeNull();
    await expect(transcriber.transcribe({ audio: new Uint8Array([1]), recognition: { ...recognition, task: 'translate' } }))
      .rejects.toThrow('translation');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('applies language and uses /audio/translations for translation task', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'translated' }),
    } as Response);

    const { getTranscriber } = await import('../providers');
    const vault = createVault({ 'openai-api-key': 'sk-test-key' });
    const transcriber = getTranscriber(BASE_CONFIG, vault);

    await transcriber.transcribe({
      audio: new Uint8Array([1]),
      recognition: { language: 'mr', task: 'translate', script: 'native', dictionary: [], removeFillerWords: false },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.openai.com/v1/audio/translations',
      expect.anything(),
    );
    const body = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect(body.get('language')).toBe('en');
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

  it('uses Bearer auth when configured', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'bearer auth' }),
    } as Response);

    const { getTranscriber } = await import('../providers');
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: {
        activeProvider: 'custom-open-ai-compatible',
        providers: {
          ...BASE_CONFIG.transcription.providers,
          customOpenAiCompatible: { endpoint: 'http://localhost:8000/v1/audio/transcriptions', model: 'whisper-1', auth: 'bearer', headerName: '' },
        },
      },
    };
    const vault = createVault({ 'custom-open-ai-compatible-bearer': 'my-bearer-token' });
    const transcriber = getTranscriber(config, vault);

    await transcriber.transcribe({
      audio: new Uint8Array([1]),
      recognition: { language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: 'Bearer my-bearer-token' }),
      }),
    );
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

  it('throws authentication failure when bearer token is missing', async () => {
    const { getTranscriber } = await import('../providers');
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: {
        activeProvider: 'custom-open-ai-compatible',
        providers: {
          ...BASE_CONFIG.transcription.providers,
          customOpenAiCompatible: { endpoint: 'http://localhost:8000/v1/audio/transcriptions', model: 'whisper-1', auth: 'bearer', headerName: '' },
        },
      },
    };
    const vault = createVault({});
    const transcriber = getTranscriber(config, vault);

    await expect(transcriber.transcribe({
      audio: new Uint8Array([1]),
      recognition: { language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    })).rejects.toMatchObject({ category: 'authentication' });
  });

  it('throws endpoint failure when no endpoint configured', async () => {
    const { getTranscriber } = await import('../providers');
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: {
        activeProvider: 'custom-open-ai-compatible',
        providers: {
          ...BASE_CONFIG.transcription.providers,
          customOpenAiCompatible: { endpoint: '', model: 'whisper-1', auth: 'none', headerName: '' },
        },
      },
    };
    const vault = createVault({});
    const transcriber = getTranscriber(config, vault);

    await expect(transcriber.transcribe({
      audio: new Uint8Array([1]),
      recognition: { language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    })).rejects.toMatchObject({ category: 'endpoint' });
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

  it('constructs a regional endpoint and omits locales for automatic detection', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockResolvedValue({
      ok: true,
      json: async () => ({ combinedPhrases: [{ text: 'Detected speech' }] }),
    } as Response);
    const { getTranscriber } = await import('../providers');
    const transcriber = getTranscriber(
      azureConfig({ endpoint: '', region: 'CentralIndia' }),
      createVault({ 'azure-speech-key': 'key' }),
    );

    await transcriber.transcribe({
      audio: new Uint8Array([1]),
      recognition: { language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false },
    });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://centralindia.api.cognitive.microsoft.com/speechtotext/transcriptions:transcribe?api-version=2025-10-15',
    );
    const body = fetchMock.mock.calls[0]?.[1]?.body as FormData;
    expect(JSON.parse(String(body.get('definition')))).toEqual({});
  });

  it('rejects translation locally without making a request', async () => {
    const fetchMock = fetch as unknown as ReturnType<typeof vi.fn>;
    const { getTranscriber } = await import('../providers');
    const transcriber = getTranscriber(azureConfig(), createVault({ 'azure-speech-key': 'key' }));

    await expect(transcriber.transcribe({
      audio: new Uint8Array([1]),
      recognition: { language: 'en', task: 'translate', script: 'native', dictionary: [], removeFillerWords: false },
    })).rejects.toMatchObject({ category: 'model', message: expect.stringContaining('not supported') });
    expect(fetchMock).not.toHaveBeenCalled();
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

  it('validates provider-native fields and saved credentials locally', () => {
    expect(validateAzureSpeechSettings({ endpoint: '', region: '' })).toEqual([
      'Enter a Microsoft Azure Speech resource endpoint or region.',
    ]);
    expect(validateAzureSpeechSettings({ endpoint: 'http://unsafe.test', region: '' })).toEqual([
      'Azure resource endpoint must use HTTPS.',
    ]);
    expect(validateAzureSpeechSettings({ endpoint: '', region: 'centralindia' })).toEqual([]);

    const missingKey = validateProviderReadiness('azure-speech', azureConfig(), createVault());
    expect(missingKey).toContain('Microsoft Azure Speech key is not configured. Save one in Settings.');
    expect(validateProviderReadiness(
      'azure-speech',
      azureConfig(),
      createVault({ 'azure-speech-key': 'key' }),
    )).toEqual([]);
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

describe('getTranscriber provider selection', () => {
  it('routes Sarvam and validates saved credentials before recording', async () => {
    const { getTranscriber } = await import('../providers');
    const config: AppConfig = { ...BASE_CONFIG, transcription: { ...BASE_CONFIG.transcription, activeProvider: 'sarvam', providers: { ...BASE_CONFIG.transcription.providers } } };
    expect(validateProviderReadiness('sarvam', config, createVault())).toEqual(['Sarvam API key is not configured. Save one in Settings.']);
    expect(validateProviderReadiness('sarvam', config, createVault({ 'sarvam-api-key': 'secret' }))).toEqual([]);
    const transcriber = getTranscriber(config, createVault({ 'sarvam-api-key': 'secret' }));
    expect(transcriber.id).toBe('sarvam');
  });
  it('returns the isolated managed local transcriber for managed-local', async () => {
    const { getTranscriber } = await import('../providers');
    const config = {
      ...BASE_CONFIG,
      transcription: { ...BASE_CONFIG.transcription, activeProvider: 'managed-local' as const },
    };

    expect(getTranscriber(config, createVault({})).id).toBe('managed-local');
  });

  it('returns the explicit WhisperLiveKit transcriber for whisper-live-kit', async () => {
    const { getTranscriber } = await import('../providers');
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: { ...BASE_CONFIG.transcription, activeProvider: 'whisper-live-kit' },
    };

    expect(getTranscriber(config, createVault({})).id).toBe('whisper-live-kit');
  });
});

describe('provider capabilities', () => {
  it('validates recording readiness for local whisper', () => {
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: { ...BASE_CONFIG.transcription, activeProvider: 'local-whisper-cpp' },
    };
    expect(validateProviderReadiness('local-whisper-cpp', config, { read: () => null })).toEqual([]);
  });

  it('returns errors when local endpoint is empty', () => {
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: {
        activeProvider: 'local-whisper-cpp',
        providers: {
          ...BASE_CONFIG.transcription.providers,
          localWhisperCpp: { endpoint: '' },
        },
      },
    };
    const errors = validateProviderReadiness('local-whisper-cpp', config, { read: () => null });
    expect(errors.length).toBeGreaterThan(0);
    expect(errors[0]).toMatch(/endpoint/i);
  });

  it('returns errors when OpenAI model is empty', () => {
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: {
        activeProvider: 'openai',
        providers: {
          ...BASE_CONFIG.transcription.providers,
          openai: { baseUrl: 'https://api.openai.com/v1', model: '' },
        },
      },
    };
    const errors = validateProviderReadiness('openai', config, { read: () => null });
    expect(errors.some((e) => e.includes('model'))).toBe(true);
  });

  it('returns errors when OpenAI API key is missing', () => {
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: { ...BASE_CONFIG.transcription, activeProvider: 'openai' },
    };
    const errors = validateProviderReadiness('openai', config, { read: () => null });
    expect(errors.some((e) => e.includes('API key'))).toBe(true);
  });

  it('returns no errors when OpenAI is fully configured', () => {
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: { ...BASE_CONFIG.transcription, activeProvider: 'openai' },
    };
    const errors = validateProviderReadiness('openai', config, { read: (id) => id === 'openai-api-key' ? 'sk-key' : null });
    expect(errors).toEqual([]);
  });

  it('returns errors when custom provider has no model', () => {
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: {
        activeProvider: 'custom-open-ai-compatible',
        providers: {
          ...BASE_CONFIG.transcription.providers,
          customOpenAiCompatible: { endpoint: 'http://localhost:8000/v1/audio/transcriptions', model: '', auth: 'none', headerName: '' },
        },
      },
    };
    const errors = validateProviderReadiness('custom-open-ai-compatible', config, { read: () => null });
    expect(errors.some((e) => e.includes('model'))).toBe(true);
  });

  it('returns errors for custom bearer auth when token is missing', () => {
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: {
        activeProvider: 'custom-open-ai-compatible',
        providers: {
          ...BASE_CONFIG.transcription.providers,
          customOpenAiCompatible: { endpoint: 'http://localhost:8000/v1/audio/transcriptions', model: 'whisper-1', auth: 'bearer', headerName: '' },
        },
      },
    };
    const errors = validateProviderReadiness('custom-open-ai-compatible', config, { read: () => null });
    expect(errors.some((e) => e.includes('token'))).toBe(true);
  });

  it('returns errors for custom header auth when header name is invalid', () => {
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: {
        activeProvider: 'custom-open-ai-compatible',
        providers: {
          ...BASE_CONFIG.transcription.providers,
          customOpenAiCompatible: { endpoint: 'http://localhost:8000/v1/audio/transcriptions', model: 'whisper-1', auth: 'header', headerName: 'bad\nheader' },
        },
      },
    };
    const errors = validateProviderReadiness('custom-open-ai-compatible', config, { read: (_id) => 'secret' });
    expect(errors.some((e) => e.includes('Header name'))).toBe(true);
  });

  it('validates WhisperLiveKit configuration and optional credentials', () => {
    const config: AppConfig = {
      ...BASE_CONFIG,
      transcription: {
        ...BASE_CONFIG.transcription,
        activeProvider: 'whisper-live-kit',
        providers: {
          ...BASE_CONFIG.transcription.providers,
          whisperLiveKit: { baseUrl: 'http://localhost:8000', auth: 'bearer' },
        },
      },
    };
    expect(validateProviderReadiness('whisper-live-kit', config, createVault())).toContain(
      'WhisperLiveKit bearer token is not configured.',
    );
    expect(validateProviderReadiness('whisper-live-kit', config, createVault({ 'whisper-live-kit-bearer': 'secret' }))).toEqual([]);

    const configWithDictionary = { ...config, dictionary: ['Shuddhalekhan'] };
    expect(validateProviderReadiness(
      'whisper-live-kit',
      configWithDictionary,
      createVault({ 'whisper-live-kit-bearer': 'secret' }),
    )).toEqual([]);
  });
});

describe('output script', () => {
  const recognition: RecognitionSettings = { language: 'mr', task: 'transcribe', script: 'roman', dictionary: [], removeFillerWords: false };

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

  it('romanizes a non-Sarvam batch transcript only when the recording asks for Roman', async () => {
    globalThis.fetch = vi.fn(async () => Response.json({ text: 'तू कसा आहेस' })) as unknown as typeof fetch;
    const { getTranscriber } = await import('../providers');
    const transcriber = getTranscriber(BASE_CONFIG, createVault({ 'openai-api-key': 'sk-test' }));
    const audio = new Uint8Array([1]);
    expect(await transcriber.transcribe({ audio, recognition })).toBe('tu kasa aahes');
    expect(await transcriber.transcribe({ audio, recognition: { ...recognition, script: 'native' } })).toBe('तू कसा आहेस');
  });

  it('keeps streaming previews ordered and their committed text a prefix, even mid-word', async () => {
    let emit: ((snapshot: StreamingTranscriptSnapshot) => void) | undefined;
    const previews: StreamingTranscriptSnapshot[] = [];
    const streaming = withRomanization({
      id: 'whisper-live-kit',
      capabilities: { maxDurationSeconds: null },
      transcribe: async () => '',
      startStreaming(request: StreamingTranscriptionRequest) {
        emit = request.onSnapshot;
        return { send: async () => {}, finish: async () => 'तू कसा आहेस', cancel() {} };
      },
    });
    const session = streaming.startStreaming?.({ recognition, onSnapshot: snapshot => previews.push(snapshot) });
    emit?.({ sequence: 1, committed: '', tentative: 'तू' });
    // "मी" alone is spelled "me"; romanizing the whole tentative text would break the committed prefix.
    emit?.({ sequence: 2, committed: 'तू कसा मी', tentative: 'तू कसा मीठ' });
    // A finished sentence before the split word stays committed.
    emit?.({ sequence: 3, committed: 'तू कसा।मी', tentative: 'तू कसा।मीठ' });
    expect(await session?.finish()).toBe('tu kasa aahes');
    expect(previews.map(({ sequence }) => sequence)).toEqual([1, 2, 3]);
    for (const { committed, tentative } of previews) expect(tentative.startsWith(committed)).toBe(true);
    expect(previews[1]).toMatchObject({ committed: 'tu kasa ', tentative: 'tu kasa mith' });
    expect(previews[2]).toMatchObject({ committed: 'tu kasa.', tentative: 'tu kasa.mith' });
  });

  it('romanizes IndicConformer transcripts in the model\'s language', () => {
    const config = (model: AppConfig['managedLocal']['model']): AppConfig => ({ ...BASE_CONFIG, language: 'en', script: 'roman',
      transcription: { ...BASE_CONFIG.transcription, activeProvider: 'managed-local' },
      managedLocal: { ...BASE_CONFIG.managedLocal, model } });
    // Marathi writes ज्ञ as "dny" and Hindi as "gy", so the saved language must not leak in.
    expect(resolveRecognitionSettings(config('indicconformer-mr')).language).toBe('mr');
    expect(resolveRecognitionSettings(config('indicconformer-hi')).language).toBe('hi');
    // Other local models keep the saved language as the formatter's hint: a legacy multilingual install may write it.
    expect(transcriptLanguage({ ...config('parakeet'), language: 'fr' })).toBe('fr');
    expect(transcriptLanguage({ ...config('indicconformer-mr'), language: 'hi' })).toBe('mr');
  });

  it('offers code-mixed text only where Sarvam writes it', () => {
    const sarvam: AppConfig = { ...BASE_CONFIG, script: 'codemix',
      transcription: { ...BASE_CONFIG.transcription, activeProvider: 'sarvam' } };
    expect(resolveRecognitionSettings(sarvam).script).toBe('codemix');
    const switched = normalizeTranscriptionTransition(sarvam, { transcription: BASE_CONFIG.transcription });
    expect(switched.script).toBe('roman');
    expect(resolveRecognitionSettings({ ...BASE_CONFIG, script: 'codemix' }).script).toBe('roman');
    // Translation already writes English, so the wrapper must not run on it.
    expect(resolveRecognitionSettings({ ...BASE_CONFIG, script: 'roman', task: 'translate' }).script).toBe('native');
    // Sarvam transliterates instead of running verbatim, so filler cleanup applies again.
    const verbatim: AppConfig = { ...sarvam, script: 'roman', transcription: { ...sarvam.transcription,
      providers: { ...sarvam.transcription.providers, sarvam: { model: 'saaras:v4', mode: 'verbatim' } } } };
    expect(resolveTranscriptionFeatures(verbatim).cleanup).toBe(true);
    expect(resolveTranscriptionFeatures({ ...verbatim, script: 'native' }).cleanup).toBe(false);
  });
});
