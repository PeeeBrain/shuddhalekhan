import type { RecordingCue } from '@shuddhalekhan/shared/recording-cue';
import { AGENT_MAX_STEPS, type AgentStep } from '@shuddhalekhan/shared/agent-loop';
import { prewarmConnection } from '@shuddhalekhan/shared/prewarm';
import type { ModelMessage } from 'ai';
import { runAgent, type ToolApproval } from './agent';
import { parseAgentActivityLink, type AgentActivityPort, type AgentActivityUpdate } from './agent-activity';
import type { Fetch } from './network';
import { defaultSettings, settingsError, type MobileSettings } from './settings';
import { inOutputScript, transcribe, validateTranscript } from './transcription';
import { chatGptEndpoint, type ChatGptAuth } from './chatgpt';
import type { KeyboardSessionEvent } from './keyboard-session';
import { recordingFormat, recordingLimitSeconds, transcriptionEndpoint, transcriptionReady, type RecordingFormat } from './providers';
import type { DictationPreferences } from './dictation-preference-schema';

export const SAVED_ANSWER_KEPT = 'Couldn’t remove the saved Agent answer.';
export type RecordingIntent = 'dictation' | 'agent';
type Phase = 'loading' | 'idle' | 'requestingPermission' | 'recording' | 'transcribing' | 'finishing' | 'running' | 'awaitingApproval';
type State = {
  settings: MobileSettings; phase: Phase; intent: RecordingIntent; draft: string; draftBeforeTake: string | null; transcript: string; response: string;
  status: string; error: string | null; approval: PendingApproval | null; recordingStartedAt: number | null;
  runId: string | null; activityNotice: string | null; activityOpenCount: number;
  approvalNotified: boolean;
  approvalReviewId: string | null;
  /** The answer on screen can be replied to: the next agent command continues its conversation. */
  canReply: boolean;
  /** A saved answer whose removal failed after it left the screen; Clear on the Agent segment retries it. */
  savedAnswerKept: boolean;
  /** Earlier exchanges of the conversation on screen, oldest first; `transcript` and `response` are the latest. */
  turns: Array<{ command: string; response: string }>;
  /** What the agent said and which tools it called before `response`. */
  steps: AgentStep[];
};
type PendingApproval = ToolApproval & { runId: string; approvalId: string };
export type ApprovalDecision = Pick<PendingApproval, 'runId' | 'approvalId'> & { approved: boolean };
export class RecordingInterruptedError extends Error {
  constructor() { super('Recording was interrupted. No audio was sent. Record again.'); }
}

export type Recorder = {
  requestPermission(): Promise<boolean>;
  /** Records in `format` if the device can; returns the format actually recorded in. */
  start(signal: AbortSignal, format: RecordingFormat): Promise<RecordingFormat>;
  stop(onClosed: () => void, signal: AbortSignal): Promise<Blob>;
  playCue?(cue: Exclude<RecordingCue, 'start'>, signal: AbortSignal): Promise<void>;
  discard(): Promise<void>;
};

/** Owns single-flight work independently of React renders and native permission dialogs. */
export class MobileController {
  private state: State = { settings: defaultSettings, phase: 'loading', intent: 'dictation', draft: '', draftBeforeTake: null, transcript: '', response: '', status: 'Loading settings…', error: null, approval: null, recordingStartedAt: null, runId: null, activityNotice: null, activityOpenCount: 0, approvalNotified: false, approvalReviewId: null, canReply: false, savedAnswerKept: false, turns: [], steps: [] };
  private listeners = new Set<() => void>();
  // Set once an MCP tool call begins; only then can cancelling leave a tool running.
  private toolStarted = false;
  private operation: { kind: 'working' | 'finishing'; controller: AbortController; format?: RecordingFormat; captureFailure?: Error; captureClosed?: boolean; takeKept?: boolean; localOnly?: boolean; dictation?: { preferences: DictationPreferences; language: string } } | null = null;
  private approvalDecision: ((approved: boolean) => void) | null = null;
  private initialization: Promise<void> | null = null;
  private activityStarted = false;
  private activityUpdates = Promise.resolve();
  private completedSteps = 0;
  private sequence = 0;
  private interrupted = false;
  private backgrounded = false;
  private savedRunId: string | null = null;
  private keyboardRequestId: string | null = null;
  private handledKeyboardRequests = new Set<string>();
  private keyboardRun = false;
  private keyboardSessionActive = false;
  /** The conversation behind the answer on screen, in memory only. */
  private conversation: ModelMessage[] | null = null;
  /** What the current command replies to. Kept through a failure so Retry sends the same reply. */
  private history: ModelMessage[] = [];

