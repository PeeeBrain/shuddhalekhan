import type { ElectronAPI } from '../../preload';
import type {
  AppConfig,
  AudioDevice,
  AppInfo,
  McpStatusSnapshot,
  UpdateStatus,
  VersionReleaseNotes,
  AuditRunSummary,
  AuditRunDetail,
  DictationHistoryEntry,
  DictationHistoryPage,
  CredentialKind,
  CredentialStatus,
  TranscriptionReadiness,
  ManagedLocalModelSnapshot,
  ManagedLocalModelState,
  ManagedLocalTarget,
  ManagedLocalDeleteTarget,
  AgentProviderConfig,
  AgentProviderValidation,
  AgentProviderTestResult,
  ChatGptAccountStatus,
  ChatGptModel,
  TranscriptionSettingsPatch,
  PluginCatalog,
  PluginInstallResult,
  RecordingCue,
} from '../../types/ipc';
import type {
  AgentMemorySnapshot,
  AgentSkillDocument,
  AgentSkillImport,
  AgentSkillSummary,
} from '../../shared/agent-context';
import type { DesktopStatus } from '../../shared/desktop-status';
import type { ComputerUseStatus } from '../../shared/computer-use';
import type { BrowserUseStatus } from '../../shared/browser-use';

type Unsubscribe = () => void;

