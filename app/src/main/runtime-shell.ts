import { handle } from './typed-ipc';
import { ipcMain, screen } from 'electron';
import type { IpcMainEvent, IpcMainInvokeEvent, WebContents } from 'electron';
import type { AgentApprovalPresentation } from './agent-presentation';
import { AudioSpool, sweepOrphanedSpools } from './audio-spool';
import { OpusPacketCollector, type OpusCapture, type OpusView } from './webm-opus';
import type { OpusBatch } from '../shared/opus-upload';
import { markTiming } from './eval-timing';
import type {
  AgentStep,
  AgentThread,
  BrowserFrame,
  DictationRecoveryAction,
  RecordingIntent,
  RecordingCue,
  RecordingPresentationEnvelope,
  RuntimeAudioCommand,
  RuntimePresentationSnapshot,
  RuntimePresentationState,
} from '../types/ipc';
import { createSingletonWindow } from './window-factory';
import type { SingletonWindowController } from './window-factory';

type ShellWindow = NonNullable<ReturnType<SingletonWindowController['get']>>;

const SHELL_WIDTH = 172;
const SHELL_HEIGHT = 52;
const PREVIEW_WIDTH = 520;
const PREVIEW_HEIGHT = 116;
const FAILURE_WIDTH = 520;
const FAILURE_HEIGHT = 168;
const AGENT_CARD_WIDTH = 520;
const AGENT_STATUS_HEIGHT = 112;
const AGENT_APPROVAL_HEIGHT = 380;
const AGENT_FAILED_HEIGHT = 168;
const AGENT_RESPONSE_BASE_HEIGHT = 200;
const AGENT_RESPONSE_MAX_HEIGHT = 520;
const AGENT_RESIZE_STEP = 18;
const AGENT_STATUS_WINDOW_MS = 3500;
// ponytail: fixed cadence; responses past ~30 KB still parse slower than this, adapt to render cost if that ever matters.
const AGENT_STREAM_PUBLISH_INTERVAL_MS = 100;
const BOTTOM_MARGIN = 48;
/** The agent browser's page above an agent card's content (the renderer's live view box plus its gap). */
const LIVE_VIEW_HEIGHT = 250;
/** The note and Hand back while the user drives the visible Chrome window. */
const BROWSER_DRIVING_HEIGHT = 120;

/** Point-in-time run activity, e.g. tool progress. Auto-hides after a short window. */
interface AgentStatusFact {
  agentRunId: string | null;
  message: string;
}

/** The active run's steps so far, the last one live. */
interface AgentStreamFact {
  agentRunId: string;
  steps: AgentStep[];
}

/** One sequential pending approval; expires on the sidecar's schedule. */
interface AgentApprovalFact {
  agentRunId: string;
  approvalId: string;
  serverId: string;
  serverDisplayName?: string;
  toolName: string;
  modelToolName: string;
  arguments: unknown;
  expiresAtMs: number;
  site?: string;
}

/** How the run ended; survives Dictation preemption and renderer crashes. */
type AgentTerminalFact =
  | { phase: 'completed'; agentRunId: string; response: string; toolSummary: string[]; steps: AgentStep[] }
  | { phase: 'failed'; agentRunId: string | null; message: string };

interface DictationFailureFact {
  recordingSessionId: string | null;
  message: string;
  recoveryActions: DictationRecoveryAction[];
}

interface WindowGeometry {
  width: number;
  height: number;
  focusable: boolean;
  interactive: boolean;
}

export interface RecordingHandlers {
  onCrash(reason: string): void;
  /** `opus` is the recording's Opus packets when they all arrived; the consumer zeroes them. */
  onAudioData(event: unknown, generation: number, recordingSessionId: string, sequence: number, audio: ArrayBuffer, opus: OpusCapture | null): Promise<void>;
  onAudioFailed(event: unknown, generation: number, recordingSessionId: string, sequence: number): void;
  /** Each batch as it is appended to the spool, before the next one: the bytes are zeroed once this returns. */
  onAudioSpooled?(recordingSessionId: string, pcm: Uint8Array): void;
  /**
   * Fires after each batch of packets is collected, so a live upload can send them while recording.
   * `packets` is null once the collector has given up on the recording (the WAV is still complete).
   */
  onOpusAppended?(generation: number, recordingSessionId: string, sequence: number, packets: OpusView | null): void;
}

