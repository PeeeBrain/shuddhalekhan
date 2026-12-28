import { EventEmitter } from 'node:events';
import { afterAll, beforeEach, describe, expect, it, mock } from 'bun:test';
import { DEFAULT_SHORTCUTS } from '../../shared/shortcut-bindings';
import type { RecordingActivationMode, RecordingIntent } from '../../types/ipc';
import type { RecognitionSettings, StreamingTranscriptionRequest, Transcriber } from '../transcription';
import { createPieceSession } from '../managed-local-pieces';
import { installElectronMock, resetElectronMock, electronMock } from '../../test/electron-mock';
import type { RecordingSession, RecordingSessionOptions } from '../recording-session';

const vi = { fn: mock };
let RecordingSessionCtor: typeof RecordingSession;

installElectronMock();
mock.module('../native/keyboard', () => ({
  keyboardHook: { start: vi.fn(), stop: vi.fn() },
}));
function createTranscriber(transcribe: Transcriber['transcribe']): Transcriber {
  return {
    id: 'local-whisper-cpp',
    capabilities: {
      maxDurationSeconds: null,
    },
    transcribe,
  };
}

function createRuntimeShellMock() {
  return {
    prepare: vi.fn(),
    beginCapture: vi.fn(),
    endCapture: vi.fn(),
    cancelCapture: vi.fn(),
    setSelectedDevice: vi.fn(),
    destroy: vi.fn(),
    markReady: vi.fn(),
    setRecordingHandlers: vi.fn(),
    getWebContents: vi.fn(),
    markCaptureReady: vi.fn(),
    show: vi.fn(),
    hide: vi.fn(),
    showProcessing: vi.fn(),
    showFailure: vi.fn(),
    finish: vi.fn(),
    updateDurationWarning: vi.fn(),
    updateAudioLevel: vi.fn(),
    showStreamingPreview: vi.fn(),
    showInsertionHalted: vi.fn(),
    acceptsAudioEvent: vi.fn(() => true),
    consumeAudioEvent: vi.fn(() => true),
    playCue: vi.fn(() => true),
  };
}

