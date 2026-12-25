import type { RecordingCue } from '@shuddhalekhan/shared/recording-cue';
import type { ManagedLocalSelection } from '../shared/managed-local-selection';
import type { AgentToolApprovalPolicy } from '@shuddhalekhan/shared/mcp';
import type { AgentMemorySnapshot, AgentSkillDocument, AgentSkillImport, AgentSkillSummary } from '../shared/agent-context';
import type { DesktopStatus } from '../shared/desktop-status';
import type { OpusBatch } from '../shared/opus-upload';
import type { ComputerUseConfig, ComputerUseStatus } from '../shared/computer-use';
import type { BrowserUseConfig, BrowserUseStatus } from '../shared/browser-use';
import type { AgentProviderKind, TranscriptionProviderId } from '@shuddhalekhan/shared/providers';
import type { AgentStep } from '@shuddhalekhan/shared/agent-loop';
import type { TranscriptScript } from '@shuddhalekhan/shared/romanize';

export type { AgentProviderKind, TranscriptionProviderId, AgentStep };

export type AudioDevice = {
  deviceId: string;
  label: string;
  kind: 'audioinput';
};

export type RecordingIntent = 'dictation' | 'agent';

/** Audio a warm microphone keeps from before the shortcut press (Hex's calibration). Only an admitted recording sends it. */
export const PRE_ROLL_MS = 450;

export type RecordingActivationMode = 'push-to-talk' | 'toggle';

export type ShortcutModifier = 'ctrl' | 'alt' | 'shift' | 'win';

export interface ShortcutBinding {
  /** Windows virtual-key code of the ordinary key, or null for a modifier-only binding. */
  keyCode: number | null;
  /** Logical modifiers that must be held; left/right variants normalize to one identity. */
  modifiers: ShortcutModifier[];
}

export interface IntentShortcutConfig {
  /** Normalized binding, or null when the intent is unassigned and reserves no key. */
  binding: ShortcutBinding | null;
  activationMode: RecordingActivationMode;
}

export interface ShortcutsConfig {
  dictation: IntentShortcutConfig;
  agent: IntentShortcutConfig;
}

export type { AgentToolApprovalPolicy } from '@shuddhalekhan/shared/mcp';

export type McpToolPolicyKey = `${string}:${string}`;

/** Approval card choices; 'always-allow' approves and saves an alwaysAllow tool policy. */
export type AgentApprovalChoice = 'approved' | 'denied' | 'always-allow';

export const CREDENTIAL_KINDS = [
  'agent-api-key', 'transcription-api-key', 'custom-secret-header', 'google-service-account',
  'openai-api-key', 'custom-open-ai-compatible-bearer', 'custom-open-ai-compatible-header',
  'sarvam-api-key', 'azure-speech-key', 'nvidia-nim-bearer', 'nvidia-nim-header',
  'whisper-live-kit-bearer', 'dictation-formatter-api-key',
] as const;
export type CredentialKind = typeof CREDENTIAL_KINDS[number];

export type FormatterApiKeySource = 'environment' | 'stored';

export type CredentialStatus =
  | { available: true; exists: boolean }
  | { available: false; exists: false; message: string };

export type AgentApiKeySource = 'environment' | 'stored';
export type AgentReasoningEffort = 'low' | 'medium' | 'high';

export type ChatGptAccountStatus =
  | { state: 'signed-out' }
  | { state: 'signed-in'; email: string; planUsage: boolean };

export interface ChatGptModel { slug: string; displayName: string }
export type AgentApiMode = 'chat-completions' | 'responses';
export type AgentReasoning = 'default' | 'none' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';

/** New fields are optional at the storage boundary to accept existing profiles. */
export interface AgentProviderConfig {
  baseUrl: string;
  model: string;
  apiKeyEnvVar: string;
  apiKeySource?: AgentApiKeySource;
  kind?: AgentProviderKind;
  apiMode?: AgentApiMode;
  auth?: 'none' | 'bearer' | 'api-key';
  reasoning?: AgentReasoning;
  allowInsecureHttp?: boolean;
  /** Enable only for native OpenAI/Azure models supporting GPT-5.6+ cache breakpoints. */
  cacheBreakpoints?: boolean;
  /** Read only when migrating a profile without an explicit reasoning setting. */
  thinkingEnabled?: boolean;
  reasoningEffort?: AgentReasoningEffort;
}