/** Startup-warmed renderer shared by Batch Dictation capture and presentation. */
export class RuntimeShell {
  private ready = false;
  private warmMicrophone = false;
  private pendingBegin: { envelope: RecordingPresentationEnvelope; pressedAt: number | null; compressed: boolean } | null = null;
  private activeCommand: RuntimeAudioCommand | null = null;
  /** The active command's canonical audio; lives exactly as long as that command. */
  private spool: AudioSpool | null = null;
  private readonly opusPackets = new OpusPacketCollector();
  private generation = 1;
  private revision = 0;
  private pendingSnapshot: RuntimePresentationSnapshot | null = null;
  private activeRecording: Extract<RuntimePresentationState, { kind: 'recording' }> | null = null;
  private processing: Extract<RuntimePresentationState, { kind: 'processing' }> | null = null;
  private dictationFailure: DictationFailureFact | null = null;
  private agentStatus: AgentStatusFact | null = null;
  private agentStream: AgentStreamFact | null = null;
  private agentApproval: AgentApprovalFact | null = null;
  private agentTerminal: AgentTerminalFact | null = null;
  /** The commands of the latest run, kept across a reply; `response` is set once the current one is answered. */
  private agentThread: AgentThread & { agentRunId: string; response: string | null } | null = null;
  private agentResponseHeight = AGENT_RESPONSE_BASE_HEIGHT;
  /** An open agent browser session, owned by main like the other agent facts; `driving` while the user has it. */
  private browser: { driving: boolean } | null = null;
  private lastPresentedKey: string | null = null;
  private lastGeometry: WindowGeometry | null = null;
  private readonly agentTimers: Record<'status' | 'approval' | 'stream', ReturnType<typeof setTimeout> | null> = {
    status: null,
    approval: null,
    stream: null,
  };
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  /** A delta arrived inside the stream interval and waits for the trailing publish. */
  private agentStreamPending = false;
  private readonly windows;

  private recordingHandlers: RecordingHandlers | null = null;

  constructor(
    private readonly timers: {
      setTimeoutFn: typeof setTimeout;
      clearTimeoutFn: typeof clearTimeout;
    } = { setTimeoutFn: setTimeout, clearTimeoutFn: clearTimeout },
    private readonly soundsEnabled: () => boolean = () => false,
  ) {
    this.windows = createSingletonWindow({
      route: 'runtime',
      options: {
        width: SHELL_WIDTH,
        height: SHELL_HEIGHT,
        show: false,
        frame: false,
        transparent: true,
        backgroundColor: '#00000000',
        alwaysOnTop: true,
        skipTaskbar: true,
        resizable: false,
        focusable: false,
        hasShadow: false,
        webPreferences: { backgroundThrottling: false },
      },
      onCreated: (win) => {
        win.webContents.on('did-finish-load', () => {
          if (!this.pendingSnapshot || win.isDestroyed()) return;
          win.webContents.send('runtime:snapshot', this.pendingSnapshot);
          this.pendingSnapshot = null;
        });
        win.webContents.on('did-fail-load', (_event, code, description) => {
          console.error(`Runtime shell failed to load: ${code} ${description}`);
        });
        win.webContents.on('render-process-gone', (_event, details) => {
          if (this.windows.get() === win) this.handleCrash(details.reason);
        });
        win.on('unresponsive', () => {
          if (this.windows.get() === win) this.handleCrash('unresponsive');
        });
      },
    });
    sweepOrphanedSpools();
    handle('runtime:audio-spool', this.handleAudioSpool);
    ipcMain.on('runtime:audio-end', this.handleAudioEnd);
  }

  prepare(): void {
    this.resize(this.windows.create(), { width: SHELL_WIDTH, height: SHELL_HEIGHT, focusable: false, interactive: false });
  }

  setRecordingHandlers(handlers: RecordingHandlers): void {
    this.recordingHandlers = handlers;
  }

  markReady(): void {
    this.ready = true;
    // A recreated renderer starts cold: tell it again.
    this.send('audio:set-warm-microphone', this.warmMicrophone);
    if (this.pendingBegin) {
      const { envelope, pressedAt, compressed } = this.pendingBegin;
      this.pendingBegin = null;
      this.startAudio(envelope, pressedAt, compressed);
    }
  }

  /** `pressedAt` takes warm pre-roll heard before it (see RuntimeAudioCommand). */
  beginCapture(envelope?: RecordingPresentationEnvelope, pressedAt: number | null = null, compressed = false): void {
    if (!envelope) return;
    if (!this.ready) {
      this.pendingBegin = { envelope, pressedAt, compressed };
      return;
    }
    this.startAudio(envelope, pressedAt, compressed);
  }

