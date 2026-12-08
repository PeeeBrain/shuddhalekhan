import { DEFAULT_MANAGED_LOCAL } from '../../../shared/managed-local-selection';
import { TRANSCRIPTION_PROVIDER_IDS } from '@shuddhalekhan/shared/providers';
import { afterEach, describe, expect, it, mock, spyOn } from 'bun:test';
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import type { SettingsIpc } from '../settings-ipc';
import type {
  AppConfig,
  AppInfo,
  AuditEventDetail,
  AuditRunSummary,
  UpdateStatus,
  VersionReleaseNotes,
  CredentialStatus,
  CredentialKind,
  TranscriptionReadiness,
  ManagedLocalModelSnapshot,
  ManagedLocalModelState,
  TranscriptionSettingsPatch,
} from '../../../types/ipc';
import { normalizeTranscriptionTransition } from '../../../shared/transcription-features';
import type { DesktopStatus } from '../../../shared/desktop-status';
import { SettingsWindow } from '../../SettingsWindow';

afterEach(cleanup);

const AUDIO_DEVICES_PLACEHOLDER = null;
const SLOW_CI_TIMEOUT = 5000;
const SLOW_CI_TEST_TIMEOUT = 20000;

function baseConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    managedLocal: structuredClone(DEFAULT_MANAGED_LOCAL),
  whisperUrl: 'http://localhost:8080/inference',
    transcription: {
      activeProvider: 'local-whisper-cpp',
      providers: {
      localWhisperCpp: { endpoint: 'http://localhost:8080/inference' },
      openai: { baseUrl: 'https://api.openai.com/v1', model: '' },
      sarvam: { model: 'saaras:v4', mode: 'transcribe' },
      azureSpeech: { endpoint: '', region: '' },
      googleCloudSpeech: { project: '', location: 'global', model: '', credentialSource: 'service-account' },
      nvidiaSpeechNim: { endpoint: '', model: '', auth: 'none', headerName: '', supportsAutomaticLanguageDetection: false, supportsTranslation: false, supportsDictionaryHints: false },
       customOpenAiCompatible: { endpoint: '', model: '', auth: 'none', headerName: '' },
       whisperLiveKit: { baseUrl: 'http://localhost:8000', auth: 'none' },
    },
    },
    selectedDeviceId: AUDIO_DEVICES_PLACEHOLDER,
    removeFillerWords: true,
    language: 'auto',
    task: 'transcribe', script: 'native',
    dictionary: [],
    pasteStrategy: { default: 'ctrl-v', overrides: {} },
    recordingSounds: true,
    warmMicrophone: false,
    dictationHistoryDays: 30,
    setupChecklistDismissed: true,
    onboarding: { status: 'complete' },
    shortcuts: {
      dictation: { binding: { keyCode: null, modifiers: ['ctrl', 'win'] }, activationMode: 'push-to-talk' },
      agent: { binding: { keyCode: null, modifiers: ['alt', 'win'] }, activationMode: 'push-to-talk' },
    },
    dictation: { mode: 'batch', formatter: null },
    agent: {
      enabled: false,
      provider: {
        baseUrl: 'https://openrouter.ai/api/v1',
        model: 'openai/gpt-4.1-mini',
        apiKeyEnvVar: 'OPENROUTER_API_KEY',
        thinkingEnabled: false,
      },
      mcpServers: [],
    },
    ...overrides,
  };
}

const APP_INFO: AppInfo = {
  name: 'Shuddhalekhan',
  version: '0.0.0-development',
  isPackaged: false,
};

const UPDATE_STATUS: UpdateStatus = {
  state: 'latest',
  currentVersion: '0.0.0-development',
  latestVersion: '0.0.0-development',
  message: 'Up to date',
  checkedAt: '2026-07-20T00:00:00.000Z',
};

const WINDOWS_STATUS: DesktopStatus = {
  shortcuts: { backend: 'windows' },
  delivery: { available: true, message: 'Text is typed into the focused app.' },
};

interface MockSettingsIpcOptions {
  config?: AppConfig;
  failSetConfig?: boolean;
  /** Main's rejection message for every transcription transition. */
  failPatch?: string;
  auditRuns?: AuditRunSummary[];
  auditRunDetail?: AuditEventDetail[];
  credentialStatus?: CredentialStatus;
  releaseNotes?: VersionReleaseNotes | null;
  mcpStatusSnapshot?: import('../../../types/ipc').McpStatusSnapshot;
  transcriptionReadiness?: TranscriptionReadiness;
  managedLocalModelReady?: boolean;
  managedLocalSnapshot?: () => ManagedLocalModelSnapshot;
  registerManagedLocalStateChanged?: (callback: () => void) => void;
  registerOnboardingCompleted?: (callback: () => void) => void;
  registerAgentConfigChanged?: (callback: (agent: AppConfig['agent']) => void) => void;
  desktopStatus?: DesktopStatus;
  registerDesktopStatusChanged?: (callback: (status: DesktopStatus) => void) => void;
}

function localSnapshot(ready: boolean): ManagedLocalModelSnapshot {
  const state: ManagedLocalModelSnapshot['state'] = ready
    ? { kind: 'ready', modelId: 'test', path: 'model' }
    : { kind: 'missing', modelId: 'test' };
  return {
    inference: { maxThreads: 16, defaultThreads: 4 },
    model: { id: 'test', name: 'Recommended local speech model', downloadBytes: 100, installedBytes: 200, languages: ['English'] },
    state,
    catalog: [{ key: 'parakeet', name: 'Recommended local speech model', description: '', languages: ['English'],
      cpu: { downloadBytes: 100, installedBytes: 200, state } }],
    runtime: { status: 'idle', backend: null, message: '' },
    gpu: { name: null, message: '' },
  };
}

function createMockSettingsIpc(
  options: MockSettingsIpcOptions = {},
): SettingsIpc {
  let config: AppConfig = options.config ?? baseConfig();

  const setConfigMock = mock(
    async (key: keyof AppConfig, value: AppConfig[keyof AppConfig]) => {
      if (options.failSetConfig) throw new Error('storage unavailable');
      config = { ...config, [key]: value };
    },
  );

  return {
    getConfig: mock(() => Promise.resolve(config)),
    setConfig: setConfigMock as SettingsIpc['setConfig'],
    // Main's own normalizer, so provider switches come back canonical as they would from main.
    patchTranscriptionConfig: mock(async (patch: TranscriptionSettingsPatch) => {
      if (options.failPatch) throw new Error(`Error invoking remote method 'config:patch-transcription': Error: ${options.failPatch}`);
      config = normalizeTranscriptionTransition(config, patch);
      return config;
    }),
    getAppInfo: mock(() => Promise.resolve(APP_INFO)),
    getReleaseNotes: mock(() => Promise.resolve(options.releaseNotes ?? null)),
    getUpdateStatus: mock(() => Promise.resolve(UPDATE_STATUS)),
    checkForUpdates: mock(() => Promise.resolve(UPDATE_STATUS)),
    testMcpServer: mock(() => Promise.resolve()),
    getMcpStatusSnapshot: mock(() => Promise.resolve(options.mcpStatusSnapshot ?? { revision: 0, servers: [] })),
    checkTranscriptionServer: mock(() => Promise.resolve(true)),
    checkTranscriptionReadiness: mock(() => Promise.resolve(options.transcriptionReadiness ?? {
      providerId: 'whisper-live-kit' as const,
      state: 'ready' as const,
      message: 'WhisperLiveKit is ready.',
      checkedAt: null,
    })),
    listMicrophones: mock(() => Promise.resolve([
      { deviceId: 'default', label: 'Default - Built-in', kind: 'audioinput' as const },
      { deviceId: 'usb-1', label: 'USB Mic', kind: 'audioinput' as const },
    ])),
    getShortcutsPaused: mock(() => Promise.resolve(false)),
    setShortcutsPaused: mock((paused: boolean) => Promise.resolve(paused)),
    beginShortcutCapture: mock(() => Promise.resolve()),
    endShortcutCapture: mock(() => Promise.resolve()),
    previewCue: mock(() => Promise.resolve()),
    onShortcutsPausedChanged: mock(() => undefined),
    getDesktopStatus: mock(() => Promise.resolve(options.desktopStatus ?? WINDOWS_STATUS)),
    setWaylandInsertion: mock(() => Promise.resolve(options.desktopStatus ?? WINDOWS_STATUS)),
    onDesktopStatusChanged: mock((callback: (status: DesktopStatus) => void) => {
      options.registerDesktopStatusChanged?.(callback);
      return undefined;
    }),
    onUpdateStatusChanged: mock(() => undefined),
    onNavigateRequested: mock(() => undefined),
    onMcpStatusSnapshot: mock(() => undefined),
    onTranscriptionReadinessChanged: mock((_callback: (readiness: import('../../../types/ipc').TranscriptionReadiness) => void) => undefined),
    getManagedLocalModel: mock(() => Promise.resolve(options.managedLocalSnapshot?.() ?? localSnapshot(options.managedLocalModelReady ?? false))),
    installManagedLocalModel: mock(() => Promise.resolve(options.managedLocalSnapshot?.() ?? localSnapshot(true))),
    deleteManagedLocalModel: mock(() => Promise.resolve(localSnapshot(false))),
    onManagedLocalModelStateChanged: mock((callback: () => void) => {
      options.registerManagedLocalStateChanged?.(callback);
      return undefined;
    }),
    onOnboardingCompleted: mock((callback: () => void) => {
      options.registerOnboardingCompleted?.(() => {
        config = { ...config, onboarding: { status: 'complete' }, setupChecklistDismissed: true };
        callback();
      });
      return undefined;
    }),
    onAgentConfigChanged: mock((callback: (agent: AppConfig['agent']) => void) => {
      options.registerAgentConfigChanged?.(callback);
      return () => {};
    }),
    getAuditRuns: mock(() => Promise.resolve(options.auditRuns ?? [])),
    getAuditRunDetail: mock(() => Promise.resolve(options.auditRunDetail ?? [])),
    onAuditRunUpdated: mock((_callback: (runId: string) => void) => undefined),
    listDictationHistory: mock(() => Promise.resolve({ entries: [], hasMore: false })),
    getDictationHistoryEntry: mock(() => Promise.resolve(null)),
    copyDictationHistoryEntry: mock(() => Promise.resolve()),
    deleteDictationHistoryEntry: mock(() => Promise.resolve()),
    clearDictationHistory: mock(() => Promise.resolve()),
    onDictationHistoryChanged: mock(() => undefined),
    onCredentialChanged: mock(() => undefined),
    getCredentialStatus: mock(() => Promise.resolve(options.credentialStatus ?? { available: true, exists: false })),
    saveCredential: mock(() => Promise.resolve({ available: true, exists: true })),
    removeCredential: mock(() => Promise.resolve({ available: true, exists: false })),
    validateAgentProvider: mock(() => Promise.resolve({ issues: [], credentials: 'available' as const })),
    testAgentProvider: mock(() => Promise.reject(new Error('not used'))),
    cancelAgentProviderTest: mock(() => Promise.resolve()),
    onAgentProviderInvalidated: mock(() => undefined),
    getChatGptStatus: mock(() => Promise.resolve({ state: 'signed-out' as const })),
    signInChatGpt: mock(() => Promise.reject(new Error('unused'))),
    signOutChatGpt: mock(() => Promise.resolve({ state: 'signed-out' as const })),
    listChatGptModels: mock(() => Promise.resolve([])),
    onChatGptChanged: mock(() => undefined),
    listSkills: mock(() => Promise.resolve([])),
    readSkill: mock(() => Promise.reject(new Error('not used'))),
    saveSkill: mock(() => Promise.reject(new Error('not used'))),
    selectSkillImport: mock(() => Promise.resolve(null)),
    importSkill: mock(() => Promise.reject(new Error('not used'))),
    removeSkill: mock(() => Promise.reject(new Error('not used'))),
    openSkillsFolder: mock(() => Promise.resolve()),
    getPluginCatalog: mock(() => Promise.resolve({ plugins: [], failed: [] })),
    addPluginMarketplace: mock(() => Promise.reject(new Error('not used'))),
    installPlugin: mock(() => Promise.reject(new Error('not used'))),
    installPluginFolder: mock(() => Promise.reject(new Error('not used'))),
    removePlugin: mock(() => Promise.reject(new Error('not used'))),
    getMemory: mock(() => Promise.resolve({ revision: 'r0', markdown: '', facts: [], status: null, error: null })),
    editMemoryFact: mock(() => Promise.reject(new Error('not used'))),
    removeMemoryFact: mock(() => Promise.reject(new Error('not used'))),
    clearMemory: mock(() => Promise.reject(new Error('not used'))),
    onMemoryChanged: mock(() => undefined),
    getComputerUseStatus: mock(() => Promise.resolve({ state: 'absent' as const })),
    installComputerUse: mock(() => Promise.reject(new Error('not used'))),
    cancelComputerUseInstall: mock(() => Promise.reject(new Error('not used'))),
    uninstallComputerUse: mock(() => Promise.reject(new Error('not used'))),
    onComputerUseStatusChanged: mock(() => undefined),
  };
}