export interface AgentProviderIssue {
  field: 'kind' | 'baseUrl' | 'model' | 'auth' | 'apiKeyEnvVar' | 'reasoning';
  message: string;
}

export interface AgentProviderValidation {
  issues: AgentProviderIssue[];
  credentials: 'available' | 'not-required' | 'missing';
}

export interface AgentProviderDiagnostic {
  kind: 'configuration' | 'authentication' | 'permission' | 'endpoint' | 'unsupported'
    | 'rate-limit' | 'quota' | 'network' | 'timeout' | 'busy' | 'cancelled' | 'provider';
  message: string;
  action: string;
  statusCode?: number;
  requestId?: string;
  details?: string;
}

export interface AgentProviderCheck {
  status: 'passed' | 'failed' | 'not-checked' | 'inconclusive';
  message: string;
}

export interface AgentProviderTestResult {
  checkedAt: string;
  validation: AgentProviderValidation;
  streaming: AgentProviderCheck;
  tools: AgentProviderCheck;
  warnings: string[];
  diagnostic?: AgentProviderDiagnostic;
}

export interface McpHttpOAuthConfig {
  clientId: string;
  clientSecretEnvVar: string;
  scopes: string[];
}

export type McpServerTransport =
  | {
      type: 'stdio';
      command: string;
      args: string[];
      envVarNames: string[];
    }
  | {
      type: 'http';
      url: string;
      redirect: 'error' | 'follow';
      /** Optional pre-registered OAuth client for auth servers without dynamic client registration. */
      oauth?: McpHttpOAuthConfig;
    };

export interface McpDiscoveredTool {
  name: string;
  description: string;
  inputSchema?: unknown;
  discoveredAt: string;
}

export interface McpServerConfig {
  id: string;
  displayName: string;
  enabled: boolean;
  transport: McpServerTransport;
  discoveredTools: McpDiscoveredTool[];
  toolPolicies: Record<McpToolPolicyKey, AgentToolApprovalPolicy>;
}

/** What a plugin added, so removing it takes back exactly that. */
export interface InstalledPlugin {
  name: string;
  skills: string[];
  mcpServerIds: string[];
}

export interface PluginCatalogEntry {
  /** GitHub owner/repo of the directory listing this plugin. */
  marketplace: string;
  name: string;
  description: string;
}

export interface PluginCatalog {
  plugins: PluginCatalogEntry[];
  /** Directories that could not be loaded this time. */
  failed: string[];
}

export interface PluginInstallResult {
  plugin: InstalledPlugin;
  /** Plain-language parts of the plugin Shuddhalekhan could not install. */
  skipped: string[];
}

export interface RendererToMainSendChannels {
  'audio-stream-ready': () => void;
  'surface-paint-proxy': (surface: string) => void;
  'audio-devices': (devices: AudioDevice[]) => void;
  /**
   * `preRollSamples` of 16 kHz audio from before the press head the recording's spool,
   * then `lateSamples` heard between the press and capture-ready.
   */
  'runtime:audio-ready': (
    generation: number,
    recordingSessionId: string,
    commandSequence: number,
    preRollSamples: number,
    lateSamples: number,
  ) => void;
  'runtime:audio-chunk': (
    generation: number,
    recordingSessionId: string,
    commandSequence: number,
    chunkSequence: number,
    pcm: ArrayBuffer,
  ) => void;
  'runtime:audio-stream-disabled': (
    generation: number,
    recordingSessionId: string,
    commandSequence: number,
  ) => void;
  /** Acknowledged end boundary: main verifies the spool holds exactly this much audio. */
  'runtime:audio-end': (
    generation: number,
    recordingSessionId: string,
    commandSequence: number,
    chunkCount: number,
    sampleCount: number,
    opus: OpusBatch | null,
  ) => void;
  'runtime:audio-failed': (
    generation: number,
    recordingSessionId: string,
    sequence: number,
  ) => void;
  'runtime:recovery-action': (action: DictationRecoveryAction) => void;
  'runtime:agent-card-size': (height: number) => void;
  'runtime:agent-dismiss': () => void;
  'browser:take-over': () => void;
  'browser:hand-back': () => void;
  /** No seq: a live view appeared and needs the current page. */
  'browser:ack': (seq?: number) => void;
}

