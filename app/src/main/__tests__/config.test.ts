import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as fs from 'fs';
import { join, normalize } from 'path';
import { installElectronMock, resetElectronMock } from '../../test/electron-mock';

const vi = { fn: mock, mock: mock.module, spyOn };

const storeData = new Map<string, unknown>();
const existsSync = vi.fn();
const readFileSync = vi.fn();
const unlinkSync = vi.fn();
const copyFileSync = vi.fn();
const mkdirSync = vi.fn();

class MockStore {
  constructor(options: { name?: string; cwd?: string; defaults: Record<string, unknown> }) {
    for (const [key, value] of Object.entries(options.defaults)) {
      if (!storeData.has(key)) storeData.set(key, value);
    }
  }

  get(key: string) {
    return storeData.get(key);
  }

  /** A copy, as electron-store parses a fresh one from disk on every read. */
  get store() {
    return structuredClone(Object.fromEntries(storeData));
  }

  set(key: string | Record<string, unknown>, value?: unknown) {
    if (typeof key === 'string') storeData.set(key, value);
    else for (const [name, item] of Object.entries(key)) storeData.set(name, item);
  }
}

mock.module('electron-store', () => ({ default: MockStore }));
installElectronMock();
let filesystemSpies: Array<{ mockRestore(): void }> = [];