  endCapture(tailEndsAt = 0): boolean {
    this.pendingBegin = null;
    if (!this.activeCommand) return false;
    this.send('runtime:audio-stop', this.activeCommand, tailEndsAt);
    return true;
  }

  cancelCapture(): void {
    this.pendingBegin = null;
    if (!this.activeCommand) return;
    const command = this.activeCommand;
    this.clearCommand();
    this.send('runtime:audio-cancel', command);
  }

  setSelectedDevice(deviceId: string | null): void {
    this.send('audio:recreate-stream', deviceId);
  }

  /** Whether the renderer keeps the mic open between recordings; false releases it and its pre-roll. */
  setWarmMicrophone(enabled: boolean): void {
    if (this.warmMicrophone === enabled) return;
    this.warmMicrophone = enabled;
    if (this.ready) this.send('audio:set-warm-microphone', enabled);
  }

  show(
    intent: RecordingIntent,
    recordingSessionId?: string,
    envelope?: RecordingPresentationEnvelope,
  ): void {
    this.cancelPendingHide();
    // A new Agent recording invalidates the prior run's presentation so stale
    // cards cannot resurface once the recording ends.
    if (intent === 'agent') this.invalidateAgentPresentation();
    const win = this.windows.create();
    if (recordingSessionId && envelope) {
      this.activeRecording = {
        kind: 'recording',
        recordingSessionId,
        intent,
        capabilities: envelope.capabilities,
        captureStartedAt: null,
        durationWarningSeconds: null,
      };
    }
    this.republish();
    const publish = () => {
      if (win.isDestroyed()) return;
      win.webContents.send('recording:pill-show');
      if (!win.isVisible()) win.showInactive();
      win.setAlwaysOnTop(true, 'screen-saver');
      markTiming('pill-shown');
    };
    if (win.webContents.isLoading()) win.once('ready-to-show', publish);
    else publish();
  }

  hide(): void {
    this.send('recording:pill-hide');
    const win = this.windows.get();
    if (!win || win.isDestroyed()) return;
    this.hideTimer = this.timers.setTimeoutFn(() => {
      if (!win.isDestroyed()) win.hide();
      this.hideTimer = null;
    }, 100);
  }

  showStreamingPreview(
    recordingSessionId: string,
    committed: string,
    tentative: string,
  ): void {
    if (this.activeRecording?.recordingSessionId !== recordingSessionId) return;
    if (
      this.activeRecording.committed === committed
      && this.activeRecording.tentative === tentative
    ) return;
    this.activeRecording = {
      ...this.activeRecording,
      committed,
      tentative,
    };
    this.republish();
  }

  showProcessing(recordingSessionId: string, intent: RecordingIntent): void {
    this.activeRecording = null;
    this.processing = { kind: 'processing', recordingSessionId, intent };
    this.dictationFailure = null;
    this.send('recording:pill-hide');
    this.republish();
  }

  showFailure(
    recordingSessionId: string | null,
    message: string,
    recoveryActions: DictationRecoveryAction[] = [],
  ): void {
    this.activeRecording = null;
    this.processing = null;
    this.send('recording:pill-hide');
    this.dictationFailure = {
      recordingSessionId,
      message,
      recoveryActions,
    };
    this.republish();
    this.playCue('error');
  }

  /** Plays a cue in the runtime window; false when sounds are off. Playback failure never reaches here. */
  playCue(cue: RecordingCue): boolean {
    if (!this.soundsEnabled()) return false;
    this.send('runtime:cue', cue);
    return true;
  }

  finish(): void {
    this.clearCommand();
    this.activeRecording = null;
    this.processing = null;
    this.dictationFailure = null;
    this.send('recording:pill-hide');
    this.republish();
  }

  /** Clears Agent presentation silently when a run is cancelled or replaced. */
  clearAgentRun(): void {
    this.invalidateAgentPresentation();
    this.republish();
  }

  /** Starts answering a command. A reply reuses the answered run's id, so its earlier exchange stays on the card. */
  startAgentTurn(agentRunId: string, command: string): void {
    const thread = this.agentThread;
    const turns = thread?.agentRunId === agentRunId && thread.response !== null
      ? [...thread.turns, { command: thread.command, response: thread.response }] : [];
    this.agentThread = { agentRunId, turns, command, response: null };
    this.agentResponseHeight = AGENT_STATUS_HEIGHT;
  }