export type { DictationTargetSnapshot } from '../shared/dictation-target';

export type PasteStrategy = 'ctrl-v' | 'shift-insert' | 'ctrl-shift-v';

export type InjectResult =
  | { kind: 'input-dispatched'; acceptedEvents: number }
  | { kind: 'input-blocked'; acceptedEvents: number; reason?: string }
  | { kind: 'target-changed'; reason: string }
  | { kind: 'clipboard-conflict'; reason: string }
  | { kind: 'error'; message: string };

export interface RendererToMainInvokeChannels {
  'chatgpt:get-status': () => Promise<ChatGptAccountStatus>;
  'chatgpt:sign-in': () => Promise<ChatGptAccountStatus>;
  'chatgpt:sign-out': () => Promise<ChatGptAccountStatus>;
  'chatgpt:list-models': () => Promise<ChatGptModel[]>;
  'skills:list': () => Promise<AgentSkillSummary[]>;
  'skills:read': (name: string) => Promise<AgentSkillDocument>;
  'skills:save': (document: AgentSkillDocument & { create: boolean }) => Promise<AgentSkillSummary[]>;
  'skills:select-import': () => Promise<AgentSkillImport | null>;
  'skills:import': (token: string) => Promise<AgentSkillSummary[]>;
  'skills:remove': (name: string) => Promise<AgentSkillSummary[]>;
  'skills:open-folder': () => Promise<void>;
  'plugins:catalog': () => Promise<PluginCatalog>;
  'plugins:install': (marketplace: string, name: string) => Promise<PluginInstallResult>;
  /** Takes "owner/repo" or a github.com link; saves it only once its directory loads, and resolves its owner/repo. */
  'plugins:add-marketplace': (repo: string) => Promise<string>;
  /** Resolves null when the folder picker is cancelled. */
  'plugins:install-folder': () => Promise<PluginInstallResult | null>;
  'plugins:remove': (name: string) => Promise<void>;
  'memory:get': () => Promise<AgentMemorySnapshot>;
  'memory:edit': (revision: string, id: string, text: string) => Promise<AgentMemorySnapshot>;
  'memory:remove': (revision: string, id: string) => Promise<AgentMemorySnapshot>;
  'memory:clear': (revision: string) => Promise<AgentMemorySnapshot>;
  'audio:select-device': (deviceId: string) => void;
  /** The microphones the tray menu lists; empty until the audio window has enumerated. */
  'audio:list-devices': () => Promise<AudioDevice[]>;
  'config:get': () => Promise<AppConfig>;
  'config:set': (key: keyof AppConfig, value: AppConfig[keyof AppConfig]) => Promise<void>;
  'config:patch-transcription': (patch: TranscriptionSettingsPatch) => Promise<AppConfig>;
  'transcription:check-server': () => Promise<boolean>;
  /**
   * Canonical 16 kHz mono PCM16 batch, appended to main's per-recording spool
   * in order. Resolves true once written; false means main dropped the
   * recording (stale identity or failed write) and the capture must fail.
   */
  'runtime:audio-spool': (
    generation: number,
    recordingSessionId: string,
    commandSequence: number,
    chunkSequence: number,
    pcm: ArrayBuffer,
    opus: OpusBatch | null,
  ) => Promise<boolean>;
  'agent:approval-decision': (
    agentRunId: string,
    approvalId: string,
    decision: AgentApprovalChoice,
    message?: string
  ) => Promise<void>;
  'mcp:test-server': (serverId: string) => Promise<void>;
  'agent:validate-provider': (provider: AgentProviderConfig) => Promise<AgentProviderValidation>;
  'agent:test-provider': (provider: AgentProviderConfig) => Promise<AgentProviderTestResult>;
  'agent:cancel-provider-test': () => Promise<void>;
  'mcp:get-status-snapshot': () => Promise<McpStatusSnapshot>;
  'app:get-info': () => Promise<AppInfo>;
  'app:get-release-notes': () => Promise<VersionReleaseNotes | null>;
  'updater:get-status': () => Promise<UpdateStatus>;
  'updater:check': () => Promise<UpdateStatus>;
  'audit:get-runs': () => Promise<AuditRunSummary[]>;
  'audit:get-run-detail': (agentRunId: string) => Promise<AuditRunDetail>;
  /** Newest first; pass the last row's id as `beforeId` for the next page. */
  'dictation-history:list': (query: string, beforeId: number | null) => Promise<DictationHistoryPage>;
  'dictation-history:get': (id: number) => Promise<DictationHistoryEntry | null>;
  'dictation-history:copy': (id: number) => Promise<void>;
  'dictation-history:delete': (id: number) => Promise<void>;
  'dictation-history:clear': () => Promise<void>;
  'shortcuts:get-paused': () => Promise<boolean>;
  'desktop:get-status': () => Promise<DesktopStatus>;
  /** Enabling runs KWin focus tracking and the RemoteDesktop consent prompt before it reports ready. */
  'desktop:set-wayland-insertion': (enabled: boolean) => Promise<DesktopStatus>;
  'shortcuts:set-paused': (paused: boolean) => Promise<boolean>;
  'shortcuts:begin-capture': () => void;
  'shortcuts:end-capture': () => void;
  /** Plays in the runtime window, where a warm mic keeps it out of the pre-roll. */
  'cue:preview': (cue: RecordingCue) => void;
  'credential:get-status': (credential: CredentialKind) => Promise<CredentialStatus>;
  'credential:save': (credential: CredentialKind, value: string) => Promise<CredentialStatus>;
  'credential:remove': (credential: CredentialKind) => Promise<CredentialStatus>;
  'transcription:check-readiness': () => Promise<TranscriptionReadiness>;
  'managed-local:get-model': () => Promise<ManagedLocalModelSnapshot>;
  'managed-local:install-model': (target?: ManagedLocalTarget) => Promise<ManagedLocalModelSnapshot>;
  'managed-local:cancel-install': (target: ManagedLocalTarget) => Promise<ManagedLocalModelSnapshot>;
  'managed-local:delete-model': (target?: ManagedLocalDeleteTarget) => Promise<ManagedLocalModelSnapshot>;
  'computer-use:get-status': () => Promise<ComputerUseStatus>;
  /** Resolves once the install settles (installed, failed, or absent after cancel); progress arrives as status events. */
  'computer-use:install': () => Promise<ComputerUseStatus>;
  'computer-use:cancel-install': () => Promise<void>;
  /** Also turns Computer Use off. Tool policies are kept. */
  'computer-use:uninstall': () => Promise<ComputerUseStatus>;
  'browser-use:get-status': () => Promise<BrowserUseStatus>;
  /** Resolves once the install settles; progress arrives as status events. */
  'browser-use:install': () => Promise<BrowserUseStatus>;
  'browser-use:cancel-install': () => Promise<void>;
  /** Also turns Browser Use off and deletes the agent browser's profile, sign-ins included. */
  'browser-use:uninstall': () => Promise<BrowserUseStatus>;
}