  constructor(private readonly ports: {
    recorder: Recorder; fetch: Fetch;
    transcribeOnDevice?(signal: AbortSignal, language: string): Promise<string>;
    getDictationPreferences?(): Promise<DictationPreferences>;
    formatDictation?(text: string, preferences: DictationPreferences, language: string): Promise<string>;
    signGoogleJwt?(privateKey: string, input: string): Promise<string>;
    loadSettings(): Promise<MobileSettings>;
    saveSettings(settings: MobileSettings): Promise<MobileSettings>;
    activity?: AgentActivityPort;
    chatgpt?: Pick<ChatGptAuth, 'getAccessToken'>;
  }) {}

  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private setConversation(messages: ModelMessage[] | null) {
    this.conversation = messages;
    if (this.state.canReply !== (messages !== null)) this.update({ canReply: messages !== null });
  }
  private update(patch: Partial<State>) { this.state = { ...this.state, ...patch }; for (const listener of this.listeners) listener(); }

  initialize = (): Promise<void> => {
    this.initialization ??= this.load();
    return this.initialization;
  };
  private async load() {
    let settingsLoaded = false;
    try { this.update({ settings: await this.ports.loadSettings() }); settingsLoaded = true; }
    catch { this.update({ error: 'Couldn’t load your settings. Reopen Shuddhalekhan to try again. Your saved settings are intact.', status: 'Settings unavailable.' }); }
    let status = 'Ready to record.';
    try {
      const recovered = await this.ports.activity?.recover();
      if (recovered) {
        this.savedRunId = recovered.runId;
        // An interrupted run may have nothing to show, so its warning is a notice, visible in both modes.
        if (recovered.phase === 'completed') status = 'Last agent answer restored.';
        this.update({ runId: recovered.runId, response: recovered.response, intent: 'agent',
          ...(recovered.phase === 'completed' ? {} : { activityNotice: 'The last agent run stopped. Tools already started may still have finished.' }) });
      }
    } catch { this.update({ activityNotice: 'Could not restore the last agent result.' }); }
    if (settingsLoaded) this.update({ phase: 'idle', status });
  }

  editDraft = (draft: string) => {
    if (this.state.phase === 'idle' && !this.operation) this.update({ draft, draftBeforeTake: null, ...(this.state.intent === 'dictation' ? { transcript: '', status: 'Ready to record.' } : {}) });
  };

  private appendTake(transcript: string) {
    const { draft } = this.state;
    return {
      draftBeforeTake: draft,
      draft: draft && !draft.endsWith('\n') ? draft + '\n' + transcript : draft + transcript,
    };
  }

  startControlDictation = () => this.startRecording('dictation', { localOnly: true });

  recordingLimitSeconds = () => recordingLimitSeconds(this.operation?.localOnly
    ? { ...this.state.settings, transcriptionSource: 'on-device' } : this.state.settings);