  showAgentStatus(agentRunId: string | null, message: string): void {
    this.clearAgentTimer('status');
    // Status only arrives between model steps; a still-pending approval would
    // have blocked the loop, so any status proves the approval window closed.
    this.closePendingApproval();
    this.agentStatus = { agentRunId, message };
    this.agentTimers.status = this.timers.setTimeoutFn(() => {
      this.agentTimers.status = null;
      if (!this.agentStatus) return;
      this.agentStatus = null;
      this.republish();
    }, AGENT_STATUS_WINDOW_MS);
    this.republish();
  }

  showAgentStreaming(agentRunId: string, steps: AgentStep[]): void {
    // Nothing to show until the model says something or calls a tool.
    if (!steps.some(step => step.text.trim() || step.tools.length > 0)) return;
    this.clearAgentTimer('status');
    const closesApproval = this.agentApproval !== null;
    this.closePendingApproval();
    // Model output supersedes any point-in-time status.
    this.agentStatus = null;
    this.agentResponseHeight = Math.max(this.agentResponseHeight, AGENT_RESPONSE_BASE_HEIGHT);
    this.agentStream = { agentRunId, steps };
    // Every delta carries all the steps, and each publish re-sends and
    // re-parses them, so tokens coalesce: publish now, and let deltas inside
    // the interval wait for one trailing publish that carries the latest steps.
    if (this.agentTimers.stream && !closesApproval) {
      this.agentStreamPending = true;
      return;
    }
    this.publishAgentStream();
  }

  /** Publishes the live stream and opens the interval the next publish waits for. */
  private publishAgentStream(): void {
    this.clearAgentTimer('stream');
    this.agentStreamPending = false;
    this.republish();
    this.agentTimers.stream = this.timers.setTimeoutFn(() => {
      this.agentTimers.stream = null;
      if (this.agentStreamPending) this.publishAgentStream();
    }, AGENT_STREAM_PUBLISH_INTERVAL_MS);
  }

  showAgentApproval(approval: AgentApprovalPresentation): void {
    const expiresAtMs = new Date(approval.expiresAt).getTime();
    if (!Number.isFinite(expiresAtMs)) return;

    this.clearAgentTimer('status');
    this.clearAgentTimer('approval');
    // An approval supersedes point-in-time status but keeps the live stream
    // alive beneath it, so resolving or expiring never flashes empty state.
    this.agentStatus = null;
    const approvalFact = {
      agentRunId: approval.agentRunId,
      approvalId: approval.approvalId,
      serverId: approval.serverId,
      ...(approval.serverDisplayName ? { serverDisplayName: approval.serverDisplayName } : {}),
      toolName: approval.toolName,
      modelToolName: approval.modelToolName,
      arguments: approval.arguments,
      expiresAtMs,
      ...(approval.site ? { site: approval.site } : {}),
    };
    this.agentApproval = approvalFact;
    const delay = Math.max(0, expiresAtMs - Date.now());
    this.agentTimers.approval = this.timers.setTimeoutFn(() => {
      if (this.agentApproval !== approvalFact) return;
      this.agentTimers.approval = null;
      this.agentApproval = null;
      this.republish();
    }, delay);
    this.republish();
  }

  showAgentCompleted(agentRunId: string, response: string, toolSummary: string[], steps: AgentStep[]): void {
    this.clearAgentTimers();
    this.agentStatus = null;
    this.agentStream = null;
    this.agentApproval = null;
    this.agentResponseHeight = AGENT_RESPONSE_BASE_HEIGHT;
    if (this.agentThread?.agentRunId === agentRunId) this.agentThread.response = response;
    this.agentTerminal = {
      phase: 'completed',
      agentRunId,
      response,
      toolSummary,
      steps,
    };
    this.republish();
  }

  /** A note that arrives after the answer's card is up joins it, if that answer is still the one on screen. */
  addAgentNote(agentRunId: string, note: string): void {
    const terminal = this.agentTerminal;
    if (terminal?.phase !== 'completed' || terminal.agentRunId !== agentRunId) return;
    this.agentTerminal = { ...terminal, toolSummary: [...terminal.toolSummary, note] };
    this.republish();
  }

  showAgentFailed(agentRunId: string | null, message: string): void {
    this.clearAgentTimers();
    this.agentStatus = null;
    this.agentStream = null;
    this.agentApproval = null;
    this.agentResponseHeight = AGENT_RESPONSE_BASE_HEIGHT;
    this.agentTerminal = {
      phase: 'failed',
      agentRunId,
      message,
    };
    this.republish();
  }