export interface MainToRendererChannels {
  'chatgpt:changed': (status: ChatGptAccountStatus) => void;
  'memory:changed': (snapshot: AgentMemorySnapshot) => void;
  'audio:recreate-stream': (deviceId: string | null) => void;
  'audio:set-warm-microphone': (enabled: boolean) => void;
  'recording:pill-show': () => void;
  'recording:pill-hide': () => void;
  'mcp:status-snapshot': (snapshot: McpStatusSnapshot) => void;
  'credential:changed': (credential: CredentialKind) => void;
  'agent:provider-invalidated': () => void;
  'agent:config-changed': (agent: AppConfig['agent']) => void;
  'updater:status-changed': (status: UpdateStatus) => void;
  'settings:navigate': (section: 'about') => void;
  'audit:run-updated': (agentRunId: string) => void;
  'dictation-history:changed': () => void;
  'shortcuts:paused-changed': (paused: boolean) => void;
  'desktop:status-changed': (status: DesktopStatus) => void;
  'runtime:audio-start': (command: RuntimeAudioCommand) => void;
  /**
   * A nonzero `tailEndsAt` (Date.now() epoch ms, shared by main and renderer)
   * keeps a Dictation release tail until at most then, so a late Stop delivery
   * shortens the tail instead of overrunning a provider cap.
   */
  'runtime:audio-stop': (command: RuntimeAudioCommand, tailEndsAt: number) => void;
  'runtime:audio-cancel': (command: RuntimeAudioCommand) => void;
  'runtime:audio-chunk-accepted': (
    generation: number,
    recordingSessionId: string,
    commandSequence: number,
    chunkSequence: number,
  ) => void;
  'runtime:snapshot': (snapshot: RuntimePresentationSnapshot) => void;
  'browser:frame': (frame: BrowserFrame) => void;
  /** One-shot; never replayed, so a reloaded renderer cannot repeat a cue. */
  'runtime:cue': (cue: RecordingCue) => void;
  'transcription:readiness-changed': (readiness: TranscriptionReadiness) => void;
  'managed-local:model-state-changed': (state: ManagedLocalModelState) => void;
  'computer-use:status-changed': (status: ComputerUseStatus) => void;
  'browser-use:status-changed': (status: BrowserUseStatus) => void;
  'onboarding:completed': () => void;
}