describe('RecordingSession', () => {
  let audioStream: ReturnType<typeof createRuntimeShellMock>;
  let showRecordingPill: ReturnType<typeof vi.fn>;
  let hideRecordingPill: ReturnType<typeof vi.fn>;
  let transcribe: ReturnType<typeof vi.fn>;
  let keyboardStart: ReturnType<typeof vi.fn>;
  let keyboardStop: ReturnType<typeof vi.fn>;
  let captureTarget: ReturnType<typeof vi.fn>;
  let isAgentModeEnabled: ReturnType<typeof vi.fn>;
  let getRecordingActivationMode: ReturnType<typeof vi.fn>;
  let session: RecordingSession;

  function createSession(options: Partial<Omit<RecordingSessionOptions, 'runtimeShell' | 'keyboardHook'>> & { keyboardHook?: Partial<RecordingSessionOptions['keyboardHook']>; runtimeShell?: Partial<RecordingSessionOptions['runtimeShell']>; transcriber?: Transcriber }) {
    return new RecordingSessionCtor({
      getRecordingActivationMode,
      getShortcutBinding: intent => DEFAULT_SHORTCUTS[intent].binding,
      getSelectedDeviceId: () => null,
      getRecognitionSettings: () => ({ language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false }),
      getDictationContext: () => ({ config: { mode: 'batch', formatter: null }, language: 'auto', protectedTerms: [], formatterApiKey: null }),
      getReadinessError: () => null,
      getTranscriber: () => options.transcriber ?? createTranscriber(({ audio }) => transcribe(audio)),
      captureTarget,
      isAgentModeEnabled,
      onResult: () => (options.runtimeShell ?? audioStream).finish(),
      onError: () => {},
      ...options,
      keyboardHook: { start: keyboardStart, stop: keyboardStop, recordingEndedExternally: vi.fn(), ...options.keyboardHook },
      runtimeShell: { ...createRuntimeShellMock(), ...(options.runtimeShell ?? audioStream),
        setRecordingHandlers: handlers => {
          audioStream.setRecordingHandlers(handlers);
        },
      },
    });
  }

  afterAll(() => {
    mock.restore();
  });

  beforeEach(async () => {
    resetElectronMock();
    ({ RecordingSession: RecordingSessionCtor } = await import(`../recording-session?test=${Date.now()}-${Math.random()}`));
    audioStream = createRuntimeShellMock();
    showRecordingPill = audioStream.show;
    hideRecordingPill = audioStream.hide;
    transcribe = vi.fn(async () => 'transcribed text');
    keyboardStart = vi.fn();
    keyboardStop = vi.fn();
    captureTarget = vi.fn(() => ({
      hwnd: 12345,
      kind: 'win32',
      processId: 67890,
      processCreationTime: '2026-01-01T00:00:00.000Z',
      threadId: 111,
      windowClass: 'Notepad',
      executablePath: 'C:\\Windows\\notepad.exe',
      capturedAt: new Date().toISOString(),
    }));
    isAgentModeEnabled = vi.fn(() => false);
    getRecordingActivationMode = vi.fn(() => 'toggle' satisfies RecordingActivationMode);
    session = createSession({
      runtimeShell: audioStream,
      transcriber: createTranscriber(({ audio }) => transcribe(audio)),
      keyboardHook: {
        start: keyboardStart,
        stop: keyboardStop,
      },
      captureTarget,
      isAgentModeEnabled,
      getRecordingActivationMode,
    });
  });

  it('pins formatter consent, model, dictionary and resolved credentials at recording start', async () => {
    const context = {
      config: { mode: 'corrected' as const, formatter: {
        baseUrl: 'http://localhost:11434/v1', model: 'original', apiKeyEnvVar: '',
        apiKeySource: 'environment' as const, processingConsent: true,
      } },
      language: 'mr', protectedTerms: ['Shuddhalekhan'], formatterApiKey: 'original-secret',
    };
    const onResult = vi.fn();
    session = createSession({
      runtimeShell: audioStream, transcriber: createTranscriber(async () => 'finished'),
      keyboardHook: { start: keyboardStart, stop: keyboardStop }, isAgentModeEnabled,
      getDictationContext: () => context, onResult,
    });
    session.begin();
    context.config.formatter.model = 'different';
    context.config.formatter.processingConsent = false;
    context.language = 'en';
    context.protectedTerms[0] = 'Different';
    context.formatterApiKey = 'different-secret';
    const ending = session.end();
    await session.complete(new Uint8Array(64));
    const result = await ending;
    expect(result?.dictation).toMatchObject({
      config: { formatter: { model: 'original', processingConsent: true } },
      language: 'mr', protectedTerms: ['Shuddhalekhan'], formatterApiKey: 'original-secret',
    });
  });

  it('keeps one session through final delivery and refuses a second completion or recording', async () => {
    let release!: () => void;
    let started!: () => void;
    const delivering = new Promise<void>(resolve => { started = resolve; });
    const delivery = new Promise<void>(resolve => { release = resolve; });
    const onResult = vi.fn(async () => { started(); await delivery; });
    session = createSession({
      runtimeShell: audioStream, transcriber: createTranscriber(transcribe),
      keyboardHook: { start: keyboardStart, stop: keyboardStop }, isAgentModeEnabled, onResult,
    });
    session.begin();
    const ending = session.end();
    const completion = session.complete(new Uint8Array(64));
    await delivering;
    expect(session.begin()).toBe(false);
    const duplicate = new Uint8Array(64).fill(7);
    expect(await session.complete(duplicate)).toBeNull();
    expect(duplicate.every(value => value === 0)).toBe(true);
    expect(onResult).toHaveBeenCalledTimes(1);
    release();
    await completion;
    expect((await ending)?.text).toBe('transcribed text');
    expect(session.begin()).toBe(true);
    await session.cancel();
  });

  it('aborts final delivery on cancellation and ignores it after a new recording begins', async () => {
    let release!: () => void;
    let started!: () => void;
    const delivering = new Promise<void>(resolve => { started = resolve; });
    const delivery = new Promise<void>(resolve => { release = resolve; });
    let signal: AbortSignal | undefined;
    session = createSession({
      runtimeShell: audioStream, transcriber: createTranscriber(transcribe),
      keyboardHook: { start: keyboardStart, stop: keyboardStop }, isAgentModeEnabled,
      onResult: async result => { signal = result?.signal; started(); await delivery; },
    });
    session.begin();
    const ending = session.end();
    const completion = session.complete(new Uint8Array(64));
    await delivering;
    await session.cancel();
    expect(signal?.aborted).toBe(true);
    expect(await ending).toBeNull();
    expect(session.begin('dictation', 'replacement')).toBe(true);
    release();
    expect(await completion).toBeNull();
    expect(session.isBusy()).toBe(true);
    await session.cancel();
  });

  it.each(['dictation', 'agent'] as const)('automatically previews %s with Push to Talk and no foreground target', async (intent: RecordingIntent) => {
    let publish!: StreamingTranscriptionRequest['onSnapshot'];
    const onResult = vi.fn();
    const batch = vi.fn(async () => 'unexpected batch');
    session = createSession({
      runtimeShell: audioStream,
      transcriber: { ...createTranscriber(batch),
        startStreaming: request => {
          publish = request.onSnapshot;
          return { send: async () => undefined, finish: async () => 'final words', cancel: vi.fn() };
        },
      },
      captureTarget: () => null, getRecordingActivationMode: () => 'push-to-talk',
      getRecognitionSettings: () => ({ language: 'auto', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: true }),
      keyboardHook: { start: keyboardStart, stop: keyboardStop }, isAgentModeEnabled, onResult,
    });
    expect(session.begin(intent, 'preview')).toBe(true);
    publish({ sequence: 0, committed: 'um final words', tentative: 'um final words maybe' });
    expect(audioStream.showStreamingPreview).toHaveBeenCalledWith('preview', 'um final words', 'um final words maybe');
    expect(onResult).not.toHaveBeenCalled();
    const ending = session.end();
    await session.complete(new Uint8Array(64));
    expect((await ending)?.text).toBe('final words');
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(batch).not.toHaveBeenCalled();
  });

  it('prevents keyboard-triggered recording when the active provider is not ready', () => {
    const readinessError = new Error('OpenAI model is not configured.');
    const onError = vi.fn();
    session = createSession({
      runtimeShell: audioStream,
      transcriber: createTranscriber(({ audio }) => transcribe(audio)),
      getReadinessError: () => readinessError,
      onError,
      keyboardHook: { start: keyboardStart, stop: keyboardStop },
      captureTarget,
      isAgentModeEnabled,
    });

    session.start();
    const options = keyboardStart.mock.calls[0]?.[0] as {
      onStart: (intent: RecordingIntent) => void;
    };
    options.onStart('agent');

    expect(onError).toHaveBeenCalledWith(readinessError);
    expect(audioStream.beginCapture).not.toHaveBeenCalled();
    expect(showRecordingPill).not.toHaveBeenCalled();
    expect(session.isBusy()).toBe(false);
  });

  it('ends recording and resolves with transcribed text and original intent', async () => {
    captureTarget.mockImplementation(() => { throw new Error('Dictation target backend unavailable'); });
    session.begin('agent');

    const resultPromise = session.end();
    await session.complete(new Uint8Array(64));

    await expect(resultPromise).resolves.toMatchObject({
      text: 'transcribed text',
      intent: 'agent' satisfies RecordingIntent,
      targetSnapshot: null,
      recordingSessionId: expect.any(String),
      outcome: { kind: 'completed' },
    });
    expect(audioStream.showProcessing).toHaveBeenCalledTimes(1);
    expect(captureTarget).not.toHaveBeenCalled();
    expect(audioStream.endCapture).toHaveBeenCalledTimes(1);
    expect(transcribe).toHaveBeenCalledWith(new Uint8Array(64));
    expect(session.isBusy()).toBe(false);
  });

  it.each(['', '   '])('reports an empty recognition result instead of silently dismissing the recording (%j)', async (text: string) => {
    const onError = vi.fn();
    const onResult = vi.fn();
    session = createSession({
      runtimeShell: audioStream, transcriber: createTranscriber(async () => text),
      keyboardHook: { start: keyboardStart, stop: keyboardStop },
      captureTarget, isAgentModeEnabled, onError, onResult,
    });
    session.begin('dictation');
    const ending = session.end().catch(error => error);
    const audio = new Uint8Array(64);
    await session.complete(audio);
    const failure = await ending;
    expect(failure.message).toContain('No speech was recognized');
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('nearly silent') }));
    expect(onResult).not.toHaveBeenCalled();
    expect(session.isBusy()).toBe(false);
    expect(audio.every(byte => byte === 0)).toBe(true);
  });

  it('captures the foreground target when recording begins and returns it with the result', async () => {
    const snapshot = {
      hwnd: 42,
      kind: 'win32',
      processId: 100,
      threadId: 200,
      windowClass: 'Chrome_WidgetWin_1',
      executablePath: 'C:\\Program Files\\Chrome\\chrome.exe',
      capturedAt: new Date().toISOString(),
    };
    captureTarget.mockReturnValue(snapshot);

    session.begin('dictation');

    expect(captureTarget).toHaveBeenCalledTimes(1);

    const resultPromise = session.end();
    await session.complete(new Uint8Array(64));

    await expect(resultPromise).resolves.toMatchObject({ targetSnapshot: snapshot });
  });

  it('releases a session stopped before capture can start', async () => {
    audioStream.endCapture.mockReturnValue(false);
    session.begin('dictation', 'not-started');

    const resultPromise = session.end();
    const acceptedNext = session.begin('dictation', 'next-session');
    await session.cancel();

    await expect(resultPromise).resolves.toBeNull();
    expect(acceptedNext).toBe(true);
  });

  it('releases the session and scrubs the WAV when cancelled under a provider that ignores abort', async () => {
    session = createSession({
      runtimeShell: audioStream,
      transcriber: createTranscriber(() => new Promise(() => undefined)),
      keyboardHook: { start: keyboardStart, stop: keyboardStop },
      captureTarget,
      isAgentModeEnabled,
    });
    session.begin('dictation');
    void session.end();
    const audio = new Uint8Array(64).fill(7);
    const completion = session.complete(audio);
    await session.cancel();

    await expect(completion).resolves.toBeNull();
    expect(audio.every((byte) => byte === 0)).toBe(true);
    expect(session.begin('dictation')).toBe(true);
  });

  it('fails batch recognition at the deadline by aborting the provider request, without retrying', async () => {
    const timers: Array<{ callback: () => void; delay: number }> = [];
    let signal: AbortSignal | undefined;
    const transcribeHung = vi.fn((request: { signal?: AbortSignal }) => {
      signal = request.signal;
      return new Promise<string>(() => undefined);
    });
    const onError = vi.fn();
    session = createSession({
      runtimeShell: audioStream,
      transcriber: createTranscriber(transcribeHung),
      setTimeoutFn: ((callback: () => void, delay: number) =>
        timers.push({ callback, delay }) as unknown as ReturnType<typeof setTimeout>) as typeof setTimeout,
      clearTimeoutFn: (() => undefined) as typeof clearTimeout,
      keyboardHook: { start: keyboardStart, stop: keyboardStop },
      captureTarget,
      isAgentModeEnabled,
      onError,
    });
    session.begin('dictation');
    const ending = session.end();
    const audio = new Uint8Array(64).fill(7);
    const completion = session.complete(audio);
    timers.find((timer) => timer.delay === 120_000)?.callback();

    await expect(ending).rejects.toThrow('did not finish in time');
    await expect(completion).resolves.toBeNull();
    expect(signal?.aborted).toBe(true);
    expect(transcribeHung).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: 'Transcription did not finish in time.' }));
    expect(audio.every((byte) => byte === 0)).toBe(true);
  });

  it.each(['starting', 'stopping'])('cancels the real shell command before retiring a %s recording', async (phase: string) => {
    const send = vi.fn();
    electronMock.BrowserWindow.mockImplementation(() => ({
      webContents: { send, on: vi.fn(), setWindowOpenHandler: vi.fn(), isLoading: () => false },
      loadURL: vi.fn(), loadFile: vi.fn(), on: vi.fn(), once: vi.fn(),
      isDestroyed: () => false, isVisible: () => false,
      setPosition: vi.fn(), setBounds: vi.fn(), setFocusable: vi.fn(), setIgnoreMouseEvents: vi.fn(),
      setAlwaysOnTop: vi.fn(), showInactive: vi.fn(), hide: vi.fn(), destroy: vi.fn(),
    }));
    electronMock.screen.getPrimaryDisplay.mockReturnValue({
      workArea: { x: 0, y: 0, width: 1920, height: 1080 },
      workAreaSize: { width: 1920, height: 1080 },
    });
    const { RuntimeShell } = await import('../runtime-shell');
    const shell = new RuntimeShell();
    shell.markReady();
    const recording = new RecordingSessionCtor({
      runtimeShell: shell,
      keyboardHook: { start: vi.fn(), stop: vi.fn(), recordingEndedExternally: vi.fn() },
      getSelectedDeviceId: () => null, getRecordingActivationMode: () => 'toggle',
      getShortcutBinding: intent => DEFAULT_SHORTCUTS[intent].binding,
      getRecognitionSettings: () => ({ language: 'en', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false }),
      getDictationContext: () => ({ config: { mode: 'batch', formatter: null }, language: 'en', protectedTerms: [], formatterApiKey: null }),
      getReadinessError: () => null, getTranscriber: () => createTranscriber(transcribe),
      captureTarget: () => null, isAgentModeEnabled: () => false, onResult() {}, onError() {},
    });
    try {
      recording.begin('dictation', 'cancelled-capture');
      const ending = phase === 'stopping' ? recording.end() : null;
      await recording.cancel();
      expect(send).toHaveBeenCalledWith('runtime:audio-cancel', {
        generation: 1, recordingSessionId: 'cancelled-capture', sequence: 1, streaming: false, compressed: false, pressedAt: expect.any(Number),
      });
      expect(shell.acceptsAudioEvent(1, 'cancelled-capture', 1)).toBe(false);
      expect(recording.isBusy()).toBe(false);
      if (ending) await expect(ending).resolves.toBeNull();
    } finally { recording.stop(); }
  });

  it('clears recording state when the runtime shell crashes', () => {
    session.begin('dictation', 'crashed-session');
    session.handleAudioRendererCrash('render-process-gone');

    expect(hideRecordingPill).toHaveBeenCalled();
    expect(session.isBusy()).toBe(false);

    session.begin('dictation', 'replacement-session');
    expect(showRecordingPill).toHaveBeenLastCalledWith(
      'dictation',
      'replacement-session',
      expect.objectContaining({
        recordingSessionId: 'replacement-session',
        sequence: 1,
        revision: 1,
      }),
    );
  });

  it('owns keyboard hook lifecycle', () => {
    session.startKeyboardHook();
    const options = keyboardStart.mock.calls[0] as unknown as [
      {
        onStart: (intent: RecordingIntent) => void;
        onStop: () => void;
        isAgentModeEnabled: () => boolean;
        getBinding: (intent: RecordingIntent) => unknown;
        getActivationMode: (intent: RecordingIntent) => RecordingActivationMode;
      },
    ];
    const { onStart, onStop, isAgentModeEnabled: enabled, getBinding, getActivationMode } = options[0];

    expect(enabled()).toBe(false);
    expect(getActivationMode('dictation')).toBe('toggle');
    expect(getBinding('dictation')).toEqual({ keyCode: null, modifiers: ['ctrl', 'win'] });
    expect(getBinding('agent')).toEqual({ keyCode: null, modifiers: ['alt', 'win'] });
    onStart('agent');
    expect(audioStream.beginCapture).toHaveBeenCalledTimes(1);
    onStop();
    session.stopKeyboardHook();

    expect(keyboardStop).toHaveBeenCalledTimes(1);
  });

  it('calls onResult when runtime audio arrives and transcription succeeds', async () => {
    const onResult = vi.fn();
    const onError = vi.fn();
    session = createSession({
      runtimeShell: audioStream,
      transcriber: createTranscriber(({ audio }) => transcribe(audio)),
      keyboardHook: { start: keyboardStart, stop: keyboardStop },
      captureTarget,
      isAgentModeEnabled,
      onResult,
      onError,
    });

    session.start();
    session.begin('dictation');

    const audioDataReadyCall = [null, audioStream.setRecordingHandlers.mock.calls.at(-1)?.[0].onAudioData];
    expect(audioDataReadyCall).toBeDefined();
    const listener = audioDataReadyCall[1];

    const endPromise = session.end();

    const command = audioStream.beginCapture.mock.calls[0]?.[0] as {
      recordingSessionId: string;
      sequence: number;
    };
    const fakeAudioData = new Uint8Array(64);
    await listener({}, 1, command.recordingSessionId, command.sequence, fakeAudioData.buffer);

    await endPromise;
    expect(onResult).toHaveBeenCalledWith(expect.objectContaining({
      text: 'transcribed text',
      intent: 'dictation',
      targetSnapshot: expect.any(Object),
      recordingSessionId: expect.any(String),
      outcome: { kind: 'completed' },
    }));
    expect(onError).not.toHaveBeenCalled();
  });

  it('calls onError when transcription fails', async () => {
    const onResult = vi.fn();
    const onError = vi.fn();
    const failingTranscribe = vi.fn(() => Promise.reject(new Error('Whisper offline')));

    session = createSession({
      runtimeShell: audioStream,
      transcriber: createTranscriber(({ audio }) => failingTranscribe(audio)),
      keyboardHook: { start: keyboardStart, stop: keyboardStop },
      captureTarget,
      isAgentModeEnabled,
      onResult,
      onError,
    });

    session.start();
    session.begin('dictation');

    const audioDataReadyCall = [null, audioStream.setRecordingHandlers.mock.calls.at(-1)?.[0].onAudioData];
    const listener = audioDataReadyCall[1];

    const endPromise = session.end();

    const command = audioStream.beginCapture.mock.calls[0]?.[0] as {
      recordingSessionId: string;
      sequence: number;
    };
    const fakeAudioData = new Uint8Array(64).fill(9);
    await listener({}, 1, command.recordingSessionId, command.sequence, fakeAudioData.buffer);

    await expect(endPromise).rejects.toThrow('Whisper offline');
    expect(fakeAudioData.every((byte) => byte === 0)).toBe(true);
    expect(onResult).not.toHaveBeenCalled();
    expect(onError).toHaveBeenCalledWith(expect.any(Error));
  });

  for (const intent of ['dictation', 'agent'] as const) {
    it(`releases a stopping ${intent} run after renderer microphone failure over IPC`, async () => {
      const ipc = new EventEmitter();
      electronMock.ipcMain.on.mockImplementation(ipc.on.bind(ipc));
      electronMock.ipcMain.off.mockImplementation(ipc.off.bind(ipc));
      electronMock.ipcMain.emit.mockImplementation(ipc.emit.bind(ipc));
      const sender = {};
      audioStream.getWebContents.mockReturnValue(sender);
      audioStream.endCapture.mockReturnValue(true);
      const onError = vi.fn();
      session = createSession({ runtimeShell: audioStream, onError, isAgentModeEnabled: () => true });
      try {
        session.start();
        session.begin(intent, 'failed-capture');
        const command = audioStream.beginCapture.mock.calls[0]?.[0] as { recordingSessionId: string; sequence: number };
        const ended = session.end();
        void ended.catch(() => {});
        electronMock.ipcMain.emit('runtime:audio-failed', { sender: {} }, 1, command.recordingSessionId, command.sequence);
        expect(session.isBusy()).toBe(true);
        expect(onError).not.toHaveBeenCalled();

        electronMock.ipcMain.emit('runtime:audio-failed', { sender }, 1, command.recordingSessionId, command.sequence);

        expect(session.isBusy()).toBe(false);
        await expect(ended).rejects.toThrow('Microphone capture failed');
        expect(onError).toHaveBeenCalledTimes(1);
        expect(session.begin(intent, 'recovered')).toBe(true);
      } finally { session.stop(); }
    });
  }

  it('fails a capture whose renderer never becomes ready, releases the shortcut, and accepts a new recording', async () => {
    const timers: Array<() => void> = [];
    const onError = vi.fn();
    const recordingEndedExternally = vi.fn();
    session = createSession({
      runtimeShell: audioStream,
      transcriber: createTranscriber(async () => 'unused'),
      keyboardHook: { start: keyboardStart, stop: keyboardStop, recordingEndedExternally },
      captureTarget,
      isAgentModeEnabled,
      onError,
      setTimeoutFn: ((callback: () => void) => {
        timers.push(callback);
        return timers.length as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout,
      clearTimeoutFn: vi.fn(),
    });
    session.begin('dictation', 'never-ready');
    timers[0]();
    expect(audioStream.cancelCapture).toHaveBeenCalledTimes(1);
    expect(recordingEndedExternally).toHaveBeenCalledTimes(1);
    expect(onError).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('did not start in time') }));
    expect(session.isBusy()).toBe(false);
    expect(session.begin('dictation', 'replacement')).toBe(true);
    timers[0]();
    expect(audioStream.cancelCapture).toHaveBeenCalledTimes(1);
    await session.cancel();
  });

  it.each([
    ['a sub-threshold Dictation hold is discarded', 'dictation', 120, false],
    ['a Dictation hold at the threshold is kept', 'dictation', 300, true],
    ['a Toggle stop is kept however quick', 'dictation', null, true],
    ['Agent Mode keeps a quick hold', 'agent', 120, true],
  ] as const)('admits a shortcut release by hold length: %s', async (
    _case: string, intent: RecordingIntent, heldMs: number | null, kept: boolean,
  ) => {
    const onError = vi.fn();
    session = createSession({ runtimeShell: audioStream, onError });
    session.start();
    const hook = keyboardStart.mock.calls.at(-1)?.[0] as { onStop: (heldMs: number | null) => void };
    session.begin(intent, 'hold');

    hook.onStop(heldMs);

    expect(audioStream.endCapture).toHaveBeenCalledTimes(kept ? 1 : 0);
    expect(audioStream.cancelCapture).toHaveBeenCalledTimes(kept ? 0 : 1);
    expect(session.isBusy()).toBe(kept);
    if (!kept) {
      expect(transcribe).not.toHaveBeenCalled();
      expect(onError).not.toHaveBeenCalled();
      expect(session.begin('dictation', 'next')).toBe(true);
    }
    await session.cancel();
  });

  it.each([
    ['Dictation discards it without recognition or a toast', 'dictation', 0],
    ['Agent Mode still recognizes it', 'agent', 1],
  ] as const)('near-silent audio: %s', async (_case: string, intent: RecordingIntent, recognitions: number) => {
    const onError = vi.fn();
    const onResult = vi.fn();
    session = createSession({ runtimeShell: audioStream, onError, onResult });
    session.begin(intent);
    const ending = session.end();
    const audio = new Uint8Array(44 + 32_000); // one second of faint room noise
    const pcm = new Int16Array(audio.buffer, 44);
    pcm.forEach((_, index) => { pcm[index] = (index * 7_919) % 13 - 6; });

    await session.complete(audio);

    expect(transcribe).toHaveBeenCalledTimes(recognitions);
    expect(onError).not.toHaveBeenCalled();
    expect(onResult).toHaveBeenCalledTimes(recognitions);
    expect(session.isBusy()).toBe(false);
    expect(audio.every(byte => byte === 0)).toBe(true);
    if (!recognitions) {
      await expect(ending).resolves.toBeNull();
      expect(audioStream.finish).toHaveBeenCalledTimes(1);
    }
  });

  it('warns for the final ten seconds and auto-stops a duration-limited provider exactly once', async () => {
    const timers: Array<{ callback: () => void; delay: number; cleared: boolean }> = [];
    const recordingEndedExternally = vi.fn();
    const limitedTranscriber: Transcriber = {
      ...createTranscriber(async () => 'limited result'),
      id: 'google-cloud-speech-v2',
      capabilities: {
        maxDurationSeconds: 55,
      },
    };
    session = createSession({
      runtimeShell: audioStream,
      transcriber: limitedTranscriber,
      setTimeoutFn: ((callback: () => void, delay: number) => {
        timers.push({ callback, delay, cleared: false });
        return timers.length - 1 as unknown as ReturnType<typeof setTimeout>;
      }) as typeof setTimeout,
      clearTimeoutFn: ((id: number) => { if (timers[id]) timers[id].cleared = true; }) as typeof clearTimeout,
      keyboardHook: { start: keyboardStart, stop: keyboardStop, recordingEndedExternally },
      captureTarget,
      isAgentModeEnabled,
      getRecordingActivationMode,
    });

    const sender = {};
    audioStream.getWebContents.mockReturnValue(sender);
    session.start();
    session.begin('dictation', 'limited-capture');
    expect(timers.map(timer => timer.delay)).toEqual([30_000]);
    const ready = electronMock.ipcMain.on.mock.calls.find((call: unknown[]) => call[0] === 'runtime:audio-ready')?.[1];
    expect(ready).toBeDefined();
    const command = audioStream.beginCapture.mock.calls[0]?.[0];
    ready({ sender: {} }, 1, command.recordingSessionId, command.sequence);
    ready({ sender }, 1, 'obsolete-session', command.sequence);
    audioStream.acceptsAudioEvent.mockReturnValue(false);
    ready({ sender }, 99, command.recordingSessionId, command.sequence);
    expect(timers.map(timer => timer.delay)).toEqual([30_000]);
    expect(audioStream.markCaptureReady).not.toHaveBeenCalled();
    audioStream.acceptsAudioEvent.mockReturnValue(true);
    ready({ sender }, 1, command.recordingSessionId, command.sequence);
    ready({ sender }, 1, command.recordingSessionId, command.sequence);
    expect(audioStream.markCaptureReady).toHaveBeenCalledTimes(1);
    expect(timers[0].cleared).toBe(true);
    expect(timers.filter(timer => !timer.cleared).map((timer) => timer.delay)).toEqual([
      45000, 46000, 47000, 48000, 49000, 50000, 51000, 52000, 53000, 54000, 55000,
    ]);
    timers.find((timer) => timer.delay === 45000)?.callback();
    expect(audioStream.updateDurationWarning).toHaveBeenCalledWith(10);
    timers.find((timer) => timer.delay === 54000)?.callback();
    expect(audioStream.updateDurationWarning).toHaveBeenCalledWith(1);
    timers.find((timer) => timer.delay === 55000)?.callback();
    timers.find((timer) => timer.delay === 55000)?.callback();

    // The cap stops at once: a release tail would run past the provider's limit.
    expect(audioStream.endCapture).toHaveBeenCalledTimes(1);
    expect(audioStream.endCapture).toHaveBeenCalledWith(0);
    expect(recordingEndedExternally).toHaveBeenCalledTimes(1);
    expect(audioStream.showProcessing).toHaveBeenCalledTimes(1);
    expect(session.isBusy()).toBe(true);
    ready({ sender }, 1, command.recordingSessionId, command.sequence);
    expect(audioStream.markCaptureReady).toHaveBeenCalledTimes(1);
    session.begin('agent');
    expect(audioStream.beginCapture).toHaveBeenCalledTimes(1);
  });

  it('does not double-invoke onResult when triggered via keyboard hook', async () => {
    const onResult = vi.fn();
    session = createSession({
      runtimeShell: audioStream,
      transcriber: createTranscriber(({ audio }) => transcribe(audio)),
      keyboardHook: { start: keyboardStart, stop: keyboardStop },
      captureTarget,
      isAgentModeEnabled,
      onResult,
    });

    session.start();
    session.begin('dictation');

    // Trigger keyboard-stop callback
    const onStop = (keyboardStart.mock.calls[0][0] as { onStop: () => void }).onStop;
    onStop();

    // Trigger runtime audio completion
    const audioDataReadyCall = [null, audioStream.setRecordingHandlers.mock.calls.at(-1)?.[0].onAudioData];
    const listener = audioDataReadyCall[1];

    const command = audioStream.beginCapture.mock.calls[0]?.[0] as {
      recordingSessionId: string;
      sequence: number;
    };
    const fakeAudioData = new Uint8Array(64);
    await listener({}, 1, command.recordingSessionId, command.sequence, fakeAudioData.buffer);

    // The keyboard onStop path attaches onResult only when the session's own
    // callback is unset; here the session owns delivery, so the hook's fire-
    // and-forget end() must not produce a second transcription result.
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it('streams correlated PCM, publishes revisable previews, and returns the authoritative provider final', async () => {
    let publishSnapshot!: (snapshot: { sequence: number; committed: string; tentative: string }) => void;
    const sentPcm: Uint8Array[] = [];
    const sendPcm = vi.fn(async (pcm: Uint8Array) => {
      sentPcm.push(new Uint8Array(pcm));
    });
    const finishStream = vi.fn(async () => {
      publishSnapshot({ sequence: 1, committed: 'Yellow world', tentative: 'Yellow world maybe' });
      return 'Hello, world.';
    });
    const cancelStream = vi.fn();
    const batchTranscribe = vi.fn(async () => 'batch fallback');
    const webContents = { send: vi.fn() };
    const runtimeShell = {
      prepare: vi.fn(), beginCapture: vi.fn(), endCapture: vi.fn(), cancelCapture: vi.fn(),
      setSelectedDevice: vi.fn(), show: vi.fn(), hide: vi.fn(), updateDurationWarning: vi.fn(),
      updateAudioLevel: vi.fn(), showProcessing: vi.fn(), showFailure: vi.fn(), finish: vi.fn(),
      showStreamingPreview: vi.fn(), destroy: vi.fn(), markReady: vi.fn(), markCrashed: vi.fn(),
      getWebContents: vi.fn(() => webContents), consumeAudioEvent: vi.fn(() => true),
      acceptsAudioEvent: vi.fn(() => true),
    };
    const streamingTranscriber: Transcriber = {
      id: 'whisper-live-kit',
      capabilities: {
        maxDurationSeconds: null,
      },
      transportCapabilities: { batch: true, streaming: true },
      transcribe: batchTranscribe,
      startStreaming: vi.fn((request: StreamingTranscriptionRequest) => {
        publishSnapshot = request.onSnapshot;
        return { send: sendPcm, finish: finishStream, cancel: cancelStream };
      }),
    };
    const onResult = vi.fn();
    session = createSession({
      runtimeShell,
      transcriber: streamingTranscriber,
      getRecordingActivationMode,
      keyboardHook: {
        start: keyboardStart,
        stop: keyboardStop,
      },
      captureTarget,
      isAgentModeEnabled,
      onResult,
    });

    session.start();
    session.begin('dictation', 'live-session');
    // Live recognition cannot wait for the silence gate, so it takes no warm-mic pre-roll.
    expect(runtimeShell.beginCapture).toHaveBeenCalledWith(expect.anything(), null, false);
    publishSnapshot({ sequence: 0, committed: 'Hello ', tentative: 'Hello wor' });
    expect(runtimeShell.showStreamingPreview).toHaveBeenCalledWith(
      'live-session',
      'Hello ',
      'Hello wor',
    );

    const chunkCall = (electronMock.ipcMain.on as any).mock.calls.find(
      (call: any) => call[0] === 'runtime:audio-chunk',
    );
    await chunkCall[1]({}, 1, 'live-session', 1, 0, new Uint8Array(640).fill(9).buffer);
    expect(sentPcm).toEqual([new Uint8Array(640).fill(9)]);
    expect(webContents.send).toHaveBeenCalledWith(
      'runtime:audio-chunk-accepted',
      1,
      'live-session',
      1,
      0,
    );

    const ending = session.end();
    const audioReadyCall = [null, audioStream.setRecordingHandlers.mock.calls.at(-1)?.[0].onAudioData];
    await audioReadyCall[1]({}, 1, 'live-session', 1, new Uint8Array(128).buffer);

    await expect(ending).resolves.toMatchObject({
      text: 'Hello, world.',
      intent: 'dictation',
      outcome: { kind: 'completed' },
    });
    expect(runtimeShell.showStreamingPreview).toHaveBeenLastCalledWith(
      'live-session',
      'Yellow world',
      'Yellow world maybe',
    );
    expect(finishStream).toHaveBeenCalledTimes(1);
    expect(batchTranscribe).not.toHaveBeenCalled();
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it('uses one same-provider Batch fallback when streaming finalization fails', async () => {
    const batchTranscribe = vi.fn(async () => 'complete batch transcript');
    const cancelStream = vi.fn();
    const streamingTranscriber: Transcriber = {
      id: 'whisper-live-kit',
      capabilities: {
        maxDurationSeconds: null,
      },
      transportCapabilities: { batch: true, streaming: true },
      transcribe: batchTranscribe,
      startStreaming: vi.fn(() => ({
        send: vi.fn(async () => undefined),
        finish: vi.fn(async () => { throw new Error('flush timed out'); }),
        cancel: cancelStream,
      })),
    };
    const runtimeShell = {
      prepare: vi.fn(), beginCapture: vi.fn(), endCapture: vi.fn(), cancelCapture: vi.fn(),
      setSelectedDevice: vi.fn(), show: vi.fn(), hide: vi.fn(), updateDurationWarning: vi.fn(),
      updateAudioLevel: vi.fn(), showProcessing: vi.fn(), showFailure: vi.fn(), finish: vi.fn(),
      showStreamingPreview: vi.fn(), destroy: vi.fn(), markReady: vi.fn(), markCrashed: vi.fn(),
      getWebContents: vi.fn(() => null), consumeAudioEvent: vi.fn(() => true),
      acceptsAudioEvent: vi.fn(() => true),
    };
    session = createSession({
      runtimeShell,
      transcriber: streamingTranscriber,
      getRecordingActivationMode,
      keyboardHook: {
        start: keyboardStart,
        stop: keyboardStop,
      },
      captureTarget,
      isAgentModeEnabled,
    });

    session.begin('dictation', 'fallback-session');
    const ending = session.end();
    await session.complete(new Uint8Array(128).fill(4));

    await expect(ending).resolves.toMatchObject({ text: 'complete batch transcript' });
    expect(batchTranscribe).toHaveBeenCalledTimes(1);
    expect(cancelStream).toHaveBeenCalledTimes(1);
  });

  it('captures no live audio for an offline Managed Local recording and decodes the completed WAV once', async () => {
    const batchTranscribe = vi.fn(async () => 'whole recording transcript');
    const runtimeShell = createRuntimeShellMock();
    session = createSession({
      runtimeShell,
      transcriber: { ...createTranscriber(batchTranscribe), id: 'managed-local' },
      getRecordingActivationMode,
      keyboardHook: { start: keyboardStart, stop: keyboardStop },
      captureTarget,
      isAgentModeEnabled,
    });

    session.begin('dictation', 'offline-session');
    expect(runtimeShell.beginCapture.mock.calls[0][0]).toMatchObject({ streamingActive: false });
    const ending = session.end();
    await session.complete(new Uint8Array(128).fill(4));

    await expect(ending).resolves.toMatchObject({ text: 'whole recording transcript' });
    expect(batchTranscribe).toHaveBeenCalledTimes(1);
  });

  it('decodes a long offline Managed Local recording in windows while it is captured and delivers their text, not a whole decode', async () => {
    const batchTranscribe = vi.fn(async () => 'whole recording transcript');
    const pieces = { head: null, push: vi.fn(), finish: vi.fn(async () => 'windowed transcript'), cancel: vi.fn() };
    const transcriber = { ...createTranscriber(batchTranscribe), id: 'managed-local' as const, startPieces: () => pieces };
    session = createSession({
      runtimeShell: audioStream,
      transcriber,
      keyboardHook: { start: keyboardStart, stop: keyboardStop },
      captureTarget,
      isAgentModeEnabled,
    });

    session.begin('dictation', 'pieced-session');
    const handlers = audioStream.setRecordingHandlers.mock.calls.at(-1)?.[0] as { onAudioSpooled(id: string, pcm: Uint8Array): void };
    const batch = new Uint8Array(128).fill(4);
    handlers.onAudioSpooled('pieced-session', batch);
    const ending = session.end();
    await session.complete(new Uint8Array(128).fill(4));

    await expect(ending).resolves.toMatchObject({ text: 'windowed transcript' });
    expect(pieces.push).toHaveBeenCalledWith(batch);
    expect(pieces.finish).toHaveBeenCalledWith(128 - 44, expect.any(AbortSignal));
    expect(batchTranscribe).not.toHaveBeenCalled();
  });

  it('does not fall back or deliver a transcript when cancelled during stream finalization', async () => {
    let rejectFinalization!: (error: Error) => void;
    let markFinalizationStarted!: () => void;
    const finalizationStarted = new Promise<void>((resolve) => {
      markFinalizationStarted = resolve;
    });
    const finishStream = vi.fn(() => {
      markFinalizationStarted();
      return new Promise<string>((_resolve, reject) => {
        rejectFinalization = reject;
      });
    });
    const batchTranscribe = vi.fn(async () => 'late batch transcript');
    const cancelStream = vi.fn(() => rejectFinalization(new Error('cancelled')));
    const onResult = vi.fn();
    const runtimeShell = {
      prepare: vi.fn(), beginCapture: vi.fn(), endCapture: vi.fn(), cancelCapture: vi.fn(),
      setSelectedDevice: vi.fn(), show: vi.fn(), hide: vi.fn(), updateDurationWarning: vi.fn(),
      updateAudioLevel: vi.fn(), showProcessing: vi.fn(), showFailure: vi.fn(), finish: vi.fn(),
      showStreamingPreview: vi.fn(), destroy: vi.fn(), markReady: vi.fn(), markCrashed: vi.fn(),
      getWebContents: vi.fn(() => null), consumeAudioEvent: vi.fn(() => true),
      acceptsAudioEvent: vi.fn(() => true),
    };
    const streamingTranscriber: Transcriber = {
      ...createTranscriber(batchTranscribe),
      id: 'whisper-live-kit',
      transportCapabilities: { batch: true, streaming: true },
      startStreaming: vi.fn(() => ({
        send: vi.fn(async () => undefined),
        finish: finishStream,
        cancel: cancelStream,
      })),
    };
    session = createSession({
      runtimeShell,
      transcriber: streamingTranscriber,
      getRecordingActivationMode,
      keyboardHook: {
        start: keyboardStart,
        stop: keyboardStop,
      },
      captureTarget,
      isAgentModeEnabled,
      onResult,
    });

    session.begin('dictation', 'cancelled-finalization');
    const ending = session.end();
    const completion = session.complete(new Uint8Array(128).fill(4));
    await finalizationStarted;
    await session.cancel();

    await expect(ending).resolves.toBeNull();
    await expect(completion).resolves.toBeNull();
    expect(cancelStream).toHaveBeenCalledTimes(1);
    expect(batchTranscribe).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
  });

  it('does not report a stale batch failure after cancellation', async () => {
    let rejectBatch!: (error: Error) => void;
    let markBatchStarted!: () => void;
    const batchStarted = new Promise<void>((resolve) => {
      markBatchStarted = resolve;
    });
    const batchTranscribe = vi.fn(() => {
      markBatchStarted();
      return new Promise<string>((_resolve, reject) => {
        rejectBatch = reject;
      });
    });
    const cancelStream = vi.fn();
    const onError = vi.fn();
    const onResult = vi.fn();
    const runtimeShell = {
      prepare: vi.fn(), beginCapture: vi.fn(), endCapture: vi.fn(), cancelCapture: vi.fn(),
      setSelectedDevice: vi.fn(), show: vi.fn(), hide: vi.fn(), updateDurationWarning: vi.fn(),
      updateAudioLevel: vi.fn(), showProcessing: vi.fn(), showFailure: vi.fn(), finish: vi.fn(),
      showStreamingPreview: vi.fn(), destroy: vi.fn(), markReady: vi.fn(), markCrashed: vi.fn(),
      getWebContents: vi.fn(() => null), consumeAudioEvent: vi.fn(() => true),
      acceptsAudioEvent: vi.fn(() => true),
    };
    const streamingTranscriber: Transcriber = {
      ...createTranscriber(batchTranscribe),
      id: 'whisper-live-kit',
      transportCapabilities: { batch: true, streaming: true },
      startStreaming: vi.fn(() => ({
        send: vi.fn(async () => undefined),
        finish: vi.fn(async () => { throw new Error('stream failed'); }),
        cancel: cancelStream,
      })),
    };
    session = createSession({
      runtimeShell,
      transcriber: streamingTranscriber,
      getRecordingActivationMode,
      keyboardHook: {
        start: keyboardStart,
        stop: keyboardStop,
      },
      captureTarget,
      isAgentModeEnabled,
      onError,
      onResult,
    });

    session.begin('dictation', 'cancelled-batch-failure');
    const ending = session.end();
    const completion = session.complete(new Uint8Array(128).fill(4));
    await batchStarted;
    await session.cancel();
    rejectBatch(new Error('late batch failure'));

    await expect(ending).resolves.toBeNull();
    await expect(completion).resolves.toBeNull();
    expect(onError).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
  });

  /** Starts the IPC listeners and returns a helper that marks a begun run's capture ready. */
  function captureReadyEmitter() {
    const sender = {};
    audioStream.getWebContents.mockReturnValue(sender);
    session.start();
    const ready = electronMock.ipcMain.on.mock.calls.find((call: unknown[]) => call[0] === 'runtime:audio-ready')?.[1];
    return (preRollSamples: unknown = 0, lateSamples: unknown = 0) => {
      const command = audioStream.beginCapture.mock.calls.at(-1)?.[0];
      ready({ sender }, 1, command.recordingSessionId, command.sequence, preRollSamples, lateSamples);
    };
  }

  it.each([
    { name: 'discards a Dictation whose only sound is the Start cue', cued: true, preRoll: 0, toneAt: 0, recognized: false },
    { name: 'still recognizes a sound in the head when no Start cue played', cued: false, preRoll: 0, toneAt: 0, recognized: true },
    { name: 'discards a Dictation whose only sound is in the warm pre-roll', cued: false, preRoll: 7_200, toneAt: 0, recognized: false },
    { name: 'skips the Start cue after the pre-roll, not over it', cued: true, preRoll: 7_200, toneAt: 12_000, recognized: true },
    // Capture-ready came 320 ms after the press, so the cue sounds after that much post-press audio.
    { name: 'skips a Start cue that sounds after audio heard since the press', cued: true, preRoll: 2_080, late: 5_120, toneAt: 7_520, recognized: false },
    { name: 'never lets a claimed pre-roll hide more than 450 ms', cued: false, preRoll: 1e9, toneAt: 7_200, recognized: true },
    { name: 'skips a pre-roll whose ready ack lands after Stop', cued: false, preRoll: 7_200, toneAt: 0, recognized: false, stopFirst: true },
  ])('$name', async ({ cued, preRoll, late = 0, toneAt, recognized, stopFirst = false }: {
    cued: boolean; preRoll: number; late?: number; toneAt: number; recognized: boolean; stopFirst?: boolean;
  }) => {
    audioStream.playCue.mockReturnValue(cued);
    const markReady = captureReadyEmitter();
    // 250 ms of a -23 dBFS tone, as a speaker playing the cue would leave, in faint room noise.
    const pcm = new Int16Array(16_000 * 1.25);
    for (let i = 0; i < pcm.length; i++) {
      pcm[i] = i >= toneAt && i < toneAt + 4_000 ? Math.round(2_300 * Math.sin(i * 0.25)) : ((i * 7919) % 5) - 2;
    }
    const wav = new Uint8Array(44 + pcm.byteLength);
    wav.set(new Uint8Array(pcm.buffer), 44);

    session.begin('dictation', 'head');
    if (!stopFirst) markReady(preRoll, late);
    const ending = session.end();
    if (stopFirst) markReady(preRoll, late);
    await session.complete(wav);
    await ending;
    expect(transcribe).toHaveBeenCalledTimes(recognized ? 1 : 0);
  });

  it('keeps windowed recognition when a warm microphone leaves a quiet pre-roll: the head is dropped once and the rest decodes in windows', async () => {
    const batchTranscribe = vi.fn(async () => 'whole recording transcript');
    const windows: (string | undefined)[] = [];
    const speechStarts: number[] = [];
    const transcriber = {
      ...createTranscriber(batchTranscribe),
      id: 'managed-local' as const,
      startPieces: (_recognition: RecognitionSettings, headOf: (pcm: Int16Array) => number) => createPieceSession({
        window: async (audio, keep) => {
          windows.push(undefined);
          speechStarts.push(new Int16Array(audio.buffer, audio.byteOffset + 44, 16_000).findIndex(sample => Math.abs(sample) > 1_000));
          return { text: 'window', end: keep.to };
        },
        last: async (_wav, _keep, prefix) => {
          windows.push(prefix);
          return `${prefix} tail`;
        },
      }, headOf),
    };
    session = createSession({ runtimeShell: audioStream, transcriber, keyboardHook: { start: keyboardStart, stop: keyboardStop }, captureTarget, isAgentModeEnabled });
    const markReady = captureReadyEmitter();
    // 0.45 s of faint room noise as the warm pre-roll, then 30 s of speech with no pause after it.
    const pcm = new Int16Array(16_000 * 30).map((_, i) => (i >= 7_200 ? Math.round(8_000 * Math.sin(i * 0.25)) : ((i * 7919) % 5) - 2));
    const wav = new Uint8Array(44 + pcm.byteLength);
    wav.set(new Uint8Array(pcm.buffer), 44);
    const handlers = audioStream.setRecordingHandlers.mock.calls.at(-1)?.[0] as { onAudioSpooled(id: string, pcm: Uint8Array): void };

    session.begin('dictation', 'warm-pre-roll');
    markReady(7_200, 0);
    for (let offset = 0; offset < pcm.byteLength; offset += 640) {
      handlers.onAudioSpooled('warm-pre-roll', new Uint8Array(pcm.buffer.slice(offset, Math.min(pcm.byteLength, offset + 640))));
    }
    const ending = session.end();
    await session.complete(wav);

    await expect(ending).resolves.toMatchObject({ text: expect.stringMatching(/ tail$/) });
    expect(windows.length).toBeGreaterThan(1);
    // The first window opens at most 30 ms before the speech, so it does not hold the 450 ms pre-roll.
    expect(speechStarts[0]).toBeGreaterThanOrEqual(0);
    expect(speechStarts[0]).toBeLessThanOrEqual(500);
    expect(batchTranscribe).not.toHaveBeenCalled();
  });

  it.each([
    ['sends a provider no more samples than its duration cap', 0, [32_000, 32_000, 32_000]],
    ['judges silence only on samples within the cap', 16_000, []],
  ] as const)('%s, however late capture stopped', async (_case: string, speechFrom: number, expected: readonly number[]) => {
    const sent: number[] = [];
    session = createSession({
      transcriber: {
        ...createTranscriber(async ({ audio }) => {
          const view = new DataView(audio.buffer, audio.byteOffset, audio.byteLength);
          sent.push(audio.byteLength - 44, view.getUint32(40, true), view.getUint32(4, true) - 36);
          return 'text';
        }),
        capabilities: { maxDurationSeconds: 1 },
      },
    });
    const markReady = captureReadyEmitter();
    // 1.5 s, where a stalled cap timer let capture run 0.5 s past a 1 s limit; faint room noise before the speech.
    const pcm = new Int16Array(24_000).map((_, i) => i >= speechFrom ? Math.round(8_000 * Math.sin(i * 0.25)) : ((i * 7919) % 5) - 2);
    const wav = new Uint8Array(44 + pcm.byteLength);
    wav.set(new Uint8Array(pcm.buffer), 44);

    session.begin('dictation', 'cap');
    markReady();
    const ending = session.end();
    await session.complete(wav);
    await ending;
    expect(sent).toEqual(expected);
  });

  it('ends a Dictation stopped before the microphone delivered audio quietly, cancelling its stream', async () => {
    const cancelStream = vi.fn();
    const runtimeShell = {
      prepare: vi.fn(), beginCapture: vi.fn(), endCapture: vi.fn(), cancelCapture: vi.fn(),
      setSelectedDevice: vi.fn(), show: vi.fn(), hide: vi.fn(), updateDurationWarning: vi.fn(),
      updateAudioLevel: vi.fn(), showProcessing: vi.fn(), showFailure: vi.fn(), finish: vi.fn(),
      showStreamingPreview: vi.fn(), destroy: vi.fn(), markReady: vi.fn(), markCrashed: vi.fn(),
      getWebContents: vi.fn(() => null), consumeAudioEvent: vi.fn(() => true),
      acceptsAudioEvent: vi.fn(() => true),
    };
    const onError = vi.fn();
    const transcriber: Transcriber = {
      ...createTranscriber(async () => 'unused'),
      id: 'whisper-live-kit',
      transportCapabilities: { batch: true, streaming: true },
      startStreaming: vi.fn(() => ({
        send: vi.fn(async () => undefined),
        finish: vi.fn(async () => ''),
        cancel: cancelStream,
      })),
    };
    session = createSession({
      runtimeShell,
      transcriber,
      getRecordingActivationMode,
      keyboardHook: {
        start: keyboardStart,
        stop: keyboardStop,
      },
      captureTarget,
      isAgentModeEnabled,
      onError,
    });

    session.begin('dictation', 'empty-stream');
    const ending = session.end();
    await session.complete(new Uint8Array(44));

    await expect(ending).resolves.toBeNull();
    expect(onError).not.toHaveBeenCalled();
    expect(cancelStream).toHaveBeenCalledTimes(1);
    expect(session.begin('dictation', 'next')).toBe(true);
  });

  const failedStreamingCases = [
    ['native', 'recognized so far', 'recognized so far maybe', 'recognized so far', null],
    ['roman', 'तू कसा क', 'तू कसा का', 'तू कसा', 'mr'],
  ] as const;
  it.each(failedStreamingCases)('recovers %s partial text when streaming and batch both fail', async (
    ...[script, committed, tentative, recovered, romanizeLanguage]: (typeof failedStreamingCases)[number]
  ) => {
    let publishSnapshot!: (snapshot: { sequence: number; committed: string; tentative: string }) => void;
    const onError = vi.fn();
    const onResult = vi.fn();
    const runtimeShell = {
      prepare: vi.fn(), beginCapture: vi.fn(), endCapture: vi.fn(), cancelCapture: vi.fn(),
      setSelectedDevice: vi.fn(), show: vi.fn(), hide: vi.fn(), updateDurationWarning: vi.fn(),
      updateAudioLevel: vi.fn(), showProcessing: vi.fn(), showFailure: vi.fn(), finish: vi.fn(),
      showStreamingPreview: vi.fn(), destroy: vi.fn(), markReady: vi.fn(), markCrashed: vi.fn(),
      getWebContents: vi.fn(() => null), consumeAudioEvent: vi.fn(() => true),
      acceptsAudioEvent: vi.fn(() => true),
    };
    const transcriber: Transcriber = {
      ...createTranscriber(async () => { throw new Error('Batch fallback failed'); }),
      id: 'whisper-live-kit',
      transportCapabilities: { batch: true, streaming: true },
      startStreaming: vi.fn((request: StreamingTranscriptionRequest) => {
        publishSnapshot = request.onSnapshot;
        return {
          send: vi.fn(async () => undefined),
          finish: vi.fn(async () => { throw new Error('stream finalization failed'); }),
          cancel: vi.fn(),
        };
      }),
    };
    session = createSession({
      runtimeShell,
      transcriber,
      getRecognitionSettings: () => ({ language: 'mr', task: 'transcribe', script, dictionary: [], removeFillerWords: false }),
      getRecordingActivationMode,
      keyboardHook: {
        start: keyboardStart,
        stop: keyboardStop,
      },
      captureTarget,
      isAgentModeEnabled,
      onError,
      onResult,
    });

    session.begin('dictation', 'recognized-so-far');
    publishSnapshot({ sequence: 0, committed, tentative });
    expect(runtimeShell.showStreamingPreview).toHaveBeenCalledWith('recognized-so-far', committed, tentative);
    const ending = session.end();
    const completion = session.complete(new Uint8Array(128).fill(4));

    await expect(completion).resolves.toMatchObject({
      text: recovered,
      romanizeLanguage,
      outcome: { kind: 'failed', message: 'Batch fallback failed' },
    });
    await expect(ending).resolves.toMatchObject({ text: recovered });
    expect(onResult).toHaveBeenCalledWith(expect.objectContaining({ text: recovered }));
    expect(onError).not.toHaveBeenCalled();
  });

  it('keeps Recognized So Far without a Batch retry when stream finalization outlives the deadline', async () => {
    let publishSnapshot!: (snapshot: { sequence: number; committed: string; tentative: string }) => void;
    const timers: Array<{ callback: () => void; delay: number }> = [];
    const batchTranscribe = vi.fn(async () => 'late batch transcript');
    const cancelStream = vi.fn();
    const transcriber: Transcriber = {
      ...createTranscriber(batchTranscribe),
      id: 'whisper-live-kit',
      transportCapabilities: { batch: true, streaming: true },
      startStreaming: vi.fn((request: StreamingTranscriptionRequest) => {
        publishSnapshot = request.onSnapshot;
        return {
          send: vi.fn(async () => undefined),
          finish: vi.fn(() => new Promise<string>(() => undefined)),
          cancel: cancelStream,
        };
      }),
    };
    const onResult = vi.fn();
    session = createSession({
      runtimeShell: audioStream,
      transcriber,
      setTimeoutFn: ((callback: () => void, delay: number) =>
        timers.push({ callback, delay }) as unknown as ReturnType<typeof setTimeout>) as typeof setTimeout,
      clearTimeoutFn: (() => undefined) as typeof clearTimeout,
      keyboardHook: { start: keyboardStart, stop: keyboardStop },
      captureTarget,
      isAgentModeEnabled,
      onResult,
    });

    session.begin('dictation', 'deadline');
    publishSnapshot({ sequence: 0, committed: 'recognized so far', tentative: 'recognized so far maybe' });
    void session.end();
    const completion = session.complete(new Uint8Array(128).fill(4));
    await Promise.resolve();
    timers.find((timer) => timer.delay === 120_000)?.callback();

    const result = await completion;
    expect(result).toMatchObject({
      text: 'recognized so far',
      outcome: { kind: 'failed', message: 'Transcription did not finish in time.' },
    });
    // Only recognition was aborted; the run stays deliverable.
    expect(result?.signal.aborted).toBe(false);
    expect(cancelStream).toHaveBeenCalled();
    expect(batchTranscribe).not.toHaveBeenCalled();
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it('uploads a provider that takes compressed audio the kept range as WebM, alongside the WAV', async () => {
    // 16 kHz PCM16 WAV of a tone, so the Dictation gate sees speech. Packets are stand-ins: the muxer does not decode them.
    const samples = 16_000;
    const wav = new Uint8Array(44 + samples * 2);
    const view = new DataView(wav.buffer);
    wav.set(new TextEncoder().encode('RIFF'), 0); wav.set(new TextEncoder().encode('WAVEfmt '), 8);
    view.setUint32(4, 36 + samples * 2, true); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
    view.setUint16(22, 1, true); view.setUint32(24, 16_000, true); view.setUint32(28, 32_000, true);
    view.setUint16(32, 2, true); view.setUint16(34, 16, true); wav.set(new TextEncoder().encode('data'), 36);
    view.setUint32(40, samples * 2, true);
    for (let i = 0; i < samples; i += 1) view.setInt16(44 + i * 2, Math.round(8000 * Math.sin(i / 3)), true);
    const head = new Uint8Array(19);
    head.set(new TextEncoder().encode('OpusHead'), 0); head[8] = 1; head[9] = 1; head[10] = 104;
    const packets = Array.from({ length: Math.ceil((samples + 320) / 320) }, () => new Uint8Array(40).fill(7));
    const opus = { head, packetCount: packets.length, packet: (index: number) => packets[index]!, zero() {} };
    // The session zeroes its buffers once delivered, so the provider copies what it is sent.
    const received: Array<{ audio: Uint8Array; compressedAudio?: Uint8Array }> = [];
    const transcriber: Transcriber = {
      // Not 'openai': another test file in this process marks that provider as refusing compressed uploads.
      id: 'azure-speech',
      capabilities: { maxDurationSeconds: null },
      acceptsCompressedAudio: true,
      async transcribe(request) {
        received.push({ audio: request.audio.slice(), compressedAudio: request.compressedAudio?.slice() });
        return 'done';
      },
    };
    session = createSession({
      runtimeShell: audioStream, transcriber,
      keyboardHook: { start: keyboardStart, stop: keyboardStop }, isAgentModeEnabled,
    });
    session.begin();
    const ending = session.end();
    const expectedWav = wav.slice();
    await session.complete(wav, opus);
    await ending;

    expect(received).toHaveLength(1);
    expect(received[0]!.audio).toEqual(expectedWav);
    // EBML header: the WebM container, not the WAV, goes up with the same recording.
    expect([...received[0]!.compressedAudio!.subarray(0, 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
  });

});