  /** The approval currently presented, so main can act on its server and tool. */
  getPendingApproval(approvalId: string): { serverId: string; toolName: string } | null {
    const approval = this.agentApproval;
    return approval?.approvalId === approvalId
      ? { serverId: approval.serverId, toolName: approval.toolName }
      : null;
  }

  /** The run whose answer is on screen. While it is, the next Agent command replies to it. */
  getPresentedCompletedRunId(): string | null {
    // Under the user driving the browser is the answer they took it over from, which a reply continues.
    const state = this.deriveWithoutBrowser();
    return state.kind === 'agent-completed' ? state.agentRunId : null;
  }

  /** The sidecar opened (true) or closed (false) the agent browser. */
  setBrowserLive(live: boolean): void {
    if (live === (this.browser !== null)) return;
    this.browser = live ? { driving: false } : null;
    this.republish();
  }

  setBrowserDriving(driving: boolean): void {
    if (!this.browser || this.browser.driving === driving) return;
    this.browser.driving = driving;
    this.republish();
  }

  isBrowserDriving(): boolean {
    return this.browser?.driving === true;
  }

  /** Frames go to the shell whatever it shows; only a mounted live view draws and acks them. */
  sendBrowserFrame(frame: BrowserFrame): void {
    if (!this.browser) return;
    this.send('browser:frame', frame);
  }

  dismissAgentCard(): void {
    if (!this.agentTerminal) return;
    this.agentTerminal = null;
    this.agentThread = null;
    this.republish();
  }

  /** Applies renderer-measured content growth for streamed/completed cards. */
  handleAgentCardSize(contentHeight: number): void {
    if (!Number.isFinite(contentHeight)) return;
    const state = this.derive();
    // The live view is fixed-height chrome; geometry adds it back.
    if ('browserLive' in state && state.browserLive) contentHeight -= LIVE_VIEW_HEIGHT;
    const presentingCompleted = state.kind === 'agent-completed';
    const threadStatus = state.kind === 'agent-status' && state.thread !== undefined;
    if (!presentingCompleted && !threadStatus && state.kind !== 'agent-streaming') return;
    const nextContentHeight = Math.min(
      AGENT_RESPONSE_MAX_HEIGHT,
      Math.max(threadStatus ? AGENT_STATUS_HEIGHT : AGENT_RESPONSE_BASE_HEIGHT, Math.ceil(contentHeight)),
    );
    if (!presentingCompleted && nextContentHeight <= this.agentResponseHeight + AGENT_RESIZE_STEP) {
      return;
    }
    if (presentingCompleted && nextContentHeight < this.agentResponseHeight) {
      return;
    }
    this.agentResponseHeight = Math.max(this.agentResponseHeight, nextContentHeight);
    const win = this.windows.get();
    if (!win || win.isDestroyed()) return;
    this.applyGeometry(win, state);
  }

  updateDurationWarning(remainingSeconds: number | null): void {
    if (!this.activeRecording) return;
    this.activeRecording.durationWarningSeconds = remainingSeconds;
    this.republish();
  }

  getWebContents(): WebContents | null {
    const win = this.windows.get();
    return win && !win.isDestroyed() ? win.webContents : null;
  }

  markCaptureReady(recordingSessionId: string): void {
    if (this.activeRecording?.recordingSessionId !== recordingSessionId
      || this.activeRecording.captureStartedAt !== null) return;
    this.activeRecording.captureStartedAt = Date.now();
    this.republish();
  }

  acceptsAudioEvent(generation: number, recordingSessionId: string, sequence: number): boolean {
    return this.activeCommand?.generation === generation
      && this.activeCommand.recordingSessionId === recordingSessionId
      && this.activeCommand.sequence === sequence;
  }

  consumeAudioEvent(generation: number, recordingSessionId: string, sequence: number): boolean {
    if (!this.acceptsAudioEvent(generation, recordingSessionId, sequence)) return false;
    this.clearCommand();
    return true;
  }

  destroy(): void {
    ipcMain.removeHandler('runtime:audio-spool');
    ipcMain.off('runtime:audio-end', this.handleAudioEnd);
    this.cancelPendingHide();
    this.clearAgentTimers();
    this.ready = false;
    this.pendingBegin = null;
    this.clearCommand();
    this.activeRecording = null;
    this.processing = null;
    this.dictationFailure = null;
    this.agentStatus = null;
    this.agentStream = null;
    this.agentApproval = null;
    this.agentTerminal = null;
    this.agentThread = null;
    this.browser = null;
    this.windows.destroy();
  }