/** Start: capture is live. Stop: capture ended and the mic is released. Error: a failure toast. */
export type { RecordingCue };

export interface RuntimeAudioCommand {
  generation: number;
  recordingSessionId: string;
  sequence: number;
  streaming: boolean;
  /** Also encode the recording as Opus while it is captured; the provider takes compressed uploads. */
  compressed: boolean;
  /**
   * Main's Date.now() at the accepted hotkey: the recording heads with the warm mic's pre-roll heard
   * before it. Null takes none: Agent Mode has no silence gate to keep pre-press audio from becoming a command.
   */
  pressedAt: number | null;
}

export type DictationRecoveryAction = 'retry-paste' | 'copy-full-transcript' | 'copy-partial-transcript';

/** The run's spoken commands: earlier exchanges (from replies) and the command being answered now. */
export type AgentThread = { turns: Array<{ command: string; response: string }>; command: string };

/** One JPEG of the agent browser's page, in page pixels; the live view acks `seq` once drawn. */
export type BrowserFrame = { seq: number; data: string };

/** Agent cards show the agent browser's page above their content while a browser session is open. */
type BrowserLive = { browserLive?: true };

export type RuntimePresentationState =
  | { kind: 'idle' }
  | {
      kind: 'recording';
      recordingSessionId: string;
      intent: RecordingIntent;
      capabilities: TranscriptionTransportCapabilities;
      captureStartedAt: number | null;
      durationWarningSeconds: number | null;
      committed?: string;
      tentative?: string;
    }
  | { kind: 'processing'; recordingSessionId: string; intent: RecordingIntent }
  | {
      kind: 'failure';
      recordingSessionId: string | null;
      message: string;
      recoveryActions: DictationRecoveryAction[];
    }
  | ({ kind: 'agent-status'; agentRunId: string | null; message: string; thread?: AgentThread } & BrowserLive)
  | ({ kind: 'agent-streaming'; agentRunId: string; steps: AgentStep[]; thread?: AgentThread } & BrowserLive)
  | ({
      kind: 'agent-approval';
      agentRunId: string;
      approvalId: string;
      serverId: string;
      serverDisplayName?: string;
      toolName: string;
      modelToolName: string;
      arguments: unknown;
      expiresAt: string;
      /** Browser Use asks to allow a site, not a tool. */
      site?: string;
    } & BrowserLive)
  | ({ kind: 'agent-completed'; agentRunId: string; response: string; toolSummary: string[]; steps: AgentStep[]; thread?: AgentThread } & BrowserLive)
  | { kind: 'agent-failed'; agentRunId: string | null; message: string }
  /** The user is driving the agent browser in a visible Chrome window, until they hand back. */
  | { kind: 'agent-browser' };

export type RuntimePresentationSnapshot = {
  generation: number;
  revision: number;
} & RuntimePresentationState;

