import { createComputerUseInstaller } from './computer-use';
import { COMPUTER_USE_SOURCE_ID, COMPUTER_USE_TOOLS, computerUseToolPolicy } from '../shared/computer-use';
import { BROWSER_USE_SOURCE_ID } from '../shared/browser-use';
import { createBrowserUseInstaller, findChrome } from './browser-use';
import { BrowserLiveView } from './browser-live-view';
import { handle } from './typed-ipc';
import { randomUUID } from 'crypto';
import { join } from 'path';
import { app, dialog, ipcMain, session, shell, Notification, powerMonitor } from 'electron';

import { getSettingsWindow, openSettingsWindow, setSettingsWindowClosedHandler } from './settings-window';
import { createTray, getAudioDevices, updateAudioDevices, updateTrayMenu, updateShortcutPauseState, updateUpdaterStatus } from './tray';
import {
  getConfig,
  getShortcuts,
  disableComputerUse,
  disableBrowserUse,
  getChatGptHostId,
  setChatGptHostId,
  getChatGptClientId,
  setChatGptClientId,
  getLastSeenReleaseNotesVersion,
  mergeDiscoveredTools,
  setConfig,
  patchTranscriptionConfig,
  setLastSeenReleaseNotesVersion,
} from './config';
import { credentialVault } from './credential-vault';
import { registerCredentialIpcHandlers } from './credential-ipc';
import { getAgentSidecarApiKey, getStoredAgentApiKey } from './agent-credential';
import { ChatGptAuth } from './chatgpt-auth';
import { loadAppIcon } from './app-icon';
import { failedProviderTest, normalizeAgentProvider } from '../shared/agent-provider';
import { agentProviderSchema, resolveAgentProviderKey } from '../shared/agent-provider-validation';
import type { AgentProviderConfig } from '../types/ipc';
import { setupUpdater, checkForUpdates, getUpdateStatus } from './updater';
import { getBundledReleaseNotes, getReleaseNotesPreview } from './release-notes';
import { AgentSidecarManager } from './agent-sidecar';
import { RecordingSession } from './recording-session';
import { keyboardHook } from './native/keyboard';
import {
  getSafeTranscriptionFailureMessage,
  TranscriptionFailure,
  validateProviderReadiness,
} from './transcription';
import { getTranscriber, checkTranscriptionServer, checkTranscriptionReadiness, releaseUnusedTranscriber } from './providers';
import { resolveRecognitionSettings } from '../shared/transcription-features';
import { createSidecarEventRouter } from './sidecar-event-router';
import { McpStatusStore } from './mcp-status-store';
import { makeMcpToolPolicyKey } from '@shuddhalekhan/shared/mcp';
import { getSidecarConfigAction } from './sidecar-config-policy';
import { injectIntoFocusedApp, copyLastTranscriptToClipboard, restorePendingClipboard } from './inject-text';
import {
  getLastTranscript,
  markLastTranscriptInjected,
  setLastTranscript,
} from './last-transcript';
import { getAuditRuns, getAuditRunDetail, closeDb } from './audit-db';
import { deliveryOf, openDictationHistory, transcriptionModel, type DictationHistory } from './dictation-history';
import type { AgentApprovalChoice, AppConfig, AudioDevice, DictationDelivery, InjectResult, McpStatusSnapshot, McpToolPolicyKey, UpdateStatus } from '../types/ipc';
import type { RecordingResult } from './recording-session';
import { loadRomanizer } from '@shuddhalekhan/shared/romanize';
import { createRuntimeReadinessBarrier } from './runtime-readiness';
import { RuntimeShell } from './runtime-shell';
import { createRuntimeShellPresenter } from './agent-presentation';
import { getRecoveryActions } from './dictation-recovery';
import { getPersistentStoreDirectory, preparePersistentStoreDirectory } from './store-path';
import { registerAgentContextIpcHandlers } from './agent-context';
import { registerPluginIpcHandlers } from './plugins';
import {
  configureManagedLocal,
  managedLocalTranscriber,
  managedLocalSnapshot,
  installManagedLocalModel,
  deleteManagedLocalModel,
  cancelManagedLocalModel,
} from './managed-local';
import { applyDictationFormatter } from './dictation-formatter';
import { prewarmConnection } from '@shuddhalekhan/shared/prewarm';
import { getDictationFormatterApiKey } from './dictation-formatter-credential';
import { getAutomaticDeliveryError, isKdeWaylandSession, isWaylandSession } from './dictation-delivery-policy';
import type { DesktopStatus } from '../shared/desktop-status';
import { prepareDevelopmentIdentity } from './desktop/dev-identity';
import { createKdeFocusTracker } from './desktop/kde-focus';
import { createRemoteDesktopKeyboard } from './desktop/remote-desktop-keyboard';
import { BEST_EFFORT_DISCLOSURE, KdeWaylandDelivery } from './kde-wayland-delivery';
import { captureForegroundTarget } from './native/target';
import { resolvePasteStrategy } from './paste-strategy';
import { markTiming } from './eval-timing';

let desktopShortcuts: DesktopStatus['shortcuts'] = process.platform === 'win32'
  ? { backend: 'windows' } : { backend: 'initializing' };

/** Opt-in KDE Wayland test mode; null everywhere else, which keeps Wayland copy-only. */
const waylandDelivery = isKdeWaylandSession(process.platform, process.env) ? new KdeWaylandDelivery({
  createTracker: () => createKdeFocusTracker(publishDesktopStatus),
  createKeyboard: () => createRemoteDesktopKeyboard(publishDesktopStatus),
  waitForShortcutRelease: signal => keyboardHook.waitForShortcutDeactivation(signal),
  stageClipboard: copyLastTranscriptToClipboard,
  getPasteStrategy: appId => resolvePasteStrategy(appId, getConfig().pasteStrategy),
  onChange: publishDesktopStatus,
}) : null;

function getDesktopStatus(): DesktopStatus {
  const bestEffortReady = waylandDelivery?.isReady() ?? false;
  const deliveryError = getAutomaticDeliveryError(process.platform, process.env, bestEffortReady);
  return {
    shortcuts: desktopShortcuts,
    delivery: {
      available: !deliveryError,
      message: deliveryError ?? (bestEffortReady ? BEST_EFFORT_DISCLOSURE
        : 'Final text is pasted after checking the original window. A window check cannot identify changes between fields in the same window.'),
    },
    waylandInsertion: !isWaylandSession(process.platform, process.env) ? undefined : waylandDelivery?.status()
      ?? { state: 'unsupported', message: 'Best-effort insertion is available only on KDE Plasma. Copy finished transcripts from Last Transcript.' },
  };
}