  startRecording = async (intent: RecordingIntent, { localOnly = false } = {}) => {
    if (this.state.phase !== 'idle' || this.operation || this.backgrounded || this.keyboardSessionActive) return;
    if (intent === 'agent' && !this.state.settings.agentEnabled) { this.update({ error: 'Enable Agent Mode in Settings first.' }); return; }
    const active = new AbortController();
    const operation: NonNullable<MobileController['operation']> = { kind: 'working', controller: active, localOnly };
    this.operation = operation;
    const previousRunId = this.savedRunId;
    this.activityStarted = false;
    this.interrupted = false;
    // An agent command recorded while an answer is on screen replies to it. Clear starts fresh.
    const replying = intent === 'agent' && this.conversation !== null;
    this.history = replying ? this.conversation ?? [] : [];
    const turns = replying ? [...this.state.turns, { command: this.state.transcript, response: this.state.response }] : [];
    this.setConversation(null);
    this.update({ phase: 'requestingPermission', intent, status: 'Requesting microphone access…', error: null, transcript: '', response: '', steps: [], runId: null, activityNotice: null, turns });
    try {
      if (intent === 'dictation' && this.ports.getDictationPreferences) {
        const language = this.state.settings.language;
        operation.dictation = { preferences: await this.ports.getDictationPreferences(), language };
      }
      if (previousRunId) {
        try {
          await this.ports.activity?.clear(previousRunId);
          if (this.savedRunId === previousRunId) { this.savedRunId = null; this.update({ savedAnswerKept: false }); }
        }
        catch { this.update({ activityNotice: SAVED_ANSWER_KEPT, savedAnswerKept: true }); }
      }
      active.signal.throwIfAborted();
      const granted = await this.ports.recorder.requestPermission();
      active.signal.throwIfAborted();
      if (this.operation?.captureFailure) throw this.operation.captureFailure;
      if (!granted) throw new Error('Microphone access is denied. Enable it for Shuddhalekhan in iOS Settings.');
      this.update({ status: 'Preparing the microphone…' });
      // Settings cannot change between start and stop (saveSettings refuses unless idle), so this format still fits the provider.
      const onDevice = localOnly || this.state.settings.transcriptionSource === 'on-device';
      operation.format = await this.ports.recorder.start(active.signal, recordingFormat(this.state.settings, onDevice));
      active.signal.throwIfAborted();
      if (this.operation?.captureFailure) throw this.operation.captureFailure;
      this.update({ phase: 'recording', recordingStartedAt: Date.now(), status: intent === 'dictation' ? 'Recording dictation…' : 'Recording agent command…' });
      // iOS keeps an idle connection for 10 s or more, so most recordings end with the speech service already connected.
      const { transcriptionSource, transcriptionProvider, transcriptionKey } = this.state.settings;
      const signedIn = transcriptionProvider === 'google-cloud-speech-v2' ? transcriptionReady(this.state.settings) : transcriptionKey !== '';
      if (!localOnly && transcriptionSource !== 'on-device' && signedIn) this.openConnection(active.signal, transcriptionEndpoint);
    } catch (error) { await this.finish(active, error, !(error instanceof RecordingInterruptedError)); }
  };

  /** Connects to a service the current recording will need. It can only save time: incomplete settings are reported by the real request. */
  private openConnection(signal: AbortSignal, endpoint: (settings: MobileSettings) => string) {
    try { void prewarmConnection(endpoint(this.state.settings), this.ports.fetch, signal); } catch { /* No usable address yet. */ }
  }