export type McpServerRuntimeStatus = {
  serverId: string;
  status: 'connected' | 'connecting' | 'disconnected' | 'failed';
  message?: string;
};

export type McpStatusSnapshot = {
  revision: number;
  servers: McpServerRuntimeStatus[];
};

export interface PasteStrategyConfig {
  default: PasteStrategy;
  overrides: Record<string, PasteStrategy>;
}

export interface LocalWhisperCppProviderConfig {
  endpoint: string;
}

export interface OpenAiProviderConfig {
  baseUrl: string;
  model: string;
}

export interface CustomOpenAiProviderConfig {
  endpoint: string;
  model: string;
  auth: 'none' | 'bearer' | 'header';
  headerName: string;
  /** Missing declarations preserve existing custom endpoint behavior. */
  supportsAutomaticLanguageDetection?: boolean;
  supportsTranslation?: boolean;
  supportsDictionaryHints?: boolean;
}

export interface AzureSpeechProviderConfig {
  /** Full Speech or Cognitive Services resource endpoint. Takes precedence over region. */
  endpoint: string;
  /** Azure resource region, used to construct the regional Cognitive Services endpoint. */
  region: string;
}

export interface GoogleCloudSpeechProviderConfig {
  project: string;
  location: string;
  model: string;
  credentialSource: 'service-account' | 'adc';
}

export interface NvidiaSpeechNimProviderConfig {
  endpoint: string;
  model: string;
  auth: 'none' | 'bearer' | 'header';
  headerName: string;
  supportsAutomaticLanguageDetection: boolean;
  supportsTranslation: boolean;
  supportsDictionaryHints: boolean;
}

export interface WhisperLiveKitProviderConfig {
  baseUrl: string;
  auth: 'none' | 'bearer';
}

export interface TranscriptionConfig {
  activeProvider: TranscriptionProviderId;
  providers: {
    localWhisperCpp: LocalWhisperCppProviderConfig;
    openai: OpenAiProviderConfig;
    sarvam: import('zod').infer<typeof import('@shuddhalekhan/shared/sarvam').sarvamConfigSchema>;
    azureSpeech: AzureSpeechProviderConfig;
    googleCloudSpeech: GoogleCloudSpeechProviderConfig;
    nvidiaSpeechNim: NvidiaSpeechNimProviderConfig;
    customOpenAiCompatible: CustomOpenAiProviderConfig;
    whisperLiveKit: WhisperLiveKitProviderConfig;
  };
}

export type TranscriptionReadinessState = 'checking' | 'ready' | 'unavailable' | 'degraded';

export interface TranscriptionReadiness {
  providerId: TranscriptionProviderId;
  state: TranscriptionReadinessState;
  message: string;
  checkedAt: string | null;
}

export interface ManagedLocalModelMetadata {
  id: string;
  name: string;
  downloadBytes: number;
  installedBytes: number;
  languages: string[];
}

export type ManagedLocalModelState =
  | { kind: 'missing'; modelId: string }
  | { kind: 'downloading'; modelId: string; downloadedBytes: number; totalBytes: number }
  | { kind: 'installing'; modelId: string }
  | { kind: 'ready'; modelId: string; path: string }
  | { kind: 'error'; modelId: string; message: string; action: 'retry' | 'resume' | 'repair' };

export interface ManagedLocalModelSnapshot {
  model: ManagedLocalModelMetadata;
  state: ManagedLocalModelState;
  inference: { maxThreads: number; defaultThreads: number };
  /** Built-ins, the selected model, and models with files or work in progress; the rest are not downloaded. */
  catalog: Array<{
    key: ManagedLocalModelId;
    cpu: ManagedLocalVariant;
    /** Absent where no GPU build exists (outside Windows). */
    cuda?: ManagedLocalVariant;
  }>;
  runtime: {
    status: 'idle' | 'loading' | 'ready' | 'error';
    backend: 'cpu' | 'cuda' | null;
    message: string;
  };
  gpu: { name: string | null; message: string };
}