function publishDesktopStatus(): void {
  getSettingsWindow()?.webContents.send('desktop:status-changed', getDesktopStatus());
}

/** Persists the opt-in only once setup actually succeeded, so a declined prompt never re-prompts at launch. */
async function setWaylandInsertion(enabled: boolean): Promise<void> {
  if (!waylandDelivery) return;
  if (!enabled) {
    setConfig('waylandBestEffortInsertion', false);
    await waylandDelivery.disable();
    return;
  }
  const outcome = await waylandDelivery.enable();
  if (outcome !== 'superseded') setConfig('waylandBestEffortInsertion', outcome === 'ready');
}

let cachedAgentEnabled = getConfig().agent.enabled;
let activeAgentRun: { id: string } | null = null;
/** Set when an Agent recording begins over a completed answer; that command continues the conversation. */
let continueFromRunId: string | null = null;
/** The run whose answer was last completed: its learning may still be saved until another command starts. */
let answeredRunId: string | null = null;
/** The provider of the latest run, which is the one on the card; a reply to another provider's answer starts fresh. */
let lastRunProvider: string | null = null;
let providerTestRevision = 0;
let retryPaste: AbortController | null = null;
const runtimeShell = new RuntimeShell(undefined, () => getConfig().recordingSounds);
const agentPresenter = createRuntimeShellPresenter(runtimeShell);
const runtimeReadiness = createRuntimeReadinessBarrier(() => {
  queueMicrotask(() => {
    if (getConfig().transcription.activeProvider === 'managed-local') {
      void managedLocalTranscriber.warmup().catch(error => console.warn('Managed Local warmup failed:', error));
    }
  });
});
const mcpStatusStore = new McpStatusStore();
mcpStatusStore.configure(getConfig().agent.mcpServers);
function publishAgentConfig(): void {
  getSettingsWindow()?.webContents.send('agent:config-changed', getConfig().agent);
}
function publishMcpStatusSnapshot(snapshot: McpStatusSnapshot): void {
  getSettingsWindow()?.webContents.send('mcp:status-snapshot', snapshot);
}
function resetMcpStatusSnapshot(): void {
  publishMcpStatusSnapshot(mcpStatusStore.reset());
}
// A runtime-generation boundary invalidates every live server status.
function notifyAgentRuntimeStopped(message: string): void {
  resetMcpStatusSnapshot();
  showBrowser(null);
  // One persistent failure card for unexpected loss; replacement,
  // disablement, and shutdown never reach this path.
  runtimeShell.showAgentFailed(activeAgentRun?.id ?? null, message);
}
const sidecarEventRouter = createSidecarEventRouter({
  getSettingsWindow,
  getActiveAgentRunId: () => activeAgentRun?.id ?? null,
  presenter: agentPresenter,
  openExternal: shell.openExternal,
  mergeDiscoveredTools: (serverId, tools) => {
    mergeDiscoveredTools(serverId, tools);
    publishAgentConfig();
  },
  getConfig,
  recordMcpStatus: (status) => mcpStatusStore.record(status),
  onMemoryEvent: event => agentContext.handleMemoryEvent(event),
  onAgentTerminal: (agentRunId) => {
    if (activeAgentRun?.id !== agentRunId) return;
    activeAgentRun = null;
    answeredRunId = agentRunId;
  },
  onBrowser: port => showBrowser(port),
});
const browserLiveView = new BrowserLiveView(frame => runtimeShell.sendBrowserFrame(frame));
/** The sidecar's agent browser opened (its stream port) or closed (null), including with the sidecar itself. */
function showBrowser(port: number | null): void {
  if (port === null) browserLiveView.close();
  else browserLiveView.connect(port);
  runtimeShell.setBrowserLive(port !== null);
}
function handBackBrowser(): void {
  if (!runtimeShell.isBrowserDriving()) return;
  runtimeShell.setBrowserDriving(false);
  agentSidecar.sendBrowser('browser:hand-back');
}
const computerUse = createComputerUseInstaller(getPersistentStoreDirectory(), status => {
  getSettingsWindow()?.webContents.send('computer-use:status-changed', status);
});
const browserUse = createBrowserUseInstaller(getPersistentStoreDirectory(), status => {
  getSettingsWindow()?.webContents.send('browser-use:status-changed', { ...status, chrome: findChrome() !== null });
});
const agentSidecar = new AgentSidecarManager(sidecarEventRouter.handle, {
  computerUseExecutable: computerUse.executable,
  // Resolved again for each command, like Computer Use: an install or a Chrome install needs no restart.
  browserUse: () => {
    const executable = browserUse.executable();
    const chromeExecutable = findChrome();
    return executable && chromeExecutable ? { executable, profileDirectory: browserUse.profileDirectory, chromeExecutable } : undefined;
  },
  onLifecycleError: () => {
    notifyAgentRuntimeStopped('Agent runtime could not start securely. Check the logs and try again.');
  },
  onGenerationExit: () => {
    notifyAgentRuntimeStopped('Agent runtime stopped unexpectedly. Try Agent Mode again.');
    activeAgentRun = null;
  },
});
const agentContext = registerAgentContextIpcHandlers(getPersistentStoreDirectory(), {
  getConfig,
  setAgent: agent => { setConfig('agent', agent); publishAgentConfig(); },
  // Learning starts once its answer is shown, so that answer's run still accepts what it learns until another command starts.
  getActiveAgentRunId: () => activeAgentRun?.id ?? answeredRunId,
  reply: (agentRunId, requestId, result, memory) => agentSidecar.sendMemoryResult(agentRunId, requestId, result, memory),
  publish: snapshot => getSettingsWindow()?.webContents.send('memory:changed', snapshot),
});
registerPluginIpcHandlers(getPersistentStoreDirectory(), {
  getConfig,
  setAgent: async agent => { await applyConfig('agent', agent); publishAgentConfig(); },
});
const chatGptAuth = new ChatGptAuth({
  vault: credentialVault, fetch: (url, init) => fetch(url, init), now: Date.now,
  openBrowser: url => shell.openExternal(url), getHostId: getChatGptHostId, setHostId: setChatGptHostId,
  getClientId: getChatGptClientId, setClientId: setChatGptClientId,
  appIconDataUrl: () => loadAppIcon().toDataURL(),
  onChanged: status => {
    getSettingsWindow()?.webContents.send('chatgpt:changed', status);
    agentSidecar.cancelProviderTest();
    getSettingsWindow()?.webContents.send('agent:provider-invalidated');
    if (status.state === 'signed-out' && getConfig().agent.provider.kind === 'chatgpt') {
      if (getConfig().agent.enabled) agentSidecar.start(getConfig());
    }
  },
});
const recordingSession = new RecordingSession({
  runtimeShell,
  keyboardHook,
  isAgentModeEnabled: () => cachedAgentEnabled,
  getRecordingActivationMode: (intent) => getShortcuts()[intent].activationMode,
  onBegin: (intent) => {
    retryPaste?.abort();
    if (intent !== 'agent') return;
    // Read before the new recording clears the card: an answer still on screen is being replied to.
    continueFromRunId = runtimeShell.getPresentedCompletedRunId();
    invalidateActiveAgentRun();
  },
  onTranscribing: (intent, dictation, signal) => {
    // The request after recognition (Agent model, or the Dictation formatter when on) opens its connection now.
    if (intent === 'agent') agentSidecar.prewarmModel();
    const formatter = dictation?.config.mode === 'corrected' ? dictation.config.formatter : null;
    if (formatter?.processingConsent) void prewarmConnection(formatter.baseUrl, fetch, signal);
  },
  getShortcutBinding: (intent) => getShortcuts()[intent].binding,
  getSelectedDeviceId: () => getConfig().selectedDeviceId,
  getDictationContext: () => {
    const config = getConfig();
    return {
      config: config.dictation,
      language: config.language,
      protectedTerms: config.dictionary,
      formatterApiKey: config.dictation.formatter?.processingConsent
        ? getDictationFormatterApiKey(config.dictation.formatter, credentialVault) : null,
    };
  },
  getRecognitionSettings: (intent) => {
    const config = getConfig();
    return resolveRecognitionSettings(intent === 'agent'
      ? { ...config, dictation: { ...config.dictation, mode: 'batch' } } : config);
  },
  getTranscriber: () => getTranscriber(getConfig(), credentialVault),
  captureTarget: () => waylandDelivery?.capture() ?? captureForegroundTarget(),
  getReadinessError: (intent) => {
    const config = getConfig();
    if (intent === 'agent') {
      const providerIssue = validateAgentProvider(config.agent.provider).issues[0];
      if (providerIssue) return new TranscriptionFailure('endpoint', `Agent Mode: ${providerIssue.message}`);
    }
    const errors = validateProviderReadiness(
      config.transcription.activeProvider,
      config,
      credentialVault,
    );
    return errors[0] ? new TranscriptionFailure('endpoint', errors[0]) : null;
  },
  onResult: routeRecordingResult,
  onError: showTranscriptionError,
});
const gotSingleInstanceLock = app.requestSingleInstanceLock();