  stopRecording = async () => {
    const operation = this.operation;
    // An interruption's cleanup keeps the phase at recording; its audio must never be sent.
    if (!operation || this.state.phase !== 'recording' || operation.controller.signal.aborted || operation.kind === 'finishing') return;
    const active = operation.controller;
    this.update({ phase: 'transcribing', status: 'Transcribing…' });
    // The Agent model is the next request after recognition, on this phone or not.
    const { agentProvider, agentEndpoint, agentKey } = this.state.settings;
    if (this.state.intent === 'agent' && (agentProvider === 'chatgpt' || agentKey !== '')) {
      this.openConnection(active.signal, () => agentProvider === 'chatgpt' ? chatGptEndpoint : agentEndpoint);
    }
    let stopCue: Promise<void> | undefined;
    try {
      const audio = await this.ports.recorder.stop(() => {
        if (active.signal.aborted || operation.captureFailure) return;
        operation.captureClosed = true;
        stopCue = this.ports.recorder.playCue?.('stop', active.signal).catch(() => {});
      }, active.signal);
      active.signal.throwIfAborted();
      if (operation.captureFailure) throw operation.captureFailure;
      let transcript: string;
      const onDevice = operation.localOnly || this.state.settings.transcriptionSource === 'on-device';
      if (onDevice) {
        if (!this.ports.transcribeOnDevice) throw new Error('Install the updated app to use on-device Parakeet.');
        transcript = validateTranscript((await this.ports.transcribeOnDevice(active.signal, this.state.settings.language)).trim(), true);
      } else {
        transcript = await transcribe({ audio, format: operation.format ?? 'wav', settings: this.state.settings, fetch: this.ports.fetch, signal: active.signal, signGoogleJwt: this.ports.signGoogleJwt });
      }
      if (operation.dictation && this.ports.formatDictation) {
        active.signal.throwIfAborted();
        const { preferences, language } = operation.dictation;
        transcript = validateTranscript(await this.ports.formatDictation(transcript, preferences, language), true);
      }
      const native = transcript;
      if (!onDevice) transcript = validateTranscript(await inOutputScript(transcript, this.state.settings));
      const vocabulary = operation.dictation?.preferences.vocabularyEnabled ? operation.dictation : undefined;
      if (vocabulary && transcript !== native && this.ports.formatDictation) {
        // Vocabulary again on the Roman text, so "Google" also matches गूगल written as "google". Legacy style and no
        // cleanup leave everything else as formatted.
        active.signal.throwIfAborted();
        const preferences = { ...vocabulary.preferences, style: 'legacy' as const, cleanupEnabled: false };
        transcript = validateTranscript(await this.ports.formatDictation(transcript, preferences, vocabulary.language), true);
      }
      // Recognition can start immediately. Keep the recording route until the Stop cue finishes.
      if (stopCue) await stopCue;
      active.signal.throwIfAborted();
      // A kept take only waits on audio cleanup: 'finishing' tells Home there is nothing left to cancel.
      this.update(this.state.intent === 'dictation' ? { transcript, ...this.appendTake(transcript), phase: 'finishing', status: 'Finishing…' } : { transcript });
      // Once the take is in the draft, a late Cancel or a failed cache cleanup must not report it as discarded.
      operation.takeKept = this.state.intent === 'dictation';
      if (this.state.intent === 'agent') {
        // Agent work can outlive the foreground app; release its audio before requesting background time.
        try { await this.ports.recorder.discard(); }
        catch { throw new Error('Could not remove the temporary recording. The agent did not start.'); }
        active.signal.throwIfAborted();
        await this.agent(active, transcript);
      }
      await this.finish(active);
    } catch (error) {
      if (stopCue) await stopCue;
      const failure = operation.captureFailure ?? error;
      await this.finish(active, failure, !this.state.transcript && !(failure instanceof RecordingInterruptedError));
    }
  };

  showSystemDictation = (transcript: string): boolean => {
    if (this.state.phase !== 'idle' || this.operation || this.backgrounded) return false;
    this.setConversation(null);
    this.update({
      intent: 'dictation', ...this.appendTake(transcript), transcript, response: '', turns: [], steps: [],
      status: 'Added to draft.', error: null, runId: null,
    });
    return true;
  };

  /** Admits a native transcript without touching the recorder that owns the keyboard microphone. */
  handleKeyboardSession = async (event: KeyboardSessionEvent): Promise<void> => {
    this.keyboardSessionActive = event.endsAt !== 0 || event.phase === 'preparing' || event.phase === 'recording' || event.phase === 'transcribing';
    if (event.phase === 'idle' && !event.requestId) this.handledKeyboardRequests.clear();
    if (event.mode !== 'agent' || !event.requestId) return;
    if ((event.phase === 'cancelled' || event.phase === 'failed') && event.requestId === this.keyboardRequestId && this.keyboardRun) {
      this.cancel();
      return;
    }
    if (event.phase !== 'done' || this.handledKeyboardRequests.has(event.requestId)) return;
    this.handledKeyboardRequests.add(event.requestId);
    if (this.operation || this.state.phase !== 'idle') throw new Error('The agent is busy. Wait for the current command to finish.');
    if (!this.state.settings.agentEnabled) throw new Error('Set up Agent Mode in Shuddhalekhan first.');
    const transcript = event.text?.trim();
    if (!transcript) throw new Error('No speech was recognized.');
    const active = new AbortController();
    this.operation = { kind: 'working', controller: active };
    this.keyboardRequestId = event.requestId;
    this.keyboardRun = true;
    this.interrupted = false;
    // The keyboard cannot show the previous answer, so its commands never reply to one.
    this.history = [];
    this.setConversation(null);
    this.update({ intent: 'agent', transcript, response: '', error: null, runId: null, activityNotice: null, turns: [] });
    const admission = Promise.withResolvers<void>();
    void this.agent(active, transcript, admission.resolve).then(() => this.finish(active), async error => {
      admission.reject(error);
      await this.finish(active, error);
    });
    await admission.promise;
  };