  private derive(): RuntimePresentationState {
    const state = this.deriveWithoutBrowser();
    if (!this.browser) return state;
    if (state.kind === 'recording' || state.kind === 'processing' || state.kind === 'failure') return state;
    if (this.browser.driving) return { kind: 'agent-browser' };
    switch (state.kind) {
      case 'agent-status':
      case 'agent-streaming':
      case 'agent-approval':
      case 'agent-completed':
        return { ...state, browserLive: true };
      default:
        return state;
    }
  }

  private deriveWithoutBrowser(): RuntimePresentationState {
    if (this.activeRecording) return this.activeRecording;
    if (this.processing) return this.processing;
    if (this.dictationFailure) {
      return {
        kind: 'failure',
        recordingSessionId: this.dictationFailure.recordingSessionId,
        message: this.dictationFailure.message,
        recoveryActions: this.dictationFailure.recoveryActions,
      };
    }

    if (this.agentApproval) {
      const approval = this.agentApproval;
      return {
        kind: 'agent-approval',
        agentRunId: approval.agentRunId,
        approvalId: approval.approvalId,
        serverId: approval.serverId,
        ...(approval.serverDisplayName ? { serverDisplayName: approval.serverDisplayName } : {}),
        toolName: approval.toolName,
        modelToolName: approval.modelToolName,
        arguments: approval.arguments,
        expiresAt: new Date(approval.expiresAtMs).toISOString(),
        ...(approval.site ? { site: approval.site } : {}),
      };
    }

    const terminal = this.newestTerminal();
    if (terminal) return terminal;

    if (this.agentStream) {
      return { kind: 'agent-streaming', ...this.agentStream, ...this.threadOf(this.agentStream.agentRunId) };
    }
    if (this.agentStatus) {
      return { kind: 'agent-status', ...this.agentStatus, ...this.threadOf(this.agentStatus.agentRunId) };
    }
    return { kind: 'idle' };
  }

  private threadOf(agentRunId: string | null): { thread?: AgentThread } {
    const thread = this.agentThread;
    return thread && thread.agentRunId === agentRunId ? { thread: { turns: thread.turns, command: thread.command } } : {};
  }

  private newestTerminal(): RuntimePresentationState | null {
    const agent = this.agentTerminal;
    if (agent?.phase === 'completed') {
      return { kind: 'agent-completed', agentRunId: agent.agentRunId, response: agent.response, toolSummary: agent.toolSummary, steps: agent.steps, ...this.threadOf(agent.agentRunId) };
    }
    if (agent?.phase === 'failed') {
      return { kind: 'agent-failed', agentRunId: agent.agentRunId, message: agent.message };
    }
    return null;
  }

  /**
   * Presents the single derived snapshot: dedupes unchanged states, applies the
   * native geometry/focus policy for the derived kind, then publishes with a
   * monotonic revision.
   */
  private republish(): void {
    const state = this.derive();
    this.cancelPendingHide();
    const key = JSON.stringify(state);
    if (key === this.lastPresentedKey) return;
    this.lastPresentedKey = key;
    const win = this.windows.get();
    if (state.kind === 'idle') {
      this.lastGeometry = null;
      this.send('recording:pill-hide');
      if (win && !win.isDestroyed()) win.hide();
      this.publish(state);
      return;
    }
    if (win && !win.isDestroyed()) this.applyGeometry(win, state);
    this.showPassive();
    this.publish(state);
  }

  private applyGeometry(win: ShellWindow, state: RuntimePresentationState): void {
    const geometry = this.geometryFor(state);
    const last = this.lastGeometry;
    if (
      last
      && last.width === geometry.width
      && last.height === geometry.height
      && last.focusable === geometry.focusable
      && last.interactive === geometry.interactive
    ) return;
    this.lastGeometry = geometry;
    this.resize(win, geometry);
  }