async function routeRecordingResult(result: RecordingResult | null): Promise<void> {
  if (!result?.text || result.signal.aborted) return;

  const failed = result.outcome.kind === 'failed';
  if (failed && result.intent === 'agent') {
    showTranscriptionError(new TranscriptionFailure('unknown', 'Transcription could not complete. No Agent command was sent.'));
    return;
  }

  const sessionId = result.recordingSessionId;
  const delivery = result.dictation;
  let rawText = result.text;
  let text = rawText;
  let formatterDegraded = false;

  if (
    !failed
    && delivery?.config.mode === 'corrected'
    && delivery.config.formatter?.processingConsent
  ) {
    runtimeShell.showProcessing(sessionId, 'dictation');
    const outcome = await applyDictationFormatter({
      profile: delivery.config.formatter,
      rawText: result.text,
      language: delivery.language,
      protectedTerms: delivery.protectedTerms,
      apiKey: delivery.formatterApiKey,
      signal: result.signal,
    });
    if (result.signal.aborted) return;
    if (outcome.kind === 'fallback') {
      text = outcome.rawText;
      formatterDegraded = true;
    } else {
      text = outcome.text;
    }
  }

  if (result.romanizeLanguage !== null) {
    const romanize = await loadRomanizer();
    if (result.signal.aborted) return;
    const formatted = text !== rawText;
    rawText = romanize(rawText, result.romanizeLanguage);
    text = formatted ? romanize(text, result.romanizeLanguage) : rawText;
  }
  if (!text.trim()) {
    showTranscriptionError(new TranscriptionFailure('unknown', failed
      ? 'Transcription could not complete. Record again.' : 'No speech was recognized. Record again.'));
    return;
  }
  if (failed) {
    setLastTranscript(text, result.targetSnapshot);
    settleLastTranscript('failed');
    runtimeShell.showFailure(sessionId, 'Transcription could not complete. Last Transcript contains the text recognized so far.',
      ['copy-full-transcript']);
    return;
  }
  if (result.intent === 'agent') {
    // Processing outranks every Agent card, so it must end before the run starts reporting.
    runtimeShell.finish();
    handleAgentTranscript(text);
    return;
  }
  if (!delivery) return;

  setLastTranscript(text, result.targetSnapshot, rawText);

  const outcome = await deliverTranscript(text, result.targetSnapshot, result.signal, 'recording');
  if (!outcome) return;
  const { result: injectResult, actions } = outcome;
  if (result.signal.aborted) return;
  if (injectResult.kind === 'input-dispatched') {
    settleLastTranscript('dispatched');
    completeOnboarding();
    if (formatterDegraded) showFormatterDegradedNotice();
    return;
  }

  settleLastTranscript(deliveryOf(injectResult));
  runtimeShell.showFailure(result.recordingSessionId, getRecoveryMessage(injectResult), actions);
}

let dictationHistory: DictationHistory | null = null;

/** Opened on first use; throws when SQLite is unavailable, which callers keep away from delivery. */
function getDictationHistory(): DictationHistory {
  dictationHistory ??= openDictationHistory(getPersistentStoreDirectory(), () => getConfig().dictationHistoryDays);
  return dictationHistory;
}