describe('config store', () => {
  afterAll(() => {
    mock.restore();
  });

  beforeEach(() => {
    filesystemSpies = [
      spyOn(fs, 'copyFileSync').mockImplementation(copyFileSync),
      spyOn(fs, 'existsSync').mockImplementation(existsSync),
      spyOn(fs, 'mkdirSync').mockImplementation(mkdirSync),
      spyOn(fs, 'readFileSync').mockImplementation(readFileSync),
      spyOn(fs, 'unlinkSync').mockImplementation(unlinkSync),
    ];
    storeData.clear();
    resetElectronMock();
    existsSync.mockReset();
    readFileSync.mockReset();
    unlinkSync.mockReset();
    copyFileSync.mockReset();
    mkdirSync.mockReset();
  });
  afterEach(() => { for (const spy of filesystemSpies) spy.mockRestore(); });

  /** Declare that a config store file already existed on disk before this boot. */
  function givenExistingStoreFile(): void {
    existsSync.mockImplementation(
      (path: unknown) => path === normalize(join('/home/tester', 'Shuddhalekhan', 'shuddhalekhan-config.json')),
    );
  }

  it('saves provider transitions as a valid configuration without deleting dormant vocabulary', async () => {
    const { getConfig, patchTranscriptionConfig } = await import(`../config?test=${Date.now()}-provider-transition`);
    const original = getConfig();
    const streaming = patchTranscriptionConfig({
      transcription: { ...original.transcription, activeProvider: 'whisper-live-kit' },
      dictionary: ['Shuddhalekhan'],
    });
    expect(streaming.transcription.activeProvider).toBe('whisper-live-kit');
    const switched = patchTranscriptionConfig({
      transcription: { ...streaming.transcription, activeProvider: 'google-cloud-speech-v2' },
      task: 'translate', language: 'auto',
    });
    expect(switched.dictation.mode).toBe('batch');
    expect(switched.task).toBe('transcribe');
    expect(switched.language).toBe('en');
    expect(switched.dictionary).toEqual(['Shuddhalekhan']);
    expect(getConfig()).toEqual(switched);
    const saved = new Map(storeData);
    expect(() => patchTranscriptionConfig({
      dictation: { mode: 'corrected', formatter: null },
    })).toThrow('formatter profile');
    expect(storeData).toEqual(saved);
    expect(() => Reflect.apply(patchTranscriptionConfig, null, [{ dictation: { mode: 'live', formatter: null } }])).toThrow();
    expect(() => Reflect.apply(patchTranscriptionConfig, null, [{ agent: { enabled: true } }])).toThrow();
    expect(storeData).toEqual(saved);
  });

  it('gives a local model the spoken language it can transcribe when the user switches to it', async () => {
    const { patchTranscriptionConfig } = await import(`../config?test=${Date.now()}-local-languages`);
    const local = (model: string, language: string) => patchTranscriptionConfig({
      transcription: { ...patchTranscriptionConfig({}).transcription, activeProvider: 'managed-local' },
      managedLocal: { model, devices: { parakeet: 'cuda' } }, language,
    });
    // Canary cannot detect the language, so Auto would decode Hindi speech as English; a model language is chosen.
    expect(local('canary-180m-flash', 'auto').language).toBe('en');
    // A language the model does not list becomes Auto when the model detects languages itself.
    expect(local('whisper-small', 'xx').language).toBe('auto');
    // A language the model supports is kept: explicit Hindi transcribes far better than Auto-detect.
    const hindi = local('Qwen3-ASR-0.6B', 'hi');
    expect(hindi.language).toBe('hi');
    expect(hindi.managedLocal).toEqual({ model: 'Qwen3-ASR-0.6B', devices: { parakeet: 'cuda' } });
    // A regional choice from Sarvam keeps its language on a model that lists the base code.
    expect(local('Qwen3-ASR-0.6B', 'hi-IN').language).toBe('hi');
    expect(() => local('not-a-model', 'en')).toThrow();
  });

  it('keeps saved local processors when a stored model is no longer in the catalogue', async () => {
    storeData.set('managedLocal', { model: 'dropped-model', devices: { parakeet: 'cpu', granite: 'cuda' } });
    const { getConfig } = await import(`../config?test=${Date.now()}-dropped-local-model`);
    expect(getConfig().managedLocal).toEqual({ model: 'parakeet', devices: { parakeet: 'cpu', granite: 'cuda' } });
  });

  it('allows an imported oversized dictionary to shrink without admitting additions or native hotword syntax', async () => {
    const { getConfig, patchTranscriptionConfig } = await import(`../config?test=${Date.now()}-dictionary-repair`);
    storeData.set('dictionary', Array.from({ length: 70 }, (_, i) => `term${i}`));
    const original = getConfig();
    const shorter = original.dictionary.slice(1);
    expect(patchTranscriptionConfig({ dictionary: shorter }).dictionary).toEqual(shorter);
    expect(() => patchTranscriptionConfig({ dictionary: [...shorter, 'another'] })).toThrow('64');
    expect(() => patchTranscriptionConfig({ dictionary: ['term :100'] })).toThrow('colon');
    expect(getConfig().dictionary).toEqual(shorter);
  });

  it('normalizes older Computer and Browser Use settings, protects their internal MCP ids, and preserves them on save', async () => {
    const { getConfig, setConfig, disableComputerUse, disableBrowserUse } = await import(`../config?test=${Date.now()}-computer-use`);
    const legacy = { enabled: false, provider: { baseUrl: '', model: '', apiKeyEnvVar: '' }, mcpServers: [] };
    storeData.set('agent', legacy);
    expect(getConfig().agent.computerUse).toEqual({ enabled: false, toolPolicies: {} });
    expect(getConfig().agent.browserUse).toEqual({ enabled: false });
    storeData.set('agent', {
      ...legacy,
      mcpServers: [{ id: 'native-computer' }, { id: 'native-browser' }],
      browserUse: { enabled: true, observation: 'hybrid' },
      computerUse: { enabled: true, tourCompleted: false, toolPolicies: { desktop_click: 'alwaysAllow', desktop_type: 'allow', desktop_exec: 'alwaysAllow' } },
    });
    const { computerUse, browserUse, ...oldPatch } = getConfig().agent;
    expect(browserUse).toEqual({ enabled: true });
    expect(computerUse).toEqual({ enabled: true, tourCompleted: false, toolPolicies: { desktop_click: 'alwaysAllow' } });
    expect(oldPatch.mcpServers).toEqual([]);
    expect(() => Reflect.apply(setConfig, null, ['agent', { ...oldPatch, mcpServers: [{ id: 'native-computer' }] }])).toThrow('reserved');
    expect(() => Reflect.apply(setConfig, null, ['agent', { ...oldPatch, mcpServers: [{ id: 'native-browser' }] }])).toThrow('reserved for Browser Use');
    setConfig('agent', { ...oldPatch, customInstructions: 'Be brief.' });
    expect(getConfig().agent.computerUse).toEqual(computerUse);
    expect(getConfig().agent.browserUse).toEqual(browserUse);
    disableBrowserUse();
    expect(getConfig().agent.browserUse).toEqual({ enabled: false });
    disableComputerUse();
    expect(getConfig().agent.computerUse).toEqual({ enabled: false, tourCompleted: false, toolPolicies: { desktop_click: 'alwaysAllow' } });
    setConfig('agent', { ...getConfig().agent, computerUse: { enabled: false, toolPolicies: {}, tourCompleted: true } });
    expect(getConfig().agent.computerUse?.tourCompleted).toBe(true);
  });

  it('copies monorepo dev stores only when stable stores do not exist', async () => {
    const sourceDirectory = normalize('/app-data/@shuddhalekhan/app');
    existsSync.mockImplementation((path: string) => path.startsWith(sourceDirectory));
    const { preparePersistentStoreDirectory } = await import(`../store-path?test=${Date.now()}-migration`);

    expect(preparePersistentStoreDirectory('/app-data')).toBe(normalize('/app-data/Shuddhalekhan'));
    expect(mkdirSync).toHaveBeenCalledWith(normalize('/app-data/Shuddhalekhan'), { recursive: true });
    expect(copyFileSync).toHaveBeenCalledTimes(2);
    expect(copyFileSync).toHaveBeenCalledWith(
      normalize('/app-data/@shuddhalekhan/app/shuddhalekhan-config.json'),
      normalize('/app-data/Shuddhalekhan/shuddhalekhan-config.json'),
    );
  });

  it('migrates an existing whisperUrl into the active local provider without setup', async () => {
    givenExistingStoreFile();
    storeData.set('whisperUrl', 'http://existing.test/inference');

    const { getConfig } = await import(`../config?test=${Date.now()}-provider-migration`);

    expect(getConfig().transcription).toMatchObject({
      activeProvider: 'local-whisper-cpp',
      providers: {
        localWhisperCpp: { endpoint: 'http://existing.test/inference' },
      },
    });
  });

  it('defaults Sarvam for upgraded profiles and preserves its inactive settings across local endpoint edits', async () => {
    givenExistingStoreFile();
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-sarvam-retention`);
    const transcription = getConfig().transcription;
    expect(transcription.providers.sarvam).toEqual({ model: 'saaras:v4', mode: 'transcribe' });
    setConfig('transcription', { ...transcription, activeProvider: 'sarvam', providers: { ...transcription.providers, sarvam: { model: 'saaras:v3', mode: 'verbatim' } } });
    setConfig('whisperUrl', 'http://localhost:9000/inference');
    expect(getConfig().transcription.activeProvider).toBe('sarvam');
    expect(getConfig().transcription.providers.sarvam).toEqual({ model: 'saaras:v3', mode: 'verbatim' });
  });

  it('moves a saved Sarvam translit or codemix mode to the output script without losing the Sarvam model', async () => {
    givenExistingStoreFile();
    storeData.set('transcription', { activeProvider: 'sarvam', providers: { sarvam: { model: 'saaras:v3', mode: 'translit' } } });
    const active = (await import(`../config?test=${Date.now()}-sarvam-script`)).getConfig();
    expect(active.script).toBe('roman');
    expect(active.transcription.providers.sarvam).toEqual({ model: 'saaras:v3', mode: 'transcribe' });

    // An inactive Sarvam mode never changed other providers' output, so it must not start now.
    storeData.clear();
    storeData.set('transcription', { activeProvider: 'openai', providers: { sarvam: { model: 'saaras:v3', mode: 'codemix' } } });
    const inactive = (await import(`../config?test=${Date.now()}-sarvam-script-inactive`)).getConfig();
    expect(inactive.script).toBe('native');
    expect(inactive.transcription.providers.sarvam).toEqual({ model: 'saaras:v3', mode: 'transcribe' });
  });

  it('preserves an explicitly selected WhisperLiveKit provider during transcription migration', async () => {
    existsSync.mockReturnValue(false);
    storeData.set('transcription', {
      activeProvider: 'whisper-live-kit',
      providers: {
        localWhisperCpp: { endpoint: 'http://localhost:8080/inference' },
        openai: { baseUrl: 'https://api.openai.com/v1', model: '' },
        sarvam: { model: 'saaras:v4', mode: 'transcribe' },
        azureSpeech: { endpoint: '', region: '' },
        googleCloudSpeech: { project: '', location: 'global', model: '', credentialSource: 'service-account' },
        nvidiaSpeechNim: { endpoint: '', model: '', auth: 'none', headerName: '', supportsAutomaticLanguageDetection: false, supportsTranslation: false, supportsDictionaryHints: false },
        customOpenAiCompatible: { endpoint: '', model: '', auth: 'none', headerName: '' },
        whisperLiveKit: { baseUrl: 'http://127.0.0.1:8000', auth: 'none' },
      },
    });

    const { getConfig } = await import(`../config?test=${Date.now()}-whisper-live-kit-preserve`);

    expect(getConfig().transcription.activeProvider).toBe('whisper-live-kit');
    expect(getConfig().transcription.providers.whisperLiveKit).toEqual({
      baseUrl: 'http://127.0.0.1:8000',
      auth: 'none',
    });
  });

  it('migrates and deletes the legacy config once', async () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue(JSON.stringify({
      whisper_url: 'http://legacy.test/inference',
      selected_device: 'legacy-mic',
      remove_filler_words: false,
    }));

    const { getConfig } = await import(`../config?test=${Date.now()}-3`);

    expect(getConfig()).toMatchObject({
      whisperUrl: 'http://legacy.test/inference',
      selectedDeviceId: 'legacy-mic',
      removeFillerWords: false,
      language: 'auto',
      task: 'transcribe',
      dictionary: [],
      pasteStrategy: { default: 'ctrl-v', overrides: {} },
      setupChecklistDismissed: false,
      dictation: { mode: 'batch', formatter: null },
      agent: {
        enabled: false,
        provider: {
          baseUrl: '',
          model: '',
          apiKeyEnvVar: '',
          thinkingEnabled: true,
        },
        mcpServers: [],
      },
    });
    expect(readFileSync).toHaveBeenCalledWith(normalize('/home/tester/.speech-2-text/config.json'), 'utf-8');
    expect(unlinkSync).toHaveBeenCalledWith(normalize('/home/tester/.speech-2-text/config.json'));
  });

  it('ignores malformed legacy config and keeps defaults', async () => {
    existsSync.mockReturnValue(true);
    readFileSync.mockReturnValue('{bad json');

    const { getConfig } = await import(`../config?test=${Date.now()}-4`);

    expect(getConfig()).toMatchObject({
      whisperUrl: 'http://localhost:8080/inference',
      selectedDeviceId: null,
      removeFillerWords: true,
      language: 'auto',
      task: 'transcribe',
      dictionary: [],
      pasteStrategy: { default: 'ctrl-v', overrides: {} },
      setupChecklistDismissed: false,
      dictation: { mode: 'batch', formatter: null },
      agent: {
        enabled: false,
        provider: {
          baseUrl: '',
          model: '',
          apiKeyEnvVar: '',
          thinkingEnabled: true,
        },
        mcpServers: [],
      },
    });
    expect(unlinkSync).not.toHaveBeenCalled();
  });

  it('merges discovered tools and injects default policies in the config store', async () => {
    existsSync.mockReturnValue(false);
    const { getConfig, setConfig, mergeDiscoveredTools } = await import(`../config?test=${Date.now()}-merge-tools`);

    setConfig('agent', {
      enabled: true,
      provider: {
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4.1-mini',
        apiKeyEnvVar: 'OPENROUTER_API_KEY',
        thinkingEnabled: false,
      },
      mcpServers: [
        {
          id: 'mail',
          displayName: 'Hosted Mail',
          enabled: true,
          transport: { type: 'http', url: 'https://mail.example.com/mcp' },
          discoveredTools: [],
          toolPolicies: { 'mail:read_email': 'alwaysAllow' },
        },
      ],
    });

    mergeDiscoveredTools('mail', [
      { name: 'read_email', description: 'Read messages' },
      { name: 'send_email', description: 'Send messages', inputSchema: { type: 'object' } },
    ]);

    expect(getConfig().agent.mcpServers[0]).toEqual(expect.objectContaining({
      discoveredTools: [
        expect.objectContaining({ name: 'read_email', description: 'Read messages', discoveredAt: expect.any(String) }),
        expect.objectContaining({ name: 'send_email', description: 'Send messages', inputSchema: { type: 'object' }, discoveredAt: expect.any(String) }),
      ],
      toolPolicies: {
        'mail:read_email': 'alwaysAllow',
        'mail:send_email': 'alwaysAsk',
      },
    }));
  });

  it('preserves stored agent credentials, reasoning effort, and cache breakpoint opt-in', async () => {
    existsSync.mockReturnValue(false);
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-agent-provider-settings`);

    setConfig('agent', {
      enabled: true,
      provider: {
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'nvidia/nemotron-3-ultra-550b-a55b:free',
        apiKeyEnvVar: '',
        apiKeySource: 'stored',
        thinkingEnabled: true,
        reasoningEffort: 'high',
      },
      mcpServers: [],
    });

    expect(getConfig().agent.provider).toMatchObject({
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'nvidia/nemotron-3-ultra-550b-a55b:free',
      apiKeyEnvVar: '',
      apiKeySource: 'stored',
      thinkingEnabled: true,
      reasoningEffort: 'high',
      reasoning: 'high',
      kind: 'openrouter',
      apiMode: 'chat-completions',
    });
    const agent = getConfig().agent;
    setConfig('agent', { ...agent, provider: { ...agent.provider, kind: 'azure-openai',
      baseUrl: 'https://resource.openai.azure.com/openai/v1', model: 'production', cacheBreakpoints: true } });
    expect(getConfig().agent.provider.cacheBreakpoints).toBe(true);
    setConfig('agent', { ...getConfig().agent, provider: { ...getConfig().agent.provider,
      apiKeySource: 'stored', apiKeyEnvVar: 'sk-unused-old-key' } });
    expect(getConfig().agent.provider.apiKeyEnvVar).toBe('');
    expect(JSON.stringify(storeData.get('agent'))).not.toContain('sk-unused-old-key');
  });

  it('can disable an invalid legacy profile and rejects newly supplied invalid endpoints before storage', async () => {
    const legacy = { enabled: true, provider: { baseUrl: 'https://resource.openai.azure.com', model: 'production', apiKeyEnvVar: 'AZURE_KEY', thinkingEnabled: true }, mcpServers: [] };
    storeData.set('agent', legacy);
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-invalid-provider`);
    expect(() => setConfig('agent', { ...getConfig().agent, enabled: false })).not.toThrow();
    expect(getConfig().agent.enabled).toBe(false);
    const previous = storeData.get('agent');
    expect(() => setConfig('agent', { ...getConfig().agent, provider: { ...getConfig().agent.provider, baseUrl: 'https://user:secret@example.com/v1' } })).toThrow();
    expect(storeData.get('agent')).toEqual(previous);
  });

  it('seeds both intent activation modes from the shared mode during migration', async () => {
    givenExistingStoreFile();
    storeData.set('recordingActivationMode', 'toggle');

    const { getConfig } = await import(`../config?test=${Date.now()}-shortcut-migration`);

    expect(getConfig().shortcuts.dictation.activationMode).toBe('toggle');
    expect(getConfig().shortcuts.agent.activationMode).toBe('toggle');
    expect(getConfig().shortcuts.dictation.binding).toEqual({ keyCode: null, modifiers: ['ctrl', 'win'] });
    expect(getConfig().shortcuts.agent.binding).toEqual({ keyCode: null, modifiers: ['alt', 'win'] });
  });

  it('keeps shortcut migration idempotent across repeated startups', async () => {
    givenExistingStoreFile();
    storeData.set('recordingActivationMode', 'toggle');

    const first = await import(`../config?test=${Date.now()}-shortcut-idempotent-a`);
    first.setConfig('shortcuts', {
      dictation: { binding: { keyCode: 0x52, modifiers: [] }, activationMode: 'push-to-talk' },
      agent: { binding: null, activationMode: 'push-to-talk' },
    });

    storeData.set('recordingActivationMode', 'push-to-talk');
    const second = await import(`../config?test=${Date.now()}-shortcut-idempotent-b`);

    expect(second.getConfig().shortcuts.dictation).toEqual({
      binding: { keyCode: 0x52, modifiers: [] },
      activationMode: 'push-to-talk',
    });
    expect(second.getConfig().shortcuts.agent.binding).toBeNull();
  });

  it('unassigns a stored paste-chord shortcut so it is not grabbed and other settings still save', async () => {
    existsSync.mockReturnValue(false);
    storeData.set('shortcutsMigrated', true);
    storeData.set('shortcuts', {
      dictation: { binding: { keyCode: 0x56, modifiers: ['ctrl'] }, activationMode: 'toggle' },
      agent: { binding: { keyCode: null, modifiers: ['alt', 'win'] }, activationMode: 'push-to-talk' },
    });

    const { getConfig, patchTranscriptionConfig } = await import(`../config?test=${Date.now()}-shortcut-paste-upgrade`);

    expect(getConfig().shortcuts.dictation).toEqual({ binding: null, activationMode: 'toggle' });
    expect(getConfig().shortcuts.agent.binding).toEqual({ keyCode: null, modifiers: ['alt', 'win'] });
    expect(() => patchTranscriptionConfig({ removeFillerWords: true })).not.toThrow();
  });

  it('rejects identical Dictation and Agent Mode bindings as ambiguous', async () => {
    existsSync.mockReturnValue(false);
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-shortcut-conflict`);

    expect(() => setConfig('shortcuts', {
      dictation: { binding: { keyCode: 0x52, modifiers: ['ctrl'] }, activationMode: 'push-to-talk' },
      agent: { binding: { keyCode: 0x52, modifiers: ['ctrl'] }, activationMode: 'toggle' },
    })).toThrow();

    expect(getConfig().shortcuts.dictation.binding).toEqual({ keyCode: null, modifiers: ['ctrl', 'win'] });
  });

  it('normalizes a supported pre-mode store to Batch Dictation without rewriting other references', async () => {
    givenExistingStoreFile();
    const fixture = await import('./fixtures/config-stores/v4-pre-dictation-mode.json');
    for (const [key, value] of Object.entries(fixture.default ?? fixture)) {
      if (key === 'default') continue;
      storeData.set(key, value);
    }

    const { getConfig } = await import(`../config?test=${Date.now()}-dictation-mode-normalize`);
    const config = getConfig();

    expect(config.dictation).toEqual({ mode: 'batch', formatter: null });
    expect(config.transcription.activeProvider).toBe('openai');
    expect(config.transcription.providers.openai).toEqual({
      baseUrl: 'https://api.openai.com/v1',
      model: 'whisper-1',
    });
    expect(config.whisperUrl).toBe('http://private.test/inference');
    expect(config.shortcuts).toEqual({
      dictation: {
        binding: { keyCode: 82, modifiers: ['ctrl'] },
        activationMode: 'toggle',
      },
      agent: {
        binding: { keyCode: null, modifiers: ['alt', 'win'] },
        activationMode: 'push-to-talk',
      },
    });
    expect(config.agent.enabled).toBe(true);
    expect(config.agent.provider.apiKeyEnvVar).toBe('OPENROUTER_API_KEY');
    expect(config.agent.mcpServers).toEqual([
      {
        id: 'mail',
        displayName: 'Hosted Mail',
        enabled: true,
        transport: {
          type: 'http',
          url: 'https://mail.example.com/mcp',
          redirect: 'error',
        },
        discoveredTools: [
          {
            name: 'draft_email',
            description: 'Draft an email',
            discoveredAt: '2026-05-07T00:00:00.000Z',
          },
        ],
        toolPolicies: {
          'mail:draft_email': 'alwaysAsk',
        },
      },
    ]);
  });

  it('keeps Dictation mode migration idempotent across two startups', async () => {
    givenExistingStoreFile();
    const fixture = await import('./fixtures/config-stores/v4-pre-dictation-mode.json');
    for (const [key, value] of Object.entries(fixture.default ?? fixture)) {
      if (key === 'default') continue;
      storeData.set(key, value);
    }

    const first = await import(`../config?test=${Date.now()}-dictation-idempotent-a`);
    expect(first.getConfig().dictation).toEqual({ mode: 'batch', formatter: null });
    expect(storeData.get('dictation')).toEqual({ mode: 'batch', formatter: null });
    const storeAfterFirstStartup = structuredClone(Object.fromEntries(storeData));

    const second = await import(`../config?test=${Date.now()}-dictation-idempotent-b`);
    expect(second.getConfig().dictation).toEqual({ mode: 'batch', formatter: null });
    expect(second.getConfig().transcription.activeProvider).toBe('openai');
    expect(second.getConfig().agent.provider.apiKeyEnvVar).toBe('OPENROUTER_API_KEY');
    expect(second.getConfig().shortcuts.dictation.activationMode).toBe('toggle');
    expect(Object.fromEntries(storeData)).toEqual(storeAfterFirstStartup);
  });

  it('migrates a stored Live Dictation choice to Dictation while keeping shortcuts, provider, and preferences', async () => {
    existsSync.mockReturnValue(false);
    const shortcuts = {
      dictation: { binding: { keyCode: 0x44, modifiers: ['ctrl', 'shift'] }, activationMode: 'toggle' },
      agent: { binding: { keyCode: null, modifiers: ['alt', 'win'] }, activationMode: 'push-to-talk' },
    };
    const legacy: Record<string, unknown> = {
      dictation: { mode: 'live', formatter: null },
      shortcutsMigrated: true,
      shortcuts,
      transcription: {
        activeProvider: 'whisper-live-kit',
        providers: {
          localWhisperCpp: { endpoint: 'http://localhost:8080/inference' },
          whisperLiveKit: { baseUrl: 'http://127.0.0.1:8000', auth: 'bearer' },
        },
      },
      removeFillerWords: true,
      dictionary: ['Shuddhalekhan'],
    };
    for (const [key, value] of Object.entries(legacy)) storeData.set(key, value);

    const { getConfig } = await import(`../config?test=${Date.now()}-dictation-migrate-live`);
    const config = getConfig();

    expect(config.dictation).toEqual({ mode: 'batch', formatter: null });
    expect(storeData.get('dictation')).toEqual({ mode: 'batch', formatter: null });
    expect(config.shortcuts).toEqual(shortcuts);
    expect(config.transcription.activeProvider).toBe('whisper-live-kit');
    expect(config.transcription.providers.whisperLiveKit).toEqual({ baseUrl: 'http://127.0.0.1:8000', auth: 'bearer' });
    expect(config.removeFillerWords).toBe(true);
    expect(config.dictionary).toEqual(['Shuddhalekhan']);
  });

  it('rejects Corrected Dictation without processing consent', async () => {
    givenExistingStoreFile();
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-dictation-reject-consent`);

    expect(() => setConfig('dictation', {
      mode: 'corrected',
      formatter: {
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'formatter',
        apiKeyEnvVar: '',
        apiKeySource: 'environment',
        processingConsent: false,
      },
    })).toThrow('Corrected Dictation requires explicit processing consent.');
    expect(getConfig().dictation.mode).toBe('batch');
  });

  it('rejects unsafe remote formatter profiles', async () => {
    givenExistingStoreFile();
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-dictation-formatter-safety`);

    expect(() => setConfig('dictation', {
      mode: 'corrected',
      formatter: {
        baseUrl: 'http://formatter.example.com/v1',
        model: 'formatter',
        apiKeyEnvVar: '',
        apiKeySource: 'environment',
        processingConsent: true,
      },
    })).toThrow('Remote Corrected Dictation formatters must use HTTPS.');
    expect(getConfig().dictation.mode).toBe('batch');
  });

});