  private geometryFor(state: RuntimePresentationState): WindowGeometry {
    switch (state.kind) {
      case 'idle':
        return { width: SHELL_WIDTH, height: SHELL_HEIGHT, focusable: false, interactive: false };
      case 'recording': {
        const expanded = state.committed !== undefined
          || state.tentative !== undefined;
        return expanded
          ? { width: PREVIEW_WIDTH, height: PREVIEW_HEIGHT, focusable: false, interactive: false }
          : { width: SHELL_WIDTH, height: SHELL_HEIGHT, focusable: false, interactive: false };
      }
      case 'processing':
        return { width: SHELL_WIDTH, height: SHELL_HEIGHT, focusable: false, interactive: false };
      case 'failure':
        return {
          width: FAILURE_WIDTH,
          height: FAILURE_HEIGHT,
          focusable: false,
          interactive: state.recoveryActions.length > 0,
        };
      case 'agent-status':
      case 'agent-streaming':
      case 'agent-completed':
        // Pointer input stays enabled so long responses scroll and controls
        // receive clicks; focusable remains false so cards never steal focus.
        return {
          width: AGENT_CARD_WIDTH,
          height: (state.kind === 'agent-status' && !state.thread
            ? AGENT_STATUS_HEIGHT
            : Math.min(this.agentResponseHeight, AGENT_RESPONSE_MAX_HEIGHT)) + (state.browserLive ? LIVE_VIEW_HEIGHT : 0),
          focusable: false,
          interactive: true,
        };
      case 'agent-approval':
        // Approval controls accept deliberate clicks and keyboard input, but
        // the card never activates on its own.
        return { width: AGENT_CARD_WIDTH, height: AGENT_APPROVAL_HEIGHT + (state.browserLive ? LIVE_VIEW_HEIGHT : 0), focusable: true, interactive: true };
      case 'agent-browser':
        // The user types in Chrome's own window, so this card takes clicks but never focus.
        return { width: AGENT_CARD_WIDTH, height: BROWSER_DRIVING_HEIGHT, focusable: false, interactive: true };
      case 'agent-failed':
        return { width: AGENT_CARD_WIDTH, height: AGENT_FAILED_HEIGHT, focusable: false, interactive: true };
      default: {
        const _exhaustive: never = state;
        return _exhaustive;
      }
    }
  }

  private resize(win: ShellWindow, geometry: WindowGeometry): void {
    const display = screen.getPrimaryDisplay();
    // A card never runs off a short display: its body scrolls, and its footer stays on screen.
    const height = Math.min(geometry.height, display.workArea.height);
    const x = display.workArea.x + Math.max(0, (display.workArea.width - geometry.width) / 2);
    const y = display.workArea.y + Math.max(0, display.workArea.height - height - BOTTOM_MARGIN);
    win.setFocusable(geometry.focusable);
    win.setIgnoreMouseEvents(!geometry.interactive, { forward: !geometry.interactive });
    win.setBounds({ x: Math.round(x), y: Math.round(y), width: geometry.width, height }, false);
  }

  private publish(state: RuntimePresentationState): void {
    this.revision += 1;
    const snapshot = {
      ...state,
      generation: this.generation,
      revision: this.revision,
    } as RuntimePresentationSnapshot;
    const win = this.windows.get();
    if (!win || win.isDestroyed() || win.webContents.isLoading()) {
      this.pendingSnapshot = snapshot;
      return;
    }
    win.webContents.send('runtime:snapshot', snapshot);
  }

  private showPassive(): void {
    const win = this.windows.get();
    if (!win || win.isDestroyed()) return;
    if (!win.isVisible()) win.showInactive();
    win.setAlwaysOnTop(true, 'screen-saver');
  }

  private cancelPendingHide(): void {
    if (!this.hideTimer) return;
    this.timers.clearTimeoutFn(this.hideTimer);
    this.hideTimer = null;
  }

  private invalidateAgentPresentation(): void {
    this.clearAgentTimers();
    this.agentStatus = null;
    this.agentStream = null;
    this.agentApproval = null;
    this.agentTerminal = null;
    this.agentResponseHeight = AGENT_RESPONSE_BASE_HEIGHT;
  }

  private clearAgentTimers(): void {
    this.clearAgentTimer('status');
    this.clearAgentTimer('approval');
    this.clearAgentTimer('stream');
  }

  /** Retires a pending approval once later run activity proves it resolved. */
  private closePendingApproval(): void {
    if (!this.agentApproval) return;
    this.clearAgentTimer('approval');
    this.agentApproval = null;
  }

  private clearAgentTimer(timer: 'status' | 'approval' | 'stream'): void {
    const existing = this.agentTimers[timer];
    if (!existing) return;
    this.timers.clearTimeoutFn(existing);
    this.agentTimers[timer] = null;
  }

  private send(channel: string, ...args: unknown[]): void {
    const webContents = this.getWebContents();
    webContents?.send(channel, ...args);
  }

  private clearCommand(): void {
    this.activeCommand = null;
    this.spool?.discard();
    this.spool = null;
    this.opusPackets.clear();
  }