/** Marks the last transcript's delivery and keeps its History entry in step. */
function settleLastTranscript(status: DictationDelivery): void {
  markLastTranscriptInjected(status);
  const transcript = getLastTranscript();
  if (!transcript) return;
  try {
    if (transcript.historyId === undefined) {
      const config = getConfig();
      transcript.historyId = getDictationHistory().record({
        createdAt: transcript.createdAt, text: transcript.text, rawText: transcript.rawText,
        provider: config.transcription.activeProvider, model: transcriptionModel(config), delivery: status,
      });
    } else if (transcript.historyId !== null) {
      getDictationHistory().setDelivery(transcript.historyId, status);
    }
    getSettingsWindow()?.webContents.send('dictation-history:changed');
  } catch (error) {
    console.error('Could not save Dictation history:', error);
  }
}

function completeOnboarding(): void {
  if (getConfig().onboarding.status === 'complete') return;
  setConfig('onboarding', { status: 'complete' });
  setConfig('setupChecklistDismissed', true);
  getSettingsWindow()?.webContents.send('onboarding:completed');
}

function showFormatterDegradedNotice(): void {
  if (!Notification.isSupported()) return;
  new Notification({
    title: 'Corrected Dictation',
    body: 'Formatting was unavailable; your complete raw transcript was inserted.',
    silent: true,
  }).show();
}

// Aborted when quit starts, so no paste can land after quit restores the clipboard.
const quitting = new AbortController();

async function pasteLastTranscript(): Promise<void> {
  const transcript = getLastTranscript();
  if (!transcript) return;

  const outcome = await deliverTranscript(transcript.text, null, new AbortController().signal, 'tray');
  // A paste cut off by quit needs no failure toast while the app exits.
  if (!outcome || quitting.signal.aborted) return;
  const { result } = outcome;
  if (result.kind !== 'input-dispatched') {
    showRecoveryNotification(result, 'Paste last transcript failed');
  }
}

async function deliverTranscript(
  text: string,
  target: import('../types/ipc').DictationTargetSnapshot | null,
  signal: AbortSignal,
  source: 'recording' | 'tray' | 'retry',
) {
  const copyOnly: import('../types/ipc').DictationRecoveryAction[] = ['copy-full-transcript'];
  const blocked = (reason: string) => ({
    result: { kind: 'input-blocked', acceptedEvents: 0, reason } satisfies InjectResult,
    actions: copyOnly,
  });
  if (quitting.signal.aborted) return blocked('Shuddhalekhan is quitting. Nothing was pasted.');
  signal = AbortSignal.any([signal, quitting.signal]);
  // KDE delivery may have already sent input; replaying the recording could double-insert.
  if (source === 'retry' && target?.kind === 'kde-wayland') return null;
  const policyError = getAutomaticDeliveryError(process.platform, process.env, waylandDelivery?.isReady() ?? false);
  if (policyError) return blocked(policyError);
  if (source === 'tray') target = waylandDelivery?.capture() ?? null;
  if (source !== 'tray' && !target) {
    return blocked('The original destination could not be identified when recording began. Copy the transcript to the intended field.');
  }
  const retryTranscript = source === 'retry' ? getLastTranscript() : null;
  if (target?.kind === 'kde-wayland') {
    if (!waylandDelivery) return blocked('Best-effort insertion is no longer set up. Nothing was pasted.');
    if (source !== 'tray') runtimeShell.finish();
    return { result: await waylandDelivery.deliver(text, target, signal), actions: copyOnly };
  }
  if (!await keyboardHook.waitForKeysReleased(signal)) {
    const result: InjectResult = { kind: 'input-blocked', acceptedEvents: 0,
      reason: 'Release the recording shortcut before pasting the transcript.' };
    return { result, actions: getRecoveryActions(result) };
  }
  if (signal.aborted || (source === 'retry' && getLastTranscript() !== retryTranscript)) return null;
  if (source !== 'tray') runtimeShell.finish();
  const result = await injectIntoFocusedApp(text, target, signal);
  return { result, actions: getRecoveryActions(result) };
}

async function copyLastTranscript(): Promise<void> {
  const transcript = getLastTranscript();
  if (!transcript) return;
  await copyLastTranscriptToClipboard(transcript.text);
}

function showRecoveryNotification(result: InjectResult, title = 'Dictation Paste Failed'): void {
  let body: string;
  let detail = '';

  if (result.kind === 'clipboard-conflict') {
    body = 'Clipboard changed during dictation; use the tray to paste or copy the last transcript.';
  } else {
    detail = result.kind === 'error' ? `: ${result.message}`
      : result.kind === 'input-blocked' && result.reason ? `: ${result.reason}`
      : result.kind === 'target-changed' && result.reason ? `: ${result.reason}`
      : '';
    body = `Automatic paste failed${detail}. Use the tray to paste or copy the last transcript.`;
  }

  console.warn('Dictation recovery:', result.kind, detail);

  if (Notification.isSupported()) {
    new Notification({
      title,
      body,
      silent: true,
    }).show();
  }
}

function getRecoveryMessage(result: InjectResult): string {
  if (result.kind === 'clipboard-conflict') {
    return 'Clipboard changed during Dictation. Check the destination before copying the transcript; text may already have been inserted.';
  }
  if (result.kind === 'target-changed') return result.reason;
  if (result.kind === 'input-blocked') return result.reason ?? 'The system blocked automatic paste.';
  if (result.kind === 'error') return result.message;
  return 'Automatic paste failed.';
}

async function handleRuntimeRecoveryAction(action: import('../types/ipc').DictationRecoveryAction): Promise<void> {
  const transcript = getLastTranscript();
  if (!runtimeShell || !transcript) return;
  if (action === 'copy-full-transcript') {
    await copyLastTranscriptToClipboard(transcript.text);
    if (getLastTranscript() === transcript && !recordingSession.isBusy()) runtimeShell.finish();
    return;
  }
  if (action !== 'retry-paste' || retryPaste || recordingSession.isBusy()) return;
  const retry = new AbortController();
  retryPaste = retry;
  try {
    const outcome = await deliverTranscript(transcript.text, transcript.targetSnapshot, retry.signal, 'retry');
    if (!outcome || retry.signal.aborted || getLastTranscript() !== transcript) return;
    const { result, actions } = outcome;
    if (result.kind === 'input-dispatched') {
      settleLastTranscript('dispatched');
      completeOnboarding();
      return;
    }
    settleLastTranscript(deliveryOf(result));
    runtimeShell.showFailure(null, getRecoveryMessage(result), actions);
  } catch {
    if (!retry.signal.aborted && getLastTranscript() === transcript) {
      settleLastTranscript('failed');
      runtimeShell.showFailure(null, 'Paste could not complete. Check the destination before copying the transcript.', ['copy-full-transcript']);
    }
  } finally {
    if (retryPaste === retry) retryPaste = null;
  }
}

