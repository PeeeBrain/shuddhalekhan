import { afterAll, afterEach, beforeEach, describe, expect, it, mock, spyOn } from 'bun:test';
import * as fs from 'fs';
import { join, normalize } from 'path';
import { availableParallelism } from 'os';
import { electronMock, installElectronMock, resetElectronMock } from '../../test/electron-mock';

const vi = { fn: mock, mock: mock.module, spyOn };

const storeData = new Map<string, unknown>();
const existsSync = vi.fn();
const readFileSync = vi.fn();
const unlinkSync = vi.fn();
const copyFileSync = vi.fn();
const mkdirSync = vi.fn();
const storeOptions: Array<{ name?: string; cwd?: string }> = [];

class MockStore {
  constructor(options: { name?: string; cwd?: string; defaults: Record<string, unknown> }) {
    storeOptions.push(options);
    for (const [key, value] of Object.entries(options.defaults)) {
      if (!storeData.has(key)) storeData.set(key, value);
    }
  }

  get(key: string) {
    return storeData.get(key);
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
    storeOptions.length = 0;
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

  it('uses a stable store directory instead of package-derived userData', async () => {
    existsSync.mockReturnValue(false);
    await import(`../config?test=${Date.now()}-stable-store-path`);

    expect(storeOptions[0]).toMatchObject({
      name: 'shuddhalekhan-config',
      cwd: normalize('/home/tester/Shuddhalekhan'),
    });
    expect(electronMock.app.getPath).toHaveBeenCalledWith('appData');
  });

  it('defaults legacy profiles to memory off and preserves validated feature settings on save', async () => {
    storeData.set('agent', { enabled: false, provider: { baseUrl: '', model: '', apiKeyEnvVar: '' }, mcpServers: [] });
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-agent-context`);
    expect(getConfig().agent).toMatchObject({ memoryEnabled: false, disabledSkills: [], customInstructions: '' });
    setConfig('agent', { ...getConfig().agent, memoryEnabled: true, disabledSkills: ['email-style'], customInstructions: 'Reply in French.' });
    expect(getConfig().agent).toMatchObject({ memoryEnabled: true, disabledSkills: ['email-style'], customInstructions: 'Reply in French.' });
    const saved = storeData.get('agent');
    expect(() => Reflect.apply(setConfig, null, ['agent', { ...getConfig().agent, memoryEnabled: 'yes' }])).toThrow();
    expect(() => setConfig('agent', { ...getConfig().agent, customInstructions: 'x'.repeat(4001) })).toThrow();
    expect(storeData.get('agent')).toEqual(saved);
  });

  it('normalizes older Computer Use settings, protects the internal MCP id, and preserves policies', async () => {
    const { getConfig, setConfig, disableComputerUse } = await import(`../config?test=${Date.now()}-computer-use`);
    const legacy = { enabled: false, provider: { baseUrl: '', model: '', apiKeyEnvVar: '' }, mcpServers: [] };
    storeData.set('agent', legacy);
    expect(getConfig().agent.computerUse).toEqual({ enabled: false, toolPolicies: {} });
    storeData.set('agent', {
      ...legacy,
      mcpServers: [{ id: 'native-computer' }],
      computerUse: { enabled: true, tourCompleted: false, toolPolicies: { desktop_click: 'alwaysAllow', desktop_type: 'allow', desktop_exec: 'alwaysAllow' } },
    });
    const { computerUse, ...oldPatch } = getConfig().agent;
    expect(computerUse).toEqual({ enabled: true, tourCompleted: false, toolPolicies: { desktop_click: 'alwaysAllow' } });
    expect(oldPatch.mcpServers).toEqual([]);
    expect(() => Reflect.apply(setConfig, null, ['agent', { ...oldPatch, mcpServers: [{ id: 'native-computer' }] }])).toThrow('reserved');
    setConfig('agent', { ...oldPatch, customInstructions: 'Be brief.' });
    expect(getConfig().agent.computerUse).toEqual(computerUse);
    disableComputerUse();
    expect(getConfig().agent.computerUse).toEqual({ enabled: false, tourCompleted: false, toolPolicies: { desktop_click: 'alwaysAllow' } });
    setConfig('agent', { ...getConfig().agent, computerUse: { enabled: false, toolPolicies: {}, tourCompleted: true } });
    expect(getConfig().agent.computerUse?.tourCompleted).toBe(true);
  });

  it('drops a deleted server from its plugin so removing the plugin spares a later same-id server', async () => {
    storeData.set('agent', { enabled: false, provider: { baseUrl: '', model: '', apiKeyEnvVar: '' }, mcpServers: [],
      plugins: [{ name: 'acme', skills: ['acme-triage'], mcpServerIds: ['acme'] }] });
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-plugin-servers`);
    setConfig('agent', { ...getConfig().agent, mcpServers: [] });
    expect(getConfig().agent.plugins).toEqual([{ name: 'acme', skills: ['acme-triage'], mcpServerIds: [] }]);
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

  it('seeds Managed Local onboarding defaults for a genuinely new installation', async () => {
    // No store file on disk and no legacy ~/.speech-2-text config.
    existsSync.mockReturnValue(false);
    const { getConfig } = await import(`../config?test=${Date.now()}-fresh-install`);

    expect(getConfig().transcription.activeProvider).toBe('managed-local');
    expect(getConfig().transcription.providers.whisperLiveKit).toEqual({
      baseUrl: 'http://localhost:8000',
      auth: 'none',
    });
    expect(getConfig().dictation).toEqual({ mode: 'batch', formatter: null });
    expect(getConfig().onboarding).toEqual({ status: 'pending' });
    expect(getConfig().shortcuts.dictation.activationMode).toBe('toggle');
    expect(getConfig().shortcuts.dictation.binding).toEqual({ keyCode: null, modifiers: ['ctrl', 'win'] });
    // Agent Mode keeps its historical default; promotion only touches dictation.
    expect(getConfig().shortcuts.agent.activationMode).toBe('push-to-talk');
    expect(getConfig()).toMatchObject({
      whisperUrl: 'http://localhost:8080/inference',
      selectedDeviceId: null,
      removeFillerWords: true,
      language: 'auto',
      task: 'transcribe',
      dictionary: [],
      pasteStrategy: { default: 'ctrl-v', overrides: {} },
      setupChecklistDismissed: false,
      agent: {
        enabled: false,
        provider: {
          baseUrl: '',
          model: '',
          apiKeyEnvVar: '',
          apiKeySource: 'environment',
          thinkingEnabled: true,
          reasoningEffort: 'medium',
        },
        mcpServers: [],
      },
    });
    // The promoted identity is materialized as an explicit stored choice so a
    // later boot can never re-read it as an implicit legacy default.
    expect(storeData.get('dictation')).toEqual({ mode: 'batch', formatter: null });
    expect(storeData.get('shortcuts')).toMatchObject({
      dictation: { activationMode: 'toggle' },
      agent: { activationMode: 'push-to-talk' },
    });
    expect(storeData.get('transcription')).toMatchObject({ activeProvider: 'managed-local' });
  });

  it('tracks the last viewed release notes without exposing it as user config', async () => {
    existsSync.mockReturnValue(false);
    const {
      getConfig,
      getLastSeenReleaseNotesVersion,
      setLastSeenReleaseNotesVersion,
    } = await import(`../config?test=${Date.now()}-release-notes`);

    expect(getLastSeenReleaseNotesVersion()).toBeNull();
    setLastSeenReleaseNotesVersion('4.6.0');
    expect(getLastSeenReleaseNotesVersion()).toBe('4.6.0');
    expect(getConfig()).not.toHaveProperty('lastSeenReleaseNotesVersion');
  });

  it('keeps Wayland best-effort insertion off until explicitly persisted', async () => {
    existsSync.mockReturnValue(false);
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-wayland-insertion`);

    expect(getConfig().waylandBestEffortInsertion).toBe(false);
    setConfig('waylandBestEffortInsertion', true);
    expect(getConfig().waylandBestEffortInsertion).toBe(true);
    storeData.set('waylandBestEffortInsertion', 'yes');
    expect(getConfig().waylandBestEffortInsertion).toBe(false);
  });

  it('turns recording sounds on for upgrades and keeps them off once turned off', async () => {
    existsSync.mockReturnValue(true);
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-recording-sounds`);

    expect(getConfig().recordingSounds).toBe(true);
    setConfig('recordingSounds', false);
    expect(getConfig().recordingSounds).toBe(false);
  });

  it('keeps the microphone released between recordings for upgrades until opted in', async () => {
    existsSync.mockReturnValue(true);
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-warm-microphone`);

    expect(getConfig().warmMicrophone).toBe(false);
    setConfig('warmMicrophone', true);
    expect(getConfig().warmMicrophone).toBe(true);
  });

  it('sets typed config values', async () => {
    existsSync.mockReturnValue(false);
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-2`);

    setConfig('selectedDeviceId', 'usb-mic');
    setConfig('removeFillerWords', false);

    expect(getConfig()).toMatchObject({
      whisperUrl: 'http://localhost:8080/inference',
      selectedDeviceId: 'usb-mic',
      removeFillerWords: false,
      language: 'auto',
      task: 'transcribe',
      dictionary: [],
      pasteStrategy: { default: 'ctrl-v', overrides: {} },
      setupChecklistDismissed: false,
      onboarding: { status: 'pending' },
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
  });

  it('persists inference thread settings, restores automatic defaults, and rejects invalid IPC values', async () => {
    existsSync.mockReturnValue(false);
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-inference-threads`);
    expect(getConfig().managedLocalThreads).toBeNull();
    setConfig('managedLocalThreads', availableParallelism());
    expect(getConfig().managedLocalThreads).toBe(availableParallelism());
    expect(storeData.get('managedLocalThreads')).toBe(availableParallelism());
    for (const value of [0, -1, 1.5, NaN, Infinity, '4', undefined, availableParallelism() + 1]) {
      expect(() => Reflect.apply(setConfig, undefined, ['managedLocalThreads', value])).toThrow('thread count');
      expect(getConfig().managedLocalThreads).toBe(availableParallelism());
    }
    setConfig('managedLocalThreads', null);
    expect(storeData.get('managedLocalThreads')).toBeNull();
    storeData.set('managedLocalThreads', 1.5);
    expect(getConfig().managedLocalThreads).toBeNull();
  });

  it('keeps processor preferences for both local models and rejects invalid IPC selections without replacing them', async () => {
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-local-devices`);
    expect(getConfig().managedLocal).toEqual({ model: 'parakeet', devices: { parakeet: 'auto', granite: 'auto', 'indicconformer-mr': 'cpu', 'indicconformer-hi': 'cpu' } });
    // A selection saved before IndicConformer existed keeps its model and processors.
    setConfig('managedLocal', { model: 'granite', devices: { parakeet: 'cpu', granite: 'cuda' } });
    const selected = { model: 'granite', devices: { parakeet: 'cpu', granite: 'cuda', 'indicconformer-mr': 'cpu', 'indicconformer-hi': 'cpu' } } as const;
    expect(getConfig().managedLocal).toEqual(selected);
    for (const value of [{ ...selected, model: '../outside' }, { ...selected, devices: { granite: 'cuda' } }, null]) {
      expect(() => Reflect.apply(setConfig, null, ['managedLocal', value])).toThrow('supported local model');
      expect(getConfig().managedLocal).toEqual(selected);
    }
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

  it('retains local provider settings in the provider-specific configuration', async () => {
    givenExistingStoreFile();
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-provider-retention`);

    setConfig('transcription', {
      activeProvider: 'local-whisper-cpp',
      providers: {
        localWhisperCpp: { endpoint: 'https://private.test/inference' },
        openai: { baseUrl: 'https://api.openai.com/v1', model: '' },
        sarvam: { model: 'saaras:v4', mode: 'transcribe' },
        azureSpeech: { endpoint: '', region: '' },
        googleCloudSpeech: { project: '', location: 'global', model: '', credentialSource: 'service-account' },
        nvidiaSpeechNim: { endpoint: '', model: '', auth: 'none', headerName: '', supportsAutomaticLanguageDetection: false, supportsTranslation: false, supportsDictionaryHints: false },
        customOpenAiCompatible: { endpoint: '', model: '', auth: 'none', headerName: '' },
        whisperLiveKit: { baseUrl: 'http://localhost:8000', auth: 'none' },
      },
    });

    expect(getConfig().transcription.providers.localWhisperCpp.endpoint).toBe(
      'https://private.test/inference',
    );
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

  it('retains inactive Microsoft Azure Speech configuration', async () => {
    givenExistingStoreFile();
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-azure-retention`);
    const transcription = getConfig().transcription;

    setConfig('transcription', {
      ...transcription,
      activeProvider: 'azure-speech',
      providers: {
        ...transcription.providers,
        azureSpeech: {
          endpoint: 'https://speech-resource.cognitiveservices.azure.com',
          region: 'centralindia',
        },
      },
    });
    setConfig('transcription', {
      ...getConfig().transcription,
      activeProvider: 'local-whisper-cpp',
    });

    expect(getConfig().transcription.providers.azureSpeech).toEqual({
      endpoint: 'https://speech-resource.cognitiveservices.azure.com',
      region: 'centralindia',
    });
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

  it('defaults newly discovered MCP tools to alwaysAsk for generic MCP servers', async () => {
    existsSync.mockReturnValue(false);
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-5`);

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
          id: 'mail-primary',
          displayName: 'Hosted Mail',
          enabled: true,
          transport: {
            type: 'http',
            url: 'https://mail.example.com/mcp',
          },
          discoveredTools: [
            {
              name: 'draft_email',
              description: 'Draft an email',
              discoveredAt: '2026-05-07T00:00:00.000Z',
            },
          ],
          toolPolicies: {},
        },
        {
          id: 'mail-secondary',
          displayName: 'Hosted Mail Second Account',
          enabled: true,
          transport: {
            type: 'http',
            url: 'https://mail2.example.com/mcp',
          },
          discoveredTools: [],
          toolPolicies: {},
        },
      ],
    });

    expect(getConfig().agent.mcpServers).toEqual([
      {
        id: 'mail-primary',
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
          'mail-primary:draft_email': 'alwaysAsk',
        },
      },
      {
        id: 'mail-secondary',
        displayName: 'Hosted Mail Second Account',
        enabled: true,
        transport: {
          type: 'http',
          url: 'https://mail2.example.com/mcp',
          redirect: 'error',
        },
        discoveredTools: [],
        toolPolicies: {},
      },
    ]);
    expect(getConfig().agent.provider.thinkingEnabled).toBe(false);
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

  it('uses provider-default reasoning when no explicit or legacy preference was saved', async () => {
    existsSync.mockReturnValue(false);
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-thinking-default`);

    setConfig('agent', {
      enabled: true,
      provider: {
        baseUrl: 'http://localhost:1234/v1',
        model: 'local-model',
        apiKeyEnvVar: '',
      },
      mcpServers: [],
    } as never);

    expect(getConfig().agent.provider.reasoning).toBe('default');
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

  it('defaults to the explicit Ctrl+Win and Alt+Win bindings', async () => {
    givenExistingStoreFile();
    const { getConfig } = await import(`../config?test=${Date.now()}-shortcut-defaults`);

    expect(getConfig().shortcuts).toEqual({
      dictation: {
        binding: { keyCode: null, modifiers: ['ctrl', 'win'] },
        activationMode: 'push-to-talk',
      },
      agent: {
        binding: { keyCode: null, modifiers: ['alt', 'win'] },
        activationMode: 'push-to-talk',
      },
    });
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

  it('sanitizes invalid stored shortcut values', async () => {
    existsSync.mockReturnValue(false);
    storeData.set('shortcutsMigrated', true);
    storeData.set('shortcuts', {
      dictation: { binding: { keyCode: 0xff, modifiers: ['win', 'ctrl', 'bogus'] }, activationMode: 'unsupported' },
      agent: { binding: null, activationMode: 'toggle' },
    });

    const { getConfig } = await import(`../config?test=${Date.now()}-shortcut-sanitize`);

    expect(getConfig().shortcuts.dictation).toEqual({
      binding: { keyCode: null, modifiers: ['ctrl', 'win'] },
      activationMode: 'push-to-talk',
    });
    expect(getConfig().shortcuts.agent).toEqual({ binding: null, activationMode: 'toggle' });
  });

  it('falls back to the push-to-talk default chords when a migrated store lost its shortcuts', async () => {
    existsSync.mockReturnValue(false);
    storeData.set('shortcutsMigrated', true);
    storeData.set('shortcuts', {});

    const { getConfig } = await import(`../config?test=${Date.now()}-shortcut-missing-intent`);

    expect(getConfig().shortcuts).toEqual({
      dictation: { binding: { keyCode: null, modifiers: ['ctrl', 'win'] }, activationMode: 'push-to-talk' },
      agent: { binding: { keyCode: null, modifiers: ['alt', 'win'] }, activationMode: 'push-to-talk' },
    });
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

  it('rejects reserved and unhookable bindings', async () => {
    existsSync.mockReturnValue(false);
    const { setConfig } = await import(`../config?test=${Date.now()}-shortcut-reserved`);

    expect(() => setConfig('shortcuts', {
      dictation: { binding: { keyCode: 0x1b, modifiers: [] }, activationMode: 'push-to-talk' },
      agent: { binding: null, activationMode: 'push-to-talk' },
    })).toThrow();

    expect(() => setConfig('shortcuts', {
      dictation: { binding: { keyCode: 0x2e, modifiers: ['ctrl', 'alt'] }, activationMode: 'push-to-talk' },
      agent: { binding: null, activationMode: 'push-to-talk' },
    })).toThrow();
  });

  it('persists disruptive but capturable bindings and unassigned intents', async () => {
    existsSync.mockReturnValue(false);
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-shortcut-persist`);

    setConfig('shortcuts', {
      dictation: { binding: { keyCode: 0x52, modifiers: [] }, activationMode: 'toggle' },
      agent: { binding: null, activationMode: 'push-to-talk' },
    });

    expect(getConfig().shortcuts).toEqual({
      dictation: { binding: { keyCode: 0x52, modifiers: [] }, activationMode: 'toggle' },
      agent: { binding: null, activationMode: 'push-to-talk' },
    });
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

  it('normalizes an unsupported stored Dictation mode to batch', async () => {
    existsSync.mockReturnValue(false);
    storeData.set('dictation', { mode: 'stream', formatter: null });

    const { getConfig } = await import(`../config?test=${Date.now()}-dictation-unknown-mode`);

    expect(getConfig().dictation).toEqual({ mode: 'batch', formatter: null });
    expect(storeData.get('dictation')).toEqual({ mode: 'batch', formatter: null });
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

  it('accepts Push-to-Talk Dictation on batch-only and streaming providers alike', async () => {
    givenExistingStoreFile();
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-dictation-any-activation`);
    const config = getConfig();

    setConfig('shortcuts', {
      ...config.shortcuts,
      dictation: { ...config.shortcuts.dictation, activationMode: 'push-to-talk' },
    });
    setConfig('transcription', { ...config.transcription, activeProvider: 'whisper-live-kit' });
    setConfig('transcription', { ...config.transcription, activeProvider: 'openai' });

    expect(getConfig().shortcuts.dictation.activationMode).toBe('push-to-talk');
    expect(getConfig().transcription.activeProvider).toBe('openai');
    expect(getConfig().dictation.mode).toBe('batch');
  });

  it('rejects Corrected Dictation without a formatter profile', async () => {
    givenExistingStoreFile();
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-dictation-reject-corrected`);

    expect(() => setConfig('dictation', { mode: 'corrected', formatter: null })).toThrow(
      'Corrected Dictation requires a formatter profile.',
    );
    expect(getConfig().dictation.mode).toBe('batch');
  });

  it('persists Corrected Dictation when a formatter profile is present', async () => {
    givenExistingStoreFile();
    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-dictation-persist-corrected`);

    setConfig('dictation', {
      mode: 'corrected',
      formatter: {
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'formatter',
        apiKeyEnvVar: '',
        apiKeySource: 'environment',
        processingConsent: true,
      },
    });

    expect(getConfig().dictation).toEqual({
      mode: 'corrected',
      formatter: {
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'formatter',
        apiKeyEnvVar: '',
        apiKeySource: 'environment',
        processingConsent: true,
      },
    });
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

  it('preserves Batch Dictation and Agent-only config from a legacy store', async () => {
    givenExistingStoreFile();
    const fixture = await import('./fixtures/config-stores/v4-pre-dictation-mode.json');
    for (const [key, value] of Object.entries(fixture.default ?? fixture)) {
      if (key === 'default') continue;
      storeData.set(key, value);
    }

    const { getConfig, setConfig } = await import(`../config?test=${Date.now()}-legacy-batch-preserved`);
    const config = getConfig();
    expect(config.dictation.mode).toBe('batch');
    expect(config.agent.enabled).toBe(true);
    expect(config.agent.mcpServers[0]?.id).toBe('mail');
    expect(config.agent.provider.apiKeyEnvVar).toBe('OPENROUTER_API_KEY');

    setConfig('shortcuts', {
      dictation: { binding: { keyCode: null, modifiers: ['ctrl', 'win'] }, activationMode: 'toggle' },
      agent: config.shortcuts.agent,
    });
    expect(getConfig().dictation.mode).toBe('batch');
    expect(getConfig().agent.enabled).toBe(true);
  });

  it('preserves an explicitly selected Corrected Dictation mode', async () => {
    existsSync.mockReturnValue(false);
    storeData.set('dictation', {
      mode: 'corrected',
      formatter: {
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'formatter',
        apiKeyEnvVar: '',
        apiKeySource: 'environment',
        processingConsent: true,
      },
    });

    const { getConfig } = await import(`../config?test=${Date.now()}-corrected-mode-preserved`);
    expect(getConfig().dictation).toEqual({
      mode: 'corrected',
      formatter: {
        baseUrl: 'http://127.0.0.1:11434/v1',
        model: 'formatter',
        apiKeyEnvVar: '',
        apiKeySource: 'environment',
        processingConsent: true,
      },
    });
  });
});