  /**
   * Appends one renderer PCM batch for the active command, in order. The
   * returned acknowledgement returns the batch's worklet credit; false makes
   * the renderer fail the capture.
   */
  private readonly handleAudioSpool = (
    event: IpcMainInvokeEvent,
    generation: number,
    recordingSessionId: string,
    commandSequence: number,
    chunkSequence: number,
    pcm: unknown,
    opus: unknown,
  ): boolean => {
    if (event.sender !== this.getWebContents()) return false;
    if (!this.acceptsAudioEvent(generation, recordingSessionId, commandSequence)) return false;
    if (!(pcm instanceof ArrayBuffer)) {
      this.failCapture(event, new Error('Audio chunk is not binary.'));
      return false;
    }
    const data = new Uint8Array(pcm);
    try {
      this.spool ??= AudioSpool.open();
      this.spool.append(chunkSequence, data);
      this.recordingHandlers?.onAudioSpooled?.(recordingSessionId, data);
      this.appendOpus(opus);
      return true;
    } catch (error) {
      this.failCapture(event, error);
      return false;
    } finally {
      data.fill(0);
    }
  };

  /**
   * The renderer's acknowledged end boundary. Only a spool holding exactly the
   * declared chunks/samples becomes a WAV delivered to the recording session.
   */
  private readonly handleAudioEnd = (
    event: IpcMainEvent,
    generation: number,
    recordingSessionId: string,
    commandSequence: number,
    chunkCount: number,
    sampleCount: number,
    opus: unknown,
  ): void => {
    if (event.sender !== this.getWebContents()) return;
    if (!this.acceptsAudioEvent(generation, recordingSessionId, commandSequence)) return;
    let wav: Uint8Array<ArrayBuffer>;
    try {
      this.appendOpus(opus);
      wav = (this.spool ?? AudioSpool.open()).finish(chunkCount, sampleCount);
    } catch (error) {
      this.failCapture(event, error);
      return;
    } finally {
      this.spool = null;
    }
    const command = this.activeCommand;
    const packets = this.opusPackets.take();
    void this.recordingHandlers?.onAudioData(event, generation, recordingSessionId, commandSequence, wav.buffer, packets);
    // The end boundary retires the command even if no consumer claimed it.
    if (this.activeCommand === command) this.clearCommand();
  };

  /** Packets ride along with spool batches; a malformed batch only drops the Opus path (the WAV is intact). */
  private appendOpus(opus: unknown): void {
    if (opus == null) return;
    const batch = opus as Partial<OpusBatch>;
    if (typeof batch !== 'object' || !(batch.frames instanceof ArrayBuffer)) return;
    this.opusPackets.append({ head: batch.head instanceof ArrayBuffer ? batch.head : null, frames: batch.frames });
    const command = this.activeCommand;
    if (command) {
      this.recordingHandlers?.onOpusAppended?.(command.generation, command.recordingSessionId, command.sequence, this.opusPackets.peek());
    }
  }

  /** Recoverable capture failure (e.g. disk full, lost chunk): drop audio, release the mic, report once. */
  private failCapture(event: IpcMainEvent | IpcMainInvokeEvent, error: unknown): void {
    const command = this.activeCommand;
    if (!command) return;
    console.error('Audio capture spool failed:', error);
    this.spool?.discard();
    this.spool = null;
    this.opusPackets.clear();
    this.send('runtime:audio-cancel', command);
    this.recordingHandlers?.onAudioFailed(event, command.generation, command.recordingSessionId, command.sequence);
    if (this.activeCommand === command) this.clearCommand();
  }

  private startAudio(envelope: RecordingPresentationEnvelope, pressedAt: number | null, compressed: boolean): void {
    this.clearCommand();
    this.activeCommand = {
      generation: this.generation,
      recordingSessionId: envelope.recordingSessionId,
      sequence: envelope.sequence,
      streaming: envelope.streamingActive === true,
      compressed,
      pressedAt,
    };
    this.send('runtime:audio-start', this.activeCommand);
  }

  private handleCrash(reason: string): void {
    this.ready = false;
    this.pendingBegin = null;
    this.clearCommand();
    this.activeRecording = null;
    this.generation += 1;
    this.revision = 0;
    this.lastPresentedKey = null;
    this.lastGeometry = null;
    this.pendingSnapshot = null;
    // Agent presentation facts survive the renderer: main owns them, and the
    // recreated renderer replays the latest derived snapshot.
    this.windows.destroy();
    this.prepare();
    if (this.derive().kind !== 'idle') this.republish();
    this.recordingHandlers?.onCrash(reason);
  }
}