// Never leave global shortcut activation suspended after capture ends.
setSettingsWindowClosedHandler(() => keyboardHook.setCaptureSuspended(false));

let suspended = false;
let screenLocked = false;

/** Keeps the mic warm only while opted in, the Dictation shortcut can start a recording, and the machine is awake and unlocked. */
function publishWarmMicrophone(): void {
  const { warmMicrophone, shortcuts } = getConfig();
  // Portal and X11 report the trigger the desktop actually assigned, which can refuse the saved chord
  // or lag a cleared one; until Linux has answered, nothing can start a Dictation.
  const { backend } = desktopShortcuts;
  const canDictate = shortcuts.dictation.binding !== null && (backend === 'portal' || backend === 'x11'
    ? Boolean(desktopShortcuts.triggers.dictation)
    : backend !== 'initializing' && backend !== 'unavailable');
  runtimeShell.setWarmMicrophone(warmMicrophone && canDictate && !keyboardHook.isPaused() && !suspended && !screenLocked);
}

function setShortcutsPaused(paused: boolean): void {
  keyboardHook.setPaused(paused);
  publishWarmMicrophone();
  updateShortcutPauseState(paused);
  const settingsWin = getSettingsWindow();
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.webContents.send('shortcuts:paused-changed', paused);
  }
}

function showTranscriptionError(err: unknown): void {
  const message = getSafeTranscriptionFailureMessage(err);
  console.error('Transcription failed:', {
    category: err instanceof TranscriptionFailure ? err.category : 'unknown',
    message,
  });
  runtimeShell.showFailure(null, message);
}

function handleAgentTranscript(text: string): void {
  void startAgentRun(text, getConfig());
}

function showAgentConfigNotice(message: string): void {
  runtimeShell.showAgentStatus(null, message);
}

function invalidateActiveAgentRun(): void {
  agentPresenter.beginRun();
  const previousRunId = activeAgentRun?.id;
  activeAgentRun = null;
  if (!previousRunId) return;
  agentSidecar.cancelRun(previousRunId);
}

async function startAgentRun(text: string, config: AppConfig): Promise<void> {
  if (!config.agent.enabled) {
    console.warn('Ignoring Agent Mode transcript because Agent Mode is disabled');
    showAgentConfigNotice('Agent Mode is disabled. Open Settings to enable it.');
    return;
  }

  // A new run invalidates any prior run before replacement events can arrive.
  invalidateActiveAgentRun();
  // The sidecar never sends history to another provider, so the card must not show one conversation either.
  const provider = JSON.stringify(config.agent.provider);
  const continueFrom = continueFromRunId !== null && provider === lastRunProvider ? continueFromRunId : undefined;
  continueFromRunId = null;
  lastRunProvider = provider;
  // A reply is part of the run it answers: one audit entry and one conversation on the card.
  const execution = { id: continueFrom ?? randomUUID() };
  const agentRunId = execution.id;
  if (agentRunId !== answeredRunId) answeredRunId = null;
  activeAgentRun = execution;
  runtimeShell.startAgentTurn(agentRunId, text);
  // A startup update yields to the first command. Never replace its executable mid-run.
  const helper = computerUse.status();
  if (helper.state === 'installing' && helper.version) {
    await computerUse.cancelInstall();
    if (activeAgentRun !== execution) return;
  }
  let apiKey: string | undefined;
  try {
    apiKey = config.agent.provider.kind === 'chatgpt'
      ? await chatGptAuth.getAccessToken() : getAgentSidecarApiKey(config, credentialVault);
  } catch (error) {
    if (activeAgentRun !== execution) return;
    activeAgentRun = null;
    runtimeShell.showFailure(null, error instanceof Error ? error.message : 'Sign in with ChatGPT again in Settings.');
    return;
  }
  if (activeAgentRun !== execution) return;
  const latest = getConfig();
  if (!latest.agent.enabled) { activeAgentRun = null; return; }
  // Only now is there a command: a reply takes the browser back in the sidecar, a new one closes it.
  runtimeShell.setBrowserDriving(false);
  agentSidecar.startRun(
    agentRunId,
    text,
    // Settings saved while the token refreshed (a tighter tool policy, Computer Use off) already reached
    // the sidecar; resending the older config would undo them. Only the provider stays the key's own.
    { ...latest, agent: { ...latest.agent, provider: config.agent.provider } },
    apiKey,
    agentContext.createRunContext(),
    continueFrom,
  );
  console.log(`Started Agent Mode run ${agentRunId}`);
  getSettingsWindow()?.webContents.send('audit:run-updated', agentRunId);
}

function publishUpdateStatus(status: UpdateStatus): void {
  updateUpdaterStatus(status);
  const settingsWin = getSettingsWindow();
  if (settingsWin && !settingsWin.isDestroyed()) {
    settingsWin.webContents.send('updater:status-changed', status);
  }
}

async function showBundledReleaseNotesAfterInstall(): Promise<void> {
  const releaseNotes = getBundledReleaseNotes();
  if (
    !releaseNotes ||
    getLastSeenReleaseNotesVersion() === releaseNotes.version
  ) {
    return;
  }

  try {
    const { response } = await dialog.showMessageBox({
      type: 'info',
      title: "What's New",
      message: `Shuddhalekhan v${releaseNotes.version} is installed.`,
      detail: getReleaseNotesPreview([releaseNotes]),
      buttons: ["View What's New", 'Close'],
      defaultId: 0,
      cancelId: 1,
    });
    setLastSeenReleaseNotesVersion(releaseNotes.version);
    if (response === 0) {
      openSettingsWindow('about');
    }
  } catch {
    // A failed informational dialog must not prevent app startup.
  }
}

// IPC handlers
function invalidateProviderTest(): void {
  providerTestRevision++;
  agentSidecar.cancelProviderTest();
  getSettingsWindow()?.webContents.send('agent:provider-invalidated');
}

