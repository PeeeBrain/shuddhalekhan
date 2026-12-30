import { DEFAULT_MANAGED_LOCAL } from '../../../shared/managed-local-selection';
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
    catalog: [{ key: 'parakeet',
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
    cancelManagedLocalModelInstall: mock(() => Promise.resolve(localSnapshot(false))),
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
    getAuditRunDetail: mock(() => Promise.resolve({ turns: [], events: [] })),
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
    getBrowserUseStatus: mock(() => Promise.resolve({ state: 'absent' as const, chrome: true })),
    installBrowserUse: mock(() => Promise.reject(new Error('not used'))),
    cancelBrowserUseInstall: mock(() => Promise.reject(new Error('not used'))),
    uninstallBrowserUse: mock(() => Promise.reject(new Error('not used'))),
    onBrowserUseStatusChanged: mock(() => undefined),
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
          key: 'parakeet',
          cpu: { downloadBytes: 600_000_000, installedBytes: 700_000_000, state: { kind: 'ready', modelId: 'parakeet', path: 'C:\\parakeet' } },
          cuda: { downloadBytes: 900_000_000, installedBytes: 1_000_000_000, state: gpuState },
        },
        {
          key: 'granite',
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

    // Another model downloads from the browser; it does not replace the selected model's GPU setup.
    fireEvent.click(screen.getByRole('button', { name: /Choose from \d+ local models/ }));
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Granite' })).getByRole('button', { name: 'Download' }));
    await waitFor(() => expect(settingsIpc.installManagedLocalModel).toHaveBeenCalledWith({ model: 'granite', backend: 'cpu' }));
  });

  it('opens an older Agent run from Search without first loading the newest one', async () => {
    const run = (agentRunId: string, transcript: string, startedAt: string) =>
      ({ agentRunId, transcript, startedAt, status: 'completed' as const, replies: 0, tools: [] });
    const { settingsIpc } = renderSettings({ auditRuns: [
      run('run-new', 'Newest command', '2026-06-26T10:00:00.000Z'),
      run('run-old', 'Older command', '2026-06-25T10:00:00.000Z'),
    ] });
    await waitForLoaded();

    fireEvent.click(screen.getByRole('button', { name: /Search/ }));
    fireEvent.change(screen.getByRole('combobox', { name: 'Search settings and runs' }), { target: { value: 'Older' } });
    fireEvent.click(await screen.findByRole('option', { name: /Older command/ }));

    await waitFor(() => expect(settingsIpc.getAuditRunDetail).toHaveBeenCalledWith('run-old'));
    // Pressing the History switch's already-selected Agent keeps the run open instead of reloading History.
    const reads = (settingsIpc.getAuditRuns as ReturnType<typeof mock>).mock.calls.length;
    fireEvent.click(screen.getByRole('button', { name: 'Agent History', pressed: true }));
    expect(settingsIpc.getAuditRuns).toHaveBeenCalledTimes(reads);
    expect(settingsIpc.getAuditRunDetail).not.toHaveBeenCalledWith('run-new');
  });

  it('downloads a catalogue model, switches to it when ready, and cancels a download in progress', async () => {
    const parakeet = { key: 'parakeet', cpu: { downloadBytes: 1, installedBytes: 1, state: { kind: 'ready' as const, modelId: 'parakeet', path: 'p' } } };
    const snapshot = (...catalog: ManagedLocalModelSnapshot['catalog']): ManagedLocalModelSnapshot => ({
      inference: { maxThreads: 16, defaultThreads: 4 },
      model: { id: 'parakeet', name: 'Parakeet', downloadBytes: 1, installedBytes: 1, languages: ['en'] },
      state: parakeet.cpu.state, catalog: [parakeet, ...catalog],
      runtime: { status: 'idle', backend: null, message: '' }, gpu: { name: null, message: '' },
    });
    const whisper = (state: ManagedLocalModelSnapshot['state']) => ({ key: 'whisper-small', cpu: { downloadBytes: 270_000_000, installedBytes: 270_000_000, state } });
    let current = snapshot();
    let notify!: () => void;
    const { settingsIpc } = renderSettings({
      config: baseConfig({ transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' } }),
      managedLocalSnapshot: () => current,
      registerManagedLocalStateChanged: (callback) => { notify = callback; },
    });
    await waitForLoaded();
    fireEvent.click(await screen.findByRole('button', { name: /Choose from \d+ local models/ }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search models' }), { target: { value: 'whisper small' } });

    // A download in progress offers Cancel, which goes to main for that model's CPU files.
    current = snapshot(whisper({ kind: 'downloading', modelId: 'whisper-small', downloadedBytes: 135_000_000, totalBytes: 270_000_000 }));
    act(() => notify());
    const row = () => screen.getByRole('listitem', { name: 'Whisper Small' });
    fireEvent.click(await within(row()).findByRole('button', { name: 'Cancel Whisper Small download' }));
    expect(settingsIpc.cancelManagedLocalModelInstall).toHaveBeenCalledWith({ model: 'whisper-small', backend: 'cpu' });

    // Download installs the CPU file, then makes it the model the next recording uses, keeping a processor
    // choice made while it downloaded.
    current = snapshot(whisper({ kind: 'missing', modelId: 'whisper-small' }));
    current.catalog[0] = { ...parakeet, cuda: { downloadBytes: 1, installedBytes: 0, state: { kind: 'missing', modelId: 'parakeet-cuda' } } };
    act(() => notify());
    let finish!: () => void;
    (settingsIpc.installManagedLocalModel as ReturnType<typeof mock>).mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve(current = snapshot(whisper({ kind: 'ready', modelId: 'whisper-small', path: 'w' })));
    }));
    fireEvent.click(await within(row()).findByRole('button', { name: 'Download' }));
    fireEvent.click(await screen.findByRole('combobox', { name: 'Processor' }));
    fireEvent.click(await screen.findByRole('option', { name: 'CPU' }));
    await waitFor(() => expect(settingsIpc.setConfig).toHaveBeenCalledWith('managedLocal', expect.objectContaining({
      devices: expect.objectContaining({ parakeet: 'cpu' }) })));
    await act(async () => finish());
    await waitFor(() => expect(settingsIpc.patchTranscriptionConfig).toHaveBeenCalledWith({ managedLocal: {
      model: 'whisper-small', devices: { parakeet: 'cpu', granite: 'auto' },
    } }));
    expect(settingsIpc.installManagedLocalModel).toHaveBeenCalledWith({ model: 'whisper-small', backend: 'cpu' });
  });

  it('leaves the chosen model in place when a download finishes after Cancel or after the user picks a model', async () => {
    const ready = (modelId: string) => ({ downloadBytes: 1, installedBytes: 1, state: { kind: 'ready' as const, modelId, path: modelId } });
    const missing = { downloadBytes: 1, installedBytes: 1, state: { kind: 'missing' as const, modelId: 'whisper-small' } };
    const snapshot = (whisper: typeof missing | ReturnType<typeof ready>): ManagedLocalModelSnapshot => ({
      inference: { maxThreads: 16, defaultThreads: 4 },
      model: { id: 'parakeet', name: 'Parakeet', downloadBytes: 1, installedBytes: 1, languages: ['en'] },
      state: ready('parakeet').state,
      catalog: [{ key: 'parakeet', cpu: ready('parakeet') }, { key: 'granite', cpu: ready('granite') }, { key: 'whisper-small', cpu: whisper }],
      runtime: { status: 'idle', backend: null, message: '' }, gpu: { name: null, message: '' },
    });
    let current = snapshot(missing);
    let notify!: () => void;
    const { settingsIpc } = renderSettings({
      config: baseConfig({ transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' } }),
      managedLocalSnapshot: () => current,
      registerManagedLocalStateChanged: (callback) => { notify = callback; },
    });
    const install = settingsIpc.installManagedLocalModel as ReturnType<typeof mock>;
    const patch = settingsIpc.patchTranscriptionConfig as ReturnType<typeof mock>;
    const deferInstall = () => {
      let finish!: () => void;
      install.mockImplementationOnce(() => new Promise((resolve) => { finish = () => resolve(snapshot(ready('whisper-small'))); }));
      return () => finish();
    };
    const toWhisper = () => patch.mock.calls.some(([value]: [{ managedLocal?: { model: string } }]) => value?.managedLocal?.model === 'whisper-small');
    await waitForLoaded();
    fireEvent.click(await screen.findByRole('button', { name: /Choose from \d+ local models/ }));
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search models' }), { target: { value: 'whisper small' } });
    const row = () => screen.getByRole('listitem', { name: 'Whisper Small' });

    // Cancelled, but its file finished anyway for another setup sharing it.
    let finish = deferInstall();
    fireEvent.click(await within(row()).findByRole('button', { name: 'Download' }));
    await waitFor(() => expect(install).toHaveBeenCalledTimes(1));
    current = snapshot({ ...missing, state: { kind: 'downloading', modelId: 'whisper-small', downloadedBytes: 0, totalBytes: 1 } } as never);
    act(() => notify());
    fireEvent.click(await within(row()).findByRole('button', { name: 'Cancel Whisper Small download' }));
    current = snapshot(missing);
    act(() => notify());
    await act(async () => finish());
    expect(toWhisper()).toBe(false);

    // The user tried Granite and came back to Parakeet while it downloaded.
    finish = deferInstall();
    fireEvent.click(await within(row()).findByRole('button', { name: 'Download' }));
    await waitFor(() => expect(install).toHaveBeenCalledTimes(2));
    const use = async (search: string, name: string) => {
      fireEvent.change(screen.getByRole('searchbox', { name: 'Search models' }), { target: { value: search } });
      fireEvent.click(await within(await screen.findByRole('listitem', { name })).findByRole('button', { name: 'Use' }));
    };
    await use('granite', 'Granite');
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ managedLocal: expect.objectContaining({ model: 'granite' }) }));
    await use('parakeet', 'Parakeet');
    await waitFor(() => expect(patch).toHaveBeenCalledWith({ managedLocal: expect.objectContaining({ model: 'parakeet' }) }));
    await act(async () => finish());
    expect(toWhisper()).toBe(false);
  });

  it('drops an open delete question when the selected model changes, so it never deletes the other model', async () => {
    const ready = (modelId: string) => ({ downloadBytes: 1, installedBytes: 1, state: { kind: 'ready' as const, modelId, path: modelId } });
    const { settingsIpc } = renderSettings({
      config: baseConfig({ transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' } }),
      managedLocalSnapshot: () => ({
        inference: { maxThreads: 16, defaultThreads: 4 },
        model: { id: 'parakeet', name: 'Parakeet', downloadBytes: 1, installedBytes: 1, languages: ['English'] },
        state: { kind: 'ready', modelId: 'parakeet', path: 'parakeet' },
        catalog: [
          { key: 'parakeet', cpu: ready('parakeet') },
          { key: 'granite', cpu: ready('granite') },
        ],
        runtime: { status: 'idle', backend: null, message: '' },
        gpu: { name: null, message: '' },
      }),
    });
    await waitForLoaded();
    (settingsIpc.patchTranscriptionConfig as ReturnType<typeof mock>).mockImplementationOnce(async () => { throw new Error('disk full'); });

    fireEvent.click(await screen.findByRole('button', { name: /Choose from \d+ local models/ }));
    fireEvent.click(within(screen.getByRole('listitem', { name: 'Granite' })).getByRole('button', { name: 'Use' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete CPU files' }));
    expect(screen.getByRole('alertdialog', { name: 'Delete CPU files for Granite?' })).toBeInTheDocument();
    // The save fails and the selection rolls back to Parakeet under the open question.
    await waitFor(() => expect(screen.getByRole('listitem', { name: 'Parakeet' })).toHaveAttribute('aria-current', 'true'));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(settingsIpc.deleteManagedLocalModel).not.toHaveBeenCalled();
  });

  it.each([
    { model: 'granite', gpu: 'ready', deletable: false },
    { model: 'granite', gpu: 'missing', deletable: true },
    { model: 'parakeet', gpu: 'ready', deletable: true },
  ] as const)('offers to delete $model CPU files only when that leaves its $gpu GPU files working', async ({ model, gpu, deletable }: {
    model: 'granite' | 'parakeet'; gpu: 'ready' | 'missing'; deletable: boolean;
  }) => {
    const files = (kind: 'ready' | 'missing', modelId: string) => ({ downloadBytes: 1, installedBytes: 1,
      state: kind === 'ready' ? { kind, modelId, path: modelId } : { kind, modelId } });
    renderSettings({
      config: baseConfig({ transcription: { ...baseConfig().transcription, activeProvider: 'managed-local' },
        managedLocal: { model, devices: {} } }),
      managedLocalSnapshot: () => ({
        ...localSnapshot(true),
        catalog: [{ key: model, cpu: files('ready', model), cuda: files(gpu, `${model}-cuda`) }],
      }),
    });
    await waitForLoaded();

    expect(await screen.findByText('CPU files')).toBeInTheDocument();
    expect(screen.queryAllByRole('button', { name: 'Delete CPU files' })).toHaveLength(deletable ? 1 : 0);
    expect(screen.queryAllByRole('button', { name: 'Delete GPU files' })).toHaveLength(gpu === 'ready' ? 1 : 0);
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
          { key: 'parakeet',
            cpu: { downloadBytes: 500_000_000, installedBytes: 600_000_000, state: { kind: 'missing', modelId: 'parakeet' },
              legacy: { name: 'Old Parakeet', installedBytes: 640_000_000, inUse: true } },
            cuda: { downloadBytes: 1, installedBytes: 1, state: { kind: 'missing', modelId: 'parakeet-cuda' } } },
          { key: 'granite',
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
    // Deleting downloaded model files asks first, and Cancel keeps them.
    fireEvent.click(await screen.findByRole('button', { name: 'Delete previous files' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(settingsIpc.deleteManagedLocalModel).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete previous files' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(settingsIpc.deleteManagedLocalModel)
      .toHaveBeenCalledWith({ model: 'parakeet', backend: 'cpu', legacy: true }));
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
    fireEvent.click(screen.getByRole('button', { name: 'Memory' }));
    fireEvent.click(await screen.findByRole('switch', { name: 'Enable memory' }));
    expect(save).toHaveBeenLastCalledWith('agent', { ...canonical.agent, memoryEnabled: true });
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

});

describe('Settings section reachability', () => {
  it('opens each agent capability from the Agent page with Agent still selected, and leads back to it', async () => {
    renderSettings();
    await waitForLoaded();
    for (const [row, heading] of [['MCP servers', 'MCP Servers'], ['Computer Use', 'Computer Use'], ['Browser Use', 'Browser Use'],
      ['Plugins', 'Plugins'], ['Skills', 'Skills'], ['Memory', 'Memory']] as const) {
      fireEvent.click(tabByLabel('Agent'));
      fireEvent.click(screen.getByRole('button', { name: row }));
      expect(await screen.findByRole('heading', { name: heading })).toBeInTheDocument();
      expect(tabByLabel('Agent')).toHaveAttribute('aria-selected', 'true');
      // The back control takes focus, so a keyboard user lands on the new page (Computer Use's first-run guide takes it instead).
      if (row === 'MCP servers') expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Agent' }));
    }
    fireEvent.click(screen.getByRole('button', { name: 'Agent' }));
    expect(screen.getByRole('switch', { name: 'Enable Agent Mode' })).toBeInTheDocument();
    // Back lands on the row it left from, not at the top of the sidebar.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Memory' }));
  });

  it('switches History between Dictations and agent runs with History selected and focus kept on the switch', async () => {
    renderSettings();
    await waitForLoaded();
    fireEvent.click(tabByLabel('History'));
    fireEvent.click(screen.getByRole('button', { name: 'Agent History' }));

    expect(await screen.findByRole('heading', { name: 'Agent History' })).toBeInTheDocument();
    expect(tabByLabel('History')).toHaveAttribute('aria-selected', 'true');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Agent History', pressed: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Dictation History' }));
    expect(await screen.findByRole('heading', { name: 'Dictation History' })).toBeInTheDocument();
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
      fireEvent.click(screen.getByRole('button', { name: 'Remove key' }));
      await act(async () => { fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Remove' })); });
      expect(await screen.findByText('Credential required')).toBeInTheDocument();
      expect(settingsIpc.setConfig).not.toHaveBeenCalled();
    });
  }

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

  it('replaces the Sarvam output mode for translation and flags unsupported languages without overwriting them', async () => {
    const { settingsIpc } = renderSettings({ config: sarvamConfig({ task: 'translate', script: 'native', language: 'fr' }) });
    await waitForLoaded();

    expect(screen.queryByRole('combobox', { name: 'Output mode' })).toBeNull();
    expect(screen.getByText(/Sarvam returns English text/)).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('is not supported by Saaras v4. Choose a supported language.');
    expect(settingsIpc.setConfig).not.toHaveBeenCalled();
    expect(settingsIpc.patchTranscriptionConfig).not.toHaveBeenCalled();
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

});

describe('Settings save feedback', () => {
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

});