function renderSettings(options?: MockSettingsIpcOptions) {
  const settingsIpc = createMockSettingsIpc(options);
  const result = render(<SettingsWindow settingsIpc={settingsIpc} />);
  return { settingsIpc, ...result };
}

async function waitForLoaded() {
  await waitFor(() => {
    expect(screen.getByRole('tab', { name: 'Transcription' })).toBeInTheDocument();
  }, { timeout: SLOW_CI_TIMEOUT });
  // Settings lands on Home; most tests exercise Transcription.
  fireEvent.click(screen.getByRole('tab', { name: 'Transcription' }));
}

function tabByLabel(label: string) {
  return screen.getByRole('tab', { name: label });
}

describe('Settings navigation', () => {
  it('saves inference threads on release and can retry restoring defaults after a failed save', async () => {
    const { settingsIpc } = renderSettings({ config: baseConfig({
      transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' },
    }) });
    await waitForLoaded();
    const slider = await screen.findByRole('slider', { name: 'CPU threads' });
    expect(slider).toHaveAttribute('min', '1');
    expect(slider).toHaveAttribute('max', '16');
    expect(slider).toHaveValue('4');
    fireEvent.change(slider, { target: { value: '8' } });
    expect(settingsIpc.setConfig).not.toHaveBeenCalled();
    fireEvent.pointerUp(slider);
    await waitFor(() => expect(settingsIpc.setConfig).toHaveBeenCalledWith('managedLocalThreads', 8));
    fireEvent.keyUp(slider, { key: 'ArrowRight' });
    expect(settingsIpc.setConfig).toHaveBeenCalledTimes(1);
    spyOn(settingsIpc, 'setConfig').mockRejectedValueOnce(new Error('Save failed'));
    fireEvent.click(screen.getByRole('button', { name: 'Use default' }));
    await screen.findByText('Could not save this setting.');
    expect(screen.getByRole('button', { name: 'Use default' }).hasAttribute('disabled')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: 'Use default' }));
    await waitFor(() => expect(settingsIpc.setConfig).toHaveBeenCalledWith('managedLocalThreads', null));
    await waitFor(() => expect(settingsIpc.setConfig).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.queryByText('Could not save this setting.')).toBeNull());
    expect(screen.getByRole('button', { name: 'Use default' }).hasAttribute('disabled')).toBe(true);
    expect(slider).toHaveValue('4');
  });
  it('refreshes every local model artifact on state events and sets up GPU files only on request', async () => {
    let gpuState: ManagedLocalModelState = { kind: 'missing', modelId: 'parakeet-cuda' };
    let notify!: () => void;
    const catalogSnapshot = (): ManagedLocalModelSnapshot => ({
      inference: { maxThreads: 16, defaultThreads: 4 },
      model: { id: 'parakeet', name: 'Parakeet', downloadBytes: 600_000_000, installedBytes: 700_000_000, languages: ['English'] },
      state: { kind: 'ready', modelId: 'parakeet', path: 'C:\\parakeet' },
      catalog: [
        {
          key: 'parakeet', name: 'Parakeet', description: 'Default.', languages: ['English'],
          cpu: { downloadBytes: 600_000_000, installedBytes: 700_000_000, state: { kind: 'ready', modelId: 'parakeet', path: 'C:\\parakeet' } },
          cuda: { downloadBytes: 900_000_000, installedBytes: 1_000_000_000, state: gpuState },
        },
        {
          key: 'granite', name: 'Granite', description: 'Compact.', languages: ['English'],
          cpu: { downloadBytes: 300_000_000, installedBytes: 300_000_000, state: { kind: 'missing', modelId: 'granite' } },
          cuda: { downloadBytes: 500_000_000, installedBytes: 500_000_000, state: { kind: 'missing', modelId: 'granite-cuda' } },
        },
      ],
      runtime: { status: 'ready', backend: 'cpu', message: 'GPU files are not installed.' },
      gpu: { name: 'NVIDIA RTX', message: '' },
    });
    const { settingsIpc } = renderSettings({
      config: baseConfig({ transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' } }),
      managedLocalSnapshot: catalogSnapshot,
      registerManagedLocalStateChanged: (callback) => { notify = callback; },
    });
    await waitForLoaded();

    const setupGpu = await screen.findByRole('button', { name: 'Install' });
    expect(settingsIpc.installManagedLocalModel).not.toHaveBeenCalled();
    expect(screen.getByText('Running on CPU')).toBeInTheDocument();
    fireEvent.click(setupGpu);
    expect(settingsIpc.installManagedLocalModel).toHaveBeenCalledWith({ model: 'parakeet', backend: 'cuda' });

    // A GPU progress event must not be mistaken for the selected CPU install's state.
    gpuState = { kind: 'downloading', modelId: 'parakeet-cuda', downloadedBytes: 450_000_000, totalBytes: 900_000_000 };
    act(() => notify());
    expect(await screen.findByText(/Downloading… 50%/)).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '50');
    expect(screen.getByRole('button', { name: 'Delete CPU files' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('radio', { name: /Granite/ }));
    await waitFor(() => expect(settingsIpc.patchTranscriptionConfig).toHaveBeenCalledWith({ managedLocal: {
      model: 'granite',
      devices: { parakeet: 'auto', granite: 'auto' },
    } }));
  });

  it('offers no GPU processor or GPU install where the platform has no GPU build', async () => {
    renderSettings({
      config: baseConfig({ transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' } }),
      managedLocalSnapshot: () => ({
        inference: { maxThreads: 16, defaultThreads: 4 },
        model: { id: 'parakeet', name: 'Parakeet', downloadBytes: 1, installedBytes: 1, languages: ['English'] },
        state: { kind: 'ready', modelId: 'parakeet', path: '/models/parakeet' },
        catalog: [{ key: 'parakeet', name: 'Parakeet', description: 'Default.', languages: ['English'],
          cpu: { downloadBytes: 1, installedBytes: 1, state: { kind: 'ready', modelId: 'parakeet', path: '/models/parakeet' } } }],
        runtime: { status: 'ready', backend: 'cpu', message: '' },
        gpu: { name: null, message: 'GPU acceleration is available on Windows only.' },
      }),
    });
    await waitForLoaded();

    expect(await screen.findByText('Running on CPU')).toBeInTheDocument();
    expect(screen.queryByText('Processor')).toBeNull();
    expect(screen.queryByText('GPU files')).toBeNull();
  });

  it.each(['settings', 'onboarding'] as const)('keeps previous Parakeet files usable in %s until an explicit update', async (screenMode: 'settings' | 'onboarding') => {
    const { settingsIpc } = renderSettings({
      config: baseConfig({ transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' },
        onboarding: { status: screenMode === 'onboarding' ? 'pending' : 'complete' } }),
      managedLocalSnapshot: () => ({
        inference: { maxThreads: 16, defaultThreads: 4 },
        model: { id: 'old', name: 'Old Parakeet', downloadBytes: 1, installedBytes: 1, languages: ['English'] },
        state: { kind: 'ready', modelId: 'old', path: 'C:\\old' },
        catalog: [
          { key: 'parakeet', name: 'Parakeet', description: 'Default.', languages: ['English'],
            cpu: { downloadBytes: 500_000_000, installedBytes: 600_000_000, state: { kind: 'missing', modelId: 'parakeet' },
              legacy: { name: 'Old Parakeet', installedBytes: 640_000_000, inUse: true } },
            cuda: { downloadBytes: 1, installedBytes: 1, state: { kind: 'missing', modelId: 'parakeet-cuda' } } },
          { key: 'granite', name: 'Granite', description: 'Compact.', languages: ['English'],
            cpu: { downloadBytes: 1, installedBytes: 1, state: { kind: 'missing', modelId: 'granite' } },
            cuda: { downloadBytes: 1, installedBytes: 1, state: { kind: 'missing', modelId: 'granite-cuda' } } },
        ],
        runtime: { status: 'idle', backend: null, message: '' },
        gpu: { name: null, message: '' },
      }),
    });
    if (screenMode === 'onboarding') {
      await waitFor(() => expect(screen.getByRole('button', { name: 'Start microphone check' }).hasAttribute('disabled')).toBe(false));
      expect(screen.getByText('Old Parakeet')).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Download model' })).toBeNull();
      return;
    }
    await waitForLoaded();

    expect(await screen.findByText('In use')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Install update' }));
    await waitFor(() => expect(settingsIpc.installManagedLocalModel).toHaveBeenCalledWith({ model: 'parakeet', backend: 'cpu' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete previous files' }));
    await waitFor(() => expect(settingsIpc.deleteManagedLocalModel)
      .toHaveBeenCalledWith({ model: 'parakeet', backend: 'cpu', legacy: true }));
  });

  it('counts usable speech files as installed while optional formatting files are missing', async () => {
    const config = baseConfig({ setupChecklistDismissed: false });
    renderSettings({
      config: { ...config, transcription: { ...config.transcription, activeProvider: 'managed-local' } },
      managedLocalSnapshot: () => ({
        model: { id: 'parakeet', name: 'Parakeet', downloadBytes: 1, installedBytes: 1, languages: ['English'] },
        state: { kind: 'ready', modelId: 'parakeet', path: 'C:\\parakeet' },
        inference: { maxThreads: 16, defaultThreads: 4 },
        catalog: [{
          key: 'parakeet', name: 'Parakeet', description: 'Default.', languages: ['English'],
          cpu: { downloadBytes: 30_667_839, installedBytes: 1, state: { kind: 'missing', modelId: 'parakeet' } },
          cuda: { downloadBytes: 1, installedBytes: 1, state: { kind: 'missing', modelId: 'parakeet-cuda' } },
        }],
        runtime: { status: 'idle', backend: null, message: '' },
        gpu: { name: null, message: '' },
      }),
    });
    await waitForLoaded();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Install the local speech model Done' })).toBeInTheDocument());
    fireEvent.click(screen.getByText('Use a different provider'));
    expect(await screen.findByText('Installed')).toBeInTheDocument();
    expect(screen.getByText('31 MB download')).toBeInTheDocument();
  });

  it('guides fresh installs through local model setup before normal settings', async () => {
    renderSettings({ config: baseConfig({
      onboarding: { status: 'pending' },
      transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' },
    }) });

    expect(await screen.findByRole('heading', { name: 'Set up Dictation' })).toBeInTheDocument();
    expect(await screen.findByText('Recommended local speech model')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'Transcription' })).toBeNull();
  });

  it('opens normal settings when a pending user selected an advanced provider', async () => {
    renderSettings({ config: baseConfig({ onboarding: { status: 'pending' } }) });

    await waitForLoaded();
    expect(screen.queryByRole('heading', { name: 'Set up Dictation' })).toBeNull();
  });

  it('stops the microphone when onboarding setup fails after access is granted', async () => {
    const stop = mock(() => {});
    const mediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    const audioContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: mock(async () => ({ getTracks: () => [{ stop }] })) },
    });
    Object.defineProperty(globalThis, 'AudioContext', {
      configurable: true,
      value: function AudioContext() { throw new Error('setup failed'); },
    });

    try {
      renderSettings({
        config: baseConfig({
          onboarding: { status: 'pending' },
          transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' },
        }),
        managedLocalModelReady: true,
      });
      await waitFor(() => expect(screen.getByRole('button', {
        name: 'Start microphone check',
      }).hasAttribute('disabled')).toBe(false));
      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Start microphone check' }));
      });
      expect(await screen.findByRole('alert')).toHaveTextContent('Microphone access failed');
      expect(stop).toHaveBeenCalledTimes(1);
    } finally {
      if (mediaDevices) Object.defineProperty(navigator, 'mediaDevices', mediaDevices);
      else Reflect.deleteProperty(navigator, 'mediaDevices');
      if (audioContext) Object.defineProperty(globalThis, 'AudioContext', audioContext);
      else Reflect.deleteProperty(globalThis, 'AudioContext');
    }
  });

  it('releases a microphone granted after the user already confirmed it works', async () => {
    const stop = mock(() => {});
    let grant!: () => void;
    const getUserMedia = mock(() => new Promise((resolve) => {
      grant = () => resolve({ getTracks: () => [{ stop }] });
    }));
    const mediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    const audioContext = Object.getOwnPropertyDescriptor(globalThis, 'AudioContext');
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: { getUserMedia } });
    Object.defineProperty(globalThis, 'AudioContext', {
      configurable: true,
      value: function AudioContext() {
        return {
          createMediaStreamSource: () => ({ connect: () => {} }),
          createAnalyser: () => ({ fftSize: 0, frequencyBinCount: 0, getByteTimeDomainData: () => {} }),
          close: () => Promise.resolve(),
        };
      },
    });

    try {
      renderSettings({
        config: baseConfig({
          onboarding: { status: 'pending' },
          transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' },
        }),
        managedLocalModelReady: true,
      });
      await waitFor(() => expect(screen.getByRole('button', {
        name: 'Start microphone check',
      }).hasAttribute('disabled')).toBe(false));
      fireEvent.click(screen.getByRole('button', { name: 'Start microphone check' }));
      fireEvent.click(await screen.findByRole('button', { name: 'My microphone works' }));
      await act(async () => grant());

      expect(stop).toHaveBeenCalledTimes(1);
      expect(getUserMedia).toHaveBeenCalledTimes(1);
      expect(screen.queryByRole('button', { name: 'My microphone works' })).toBeNull();
    } finally {
      if (mediaDevices) Object.defineProperty(navigator, 'mediaDevices', mediaDevices);
      else Reflect.deleteProperty(navigator, 'mediaDevices');
      if (audioContext) Object.defineProperty(globalThis, 'AudioContext', audioContext);
      else Reflect.deleteProperty(globalThis, 'AudioContext');
    }
  });

  it('shows agent config that main changed while Settings is open', async () => {
    let publish!: (agent: AppConfig['agent']) => void;
    renderSettings({ registerAgentConfigChanged: (callback) => { publish = callback; } });
    await waitForLoaded();
    fireEvent.click(tabByLabel('Agent'));
    expect(screen.getByRole('switch', { name: 'Enable Agent Mode' })).toHaveAttribute('aria-checked', 'false');

    act(() => publish({ ...baseConfig().agent, enabled: true }));

    expect(screen.getByRole('switch', { name: 'Enable Agent Mode' })).toHaveAttribute('aria-checked', 'true');
  });

  it.each(['save', 'reload'])('keeps an agent edit when an older push arrives during %s', async (stage: string) => {
    let publish!: (agent: AppConfig['agent']) => void;
    const stale = baseConfig();
    const { settingsIpc } = renderSettings({
      config: stale,
      registerAgentConfigChanged: (callback) => { publish = callback; },
    });
    await waitForLoaded();
    fireEvent.click(tabByLabel('Agent'));

    let finishSave!: () => void;
    const setConfig = settingsIpc.setConfig;
    const save = spyOn(settingsIpc, 'setConfig').mockImplementationOnce(async (key: keyof AppConfig, value: AppConfig[keyof AppConfig]) => {
      await setConfig(key, value);
      await new Promise<void>((resolve) => { finishSave = resolve; });
    });
    const canonical = {
      ...stale,
      agent: { ...stale.agent, enabled: true, customInstructions: 'Saved by main' },
    };
    let finishRead!: (config: AppConfig) => void;
    const read = spyOn(settingsIpc, 'getConfig')
      .mockImplementationOnce(() => new Promise<AppConfig>((resolve) => { finishRead = resolve; }))
      .mockImplementation(() => Promise.resolve(canonical));
    read.mockClear();
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Agent Mode' }));
    await waitFor(() => expect(finishSave).toBeDefined());
    if (stage === 'save') act(() => publish(stale.agent));
    await act(async () => finishSave());
    if (stage === 'reload') act(() => publish(stale.agent));
    expect(screen.getByRole('switch', { name: 'Enable Agent Mode' })).toHaveAttribute('aria-checked', 'true');

    await act(async () => finishRead(canonical));
    expect(read).toHaveBeenCalledTimes(stage === 'reload' ? 2 : 1);
    expect(screen.getByRole('switch', { name: 'Enable Agent Mode' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(tabByLabel('Memory'));
    fireEvent.click(await screen.findByRole('switch', { name: 'Enable memory' }));
    expect(save).toHaveBeenLastCalledWith('agent', { ...canonical.agent, memoryEnabled: true });
  });

  it('does not let an older agent save reload replace a newer edit', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();
    fireEvent.click(tabByLabel('Agent'));
    let finishOldRead!: (config: AppConfig) => void;
    spyOn(settingsIpc, 'getConfig').mockImplementationOnce(() => new Promise<AppConfig>((resolve) => {
      finishOldRead = resolve;
    }));
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Agent Mode' }));
    await waitFor(() => expect(finishOldRead).toBeDefined());

    fireEvent.click(tabByLabel('Memory'));
    fireEvent.click(await screen.findByRole('switch', { name: 'Enable memory' }));
    await waitFor(() => expect(settingsIpc.getConfig).toHaveBeenCalledTimes(3));
    await act(async () => finishOldRead(baseConfig()));

    expect(screen.getByRole('switch', { name: 'Enable memory' })).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(tabByLabel('Agent'));
    expect(screen.getByRole('switch', { name: 'Enable Agent Mode' })).toHaveAttribute('aria-checked', 'true');
  });

  it('keeps agent config pushed during the initial read through a later agent edit', async () => {
    let publish!: (agent: AppConfig['agent']) => void;
    const stale = baseConfig();
    const settingsIpc = createMockSettingsIpc({
      config: stale,
      registerAgentConfigChanged: (callback) => { publish = callback; },
    });
    let resolveInitial!: (config: AppConfig) => void;
    settingsIpc.getConfig = mock(() => new Promise<AppConfig>((resolve) => { resolveInitial = resolve; }));
    render(<SettingsWindow settingsIpc={settingsIpc} />);
    const discovered: AppConfig['agent'] = {
      ...stale.agent,
      mcpServers: [{
        id: 'files',
        displayName: 'Files',
        enabled: true,
        transport: { type: 'stdio', command: 'files-mcp', args: [], envVarNames: [] },
        discoveredTools: [{ name: 'read', description: 'Read a file', discoveredAt: '2026-11-14T00:00:00.000Z' }],
        toolPolicies: { 'files:read': 'alwaysAllow' },
      }],
    };

    act(() => publish(discovered));
    await act(async () => resolveInitial(stale));
    await waitForLoaded();
    fireEvent.click(tabByLabel('Agent'));
    fireEvent.click(screen.getByRole('switch', { name: 'Enable Agent Mode' }));

    await waitFor(() => expect(settingsIpc.setConfig).toHaveBeenCalledWith(
      'agent',
      { ...discovered, enabled: true },
    ));
  });

  it('unlocks the practice field after the mic check and keeps it through a trip to Settings', async () => {
    const mediaDevices = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia: () => new Promise(() => {}) },
    });
    try {
      renderSettings({
        config: baseConfig({
          onboarding: { status: 'pending' },
          transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' },
        }),
        managedLocalModelReady: true,
      });
      const field = () => screen.getByRole('textbox', { name: 'Practice Dictation field' });
      await waitFor(() => expect(screen.getByRole('button', {
        name: 'Start microphone check',
      }).hasAttribute('disabled')).toBe(false));
      expect(field()).toBeDisabled();

      fireEvent.click(screen.getByRole('button', { name: 'Start microphone check' }));
      fireEvent.click(await screen.findByRole('button', { name: 'My microphone works' }));
      await waitFor(() => expect(field()).toHaveFocus());

      fireEvent.click(screen.getByRole('button', { name: 'Configure an advanced provider' }));
      fireEvent.click(await screen.findByRole('button', { name: 'Back to setup' }));
      await waitFor(() => expect(field()).toHaveFocus());
      expect(field()).toBeEnabled();
    } finally {
      if (mediaDevices) Object.defineProperty(navigator, 'mediaDevices', mediaDevices);
      else Reflect.deleteProperty(navigator, 'mediaDevices');
    }
  });

  it('shows the practice Dictation as done until the user opens Settings', async () => {
    let complete!: () => void;
    const { settingsIpc } = renderSettings({
      config: baseConfig({
        onboarding: { status: 'pending' },
        setupChecklistDismissed: false,
        transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' },
      }),
      registerOnboardingCompleted: (callback) => { complete = callback; },
    });
    await screen.findByRole('heading', { name: 'Set up Dictation' });
    // Any config read would hang, so the done state and Open Settings must not depend on one.
    settingsIpc.getConfig = mock(() => new Promise<AppConfig>(() => {}));
    fireEvent.change(screen.getByRole('textbox', { name: 'Practice Dictation field' }), { target: { value: 'pasted words' } });

    await act(async () => complete());

    expect(screen.getByRole('textbox', { name: 'Practice Dictation field' })).toHaveValue('pasted words');
    expect(screen.getByText('Dictation inserted. Setup is complete.')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Open Settings' }));
    await waitForLoaded();
    expect(screen.queryByRole('region', { name: 'First-run setup' })).toBeNull();
  });

  it('opens on Home as the initial destination', async () => {
    renderSettings();

    expect(await screen.findByRole('tab', { name: 'Home' }, { timeout: SLOW_CI_TIMEOUT })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Readiness')).toBeInTheDocument();
  });

  it('opens the command palette with Ctrl+K and jumps to a section', async () => {
    renderSettings();
    await waitForLoaded();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const search = screen.getByRole('combobox', { name: 'Search settings and runs' });
    fireEvent.change(search, { target: { value: 'about' } });
    fireEvent.keyDown(search, { key: 'Enter' });

    expect(tabByLabel('About')).toHaveAttribute('aria-selected', 'true');
    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument();
  });

  it('folds the Agent detail pages while Agent Mode is off and opens them when it is on', async () => {
    const off = renderSettings();
    await waitForLoaded();
    expect(tabByLabel('Agent')).toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'MCP Servers' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Agent Mode', expanded: false }));
    expect(tabByLabel('MCP Servers')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Agent Mode', expanded: true }));
    expect(screen.queryByRole('tab', { name: 'MCP Servers' })).toBeNull();
    off.unmount();

    renderSettings({ config: baseConfig({ agent: { ...baseConfig().agent, enabled: true } }) });
    await waitForLoaded();
    expect(tabByLabel('MCP Servers')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Agent Mode' })).toBeNull();
  });

  it('opens a folded section reached from the palette and focuses its tab', async () => {
    renderSettings();
    await waitForLoaded();

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true });
    const search = screen.getByRole('combobox', { name: 'Search settings and runs' });
    fireEvent.change(search, { target: { value: 'skills' } });
    fireEvent.keyDown(search, { key: 'Enter' });

    expect(await screen.findByRole('tab', { name: 'Skills' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel')).toHaveAttribute('id', 'panel-skills');
  });

  it('changes the microphone from Shortcuts without visiting Agent settings', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();

    fireEvent.click(tabByLabel('Shortcuts & Mic'));
    fireEvent.click(screen.getByRole('combobox', { name: 'Microphone' }));
    fireEvent.click(await screen.findByRole('option', { name: 'USB Mic' }));

    await waitFor(() => expect(settingsIpc.setConfig).toHaveBeenCalledWith('selectedDeviceId', 'usb-1'));
  });

  it('returns focus to the opener when the palette is dismissed', async () => {
    renderSettings();
    await waitForLoaded();

    const opener = screen.getByRole('button', { name: /Search/ });
    opener.focus();
    fireEvent.click(opener);
    fireEvent.keyDown(screen.getByRole('combobox', { name: 'Search settings and runs' }), { key: 'Escape' });

    expect(screen.queryByRole('dialog', { name: 'Command palette' })).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });

  it('switches sections and exposes the active tab panel when a tab is clicked', async () => {
    renderSettings();
    await waitForLoaded();

    fireEvent.click(tabByLabel('About'));

    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveAttribute('id', 'panel-about');
    expect(panel).toHaveAttribute('aria-labelledby', 'tab-about');
    expect(tabByLabel('About')).toHaveAttribute('aria-selected', 'true');
    expect(tabByLabel('Transcription')).toHaveAttribute('aria-selected', 'false');
  });

  it('moves selection and focus with arrow keys across navigation', async () => {
    renderSettings();
    await waitForLoaded();

    const transcriptionTab = tabByLabel('Transcription');
    fireEvent.focus(transcriptionTab);
    fireEvent.keyDown(transcriptionTab, { key: 'ArrowDown' });

    expect(tabByLabel('Shortcuts & Mic')).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(tabByLabel('Shortcuts & Mic'), { key: 'ArrowUp' });
    expect(tabByLabel('Transcription')).toHaveAttribute('aria-selected', 'true');
  });

  it('jumps to the first section with Home and the last with End', async () => {
    renderSettings();
    await waitForLoaded();

    const shortcutsTab = tabByLabel('Shortcuts & Mic');
    fireEvent.focus(shortcutsTab);
    fireEvent.keyDown(shortcutsTab, { key: 'End' });
    expect(tabByLabel('About')).toHaveAttribute('aria-selected', 'true');

    fireEvent.keyDown(tabByLabel('About'), { key: 'Home' });
    expect(tabByLabel('Home')).toHaveAttribute('aria-selected', 'true');
  });
});

describe('Settings section reachability', () => {
  it('keeps credential availability unknown when the bridge cannot check storage', async () => {
    const config = baseConfig();
    config.transcription.activeProvider = 'openai';
    config.transcription.providers.openai.model = 'whisper-1';
    const settingsIpc = createMockSettingsIpc({ config });
    settingsIpc.getCredentialStatus = mock(async () => { throw new Error('bridge unavailable'); });
    render(<SettingsWindow settingsIpc={settingsIpc} />);
    await waitForLoaded();
    await screen.findByText('Unable to check secure credential storage.');
    expect(screen.getByText('Checking setup')).toBeInTheDocument();
    expect(screen.queryByText('Credential required')).toBeNull();
  });

  for (const provider of ['sarvam', 'openai'] as const) {
    it(`refreshes ${provider} setup after saving and removing credentials without changing config`, async () => {
      const config = baseConfig();
      config.transcription.activeProvider = provider;
      config.transcription.providers.openai.model = 'whisper-1';
      const settingsIpc = createMockSettingsIpc({ config });
      let exists = false;
      let notify: (credential: CredentialKind) => void = () => undefined;
      settingsIpc.onCredentialChanged = mock((callback: (credential: CredentialKind) => void) => {
        notify = callback;
        return undefined;
      });
      settingsIpc.getCredentialStatus = mock(async () => ({ available: true, exists }));
      settingsIpc.saveCredential = mock(async (credential: CredentialKind) => {
        exists = true;
        notify(credential);
        return { available: true, exists };
      });
      settingsIpc.removeCredential = mock(async (credential: CredentialKind) => {
        exists = false;
        notify(credential);
        return { available: true, exists };
      });
      render(<SettingsWindow settingsIpc={settingsIpc} />);
      await waitForLoaded();
      expect(await screen.findByText('Credential required')).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText(provider === 'sarvam' ? 'Sarvam API key' : 'OpenAI API key'), { target: { value: 'test-secret' } });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Save key' })); });
      expect(await screen.findByText('Configured')).toBeInTheDocument();
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Remove key' })); });
      expect(await screen.findByText('Credential required')).toBeInTheDocument();
      expect(settingsIpc.setConfig).not.toHaveBeenCalled();
    });
  }

  it('shows provider-neutral local transcription controls', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();

    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveTextContent('Local whisper.cpp');
    expect(screen.getByRole('switch', { name: 'Clean transcription' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Endpoint' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Check server' }));
    await waitFor(() => expect(settingsIpc.checkTranscriptionServer).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('Reachable')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Task' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Spoken language' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Add dictionary word' })).toBeInTheDocument();
  });

  it('does not report a server check against an endpoint the user has since edited', async () => {
    const { settingsIpc } = renderSettings();
    let answer!: (reachable: boolean) => void;
    (settingsIpc.checkTranscriptionServer as ReturnType<typeof mock>).mockImplementation(
      () => new Promise<boolean>((resolve) => { answer = resolve; }),
    );
    await waitForLoaded();

    fireEvent.click(screen.getByRole('button', { name: 'Check server' }));
    await waitFor(() => expect(settingsIpc.checkTranscriptionServer).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByRole('textbox', { name: 'Endpoint' }), { target: { value: 'http://localhost:9090/inference' } });
    await act(async () => answer(true));

    expect(screen.queryByText('Reachable')).toBeNull();
    expect(screen.getByRole('button', { name: 'Check server' })).not.toBeDisabled();
  });

  it('sets up the Corrected formatter from Batch without saving an incomplete profile', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();

    fireEvent.click(screen.getByRole('combobox', { name: 'Dictation mode' }));
    fireEvent.click(await screen.findByRole('option', { name: /Corrected Dictation/ }));

    const turnOn = await screen.findByRole('button', { name: 'Turn on Corrected Dictation' });
    expect(turnOn).toBeDisabled();
    const url = screen.getByRole('textbox', { name: 'Formatter base URL' });
    fireEvent.change(url, { target: { value: 'http://127.0.0.1:11434/v1' } });
    fireEvent.blur(url);
    expect(settingsIpc.patchTranscriptionConfig).not.toHaveBeenCalled();

    const model = screen.getByRole('textbox', { name: 'Formatter model' });
    fireEvent.change(model, { target: { value: 'formatter' } });
    fireEvent.blur(model);
    fireEvent.click(screen.getByRole('switch', { name: 'Allow transcript processing' }));
    await waitFor(() => expect(turnOn).toBeEnabled());
    expect(screen.getByRole('combobox', { name: 'Dictation mode' })).toHaveTextContent(/^Dictation$/);

    fireEvent.click(turnOn);
    await waitFor(() => expect(settingsIpc.patchTranscriptionConfig).toHaveBeenLastCalledWith({ dictation: {
      mode: 'corrected',
      formatter: expect.objectContaining({ baseUrl: 'http://127.0.0.1:11434/v1', model: 'formatter', processingConsent: true }),
    } }));
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Dictation mode' })).toHaveTextContent('Corrected Dictation'));
    expect(screen.queryByRole('button', { name: 'Turn on Corrected Dictation' })).toBeNull();
  });

  it('restores the active formatter endpoint when main rejects an edit', async () => {
    renderSettings({
      failPatch: 'Formatter changes could not be saved.',
      config: baseConfig({ dictation: { mode: 'corrected', formatter: {
        baseUrl: 'http://127.0.0.1:11434/v1', model: 'formatter', apiKeyEnvVar: '',
        apiKeySource: 'environment', processingConsent: true,
      } } }),
    });
    await waitForLoaded();
    const url = screen.getByRole('textbox', { name: 'Formatter base URL' });
    fireEvent.change(url, { target: { value: 'http://127.0.0.1:1234/v1' } });
    fireEvent.blur(url);
    expect(await screen.findByText('Formatter changes could not be saved.')).toBeInTheDocument();
    await waitFor(() => expect(url).toHaveValue('http://127.0.0.1:11434/v1'));
  });

  it('keeps a streaming provider on the same two modes, explains its preview, and allows Push to Talk', async () => {
    const current = baseConfig();
    const { settingsIpc } = renderSettings({ config: {
      ...current,
      transcription: { ...current.transcription, activeProvider: 'whisper-live-kit' },
    } });
    await waitForLoaded();

    expect(screen.getByText(/shows a preview while you speak\.$/)).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Clean transcription' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('combobox', { name: 'Dictation mode' }));
    expect((await screen.findAllByRole('option')).map((option) => option.textContent)).toEqual(['Dictation', 'Corrected Dictation']);
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' });

    fireEvent.click(tabByLabel('Shortcuts & Mic'));
    fireEvent.click(screen.getByRole('combobox', { name: 'Dictation activation mode' }));
    expect(await screen.findByRole('option', { name: 'Push to Talk' })).toBeInTheDocument();
    expect(settingsIpc.patchTranscriptionConfig).not.toHaveBeenCalled();
  });

  it('switches provider in one save and explains what main changed', async () => {
    const { settingsIpc } = renderSettings({ config: baseConfig({ task: 'translate' }) });
    await waitForLoaded();

    fireEvent.click(screen.getByRole('combobox', { name: 'Provider' }));
    fireEvent.click(await screen.findByRole('option', { name: /^Microsoft Azure Speech/ }));

    expect(await screen.findByText(/Task is now Transcribe because .+ doesn't translate\./)).toBeInTheDocument();
    expect(settingsIpc.patchTranscriptionConfig).toHaveBeenCalledTimes(1);
    expect(settingsIpc.setConfig).not.toHaveBeenCalled();
    expect(screen.queryByRole('combobox', { name: 'Task' })).toBeNull();
  });

  it('restores the saved provider and shows main\'s reason when a switch is rejected', async () => {
    renderSettings({ failPatch: 'Transcription settings are locked.' });
    await waitForLoaded();

    fireEvent.click(screen.getByRole('combobox', { name: 'Provider' }));
    fireEvent.click(await screen.findByRole('option', { name: /^OpenAI/ }));

    expect(await screen.findByText('Transcription settings are locked.')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveTextContent('Local whisper.cpp'));
  });

  it('shows provider groups, descriptions, and readiness', async () => {
    renderSettings();
    await waitForLoaded();

    expect(screen.getByText('Configured')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('combobox', { name: 'Provider' }));

    const options = await screen.findAllByRole('option');
    expect(options).toHaveLength(TRANSCRIPTION_PROVIDER_IDS.length);
    expect(options.some((option) => option.textContent?.includes('OpenAI'))).toBe(true);
    expect(screen.getByText('Cloud')).toBeInTheDocument();
    expect(screen.getByText('Custom')).toBeInTheDocument();
    expect(screen.getByText('OpenAI batch audio transcription.')).toBeInTheDocument();
  });

  it('shows provider-native Microsoft Azure Speech setup without a model field', async () => {
    const config = baseConfig();
    const { settingsIpc } = renderSettings({
      config: {
        ...config,
        transcription: {
          activeProvider: 'azure-speech',
          providers: {
            ...config.transcription.providers,
            azureSpeech: { endpoint: '', region: 'centralindia' },
            googleCloudSpeech: { project: '', location: 'global', model: '', credentialSource: 'service-account' },
            nvidiaSpeechNim: { endpoint: '', model: '', auth: 'none', headerName: '', supportsAutomaticLanguageDetection: false, supportsTranslation: false, supportsDictionaryHints: false },
          },
        },
      },
    });
    await waitForLoaded();

    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveTextContent('Microsoft Azure Speech');
    expect(screen.getByRole('textbox', { name: 'Resource endpoint' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Region' })).toHaveValue('centralindia');
    expect(screen.getByLabelText('Azure Speech key')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Model' })).toBeNull();
    expect(screen.queryByRole('button', { name: /Check/ })).toBeNull();
    expect(screen.getByRole('note', { name: 'Transcription privacy note' })).toHaveTextContent('Microsoft Azure');
    expect(screen.getByText(/does not send test audio or make a billable Azure request/i)).toBeInTheDocument();

    expect(screen.queryByRole('combobox', { name: 'Task' })).toBeNull();
    expect(settingsIpc.checkTranscriptionServer).not.toHaveBeenCalled();
  });

  it('shows Google Cloud setup, secure document import, explicit limitations, and advanced ADC', async () => {
    const current = baseConfig();
    renderSettings({ config: {
      ...current,
      language: 'en',
      transcription: {
        ...current.transcription,
        activeProvider: 'google-cloud-speech-v2',
        providers: {
          ...current.transcription.providers,
          googleCloudSpeech: { project: 'sample-project-123', location: 'global', model: 'short', credentialSource: 'service-account' },
        },
      },
    } });
    await waitForLoaded();

    expect(screen.getByRole('textbox', { name: 'Project ID' })).toHaveValue('sample-project-123');
    expect(screen.getByRole('textbox', { name: 'Location' })).toHaveValue('global');
    expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('short');
    expect(screen.getByLabelText('Service-account JSON document')).toHaveAttribute('type', 'file');
    expect(screen.getByText(/stop automatically at 55 seconds/i)).toBeInTheDocument();
    expect(screen.getByRole('note', { name: 'Transcription privacy note' })).toHaveTextContent('Google Cloud');
    fireEvent.click(screen.getByText('Advanced'));
    expect(screen.getByRole('combobox', { name: 'Credential source' })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Task' })).toBeNull();
    fireEvent.click(screen.getByRole('combobox', { name: 'Spoken language' }));
    expect(await screen.findByRole('option', { name: 'English' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Auto-detect/ })).toBeNull();
  });

  it('shows self-hosted NVIDIA Speech NIM fields and an unauthenticated connectivity check', async () => {
    const current = baseConfig();
    renderSettings({ config: {
      ...current,
      language: 'en',
      transcription: {
        ...current.transcription,
        activeProvider: 'nvidia-speech-nim',
        providers: {
          ...current.transcription.providers,
          nvidiaSpeechNim: { ...current.transcription.providers.nvidiaSpeechNim, endpoint: 'http://localhost:9000/v1/audio/transcriptions', model: 'nvidia/parakeet' },
        },
      },
    } });
    await waitForLoaded();

    expect(screen.getByRole('textbox', { name: 'Endpoint' })).toHaveValue('http://localhost:9000/v1/audio/transcriptions');
    expect(screen.getByRole('textbox', { name: 'Model' })).toHaveValue('nvidia/parakeet');
    expect(screen.getByRole('button', { name: 'Check connectivity' })).toBeInTheDocument();
    expect(screen.getByText(/one you host, not an NVIDIA managed cloud service/i)).toBeInTheDocument();
    expect(screen.getByRole('note', { name: 'Transcription privacy note' })).toHaveTextContent('configured NVIDIA Speech NIM endpoint');
  });

  it('shows explicit WhisperLiveKit Batch setup, secure auth, and readiness', async () => {
    const current = baseConfig();
    const { settingsIpc } = renderSettings({ config: {
      ...current,
      dictionary: ['Shuddhalekhan'],
      transcription: {
        ...current.transcription,
        activeProvider: 'whisper-live-kit',
        providers: {
          ...current.transcription.providers,
          whisperLiveKit: { baseUrl: 'http://127.0.0.1:8000', auth: 'none' },
        },
      },
    } });
    await waitForLoaded();

    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveTextContent('WhisperLiveKit');
    expect(screen.getByRole('textbox', { name: 'Base URL' })).toHaveValue('http://127.0.0.1:8000');
    expect(screen.getByRole('combobox', { name: 'Authentication' })).toHaveTextContent('None (local service)');
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeInTheDocument();
    expect(await screen.findByText('Ready')).toBeInTheDocument();
    expect(screen.getByText(/doesn't keep it open/i)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Add dictionary word' })).toBeNull();
    expect(screen.getByText(/Your 1 saved word stays available for other providers/i)).toBeInTheDocument();

    fireEvent.change(screen.getByRole('textbox', { name: 'Base URL' }), {
      target: { value: 'http://127.0.0.1:8001' },
    });
    fireEvent.blur(screen.getByRole('textbox', { name: 'Base URL' }));
    await waitFor(() => expect(settingsIpc.setConfig).toHaveBeenCalled());
    expect(screen.queryByText('Ready')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('combobox', { name: 'Authentication' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Bearer token' }));
    expect(await screen.findByLabelText('Bearer token')).toBeInTheDocument();
  });

  function sarvamConfig(overrides: Partial<AppConfig> = {}, sarvam: AppConfig['transcription']['providers']['sarvam'] = { model: 'saaras:v4', mode: 'transcribe' }): AppConfig {
    const current = baseConfig(overrides);
    return {
      ...current,
      transcription: {
        ...current.transcription,
        activeProvider: 'sarvam',
        providers: { ...current.transcription.providers, sarvam },
      },
    };
  }

  it('shows Sarvam setup and switches dictionary and filler controls with model and mode', async () => {
    const { settingsIpc } = renderSettings({
      config: sarvamConfig({ language: 'hi', dictionary: ['Shuddhalekhan'] }, { model: 'saaras:v4', mode: 'verbatim' }),
    });
    await waitForLoaded();

    expect(screen.getByRole('combobox', { name: 'Provider' })).toHaveTextContent('Sarvam AI');
    expect(screen.getByLabelText('Sarvam API key')).toBeInTheDocument();
    expect(settingsIpc.getCredentialStatus).toHaveBeenCalledWith('sarvam-api-key');
    expect(screen.getByRole('combobox', { name: 'Spoken language' })).toHaveTextContent('Hindi');
    expect(screen.getByText(/stop automatically at Sarvam.s 30-second/i)).toBeInTheDocument();
    expect(screen.getByRole('note', { name: 'Transcription privacy note' })).toHaveTextContent('Sarvam AI');
    expect(screen.queryByRole('switch', { name: 'Clean transcription' })).toBeNull();
    expect(screen.getByText(/Clean transcription is off while Sarvam verbatim mode is selected/)).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Add dictionary word' })).toBeEnabled();

    fireEvent.click(screen.getByRole('combobox', { name: 'Model' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Saaras v3' }));

    // Saved words go dormant rather than being deleted, so switching back restores them.
    expect(await screen.findByText('Saaras v3 does not use dictionary hints. Your 1 saved word stays available for other providers.')).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Add dictionary word' })).toBeNull();
    expect(settingsIpc.patchTranscriptionConfig).toHaveBeenCalledWith({ transcription: expect.objectContaining({
      providers: expect.objectContaining({ sarvam: { model: 'saaras:v3', mode: 'verbatim' } }),
    }) });
    expect(settingsIpc.setConfig).not.toHaveBeenCalledWith('dictionary', expect.anything());
    expect((await settingsIpc.getConfig()).dictionary).toEqual(['Shuddhalekhan']);
  });

  it('holds Saaras v4 dictionary additions to its limits while an oversized list can still shrink', async () => {
    const imported = Array.from({ length: 51 }, (_, index) => `term${index}`);
    const { settingsIpc } = renderSettings({ config: sarvamConfig({ dictionary: imported }) });
    await waitForLoaded();
    const tooMany = 'This model supports at most 50 distinct dictionary terms.';
    expect(screen.getByText(tooMany)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Remove term50' }));
    await waitFor(() => expect(settingsIpc.patchTranscriptionConfig).toHaveBeenCalledWith({ dictionary: imported.slice(0, 50) }));
    await waitFor(() => expect(screen.queryByText(tooMany)).toBeNull());

    const input = screen.getByRole('textbox', { name: 'Add dictionary word' });
    fireEvent.change(input, { target: { value: 'one-too-many' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByText(tooMany)).toBeInTheDocument();
    expect(input).toHaveValue('one-too-many');

    fireEvent.click(screen.getByRole('button', { name: 'Remove term0' }));
    await waitFor(() => expect(screen.queryByText(tooMany)).toBeNull());
    fireEvent.change(input, { target: { value: 'x'.repeat(65) } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(screen.getByText('Dictionary terms must be 64 characters or fewer for this model.')).toBeInTheDocument();
    expect(settingsIpc.patchTranscriptionConfig).toHaveBeenCalledTimes(2);
  });

  for (const [language, code] of [['Hindi', 'hi'], ['Nepali', 'ne'], ['Sindhi', 'sd'], ['Sanskrit', 'sa'], ['Assamese', 'as']] as const) {
    it(`keeps shared ${language} usable after switching from Sarvam to OpenAI and local Whisper`, async () => {
      const { settingsIpc } = renderSettings({ config: sarvamConfig() });
      await waitForLoaded();
      fireEvent.click(screen.getByRole('combobox', { name: 'Spoken language' }));
      fireEvent.click(await screen.findByRole('option', { name: language }));
      await waitFor(() => expect(settingsIpc.patchTranscriptionConfig).toHaveBeenCalledWith({ language: code }));

      for (const provider of ['OpenAI', 'Local whisper.cpp']) {
        fireEvent.click(screen.getByRole('combobox', { name: 'Provider' }));
        fireEvent.click(await screen.findByRole('option', { name: new RegExp(`^${provider}`) }));
        await waitFor(() => expect(screen.getByRole('combobox', { name: 'Spoken language' })).toHaveTextContent(language));
        expect((await settingsIpc.getConfig()).language).toBe(code);
        expect(screen.queryByRole('alert')).toBeNull();
      }
    });
  }

  it('offers code-mixed output only with Sarvam and says so when a provider switch turns it into Roman', async () => {
    const { settingsIpc } = renderSettings({ config: sarvamConfig() });
    await waitForLoaded();
    fireEvent.click(screen.getByRole('combobox', { name: 'Output script' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Code-mixed' }));
    await waitFor(() => expect(settingsIpc.patchTranscriptionConfig).toHaveBeenCalledWith({ script: 'codemix' }));
    // The script replaces Sarvam's own mode, so the mode picker would only lie.
    expect(screen.queryByRole('combobox', { name: 'Output mode' })).toBeNull();

    fireEvent.click(screen.getByRole('combobox', { name: 'Provider' }));
    fireEvent.click(await screen.findByRole('option', { name: /^OpenAI/ }));
    expect(await screen.findByText(/Output script is now Roman because .+ doesn't write code-mixed text\./)).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Output script' })).toHaveTextContent('Roman (Latin letters)');
    fireEvent.click(screen.getByRole('combobox', { name: 'Output script' }));
    expect(screen.queryByRole('option', { name: 'Code-mixed' })).toBeNull();
  });

  it('replaces the Sarvam output mode for translation and flags unsupported languages without overwriting them', async () => {
    const { settingsIpc } = renderSettings({ config: sarvamConfig({ task: 'translate', script: 'native', language: 'fr' }) });
    await waitForLoaded();

    expect(screen.queryByRole('combobox', { name: 'Output mode' })).toBeNull();
    expect(screen.getByText(/Sarvam returns English text/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('is not supported by Saaras v4. Choose a supported language.');
    expect(settingsIpc.setConfig).not.toHaveBeenCalled();
    expect(settingsIpc.patchTranscriptionConfig).not.toHaveBeenCalled();
  });

  it('shows the microphone on the Shortcuts section without a shared activation setting', async () => {
    renderSettings();
    await waitForLoaded();

    fireEvent.click(tabByLabel('Shortcuts & Mic'));

    expect(screen.queryByRole('combobox', { name: 'Recording activation' })).not.toBeInTheDocument();
    expect(screen.getByText('Microphone')).toBeInTheDocument();
  });

  it('shows both hotkey displays on the Shortcuts section', async () => {
    renderSettings();
    await waitForLoaded();

    fireEvent.click(tabByLabel('Shortcuts & Mic'));

    const panel = screen.getByRole('tabpanel');
    expect(within(panel).getByText('Dictation')).toBeInTheDocument();
    expect(within(panel).getByText('Agent Mode')).toBeInTheDocument();
    expect(within(panel).getByText('Ctrl').closest('kbd')).toBeInTheDocument();
    expect(within(panel).getByText('Alt').closest('kbd')).toBeInTheDocument();
    expect(panel.querySelectorAll('kbd')).toHaveLength(4);
  });

  it('shows the shortcut the Linux desktop actually assigned once main finishes checking', async () => {
    let push!: (status: DesktopStatus) => void;
    renderSettings({
      config: baseConfig({ agent: { ...baseConfig().agent, enabled: true } }),
      desktopStatus: { shortcuts: { backend: 'initializing' }, delivery: WINDOWS_STATUS.delivery },
      registerDesktopStatusChanged: (callback) => { push = callback; },
    });
    await waitForLoaded();
    fireEvent.click(tabByLabel('Shortcuts & Mic'));
    expect(await screen.findAllByText('Checking whether the shortcut is active…')).toHaveLength(2);

    act(() => push({
      shortcuts: { backend: 'portal', triggers: { dictation: 'Super+D', agent: null } },
      delivery: WINDOWS_STATUS.delivery,
    }));

    expect(await screen.findByLabelText('Dictation shortcut: Super+D')).toBeInTheDocument();
    expect(screen.getByLabelText('Agent Mode shortcut: Not assigned')).toBeInTheDocument();
    expect(screen.getByText(/Your desktop has not assigned Alt \+ /)).toBeInTheDocument();
    expect(screen.queryByText(/input group access/)).toBeNull();
  });

  it('explains that evdev shortcuts still reach the focused app', async () => {
    renderSettings({ desktopStatus: { shortcuts: { backend: 'evdev' }, delivery: WINDOWS_STATUS.delivery } });
    await waitForLoaded();
    fireEvent.click(tabByLabel('Shortcuts & Mic'));

    expect(await screen.findByText(/input group access/)).toBeInTheDocument();
  });

  it('keeps the current engine\'s readiness when a late result for another engine arrives', async () => {
    const { settingsIpc } = renderSettings({
      config: baseConfig({ transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' } }),
      transcriptionReadiness: { providerId: 'managed-local', state: 'unavailable', message: 'Install the recommended local speech model to start Dictation.', checkedAt: null },
    });
    const engine = await screen.findByRole('button', { name: /Speech engine/ }, { timeout: SLOW_CI_TIMEOUT });
    await waitFor(() => expect(engine).toHaveTextContent('Not ready'));

    const [[broadcast]] = (settingsIpc.onTranscriptionReadinessChanged as ReturnType<typeof mock>).mock.calls as [[(readiness: import('../../../types/ipc').TranscriptionReadiness) => void]];
    act(() => broadcast({ providerId: 'whisper-live-kit', state: 'ready', message: 'Live preview connection test passed.', checkedAt: null }));

    expect(engine).toHaveTextContent('Not ready');
    expect(engine).toHaveTextContent('Install the recommended local speech model');
  });

  it('warns on Home before recording when Wayland cannot insert text, without blocking Agent Mode', async () => {
    renderSettings({
      config: baseConfig({ agent: { ...baseConfig().agent, enabled: true } }),
      transcriptionReadiness: { providerId: 'local-whisper-cpp', state: 'ready', message: 'Settings are complete. The connection hasn\'t been tested.', checkedAt: null },
      desktopStatus: {
        shortcuts: { backend: 'portal', triggers: { dictation: 'Super+D', agent: 'Super+A' } },
        delivery: { available: false, message: 'This Wayland desktop does not allow typing into other apps.' },
      },
    });

    const insertion = await screen.findByRole('button', { name: /Text insertion/ }, { timeout: SLOW_CI_TIMEOUT });
    await waitFor(() => expect(insertion).toHaveTextContent('This Wayland desktop does not allow typing into other apps.'));
    expect(insertion).toHaveTextContent('Unavailable');
    // The base config's engine is only settings-validated, so Home must not claim it is Ready.
    expect(screen.getByRole('button', { name: /Speech engine/ })).toHaveTextContent('Configured');
    expect(screen.getByRole('button', { name: /Agent Mode/ })).toHaveTextContent('On');
    expect(screen.getByLabelText('Super+A')).toBeInTheDocument();
  });

  it('turns on KDE Wayland best-effort insertion through main setup and shows its limits once ready', async () => {
    let push: ((status: DesktopStatus) => void) | undefined;
    const shortcuts = { backend: 'portal', triggers: { dictation: 'Super+D' } } as const;
    const { settingsIpc } = renderSettings({
      desktopStatus: {
        shortcuts,
        delivery: { available: false, message: 'Automatic insertion is unavailable on Wayland.' },
        waylandInsertion: { state: 'off', message: 'Off.' },
      },
      registerDesktopStatusChanged: (callback) => { push = callback; },
    });
    await waitForLoaded();

    const toggle = await screen.findByRole('switch', { name: 'Best-effort insertion (test mode)' }, { timeout: SLOW_CI_TIMEOUT });
    expect(toggle).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(toggle);
    expect(settingsIpc.setWaylandInsertion).toHaveBeenCalledWith(true);

    act(() => push?.({
      shortcuts,
      delivery: { available: true, message: 'Best-effort test mode.' },
      waylandInsertion: { state: 'ready', message: 'Best-effort test mode: a change to another field inside that same window is not detected.' },
    }));
    await waitFor(() => expect(toggle).toHaveAttribute('aria-checked', 'true'));
    expect(screen.getByText(/another field inside that same window is not detected/)).toBeInTheDocument();
  });

  it('captures and saves a normalized shortcut inline on release', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();
    fireEvent.click(tabByLabel('Shortcuts & Mic'));

    fireEvent.click(screen.getAllByRole('button', { name: 'Change' })[0]);
    const capture = await screen.findByRole('group', { name: 'Capture Dictation shortcut' }, { timeout: SLOW_CI_TIMEOUT });
    expect(await screen.findByText(/Recording a new Dictation shortcut/i, {}, { timeout: SLOW_CI_TIMEOUT })).toBeInTheDocument();
    expect(settingsIpc.beginShortcutCapture).toHaveBeenCalledTimes(1);

    await act(async () => {
      capture.focus();
      fireEvent.keyDown(capture, { code: 'ControlRight', key: 'Control' });
      fireEvent.keyDown(capture, { code: 'KeyR', key: 'r' });
      fireEvent.keyUp(capture, { code: 'KeyR', key: 'r' });
      fireEvent.keyUp(capture, { code: 'ControlRight', key: 'Control' });
    });

    await waitFor(() => {
      expect(settingsIpc.setConfig).toHaveBeenCalledWith(
        'shortcuts',
        expect.objectContaining({
          dictation: {
            binding: { keyCode: 0x52, modifiers: ['ctrl'] },
            activationMode: 'push-to-talk',
          },
        }),
      );
    }, { timeout: SLOW_CI_TIMEOUT });
    expect(settingsIpc.endShortcutCapture).toHaveBeenCalledTimes(1);
    expect(screen.getByText('Settings saved')).toBeInTheDocument();
  }, SLOW_CI_TEST_TIMEOUT);

  it('requires Use anyway before saving a disruptive bare-key shortcut', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();
    fireEvent.click(tabByLabel('Shortcuts & Mic'));

    fireEvent.click(screen.getAllByRole('button', { name: 'Change' })[0]);
    const capture = await screen.findByRole('group', { name: 'Capture Dictation shortcut' }, { timeout: SLOW_CI_TIMEOUT });
    expect(await screen.findByText(/Recording a new Dictation shortcut/i, {}, { timeout: SLOW_CI_TIMEOUT })).toBeInTheDocument();
    await act(async () => {
      capture.focus();
      fireEvent.keyDown(capture, { code: 'KeyR', key: 'r' });
      fireEvent.keyUp(capture, { code: 'KeyR', key: 'r' });
    });

    expect(await screen.findByText('This shortcut can disrupt normal typing', {}, { timeout: SLOW_CI_TIMEOUT })).toBeInTheDocument();
    expect(settingsIpc.setConfig).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Use anyway' }));

    await waitFor(() => expect(settingsIpc.setConfig).toHaveBeenCalledWith(
      'shortcuts',
      expect.objectContaining({
        dictation: expect.objectContaining({ binding: { keyCode: 0x52, modifiers: [] } }),
      }),
    ), { timeout: SLOW_CI_TIMEOUT });
  }, SLOW_CI_TEST_TIMEOUT);

  it('rejects an ambiguous binding and restores normal hook operation on Escape', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();
    fireEvent.click(tabByLabel('Shortcuts & Mic'));

    const change = screen.getAllByRole('button', { name: 'Change' })[0];
    fireEvent.click(change);
    const capture = await screen.findByRole('group', { name: 'Capture Dictation shortcut' }, { timeout: SLOW_CI_TIMEOUT });
    expect(await screen.findByText(/Recording a new Dictation shortcut/i, {}, { timeout: SLOW_CI_TIMEOUT })).toBeInTheDocument();
    await act(async () => {
      capture.focus();
      fireEvent.keyDown(capture, { code: 'AltLeft', key: 'Alt' });
      fireEvent.keyDown(capture, { code: 'MetaLeft', key: 'Meta' });
      fireEvent.keyUp(capture, { code: 'AltLeft', key: 'Alt' });
      fireEvent.keyUp(capture, { code: 'MetaLeft', key: 'Meta' });
    });

    expect(await screen.findByText(/cannot use the same shortcut/i, {}, { timeout: SLOW_CI_TIMEOUT })).toBeInTheDocument();
    expect(settingsIpc.setConfig).not.toHaveBeenCalled();
    fireEvent.keyDown(capture, { code: 'Escape', key: 'Escape' });

    await waitFor(() => expect(settingsIpc.endShortcutCapture).toHaveBeenCalledTimes(1), { timeout: SLOW_CI_TIMEOUT });
    expect(await screen.findByText(/capture cancelled/i, {}, { timeout: SLOW_CI_TIMEOUT })).toBeInTheDocument();
  }, SLOW_CI_TEST_TIMEOUT);

  it('resumes global shortcuts when the user leaves Shortcuts while capture is still starting', async () => {
    const { settingsIpc } = renderSettings();
    let suspended!: () => void;
    (settingsIpc.beginShortcutCapture as ReturnType<typeof mock>).mockImplementation(
      () => new Promise<void>((resolve) => { suspended = resolve; }),
    );
    await waitForLoaded();
    fireEvent.click(tabByLabel('Shortcuts & Mic'));

    fireEvent.click(screen.getAllByRole('button', { name: 'Change' })[0]);
    expect(settingsIpc.beginShortcutCapture).toHaveBeenCalledTimes(1);
    fireEvent.click(tabByLabel('Home'));
    expect(settingsIpc.endShortcutCapture).toHaveBeenCalledTimes(1);

    await act(async () => suspended());
    expect(settingsIpc.endShortcutCapture).toHaveBeenCalledTimes(1);
  }, SLOW_CI_TEST_TIMEOUT);

  it('clears a binding with idle Backspace and toggles session-only pause', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();
    fireEvent.click(tabByLabel('Shortcuts & Mic'));

    const pause = screen.getByRole('switch', { name: 'Pause global shortcuts' });
    fireEvent.click(pause);
    await waitFor(() => expect(settingsIpc.setShortcutsPaused).toHaveBeenCalledWith(true), { timeout: SLOW_CI_TIMEOUT });
    expect(await screen.findByText(/Global shortcuts are paused/i, {}, { timeout: SLOW_CI_TIMEOUT })).toBeInTheDocument();

    fireEvent.click(screen.getAllByRole('button', { name: 'Change' })[0]);
    const capture = await screen.findByRole('group', { name: 'Capture Dictation shortcut' }, { timeout: SLOW_CI_TIMEOUT });
    expect(await screen.findByText(/Recording a new Dictation shortcut/i, {}, { timeout: SLOW_CI_TIMEOUT })).toBeInTheDocument();
    await act(async () => {
      capture.focus();
      fireEvent.keyDown(capture, { code: 'Backspace', key: 'Backspace' });
    });

    await waitFor(() => expect(settingsIpc.setConfig).toHaveBeenCalledWith(
      'shortcuts',
      expect.objectContaining({ dictation: expect.objectContaining({ binding: null }) }),
    ), { timeout: SLOW_CI_TIMEOUT });
  }, SLOW_CI_TEST_TIMEOUT);

  it('migrates a legacy thinking profile to its reasoning level', async () => {
    const config = baseConfig();
    renderSettings({
      config: {
        ...config,
        agent: {
          ...config.agent,
          provider: {
            ...config.agent.provider,
            thinkingEnabled: true,
            reasoningEffort: 'medium',
          },
        },
      },
    });
    await waitForLoaded();

    fireEvent.click(tabByLabel('Agent'));

    expect(screen.getByRole('combobox', { name: 'Reasoning' })).toHaveTextContent('Medium');
  });

  it('shows a saved credential as replaceable without repopulating its value', async () => {
    const config = baseConfig();
    renderSettings({
      config: {
        ...config,
        agent: {
          ...config.agent,
          provider: { ...config.agent.provider, apiKeySource: 'stored' },
        },
      },
      credentialStatus: { available: true, exists: true },
    });
    await waitForLoaded();

    fireEvent.click(tabByLabel('Agent'));

    const input = await screen.findByLabelText('Saved API key');
    expect(input).toHaveValue('');
    expect(screen.getByRole('button', { name: 'Replace key' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Remove key' })).toBeInTheDocument();
    expect(screen.getByText('Saved securely')).toBeInTheDocument();
  });

  it('shows the release-scoped notes bundled with the installed version', async () => {
    renderSettings({
      releaseNotes: {
        version: '4.6.0',
        notes: '### Updates\n- Added visible release notes.',
      },
    });
    await waitForLoaded();

    fireEvent.click(tabByLabel('About'));

    expect(screen.getByRole('heading', { name: "What's new" })).toBeInTheDocument();
    expect(screen.getByText('v4.6.0')).toBeInTheDocument();
    expect(screen.getByText('Added visible release notes.')).toBeInTheDocument();
  });

  it('hydrates MCP connection status from the main-owned snapshot', async () => {
    const config = baseConfig({ agent: { ...baseConfig().agent, enabled: true } });
    config.agent.mcpServers = [{
      id: 'mail',
      displayName: 'Mail',
      enabled: true,
      transport: { type: 'http', url: 'https://mail.example.com/mcp', redirect: 'error' },
      discoveredTools: [],
      toolPolicies: {},
    }];
    renderSettings({
      config,
      mcpStatusSnapshot: {
        revision: 4,
        servers: [{ serverId: 'mail', status: 'connected' }],
      },
    });
    await waitForLoaded();

    fireEvent.click(tabByLabel('MCP Servers'));
    expect(await screen.findByText('connected')).toBeInTheDocument();
  });

  it('manages skills and memory while Agent Mode is off', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();

    fireEvent.click(screen.getByRole('button', { name: 'Agent Mode', expanded: false }));
    fireEvent.click(tabByLabel('Skills'));
    expect(await screen.findByText(/No skills yet/)).toBeInTheDocument();
    fireEvent.click(tabByLabel('Memory'));
    expect(await screen.findByText('No saved facts yet.')).toBeInTheDocument();
    expect(screen.getByRole('switch', { name: 'Enable memory' })).not.toBeChecked();
    expect(settingsIpc.listSkills).toHaveBeenCalled();
    expect(settingsIpc.getMemory).toHaveBeenCalled();
  });

  it('shows the first-run setup checklist on Transcription until dismissed', async () => {
    renderSettings({ config: baseConfig({ setupChecklistDismissed: false }) });
    await waitForLoaded();

    expect(screen.getByRole('region', { name: 'First-run setup' })).toBeInTheDocument();
    expect(screen.getByText('Set the whisper.cpp endpoint')).toBeInTheDocument();
    expect(screen.getByText(`Try a dictation (Ctrl + ${process.platform === 'linux' ? 'Super' : 'Win'})`)).toBeInTheDocument();
  });

  it('points fresh WhisperLiveKit setups at its readiness in the checklist', async () => {
    const config = baseConfig({ setupChecklistDismissed: false });
    renderSettings({
      config: {
        ...config,
        transcription: {
          ...config.transcription,
          activeProvider: 'whisper-live-kit',
        },
      },
    });
    await waitForLoaded();

    expect(
      screen.getByText('Start WhisperLiveKit and test the connection'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Set the whisper.cpp endpoint')).toBeNull();
  });

  it('marks the streaming checklist item Done only when WhisperLiveKit readiness is ready', async () => {
    const config = baseConfig({ setupChecklistDismissed: false });
    renderSettings({
      config: {
        ...config,
        transcription: { ...config.transcription, activeProvider: 'whisper-live-kit' },
      },
    });
    await waitForLoaded();

    const item = screen.getByText('Start WhisperLiveKit and test the connection').closest('button');
    expect(item).not.toBeNull();
    await waitFor(() => {
      expect(within(item as HTMLElement).getByText('Done')).toBeInTheDocument();
    });
  });

  it('keeps the streaming checklist item To do when WhisperLiveKit readiness is unavailable', async () => {
    const config = baseConfig({ setupChecklistDismissed: false });
    renderSettings({
      config: {
        ...config,
        transcription: { ...config.transcription, activeProvider: 'whisper-live-kit' },
      },
      transcriptionReadiness: {
        providerId: 'whisper-live-kit',
        state: 'unavailable',
        message: 'Unable to reach WhisperLiveKit.',
        checkedAt: null,
      },
    });
    await waitForLoaded();

    const item = screen.getByText('Start WhisperLiveKit and test the connection').closest('button');
    expect(item).not.toBeNull();
    await waitFor(() => {
      expect(within(item as HTMLElement).getByText('To do')).toBeInTheDocument();
    });
    expect(within(item as HTMLElement).queryByText('Done')).toBeNull();
  });

  it('dismisses the first-run setup checklist through config persistence', async () => {
    const { settingsIpc } = renderSettings({
      config: baseConfig({ setupChecklistDismissed: false }),
    });
    await waitForLoaded();

    fireEvent.click(
      screen.getByRole('button', { name: 'Dismiss setup checklist' }),
    );

    await waitFor(() => {
      expect(settingsIpc.setConfig).toHaveBeenCalledWith(
        'setupChecklistDismissed',
        true,
      );
    });
    expect(
      screen.queryByRole('region', { name: 'First-run setup' }),
    ).toBeNull();
  });

  it('confirms before disabling Agent Mode', async () => {
    const config = baseConfig();
    const { settingsIpc } = renderSettings({
      config: { ...config, agent: { ...config.agent, enabled: true } },
    });
    await waitForLoaded();
    fireEvent.click(tabByLabel('Agent'));

    fireEvent.click(screen.getByRole('switch', { name: 'Enable Agent Mode' }));
    expect(
      screen.getByRole('alertdialog', { name: 'Disable Agent Mode?' }),
    ).toBeInTheDocument();
    expect(settingsIpc.setConfig).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(settingsIpc.setConfig).not.toHaveBeenCalled();
  });
});

describe('Settings persistence timing', () => {
  it('commits safe toggles immediately', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();

    fireEvent.click(screen.getByRole('switch', { name: 'Clean transcription' }));

    await waitFor(() => {
      expect(settingsIpc.patchTranscriptionConfig).toHaveBeenCalledWith({ removeFillerWords: false });
    });
  });

  it('commits safe selections immediately', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();
    fireEvent.click(tabByLabel('Shortcuts & Mic'));

    fireEvent.click(screen.getByRole('combobox', {
      name: 'Dictation activation mode',
    }));
    fireEvent.click(await screen.findByRole('option', { name: 'Toggle' }));

    await waitFor(() => {
      expect(settingsIpc.patchTranscriptionConfig).toHaveBeenCalledWith({
        shortcuts: expect.objectContaining({
          dictation: expect.objectContaining({ activationMode: 'toggle' }),
          agent: expect.objectContaining({ activationMode: 'push-to-talk' }),
        }),
      });
    });
  });

  it('keeps text changes as a draft until blur', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();
    fireEvent.click(tabByLabel('Agent'));

    const model = screen.getByRole('textbox', { name: 'Model' });
    fireEvent.change(model, { target: { value: 'local/new-model' } });
    expect(settingsIpc.setConfig).not.toHaveBeenCalled();

    fireEvent.blur(model);

    await waitFor(() => {
      expect(settingsIpc.setConfig).toHaveBeenCalledWith(
        'agent',
        expect.objectContaining({
          provider: expect.objectContaining({ model: 'local/new-model' }),
        }),
      );
    });
  });
});

describe('Settings save feedback', () => {
  it('announces a successful commit in one in-window notification', async () => {
    renderSettings();
    await waitForLoaded();

    fireEvent.click(screen.getByRole('switch', { name: 'Clean transcription' }));

    const notification = await screen.findByRole('status');
    expect(notification).toHaveTextContent('Settings saved');
  });

  it('coalesces rapid successful commits into one notification', async () => {
    renderSettings();
    await waitForLoaded();

    const cleanToggle = screen.getByRole('switch', {
      name: 'Clean transcription',
    });
    fireEvent.click(cleanToggle);
    fireEvent.click(cleanToggle);

    await screen.findByRole('status');
    expect(screen.getAllByRole('status')).toHaveLength(1);
  });

  it('removes successful feedback after the bounded display time', async () => {
    renderSettings();
    await waitForLoaded();
    const timers: Array<{ callback: () => void; delay?: number }> = [];
    const setTimeoutSpy = spyOn(window, 'setTimeout').mockImplementation(
      (callback: TimerHandler, delay?: number) => {
        if (typeof callback === 'function') {
          timers.push({ callback: callback as () => void, delay });
        }
        return timers.length as unknown as number;
      },
    );

    try {
      await act(async () => {
        fireEvent.click(
          screen.getByRole('switch', { name: 'Clean transcription' }),
        );
        await Promise.resolve();
      });
      expect(screen.getByRole('status')).toHaveTextContent('Settings saved');

      const dismissTimer = timers.find((timer) => timer.delay === 2500);
      expect(dismissTimer).toBeDefined();
      act(() => dismissTimer?.callback());

      expect(screen.queryByRole('status')).toBeNull();
    } finally {
      setTimeoutSpy.mockRestore();
    }
  });

  it('keeps save failures visible beside the affected control', async () => {
    renderSettings({ failPatch: 'Could not save this setting.' });
    await waitForLoaded();

    const cleanToggle = screen.getByRole('switch', {
      name: 'Clean transcription',
    });
    fireEvent.click(cleanToggle);

    const error = await screen.findByRole('alert');
    expect(error).toHaveTextContent('Could not save this setting.');
    expect(cleanToggle).toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('shows the main process validation message without the Electron IPC prefix', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();
    spyOn(settingsIpc, 'patchTranscriptionConfig').mockRejectedValueOnce(
      new Error("Error invoking remote method 'config:patch-transcription': Error: Enter a valid base URL."),
    );

    fireEvent.click(screen.getByRole('switch', { name: 'Clean transcription' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/^Enter a valid base URL\.$/);
  });
});

describe('Settings validation', () => {
  it('reports when a rejected save cannot reload the saved state', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();
    spyOn(settingsIpc, 'patchTranscriptionConfig').mockRejectedValueOnce(new Error('save failed'));
    spyOn(settingsIpc, 'getConfig').mockRejectedValueOnce(new Error('reload failed'));
    fireEvent.click(screen.getByRole('switch', { name: 'Clean transcription' }));
    expect(await screen.findByText('Could not reload saved settings. Reopen Settings to see the saved state.')).toBeInTheDocument();
  });

  it('validates the local endpoint on blur without persisting an invalid draft', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();
    const endpoint = screen.getByRole('textbox', { name: 'Endpoint' });

    fireEvent.change(endpoint, { target: { value: 'not a url' } });
    expect(screen.queryByText(/Enter a valid endpoint URL/)).toBeNull();
    expect(settingsIpc.setConfig).not.toHaveBeenCalled();

    fireEvent.blur(endpoint);

    const error = await screen.findByText(/Enter a valid endpoint URL/);
    expect(error).toBeInTheDocument();
    expect(endpoint).toHaveAttribute('aria-invalid', 'true');
    expect(endpoint).toHaveAttribute('aria-describedby', error.id);
    expect(settingsIpc.setConfig).not.toHaveBeenCalled();
  });

  it('commits a valid local provider endpoint on blur', async () => {
    const { settingsIpc } = renderSettings();
    await waitForLoaded();
    const endpoint = screen.getByRole('textbox', { name: 'Endpoint' });

    fireEvent.change(endpoint, {
      target: { value: 'http://127.0.0.1:9090/inference' },
    });
    fireEvent.blur(endpoint);

    await waitFor(() => {
      expect(settingsIpc.setConfig).toHaveBeenCalledWith(
        'transcription',
        {
          activeProvider: 'local-whisper-cpp',
          providers: {
            localWhisperCpp: { endpoint: 'http://127.0.0.1:9090/inference' },
            openai: { baseUrl: 'https://api.openai.com/v1', model: '' },
            sarvam: { model: 'saaras:v4', mode: 'transcribe' },
            azureSpeech: { endpoint: '', region: '' },
            googleCloudSpeech: { project: '', location: 'global', model: '', credentialSource: 'service-account' },
            nvidiaSpeechNim: { endpoint: '', model: '', auth: 'none', headerName: '', supportsAutomaticLanguageDetection: false, supportsTranslation: false, supportsDictionaryHints: false },
            customOpenAiCompatible: { endpoint: '', model: '', auth: 'none', headerName: '' },
            whisperLiveKit: { baseUrl: 'http://localhost:8000', auth: 'none' },
          },
        },
      );
    });
    expect(screen.queryByText(/Enter a valid endpoint URL/)).toBeNull();
  });
});