export interface SettingsIpc {
  getConfig: () => Promise<AppConfig>;
  setConfig: <K extends keyof AppConfig>(key: K, value: AppConfig[K]) => Promise<void>;
  /** All-or-nothing transcription transition; main normalizes and returns the saved config. */
  patchTranscriptionConfig: (patch: TranscriptionSettingsPatch) => Promise<AppConfig>;
  getAppInfo: () => Promise<AppInfo>;
  getReleaseNotes: () => Promise<VersionReleaseNotes | null>;
  getUpdateStatus: () => Promise<UpdateStatus>;
  checkForUpdates: () => Promise<UpdateStatus>;
  testMcpServer: (serverId: string) => Promise<void>;
  getMcpStatusSnapshot: () => Promise<McpStatusSnapshot>;
  checkTranscriptionServer: () => Promise<boolean>;
  checkTranscriptionReadiness: () => Promise<TranscriptionReadiness>;
  onTranscriptionReadinessChanged: (callback: (readiness: TranscriptionReadiness) => void) => Unsubscribe | undefined;
  getManagedLocalModel: () => Promise<ManagedLocalModelSnapshot>;
  /** Omit `target` for the selected model's primary install (Auto means CPU). */
  installManagedLocalModel: (target?: ManagedLocalTarget) => Promise<ManagedLocalModelSnapshot>;
  deleteManagedLocalModel: (target?: ManagedLocalDeleteTarget) => Promise<ManagedLocalModelSnapshot>;
  cancelManagedLocalModelInstall: (target: ManagedLocalTarget) => Promise<ManagedLocalModelSnapshot>;
  onManagedLocalModelStateChanged: (callback: (state: ManagedLocalModelState) => void) => Unsubscribe | undefined;
  getComputerUseStatus: () => Promise<ComputerUseStatus>;
  installComputerUse: () => Promise<ComputerUseStatus>;
  cancelComputerUseInstall: () => Promise<void>;
  uninstallComputerUse: () => Promise<ComputerUseStatus>;
  onComputerUseStatusChanged: (callback: (status: ComputerUseStatus) => void) => Unsubscribe | undefined;
  getBrowserUseStatus: () => Promise<BrowserUseStatus>;
  installBrowserUse: () => Promise<BrowserUseStatus>;
  cancelBrowserUseInstall: () => Promise<void>;
  uninstallBrowserUse: () => Promise<BrowserUseStatus>;
  onBrowserUseStatusChanged: (callback: (status: BrowserUseStatus) => void) => Unsubscribe | undefined;
  onOnboardingCompleted: (callback: () => void) => Unsubscribe | undefined;
  listMicrophones: () => Promise<AudioDevice[]>;
  getShortcutsPaused: () => Promise<boolean>;
  setShortcutsPaused: (paused: boolean) => Promise<boolean>;
  beginShortcutCapture: () => Promise<void>;
  endShortcutCapture: () => Promise<void>;
  previewCue: (cue: RecordingCue) => Promise<void>;
  onShortcutsPausedChanged: (callback: (paused: boolean) => void) => Unsubscribe | undefined;
  getDesktopStatus: () => Promise<DesktopStatus>;
  setWaylandInsertion: (enabled: boolean) => Promise<DesktopStatus>;
  onDesktopStatusChanged: (callback: (status: DesktopStatus) => void) => Unsubscribe | undefined;
  onUpdateStatusChanged: (callback: (status: UpdateStatus) => void) => Unsubscribe | undefined;
  onNavigateRequested: (callback: (section: 'about') => void) => Unsubscribe | undefined;
  onMcpStatusSnapshot: (callback: (snapshot: McpStatusSnapshot) => void) => Unsubscribe | undefined;
  getAuditRuns: () => Promise<AuditRunSummary[]>;
  getAuditRunDetail: (agentRunId: string) => Promise<AuditRunDetail>;
  onAuditRunUpdated: (callback: (agentRunId: string) => void) => Unsubscribe | undefined;
  listDictationHistory: (query: string, beforeId: number | null) => Promise<DictationHistoryPage>;
  getDictationHistoryEntry: (id: number) => Promise<DictationHistoryEntry | null>;
  copyDictationHistoryEntry: (id: number) => Promise<void>;
  deleteDictationHistoryEntry: (id: number) => Promise<void>;
  clearDictationHistory: () => Promise<void>;
  onDictationHistoryChanged: (callback: () => void) => Unsubscribe | undefined;
  onCredentialChanged: (callback: (credential: CredentialKind) => void) => Unsubscribe | undefined;
  getCredentialStatus: (credential: CredentialKind) => Promise<CredentialStatus>;
  saveCredential: (credential: CredentialKind, value: string) => Promise<CredentialStatus>;
  removeCredential: (credential: CredentialKind) => Promise<CredentialStatus>;
  validateAgentProvider: (provider: AgentProviderConfig) => Promise<AgentProviderValidation>;
  testAgentProvider: (provider: AgentProviderConfig) => Promise<AgentProviderTestResult>;
  cancelAgentProviderTest: () => Promise<void>;
  onAgentConfigChanged: (callback: (agent: AppConfig['agent']) => void) => Unsubscribe | undefined;
  onAgentProviderInvalidated: (callback: () => void) => Unsubscribe | undefined;
  getChatGptStatus: () => Promise<ChatGptAccountStatus>;
  signInChatGpt: () => Promise<ChatGptAccountStatus>;
  signOutChatGpt: () => Promise<ChatGptAccountStatus>;
  listChatGptModels: () => Promise<ChatGptModel[]>;
  onChatGptChanged: (callback: (status: ChatGptAccountStatus) => void) => Unsubscribe | undefined;
  listSkills: () => Promise<AgentSkillSummary[]>;
  readSkill: (name: string) => Promise<AgentSkillDocument>;
  saveSkill: (document: AgentSkillDocument & { create: boolean }) => Promise<AgentSkillSummary[]>;
  selectSkillImport: () => Promise<AgentSkillImport | null>;
  importSkill: (token: string) => Promise<AgentSkillSummary[]>;
  removeSkill: (name: string) => Promise<AgentSkillSummary[]>;
  openSkillsFolder: () => Promise<void>;
  getPluginCatalog: () => Promise<PluginCatalog>;
  addPluginMarketplace: (repo: string) => Promise<string>;
  installPlugin: (marketplace: string, name: string) => Promise<PluginInstallResult>;
  installPluginFolder: () => Promise<PluginInstallResult | null>;
  removePlugin: (name: string) => Promise<void>;
  getMemory: () => Promise<AgentMemorySnapshot>;
  editMemoryFact: (revision: string, id: string, text: string) => Promise<AgentMemorySnapshot>;
  removeMemoryFact: (revision: string, id: string) => Promise<AgentMemorySnapshot>;
  clearMemory: (revision: string) => Promise<AgentMemorySnapshot>;
  onMemoryChanged: (callback: (snapshot: AgentMemorySnapshot) => void) => Unsubscribe | undefined;
}