function validateAgentProvider(provider: AgentProviderConfig) {
  const normalized = normalizeAgentProvider(provider);
  if (normalized.kind === 'chatgpt') {
    const status = chatGptAuth.getStatus();
    // Validation reads account state without minting or exposing a credential.
    return resolveAgentProviderKey(provider, status.state === 'signed-in' && status.planUsage ? 'available' : undefined, {}).validation;
  }
  const apiKey = getStoredAgentApiKey(normalized, credentialVault);
  return resolveAgentProviderKey(provider, apiKey, process.env).validation;
}

registerCredentialIpcHandlers(ipcMain, credentialVault, credential => {
  getSettingsWindow()?.webContents.send('credential:changed', credential);
  if (credential === 'agent-api-key') invalidateProviderTest();
});

handle('chatgpt:get-status', () => chatGptAuth.getStatus());
handle('chatgpt:sign-in', () => chatGptAuth.signIn());
handle('chatgpt:sign-out', () => {
  providerTestRevision++;
  if (getConfig().agent.provider.kind === 'chatgpt') invalidateActiveAgentRun();
  return chatGptAuth.signOut();
});
handle('chatgpt:list-models', () => chatGptAuth.listModels());

handle('agent:validate-provider', (_event, value: unknown) => {
  const parsed = agentProviderSchema.safeParse(value);
  if (!parsed.success) return { issues: [{ field: 'kind', message: 'Provider settings contain an invalid value.' }], credentials: 'missing' };
  return validateAgentProvider(parsed.data);
});

handle('agent:test-provider', async (_event, value: unknown) => {
  const parsed = agentProviderSchema.safeParse(value);
  if (!parsed.success) return failedProviderTest({ kind: 'configuration', message: 'Provider settings contain an invalid value.', action: 'Correct the Agent settings.' });
  const provider = normalizeAgentProvider(parsed.data);
  const validation = validateAgentProvider(provider);
  if (validation.issues.length) return failedProviderTest({ kind: 'configuration', message: validation.issues[0].message, action: 'Correct the Agent settings before testing.' }, validation);
  if (!getConfig().agent.enabled) return failedProviderTest({ kind: 'configuration', message: 'Agent Mode is disabled.', action: 'Enable Agent Mode to test the model. Local validation works while disabled.' }, validation);
  if (activeAgentRun) return failedProviderTest({ kind: 'busy', message: 'An agent run is active.', action: 'Wait for the run to finish before testing the model.' }, validation);
  const revision = ++providerTestRevision;
  let apiKey: string | undefined;
  try {
    apiKey = provider.kind === 'chatgpt' ? await chatGptAuth.getAccessToken()
      : getStoredAgentApiKey(provider, credentialVault);
  } catch (error) {
    return failedProviderTest({ kind: 'authentication', message: error instanceof Error ? error.message : 'Sign in with ChatGPT again.', action: 'Open ChatGPT account settings and sign in again.' }, validateAgentProvider(provider));
  }
  if (revision !== providerTestRevision || activeAgentRun || !getConfig().agent.enabled) {
    return failedProviderTest({ kind: 'cancelled', message: 'The provider test was cancelled.', action: 'Test the current provider again when ready.' }, validation);
  }
  return agentSidecar.testProvider(provider, apiKey);
});

handle('agent:cancel-provider-test', () => { providerTestRevision++; agentSidecar.cancelProviderTest(); });

handle('audio:list-devices', async () => getAudioDevices());

handle('audio:select-device', (_event, deviceId: string) => {
  setConfig('selectedDeviceId', deviceId);
  recordingSession.updateDevice(deviceId);
});

handle('config:get', () => {
  return getConfig();
});
handle('desktop:get-status', getDesktopStatus);
handle('desktop:set-wayland-insertion', async (_event, enabled: unknown) => {
  await setWaylandInsertion(enabled === true);
  return getDesktopStatus();
});

handle('shortcuts:get-paused', () => {
  return keyboardHook.isPaused();
});

handle('shortcuts:set-paused', (_event, paused: boolean) => {
  setShortcutsPaused(Boolean(paused));
  return keyboardHook.isPaused();
});

handle('shortcuts:begin-capture', () => {
  keyboardHook.setCaptureSuspended(true);
});

handle('shortcuts:end-capture', () => {
  keyboardHook.setCaptureSuspended(false);
});

handle('cue:preview', (_event, cue) => {
  if (cue === 'start' || cue === 'stop' || cue === 'error') runtimeShell.playCue(cue);
});

handle('transcription:check-server', () => checkTranscriptionServer(getConfig()));
handle('transcription:check-readiness', () => checkTranscriptionReadiness(
  getConfig(), credentialVault,
  readiness => getSettingsWindow()?.webContents.send('transcription:readiness-changed', readiness),
));

handle('computer-use:get-status', computerUse.status);
// Each Agent command resolves the helper again, so an install needs no sidecar restart.
handle('computer-use:install', computerUse.install);
handle('computer-use:cancel-install', computerUse.cancelInstall);
/** Turns a native tool off and waits until the sidecar has stopped using its helper, so its files can be removed. */
async function disableAndCloseNativeTool(feature: 'computerUse' | 'browserUse'): Promise<void> {
  const disable = feature === 'computerUse' ? disableComputerUse : disableBrowserUse;
  disable();
  publishAgentConfig();
  const config = getConfig();
  await agentSidecar.closeNativeTools(config, getAgentSidecarApiKey(config, credentialVault)).catch(async () => {
    // The helper did not confirm it stopped; stopping the sidecar ends it with its parent.
    if (activeAgentRun) {
      notifyAgentRuntimeStopped(`Agent Mode restarted to remove ${feature === 'computerUse' ? 'Computer Use' : 'Browser Use'}. Try the command again.`);
      activeAgentRun = null;
    }
    await agentSidecar.stop();
    showBrowser(null);
    const latest = getConfig();
    if (latest.agent.enabled) agentSidecar.start(latest, getAgentSidecarApiKey(latest, credentialVault));
  });
  if (getConfig().agent[feature]?.enabled) {
    disable();
    publishAgentConfig();
  }
}
handle('computer-use:uninstall', () => computerUse.uninstall(() => disableAndCloseNativeTool('computerUse')));

const browserUseStatus = (status = browserUse.status()) => ({ ...status, chrome: findChrome() !== null });
handle('browser-use:get-status', () => browserUseStatus());
handle('browser-use:install', async () => browserUseStatus(await browserUse.install()));
handle('browser-use:cancel-install', browserUse.cancelInstall);
handle('browser-use:uninstall', async () => browserUseStatus(await browserUse.uninstall(() => disableAndCloseNativeTool('browserUse'))));