  private async agent(active: AbortController, transcript: string, admitted?: () => void) {
    this.update({ phase: 'running', response: '', steps: [], status: 'Starting agent…' });
    this.completedSteps = 0;
    this.activityStarted = false;
    let runId = `foreground-${Date.now()}-${++this.sequence}`;
    // One unit per MCP connection and per model step. The native activity accepts at most 34.
    const maximumSteps = Math.min(34, AGENT_MAX_STEPS + this.state.settings.mcpServers.filter(server => server.enabled).length);
    try {
      const started = await this.ports.activity?.start(maximumSteps);
      // Native storage holds one run, so the new run has replaced an answer that couldn't be removed.
      if (started) { runId = started.runId; this.savedRunId = runId; this.activityStarted = true; if (this.state.savedAnswerKept) this.update({ savedAnswerKept: false, ...(this.state.activityNotice === SAVED_ANSWER_KEPT ? { activityNotice: null } : {}) }); }
    } catch {
      if (this.keyboardRun) throw new Error('The agent could not start. Open Shuddhalekhan and try again.');
      this.update({ activityNotice: 'Live Activity unavailable. Keep Shuddhalekhan open to finish this run.' });
    }
    if (this.keyboardRun && !this.activityStarted) throw new Error('Install the updated app to use Agent Mode from the keyboard.');
    this.update({ runId });
    active.signal.throwIfAborted();
    if (this.backgrounded) await this.enterBackground();
    active.signal.throwIfAborted();
    admitted?.();
    this.toolStarted = false;
    const result = await runAgent({ transcript, settings: this.state.settings, signal: active.signal, fetch: this.ports.fetch,
      getChatGptAccessToken: this.ports.chatgpt?.getAccessToken, history: this.history,
      onStatus: (status, steps) => {
        if (this.operation?.controller !== active || active.signal.aborted) return;
        // Native rejects an update past the maximum it was started with.
        const completedSteps = Math.min(steps, maximumSteps);
        this.completedSteps = completedSteps;
        if (status.startsWith('Using ')) this.toolStarted = true;
        this.update({ status });
        void this.publish({ runId, phase: 'running', status, completedSteps });
      },
      approve: async approval => {
        active.signal.throwIfAborted();
        const pending = { ...approval, runId, approvalId: `${runId}-${++this.sequence}` };
        const activityUpdate = { runId, phase: 'awaitingApproval', status: '', approvalId: pending.approvalId,
          approvalTitle: `${approval.toolName} · ${approval.serverName}`, completedSteps: this.completedSteps } satisfies AgentActivityUpdate;
        let approvalNotified = false;
        // Commit the native wait before exposing approval, independently of queued display updates.
        if (this.activityStarted) {
          try { approvalNotified = await this.ports.activity?.prepareApproval(activityUpdate) ?? false; }
          catch { throw new Error('Could not prepare this tool approval. The tool was not started.'); }
        }
        active.signal.throwIfAborted();
        const decision = new Promise<boolean>(resolve => {
          this.approvalDecision = resolve;
          this.update({ phase: 'awaitingApproval', approval: pending, approvalNotified, status: 'Waiting for your tool approval…' });
        });
        await this.publish(activityUpdate);
        active.signal.throwIfAborted();
        await this.consumeApprovalAction();
        return decision;
      },
    });
    active.signal.throwIfAborted();
    this.update({ response: result.text, steps: result.steps });
    this.setConversation(result.messages);
  }

  sendDraft = () => {
    const { draft, settings, phase } = this.state;
    if (phase !== 'idle' || this.operation || this.backgrounded || !settings.agentEnabled || !draft.trim()) return;
    this.setConversation(null);
    this.history = [];
    this.update({ transcript: draft, turns: [], response: '', steps: [] });
    this.retryAgent();
  };

  retryAgent = () => {
    if (this.state.phase !== 'idle' || this.operation || this.backgrounded || !this.state.transcript) return;
    const active = new AbortController();
    this.operation = { kind: 'working', controller: active };
    this.interrupted = false;
    this.update({ intent: 'agent', error: null, runId: null, activityNotice: null });
    void this.agent(active, this.state.transcript).then(() => this.finish(active), error => this.finish(active, error));
  };