export type { ManagedLocalSelection } from '../shared/managed-local-selection';
export type ManagedLocalModelId = ManagedLocalSelection['model'];
export type { ManagedLocalDevice } from '../shared/managed-local-selection';
import type { ManagedLocalDevice } from '../shared/managed-local-selection';
export interface ManagedLocalTarget {
  model: ManagedLocalModelId;
  backend: Exclude<ManagedLocalDevice, 'auto'>;
}
/** `legacy: true` deletes a previous release's files for this target instead of the current ones. */
export type ManagedLocalDeleteTarget = ManagedLocalTarget & { legacy?: true };
interface ManagedLocalVariant {
  downloadBytes: number;
  installedBytes: number;
  /** This variant's current files; a legacy install never makes it `ready`. */
  state: ManagedLocalModelState;
  /** Previous release's files, kept until explicitly deleted. `inUse` while the current files are not ready. */
  legacy?: { name: string; installedBytes: number; inUse: boolean } | null;
}

export type DictationMode = 'batch' | 'corrected';

export interface DictationFormatterProfile {
  baseUrl: string;
  model: string;
  apiKeyEnvVar: string;
  apiKeySource: FormatterApiKeySource;
  processingConsent: boolean;
}

export interface DictationConfig {
  mode: DictationMode;
  formatter: DictationFormatterProfile | null;
}

export interface TranscriptionTransportCapabilities {
  batch: true;
  streaming: boolean;
}

export type RecordingTerminalOutcome =
  | { kind: 'completed' }
  | { kind: 'cancelled' }
  | { kind: 'failed'; message: string }
  | { kind: 'empty' };

export interface RecordingPresentationEnvelope {
  recordingSessionId: string;
  sequence: number;
  revision: number;
  capabilities: TranscriptionTransportCapabilities;
  streamingActive?: boolean;
  outcome?: RecordingTerminalOutcome;
}

export const DICTATION_HISTORY_DAYS = [0, 1, 7, 30, 90] as const;
export type DictationHistoryDays = typeof DICTATION_HISTORY_DAYS[number];

/** What automatic paste reported. `dispatched` means input was sent, not that the target accepted it. */
export type DictationDelivery = 'dispatched' | 'failed' | 'uncertain';

export interface DictationHistoryEntry {
  id: number;
  createdAt: string;
  /** The final text that was pasted or offered for copy. */
  text: string;
  /** The transcript before Corrected Dictation formatting; null when formatting changed nothing or did not run. */
  rawText: string | null;
  provider: TranscriptionProviderId;
  model: string | null;
  delivery: DictationDelivery;
}

/** A list row carries at most DICTATION_HISTORY_PREVIEW_CHARS of text; open the entry for all of it. */
export type DictationHistoryRow = Omit<DictationHistoryEntry, 'rawText'> & { truncated: boolean };

export interface DictationHistoryPage {
  entries: DictationHistoryRow[];
  hasMore: boolean;
}

export type TranscriptionSettingsPatch =Partial<Pick<AppConfig,
  'transcription' | 'managedLocal' | 'language' | 'task' | 'script' | 'dictionary' |
  'removeFillerWords' | 'dictation' | 'shortcuts'>>;

export interface AppConfig {
  /** @deprecated Read the local provider endpoint from transcription instead. */
  whisperUrl: string;
  transcription: TranscriptionConfig;
  /** Missing/null keeps the automatic Managed Local CPU thread default. */
  managedLocalThreads?: number | null;
  managedLocal: ManagedLocalSelection;
  selectedDeviceId: string | null;
  removeFillerWords: boolean;
  language: string;
  task: 'transcribe' | 'translate';
  /** How Devanagari transcripts are written, for Dictation and Agent Mode alike. */
  script: TranscriptScript;
  dictionary: string[];
  pasteStrategy: PasteStrategyConfig;
  /** KDE Wayland best-effort insertion test mode. Off by default; enabled only through Settings setup. */
  waylandBestEffortInsertion?: boolean;
  /** Start, Stop and Error cues for Dictation and Agent Mode recordings. On unless turned off, including upgrades. */
  recordingSounds: boolean;
  /** Keeps the microphone open between recordings with a PRE_ROLL_MS ring. Off unless opted in, including upgrades. */
  warmMicrophone: boolean;
  /** Days finished Dictations stay in History; 0 keeps none and deletes what was kept. 30 unless changed, including upgrades. */
  dictationHistoryDays: DictationHistoryDays;
  setupChecklistDismissed: boolean;
  onboarding: { status: 'pending' | 'complete' };
  shortcuts: ShortcutsConfig;
  dictation: DictationConfig;
  agent: {
    enabled: boolean;
    provider: AgentProviderConfig;
    mcpServers: McpServerConfig[];
    disabledSkills?: string[];
    plugins?: InstalledPlugin[];
    /** Extra GitHub plugin directories (owner/repo) beside Anthropic's official one. */
    pluginMarketplaces?: string[];
    memoryEnabled?: boolean;
    /** Appended to the agent system prompt; part of the cached prefix, so it never carries per-run data. */
    customInstructions?: string;
    /** Missing means off with default tool policies. */
    computerUse?: ComputerUseConfig;
    /** Missing means off. */
    browserUse?: BrowserUseConfig;
  };
}