handle('managed-local:get-model', managedLocalSnapshot);
handle('managed-local:install-model', (_event, target: unknown) => installManagedLocalModel(target));
handle('managed-local:cancel-install', (_event, target: unknown) => cancelManagedLocalModel(target));
handle('managed-local:delete-model', (_event, target: unknown) => {
  if (recordingSession.isBusy()) throw new Error('Finish the current recording before deleting local model files.');
  return deleteManagedLocalModel(target);
});

handle('config:patch-transcription', async (_event, patch: unknown) => {
  const previous = getConfig();
  const config = patchTranscriptionConfig(patch);
  await releaseUnusedTranscriber(previous, config);
  return config;
});

handle('config:set', (_event, key: keyof AppConfig, value: AppConfig[keyof AppConfig]) => applyConfig(key, value));

handle('dictation-history:list', (_event, query, beforeId) =>
  getDictationHistory().list(typeof query === 'string' ? query : '', Number.isInteger(beforeId) ? beforeId : null));
handle('dictation-history:get', (_event, id) => getDictationHistory().get(id));
handle('dictation-history:copy', async (_event, id) => {
  const entry = getDictationHistory().get(id);
  if (entry) await copyLastTranscriptToClipboard(entry.text);
});
handle('dictation-history:delete', (_event, id) => getDictationHistory().delete(id));
handle('dictation-history:clear', () => getDictationHistory().clear());

/** Saves one config key and brings hotkeys, transcribers, and the agent sidecar in line with it. */
async function applyConfig<K extends keyof AppConfig>(key: K, value: AppConfig[K]): Promise<void> {
  const previousConfig = getConfig();
  setConfig(key, value);
  const config = getConfig();
  if (key === 'agent') {
    if (previousConfig.agent.computerUse?.enabled && (!config.agent.enabled || !config.agent.computerUse?.enabled)) {
      void computerUse.cancelInstall();
    }
    if (previousConfig.agent.memoryEnabled !== config.agent.memoryEnabled || previousConfig.agent.enabled !== config.agent.enabled) agentContext.invalidateMemory();
    invalidateProviderTest();
    publishMcpStatusSnapshot(mcpStatusStore.configure(config.agent.mcpServers));
  }
  cachedAgentEnabled = config.agent.enabled;
  if (key === 'dictationHistoryDays') {
    // Shorter retention and Off delete what they no longer keep right away.
    getDictationHistory().prune();
    getSettingsWindow()?.webContents.send('dictation-history:changed');
  }
  if (key === 'selectedDeviceId') {
    recordingSession.updateDevice(config.selectedDeviceId);
    updateTrayMenu();
  }
  if (key === 'shortcuts' || key === 'agent') keyboardHook.refreshShortcuts();
  publishWarmMicrophone();
  await releaseUnusedTranscriber(previousConfig, config);
  const sidecarAction = getSidecarConfigAction(previousConfig, config);
  if (sidecarAction === 'stop') {
    await agentSidecar.stop();
    resetMcpStatusSnapshot();
    showBrowser(null);
  } else if (sidecarAction === 'start') {
    agentSidecar.start(config, getAgentSidecarApiKey(config, credentialVault));
  }
}

handle('mcp:test-server', async (_event, serverId: string) => {
  const config = getConfig();
  const server = config.agent.mcpServers.find((item) => item.id === serverId);
  if (!config.agent.enabled || !server?.enabled) return;

  agentSidecar.testMcpServer(config, getAgentSidecarApiKey(config, credentialVault), serverId);
});

handle('mcp:get-status-snapshot', () => mcpStatusStore.getSnapshot());

handle(
  'agent:approval-decision',
  (_event, agentRunId: string, approvalId: string, decision: AgentApprovalChoice, message?: string) => {
    // The renderer is untrusted input: anything unrecognized must never approve.
    if (decision !== 'approved' && decision !== 'denied' && decision !== 'always-allow') {
      throw new Error('Invalid approval decision');
    }
    // A site approval lasts for its browser session only; "always" is never stored for it.
    const pending = decision === 'always-allow' ? runtimeShell.getPendingApproval(approvalId) : null;
    const approval = pending?.serverId === BROWSER_USE_SOURCE_ID ? null : pending;
    if (approval) {
      const config = getConfig();
      if (approval.serverId === COMPUTER_USE_SOURCE_ID) {
        const tool = COMPUTER_USE_TOOLS.find(tool => tool.name === approval.toolName);
        const settings = config.agent.computerUse;
        if (!tool || !settings?.enabled || computerUseToolPolicy(settings, tool.name) === 'disabled') {
          agentSidecar.sendApprovalDecision(agentRunId, approvalId, 'denied', 'Computer Use is disabled.');
          return;
        }
        setConfig('agent', {
          ...config.agent,
          computerUse: {
            ...settings,
            toolPolicies: { ...settings.toolPolicies, [tool.name]: 'alwaysAllow' },
          },
        });
      } else {
        const policyKey: McpToolPolicyKey = makeMcpToolPolicyKey(approval.serverId, approval.toolName);
        setConfig('agent', {
          ...config.agent,
          mcpServers: config.agent.mcpServers.map((server) => server.id === approval.serverId
            ? { ...server, toolPolicies: { ...server.toolPolicies, [policyKey]: 'alwaysAllow' } }
            : server),
        });
      }
      // Later calls in this same run should see the new policy too.
      const next = getConfig();
      publishAgentConfig();
      agentSidecar.start(next, getAgentSidecarApiKey(next, credentialVault));
    }
    agentSidecar.sendApprovalDecision(agentRunId, approvalId, decision === 'denied' ? 'denied' : 'approved', message);
  }
);

handle('app:get-info', async () => {
  return {
    name: app.name,
    version: app.getVersion(),
    isPackaged: app.isPackaged,
  };
});

handle('app:get-release-notes', () => {
  return getBundledReleaseNotes();
});

handle('updater:get-status', () => {
  return getUpdateStatus();
});

handle('updater:check', async () => {
  return checkForUpdates();
});

handle('audit:get-runs', async () => {
  return getAuditRuns();
});

handle('audit:get-run-detail', async (_event, agentRunId: string) => {
  return getAuditRunDetail(agentRunId);
});

// Renderer -> Main events
ipcMain.on('audio-devices', (_event, devices: AudioDevice[]) => {
  updateAudioDevices(devices);
});