  resolveApproval = async ({ approved, runId, approvalId }: ApprovalDecision) => {
    const active = this.operation?.controller;
    const pending = this.state.approval;
    const resolve = this.approvalDecision;
    if (!active || active.signal.aborted || this.backgrounded || !resolve || pending?.runId !== runId || pending.approvalId !== approvalId) return;
    this.approvalDecision = null;
    this.update({ approval: null, approvalNotified: false, phase: 'running' });
    await this.activityUpdates;
    if (this.operation?.controller !== active || active.signal.aborted) { resolve(false); return; }
    // A denial also continues the run (the model is told), so native execution resumes either way.
    if (this.activityStarted) {
      try { await this.ports.activity?.resume(runId); }
      catch {
        this.interrupted = true;
        this.update({ activityNotice: 'This approval expired or could not be resumed. Start a new command.' });
        this.cancel();
        resolve(false);
        return;
      }
    }
    if (this.operation?.controller !== active || active.signal.aborted) { resolve(false); return; }
    resolve(approved);
  };

  private publish(update: AgentActivityUpdate): Promise<void> {
    if (!this.activityStarted) return Promise.resolve();
    this.activityUpdates = this.activityUpdates.then(() => this.ports.activity?.update(update)).catch(() => {
      this.update({ activityNotice: 'The agent’s Live Activity couldn’t update.' });
    });
    return this.activityUpdates;
  }

  enterBackground = async () => {
    this.backgrounded = true;
    const active = this.operation?.controller;
    if (!active || active.signal.aborted) return;
    if (this.state.intent === 'agent' && this.state.phase === 'awaitingApproval') return;
    const runId = this.state.runId;
    if (this.state.intent === 'agent' && this.state.phase === 'running' && runId && this.activityStarted) {
      let allowed = false;
      try { allowed = await this.ports.activity?.canContinueInBackground(runId) ?? false; } catch { /* Fall back to foreground execution. */ }
      if (this.operation?.controller !== active || active.signal.aborted || !this.backgrounded || this.getSnapshot().phase === 'awaitingApproval') return;
      if (allowed) return;
      this.interrupted = true;
      this.update({ activityNotice: 'Background processing stopped. Keep Shuddhalekhan open to finish Agent Mode.' });
    }
    this.cancel();
  };

  enterForeground = async () => {
    this.backgrounded = false;
    if (!this.operation || !this.activityStarted) return;
    try {
      const current = await this.ports.activity?.recover();
      if (current?.phase === 'interrupted') this.agentRunStopped(current.runId);
    } catch { /* The live run remains usable; background admission is checked separately. */ }
    await this.consumeApprovalAction();
  };

  consumeApprovalAction = async () => {
    if (this.backgrounded || !this.operation || !this.activityStarted) return;
    let action;
    try { action = await this.ports.activity?.takeApprovalAction(); }
    catch { return; }
    const pending = this.state.approval;
    if (this.backgrounded || !action || !pending || action.runId !== pending.runId || action.approvalId !== pending.approvalId) return;
    if (action.action === 'review') this.update({ activityOpenCount: this.state.activityOpenCount + 1, approvalReviewId: action.approvalId });
    else await this.resolveApproval({ ...action, approved: action.action === 'approve' });
  };

  agentRunStopped = (runId: string) => {
    if (!this.operation || this.state.runId !== runId) return;
    this.interrupted = true;
    this.cancel();
  };

  openActivity = (value: string): boolean => {
    const link = parseAgentActivityLink(value);
    if (!link || link.runId !== this.state.runId || (link.approvalId !== null && link.approvalId !== this.state.approval?.approvalId)) return false;
    this.update({ activityOpenCount: this.state.activityOpenCount + 1, approvalReviewId: this.state.approval?.approvalId ?? null });
    return true;
  };

  cancel = () => {
    // Once the take is in the draft there is nothing left to cancel; cleanup finishes on its own.
    if (!this.operation || this.operation.controller.signal.aborted || this.operation.takeKept) return;
    this.operation.controller.abort();
    const resolve = this.approvalDecision;
    this.approvalDecision = null;
    resolve?.(false);
    this.update({ status: this.toolStarted ? 'Cancelling… A tool already started may still finish.' : 'Cancelling…' });
    // Permission/preparation and network operations release their own work before another run starts.
    if (this.state.phase === 'recording') void this.finish(this.operation.controller);
  };