export interface AppInfo {
  name: string;
  version: string;
  isPackaged: boolean;
}

export interface VersionReleaseNotes {
  version: string;
  notes: string;
}

export type ReleaseNotes = VersionReleaseNotes[];

export type UpdateStatus =
  | {
      state: 'idle';
      currentVersion: string;
      message: string;
      checkedAt: string | null;
    }
  | {
      state: 'checking';
      currentVersion: string;
      message: string;
      checkedAt: string | null;
    }
  | {
      state: 'available';
      currentVersion: string;
      availableVersion: string;
      releaseNotes: ReleaseNotes;
      message: string;
      checkedAt: string;
    }
  | {
      state: 'downloading';
      currentVersion: string;
      availableVersion: string;
      releaseNotes: ReleaseNotes;
      percent: number | null;
      message: string;
      checkedAt: string;
    }
  | {
      state: 'downloaded';
      currentVersion: string;
      availableVersion: string;
      releaseNotes: ReleaseNotes;
      message: string;
      checkedAt: string;
    }
  | {
      state: 'latest';
      currentVersion: string;
      latestVersion: string;
      message: string;
      checkedAt: string;
    }
  | {
      state: 'error';
      currentVersion: string;
      message: string;
      checkedAt: string;
    };

export type AuditRunStatus = 'completed' | 'failed' | 'cancelled' | 'interrupted' | 'running';

/** One command or reply in a run, with how it ended. */
export interface AuditTurn {
  transcript: string;
  startedAt: string;
  status: AuditRunStatus;
  /** Missing from a completed turn when an older version left the answer out after Browser Use or Computer Use. */
  response?: string;
  error?: string;
}

/** A run in the list. The replies' text is only in its detail. */
export interface AuditRunSummary {
  agentRunId: string;
  startedAt: string;
  /** The first command. */
  transcript: string;
  /** The latest turn's status and error: how the run ended. */
  status: AuditRunStatus;
  /** The last answer saved, even if a later reply failed; search finds the run by it. */
  response?: string;
  error?: string;
  replies: number;
  tools: string[];
}

/** One tool call as History shows it. No `state` means nothing recorded how it ended (still running, or an older version). */
export interface AuditToolCall {
  label: string;
  /** What it acted on: the site, or the search, address or name it was given. */
  detail?: string;
  state?: 'done' | 'failed' | 'denied';
  /** True when the user approved it. */
  approved?: boolean;
  error?: string;
  durationMs?: number;
}

/** One model step: what the model said, then the tools it called. */
export interface AuditStep {
  text?: string;
  calls: AuditToolCall[];
}

export interface AuditTurnTrace extends AuditTurn {
  steps: AuditStep[];
  /** Tools and sites the user approved; a denied call shows on its own row. */
  approvals: number;
  /** Until the turn ended; missing while it runs. */
  durationMs?: number;
  inputTokens: number;
  outputTokens: number;
}

export interface AuditRunDetail {
  /** Oldest first: the command, then each reply. */
  turns: AuditTurnTrace[];
  events: AuditEventDetail[];
}

export interface AuditEventDetail {
  id: number;
  agentRunId: string;
  eventType: string;
  payload: Record<string, unknown>;
  createdAt: string;
}