ipcMain.on('runtime:recovery-action', (_event, action) => {
  void handleRuntimeRecoveryAction(action).catch((err) => {
    console.error('Failed to handle runtime recovery action:', err);
  });
});

ipcMain.on('runtime:agent-card-size', (_event, height: number) => {
  runtimeShell?.handleAgentCardSize(height);
});

ipcMain.on('runtime:agent-dismiss', () => {
  runtimeShell?.dismissAgentCard();
  // Dismissing the answer ends its browser session; the sidecar keeps one a run still owns.
  agentSidecar.sendBrowser('browser:close');
});

ipcMain.on('browser:take-over', () => {
  runtimeShell.setBrowserDriving(true);
  if (runtimeShell.isBrowserDriving()) agentSidecar.sendBrowser('browser:take-over');
});
ipcMain.on('browser:hand-back', handBackBrowser);
ipcMain.on('browser:ack', (_event, seq?: unknown) => browserLiveView.ack(Number.isInteger(seq) ? seq as number : undefined));

ipcMain.on('surface-paint-proxy', (_event, surface: string) => {
  if (surface === 'recording') runtimeReadiness.markShellPaintReady();
});

// App lifecycle
if (!gotSingleInstanceLock) {
  app.quit();
} else {
  app.whenReady().then(() => {
    if (process.platform === 'linux' && !app.isPackaged) {
      try {
        const cleanup = prepareDevelopmentIdentity({ executable: process.execPath, appPath: app.getAppPath() });
        app.on('will-quit', cleanup);
      } catch (error) {
        console.warn('Could not prepare the development desktop identity:', error);
      }
    }
    keyboardHook.setLinuxShortcutStatusListener(status => {
      desktopShortcuts = status;
      if (status.backend === 'x11' || status.backend === 'portal') markTiming('shortcuts-ready');
      publishDesktopStatus();
      publishWarmMicrophone();
      if (status.backend === 'unavailable') {
        void dialog.showMessageBox({
          type: 'warning', title: 'Shortcuts unavailable',
          message: 'Shuddhalekhan could not register its keyboard shortcuts.', detail: status.error,
        });
      }
    });
    session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
      callback(permission === 'media');
    });
    configureManagedLocal({
      root: join(preparePersistentStoreDirectory(), 'models'),
      onStateChanged: (state) => {
        getSettingsWindow()?.webContents.send('managed-local:model-state-changed', state);
      },
    });
    // Opening prunes, so History past retention is deleted at launch, not only at the next Dictation.
    setImmediate(() => {
      try { getDictationHistory(); } catch (error) { console.error('Dictation history is unavailable:', error); }
    });

    try {
      recordingSession.start();
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      // Nothing can start a Dictation now, so the warm mic stays closed and Settings says why.
      desktopShortcuts = { backend: 'unavailable', error: detail };
      publishDesktopStatus();
      void dialog.showMessageBox({
        type: 'warning',
        title: 'Shortcuts unavailable',
        message: 'Shuddhalekhan could not listen for its keyboard shortcuts.',
        detail,
      });
    }
    // Sleep and lock release the warm mic before cancelling, so the cancel does not reopen it.
    powerMonitor.on('suspend', () => {
      suspended = true;
      publishWarmMicrophone();
      void recordingSession.cancel();
    });
    powerMonitor.on('lock-screen', () => {
      screenLocked = true;
      publishWarmMicrophone();
      void recordingSession.cancel();
    });
    powerMonitor.on('resume', () => {
      suspended = false;
      publishWarmMicrophone();
    });
    powerMonitor.on('unlock-screen', () => {
      screenLocked = false;
      publishWarmMicrophone();
    });
    publishWarmMicrophone();

    createTray({
      onOpenSettings: () => openSettingsWindow(),
      onPasteLastTranscript: () => pasteLastTranscript(),
      onCopyLastTranscript: () => copyLastTranscript(),
      onCheckForUpdates: () => void checkForUpdates(),
      isShortcutsPaused: () => keyboardHook.isPaused(),
      onTogglePause: (paused: boolean) => setShortcutsPaused(paused),
      onSelectDevice: (deviceId: string) => {
        setConfig('selectedDeviceId', deviceId);
        recordingSession.updateDevice(deviceId);
      },
    });

    const startupConfig = getConfig();
    cachedAgentEnabled = startupConfig.agent.enabled;
    if (startupConfig.agent.enabled) {
      if (startupConfig.agent.computerUse?.enabled) void computerUse.update();
      resetMcpStatusSnapshot();
      agentSidecar.start(
        startupConfig,
        getAgentSidecarApiKey(startupConfig, credentialVault),
      );
    }
    if (startupConfig.onboarding.status === 'pending') openSettingsWindow();
    // The user opted in earlier; reconnect at launch (never after recognition).
    if (startupConfig.waylandBestEffortInsertion) void setWaylandInsertion(true);

    setupUpdater(publishUpdateStatus, () => openSettingsWindow('about'));
    publishUpdateStatus(getUpdateStatus());
    void showBundledReleaseNotesAfterInstall();
    runtimeReadiness.markMainReady();

  });

  // A second launch quits; surface Settings here so it isn't silent. May fire before ready.
  app.on('second-instance', () => {
    void app.whenReady().then(() => openSettingsWindow());
  });

  app.on('window-all-closed', () => {
    // Keep running in tray on Windows
  });

  let quitCleanupStarted = false;
  let quitCleanupComplete = false;
  app.on('before-quit', (event) => {
    if (quitCleanupComplete) return;
    event.preventDefault();
    if (quitCleanupStarted) return;
    quitCleanupStarted = true;
    quitting.abort();
    agentContext.invalidateMemory();
    void recordingSession.cancel();
    recordingSession.stop();
    // allSettled: one failed cleanup must not quit before the clipboard restore runs.
    void Promise.allSettled([agentSidecar.stop(), computerUse.cancelInstall(), browserUse.cancelInstall(), managedLocalTranscriber.shutdown(), waylandDelivery?.disable(), restorePendingClipboard()]).finally(() => {
      resetMcpStatusSnapshot();
      closeDb();
      quitCleanupComplete = true;
      // Cleanup often settles as a microtask inside this same before-quit
      // dispatch; a re-entrant app.quit() there hangs Electron (seen on SIGTERM).
      setImmediate(() => app.quit());
    });
  });
}