  recordingInterrupted = (encoderFailed = false) => {
    const operation = this.operation;
    if (!operation || operation.kind === 'finishing' || operation.captureClosed) return;
    const error = encoderFailed ? new Error('Recording failed. No audio was sent. Record again.') : new RecordingInterruptedError();
    if (this.state.phase === 'recording') {
      void this.finish(operation.controller, error, encoderFailed);
    } else if (this.state.phase === 'requestingPermission' || this.state.phase === 'transcribing') {
      operation.captureFailure ??= error;
    }
  };

  private async finish(active: AbortController, error?: unknown, cueOnFailure = false) {
    const operation = this.operation;
    if (!operation || operation.controller !== active || operation.kind === 'finishing') return;
    operation.kind = 'finishing';
    try { if (!this.keyboardRun && !this.keyboardSessionActive) await this.ports.recorder.discard(); }
    catch {
      cueOnFailure = false;
      if (!error && !active.signal.aborted) error = new Error('Could not remove the temporary recording. It remains in the app cache.');
    }
    if (cueOnFailure && error && !active.signal.aborted && !this.backgrounded) {
      await this.ports.recorder.playCue?.('error', active.signal).catch(() => {});
    }
    if (this.operation !== operation) return;
    const toolStarted = this.toolStarted;
    this.toolStarted = false;
    if (this.state.intent === 'agent' && this.state.runId) {
      const base = { runId: this.state.runId, completedSteps: this.completedSteps };
      await this.publish(this.interrupted ? { ...base, phase: 'interrupted', status: 'Tools already started may still finish.' }
        : active.signal.aborted ? { ...base, phase: 'cancelled', status: toolStarted ? 'Tools already started may still finish.' : '' }
        : error ? { ...base, phase: 'failed', status: 'Open Shuddhalekhan for details.' }
        : { ...base, phase: 'completed', status: '', response: this.state.response.slice(0, 200_000) });
    }
    this.operation = null;
    this.keyboardRun = false;
    this.approvalDecision = null;
    this.update({ phase: 'idle', approval: null, approvalNotified: false,
      status: this.state.intent === 'dictation' ? (operation.takeKept ? 'Done.' : active.signal.aborted ? 'Take discarded.' : error ? 'Dictation failed.' : 'Done.')
        : this.interrupted ? 'Interrupted. Tools already started may still finish. Start a new command when ready.' : active.signal.aborted ? (toolStarted ? 'Cancelled. Tools already started may still finish.' : 'Command cancelled.') : error ? 'Could not complete the command.' : 'Done.',
      error: active.signal.aborted ? null : error ? settingsError(error) : null,
    });
  }

  saveSettings = async (settings: MobileSettings) => {
    if (this.state.phase !== 'idle' || this.operation) throw new Error('Wait for the current command to finish.');
    // Another provider cannot read this one's reasoning items.
    this.setConversation(null);
    this.history = [];
    this.update({ phase: 'loading' });
    try { this.update({ settings: await this.ports.saveSettings(settings), error: null }); }
    finally { this.update({ phase: 'idle' }); }
  };
  resetSettings = async () => {
    if (this.state.phase !== 'loading' || !this.state.error) return;
    this.update({ error: null, status: 'Resetting settings…' });
    try { this.update({ settings: await this.ports.saveSettings(defaultSettings), phase: 'idle', status: 'Settings reset. Add your provider credentials in Settings.' }); }
    catch { this.update({ error: 'Could not reset saved settings. Restart the app and try again.', status: 'Settings unavailable.' }); }
  };
  clearResults = async () => {
    if (this.state.phase !== 'idle' || this.operation) return;
    const savedRunId = this.savedRunId;
    try {
      if (savedRunId) await this.ports.activity?.clear(savedRunId);
      if (this.savedRunId === savedRunId) this.savedRunId = null;
    }
    catch { this.update({ activityNotice: 'Couldn’t remove the saved answer. Try Clear again.' }); return; }
    if (this.state.phase !== 'idle' || this.operation) return;
    this.setConversation(null);
    this.history = [];
    this.update({ transcript: '', response: '', steps: [], runId: null, error: null, activityNotice: null, status: 'Ready to record.', turns: [], savedAnswerKept: false });
  };
  dismissError = () => { if (this.state.phase !== 'loading') this.update({ error: null }); };
}