export function createSettingsIpc(electronAPI: ElectronAPI | undefined): SettingsIpc {
  return {
    getConfig: () => requireElectronApi(electronAPI).invoke('config:get'),
    setConfig: async (key, value) => {
      await requireElectronApi(electronAPI).invoke('config:set', key, value);
    },
    patchTranscriptionConfig: (patch) => requireElectronApi(electronAPI).invoke('config:patch-transcription', patch),
    getAppInfo: () => requireElectronApi(electronAPI).invoke('app:get-info'),
    getReleaseNotes: () => requireElectronApi(electronAPI).invoke('app:get-release-notes'),
    getUpdateStatus: () => requireElectronApi(electronAPI).invoke('updater:get-status'),
    checkForUpdates: () => requireElectronApi(electronAPI).invoke('updater:check'),
    testMcpServer: async (serverId) => {
      await requireElectronApi(electronAPI).invoke('mcp:test-server', serverId);
    },
    getMcpStatusSnapshot: () => requireElectronApi(electronAPI).invoke('mcp:get-status-snapshot'),
    checkTranscriptionServer: () => requireElectronApi(electronAPI).invoke('transcription:check-server'),
    checkTranscriptionReadiness: () => requireElectronApi(electronAPI).invoke('transcription:check-readiness'),
    listMicrophones: () => requireElectronApi(electronAPI).invoke('audio:list-devices'),
    getShortcutsPaused: () => requireElectronApi(electronAPI).invoke('shortcuts:get-paused'),
    setShortcutsPaused: (paused) => requireElectronApi(electronAPI).invoke('shortcuts:set-paused', paused),
    beginShortcutCapture: async () => {
      await requireElectronApi(electronAPI).invoke('shortcuts:begin-capture');
    },
    endShortcutCapture: async () => {
      await requireElectronApi(electronAPI).invoke('shortcuts:end-capture');
    },
    previewCue: async (cue) => {
      await requireElectronApi(electronAPI).invoke('cue:preview', cue);
    },
    onShortcutsPausedChanged: (callback) => requireElectronApi(electronAPI).subscribe('shortcuts:paused-changed', callback),
    getDesktopStatus: () => requireElectronApi(electronAPI).invoke('desktop:get-status'),
    setWaylandInsertion: (enabled) => requireElectronApi(electronAPI).invoke('desktop:set-wayland-insertion', enabled),
    onDesktopStatusChanged: (callback) => requireElectronApi(electronAPI).subscribe('desktop:status-changed', callback),
    onUpdateStatusChanged: (callback) => requireElectronApi(electronAPI).subscribe('updater:status-changed', callback),
    onNavigateRequested: (callback) => requireElectronApi(electronAPI).subscribe('settings:navigate', callback),
    onMcpStatusSnapshot: (callback) => requireElectronApi(electronAPI).subscribe('mcp:status-snapshot', callback),
    onTranscriptionReadinessChanged: (callback) => requireElectronApi(electronAPI).subscribe('transcription:readiness-changed', callback),
    getManagedLocalModel: () => requireElectronApi(electronAPI).invoke('managed-local:get-model'),
    installManagedLocalModel: (target) => requireElectronApi(electronAPI).invoke('managed-local:install-model', target),
    deleteManagedLocalModel: (target) => requireElectronApi(electronAPI).invoke('managed-local:delete-model', target),
    cancelManagedLocalModelInstall: (target) => requireElectronApi(electronAPI).invoke('managed-local:cancel-install', target),
    onManagedLocalModelStateChanged: (callback) => requireElectronApi(electronAPI).subscribe('managed-local:model-state-changed', callback),
    getComputerUseStatus: () => requireElectronApi(electronAPI).invoke('computer-use:get-status'),
    installComputerUse: () => requireElectronApi(electronAPI).invoke('computer-use:install'),
    cancelComputerUseInstall: () => requireElectronApi(electronAPI).invoke('computer-use:cancel-install'),
    uninstallComputerUse: () => requireElectronApi(electronAPI).invoke('computer-use:uninstall'),
    onComputerUseStatusChanged: (callback) => requireElectronApi(electronAPI).subscribe('computer-use:status-changed', callback),
    getBrowserUseStatus: () => requireElectronApi(electronAPI).invoke('browser-use:get-status'),
    installBrowserUse: () => requireElectronApi(electronAPI).invoke('browser-use:install'),
    cancelBrowserUseInstall: () => requireElectronApi(electronAPI).invoke('browser-use:cancel-install'),
    uninstallBrowserUse: () => requireElectronApi(electronAPI).invoke('browser-use:uninstall'),
    onBrowserUseStatusChanged: (callback) => requireElectronApi(electronAPI).subscribe('browser-use:status-changed', callback),
    onOnboardingCompleted: (callback) => requireElectronApi(electronAPI).subscribe('onboarding:completed', callback),
    getAuditRuns: () => requireElectronApi(electronAPI).invoke('audit:get-runs'),
    getAuditRunDetail: (agentRunId) => requireElectronApi(electronAPI).invoke('audit:get-run-detail', agentRunId),
    onAuditRunUpdated: (callback) => requireElectronApi(electronAPI).subscribe('audit:run-updated', callback),
    listDictationHistory: (query, beforeId) => requireElectronApi(electronAPI).invoke('dictation-history:list', query, beforeId),
    getDictationHistoryEntry: (id) => requireElectronApi(electronAPI).invoke('dictation-history:get', id),
    copyDictationHistoryEntry: (id) => requireElectronApi(electronAPI).invoke('dictation-history:copy', id),
    deleteDictationHistoryEntry: (id) => requireElectronApi(electronAPI).invoke('dictation-history:delete', id),
    clearDictationHistory: () => requireElectronApi(electronAPI).invoke('dictation-history:clear'),
    onDictationHistoryChanged: (callback) => requireElectronApi(electronAPI).subscribe('dictation-history:changed', callback),
    onCredentialChanged: (callback) => requireElectronApi(electronAPI).subscribe('credential:changed', callback),
    getCredentialStatus: (credential) => requireElectronApi(electronAPI).invoke('credential:get-status', credential),
    saveCredential: (credential, value) => requireElectronApi(electronAPI).invoke('credential:save', credential, value),
    removeCredential: (credential) => requireElectronApi(electronAPI).invoke('credential:remove', credential),
    validateAgentProvider: (provider) => requireElectronApi(electronAPI).invoke('agent:validate-provider', provider),
    testAgentProvider: (provider) => requireElectronApi(electronAPI).invoke('agent:test-provider', provider),
    cancelAgentProviderTest: async () => {
      await requireElectronApi(electronAPI).invoke('agent:cancel-provider-test');
    },
    onAgentConfigChanged: (callback) => requireElectronApi(electronAPI).subscribe('agent:config-changed', callback),
    onAgentProviderInvalidated: (callback) => requireElectronApi(electronAPI).subscribe('agent:provider-invalidated', callback),
    getChatGptStatus: () => requireElectronApi(electronAPI).invoke('chatgpt:get-status'),
    signInChatGpt: () => requireElectronApi(electronAPI).invoke('chatgpt:sign-in'),
    signOutChatGpt: () => requireElectronApi(electronAPI).invoke('chatgpt:sign-out'),
    listChatGptModels: () => requireElectronApi(electronAPI).invoke('chatgpt:list-models'),
    onChatGptChanged: (callback) => requireElectronApi(electronAPI).subscribe('chatgpt:changed', callback),
    listSkills: () => requireElectronApi(electronAPI).invoke('skills:list'),
    readSkill: (name) => requireElectronApi(electronAPI).invoke('skills:read', name),
    saveSkill: (document) => requireElectronApi(electronAPI).invoke('skills:save', document),
    selectSkillImport: () => requireElectronApi(electronAPI).invoke('skills:select-import'),
    importSkill: (token) => requireElectronApi(electronAPI).invoke('skills:import', token),
    removeSkill: (name) => requireElectronApi(electronAPI).invoke('skills:remove', name),
    openSkillsFolder: () => requireElectronApi(electronAPI).invoke('skills:open-folder'),
    getPluginCatalog: () => requireElectronApi(electronAPI).invoke('plugins:catalog'),
    addPluginMarketplace: (repo) => requireElectronApi(electronAPI).invoke('plugins:add-marketplace', repo),
    installPlugin: (marketplace, name) => requireElectronApi(electronAPI).invoke('plugins:install', marketplace, name),
    installPluginFolder: () => requireElectronApi(electronAPI).invoke('plugins:install-folder'),
    removePlugin: (name) => requireElectronApi(electronAPI).invoke('plugins:remove', name),
    getMemory: () => requireElectronApi(electronAPI).invoke('memory:get'),
    editMemoryFact: (revision, id, text) => requireElectronApi(electronAPI).invoke('memory:edit', revision, id, text),
    removeMemoryFact: (revision, id) => requireElectronApi(electronAPI).invoke('memory:remove', revision, id),
    clearMemory: (revision) => requireElectronApi(electronAPI).invoke('memory:clear', revision),
    onMemoryChanged: (callback) => requireElectronApi(electronAPI).subscribe('memory:changed', callback),
  };
}

function requireElectronApi(electronAPI: ElectronAPI | undefined): ElectronAPI {
  if (!electronAPI) {
    throw new Error('Electron API is unavailable.');
  }
  return electronAPI;
}
