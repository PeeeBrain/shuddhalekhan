import { afterAll, afterEach, beforeEach, describe, expect, it, mock, vi } from 'bun:test';
import { DEFAULT_SHORTCUTS } from '../../shared/shortcut-bindings';
import type { AppConfig, TranscriptionProviderId } from '../../types/ipc';
import { installElectronMock, resetElectronMock, electronMock } from '../../test/electron-mock';
import { OPUS_FRAME_HEADER_BYTES } from '../../shared/opus-upload';
import { OpusPacketCollector } from '../webm-opus';
import type { Transcriber } from '../transcription';
import type { RecordingSession as RecordingSessionType } from '../recording-session';

installElectronMock();
mock.module('../native/keyboard', () => ({ keyboardHook: { start: mock(), stop: mock() } }));
mock.module('electron-store', () => ({ default: class {
  get() { return undefined; }
  set() {}
} }));

afterAll(() => {
  mock.restore();
});

const RECOGNITION = { language: 'en', task: 'transcribe' as const, script: 'native' as const, dictionary: [], removeFillerWords: false };
const SAMPLES = 16_000 * 2;
const PACKET_COUNT = Math.ceil((SAMPLES + 320) / 320);
const OPENAI = {
  transcription: { activeProvider: 'openai', providers: { openai: { baseUrl: 'https://api.openai.com/v1', model: 'whisper-1' } } },
  language: 'en', task: 'transcribe', script: 'native', dictionary: [], removeFillerWords: false,
} as unknown as AppConfig;
const OPENAI_VAULT = { read: (id: string) => (id === 'openai-api-key' ? 'sk-test-key-12345' : null) };

/** Two seconds of 16 kHz speech-like PCM with a WAV header: the Dictation gate must not discard it. */
function speechWav(amplitude = 8000): Uint8Array<ArrayBuffer> {
  const wav = new Uint8Array(44 + SAMPLES * 2);
  const view = new DataView(wav.buffer);
  wav.set(new TextEncoder().encode('RIFF'), 0); wav.set(new TextEncoder().encode('WAVEfmt '), 8);
  view.setUint32(4, 36 + SAMPLES * 2, true); view.setUint32(16, 16, true); view.setUint16(20, 1, true);
  view.setUint16(22, 1, true); view.setUint32(24, 16_000, true); view.setUint32(28, 32_000, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); wav.set(new TextEncoder().encode('data'), 36);
  view.setUint32(40, SAMPLES * 2, true);
  for (let i = 0; i < SAMPLES; i += 1) view.setInt16(44 + i * 2, Math.round(amplitude * Math.sin(i / 3)), true);
  return wav;
}

/** Stand-in packets: the muxers frame them and never decode them. */
const OPUS_HEAD = (() => {
  const head = new Uint8Array(19);
  head.set(new TextEncoder().encode('OpusHead'), 0); head[8] = 1; head[9] = 1; head[10] = 104;
  return head;
})();
function packets(from: number, to: number): ArrayBuffer {
  const frames = new Uint8Array((to - from) * (OPUS_FRAME_HEADER_BYTES + 40));
  const view = new DataView(frames.buffer);
  for (let index = from; index < to; index += 1) {
    const at = (index - from) * (OPUS_FRAME_HEADER_BYTES + 40);
    view.setUint32(at, index, true);
    view.setUint16(at + 4, 40, true);
    frames.fill(index % 256, at + OPUS_FRAME_HEADER_BYTES, at + OPUS_FRAME_HEADER_BYTES + 40);
  }
  return frames.buffer;
}

/** One request as the fake provider saw it. A streamed body counts as finished only when its end arrived. */
interface SeenRequest {
  streamed: boolean;
  finished: boolean;
  aborted: boolean;
  /** The whole streamed body, multipart framing included, once it is finished. */
  raw: Uint8Array | null;
  /** Resolves when the app stops the request before its body ended. */
  stopped: Promise<void>;
}

/**
 * Installs a fetch that reads streamed bodies to their end, then answers with what `answer` returns.
 * `answerBeforeBody`, when it returns a response, answers first: the provider refused before the body ended.
 */
function fakeFetch(
  answer: (request: SeenRequest) => Promise<Response> | Response,
  answerBeforeBody?: (request: SeenRequest) => Response | null,
): SeenRequest[] {
  const seen: SeenRequest[] = [];
  globalThis.fetch = (async (_url: string, init: RequestInit) => {
    const { promise: stopped, resolve: markStopped } = deferred<void>();
    const request: SeenRequest = { streamed: init.body instanceof ReadableStream, finished: false, aborted: false, raw: null, stopped };
    seen.push(request);
    const early = answerBeforeBody?.(request);
    if (early) {
      init.signal?.addEventListener('abort', () => markStopped(), { once: true });
      return early;
    }
    if (init.body instanceof ReadableStream) {
      const reader = init.body.getReader();
      const chunks: Uint8Array[] = [];
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          chunks.push(value);
        }
      } catch {
        request.aborted = true;
        markStopped();
        throw new TypeError('fetch failed');
      }
      request.finished = true;
      request.raw = new Uint8Array(chunks.reduce((sum, chunk) => sum + chunk.byteLength, 0));
      let offset = 0;
      for (const chunk of chunks) { request.raw.set(chunk, offset); offset += chunk.byteLength; }
    }
    return answer(request);
  }) as unknown as typeof fetch;
  return seen;
}

const textResponse = (text: string) => ({ ok: true, status: 200, json: async () => ({ text }) }) as Response;

/** A promise resolved or rejected from outside. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

describe('live compressed uploads', () => {
  const sender = {};
  let originalFetch: typeof fetch;
  let session: RecordingSessionType;
  let collector: OpusPacketCollector;
  let handlers: any;
  let presentation: { recordingSessionId: string; sequence: number };
  let RecordingSessionCtor: typeof RecordingSessionType;
  let getTranscriber: typeof import('../providers').getTranscriber;
  let openLiveUpload: typeof import('../transcription').openLiveUpload;
  let failureForHttpStatus: typeof import('../transcription').failureForHttpStatus;
  const shell = () => ({
    prepare: mock(), cancelCapture: mock(), setSelectedDevice: mock(), destroy: mock(), markReady: mock(),
    getWebContents: mock(() => sender), show: mock(), hide: mock(), showProcessing: mock(), finish: mock(),
    updateDurationWarning: mock(), showStreamingPreview: mock(), markCaptureReady: mock(),
    acceptsAudioEvent: mock(() => true), consumeAudioEvent: mock(() => true), playCue: mock(() => false),
    beginCapture: mock((envelope: { recordingSessionId: string; sequence: number }) => { presentation = envelope; }),
    endCapture: mock(() => true),
    setRecordingHandlers: mock((value: unknown) => { handlers = value; }),
  });

  beforeEach(async () => {
    resetElectronMock();
    originalFetch = globalThis.fetch;
    ({ RecordingSession: RecordingSessionCtor } = await import(`../recording-session?live=${Date.now()}-${Math.random()}`));
    ({ getTranscriber } = await import('../providers'));
    ({ openLiveUpload, failureForHttpStatus } = await import('../transcription'));
    collector = new OpusPacketCollector();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
  });

  /** Starts a recording whose capture is ready, as the renderer reports through the IPC channel the app uses. */
  function startRecording(transcriber: Transcriber, intent: 'dictation' | 'agent' = 'dictation'): void {
    session = new RecordingSessionCtor({
      isAgentModeEnabled: () => false,
      getRecordingActivationMode: () => 'push-to-talk',
      getShortcutBinding: intent => DEFAULT_SHORTCUTS[intent].binding,
      getSelectedDeviceId: () => null,
      getRecognitionSettings: () => RECOGNITION,
      getDictationContext: () => ({ config: { mode: 'batch', formatter: null } as never, language: 'en', protectedTerms: [], formatterApiKey: null }),
      getReadinessError: () => null,
      getTranscriber: () => transcriber,
      captureTarget: () => null,
      onResult: () => undefined,
      onError: () => undefined,
      runtimeShell: shell() as never,
      keyboardHook: { start: mock(), stop: mock(), recordingEndedExternally: mock() } as never,
    });
    session.start();
    session.begin(intent);
    const ready = electronMock.ipcMain.on.mock.calls.find((call: unknown[]) => call[0] === 'runtime:audio-ready')?.[1] as
      (event: unknown, generation: number, id: string, sequence: number, preRoll: number, late: number) => void;
    ready({ sender }, 1, presentation.recordingSessionId, presentation.sequence, 0, 0);
  }

  /** The runtime shell hands the session each batch's sound and packets as they are collected, then the head-to-tail capture at stop. */
  function collect(from: number, to: number, amplitude = 8000): void {
    const pcm = Int16Array.from({ length: (to - from) * 320 }, (_, i) => Math.round(amplitude * Math.sin(i / 3)));
    handlers.onAudioSpooled(presentation.recordingSessionId, new Uint8Array(pcm.buffer));
    collector.append({ head: from === 0 ? OPUS_HEAD.buffer.slice(0) as ArrayBuffer : null, frames: packets(from, to) });
    handlers.onOpusAppended?.(1, presentation.recordingSessionId, presentation.sequence, collector.peek());
  }

  function stop(wav: Uint8Array<ArrayBuffer>): Promise<void> {
    return handlers.onAudioData(null, 1, presentation.recordingSessionId, presentation.sequence, wav.buffer, collector.take());
  }

  it('the request opened while recording gives the text, and the recording is not uploaded again', async () => {
    const seen = fakeFetch(() => textResponse('spoken text'));
    startRecording(getTranscriber(OPENAI, OPENAI_VAULT));
    collect(0, 20);
    expect(seen).toHaveLength(1);
    const ending = session.end(null);
    collect(20, PACKET_COUNT);
    await stop(speechWav());
    expect(await ending).toEqual(expect.objectContaining({ text: 'spoken text' }));

    expect(seen).toHaveLength(1);
    expect(seen[0]!.finished).toBe(true);
    const raw = new TextDecoder('latin1').decode(seen[0]!.raw!);
    expect(raw.indexOf('name="model"')).toBeLessThan(raw.indexOf('name="file"'));
    expect(raw.endsWith(`${raw.slice(2, raw.indexOf('\r\n'))}--\r\n`)).toBe(true);
    const fileStart = raw.indexOf('\r\n\r\n', raw.indexOf('name="file"')) + 4;
    expect([...seen[0]!.raw!.subarray(fileStart, fileStart + 4)]).toEqual([0x1a, 0x45, 0xdf, 0xa3]);
  });

  it('a live request the provider refuses falls back to the complete upload, which gives the text', async () => {
    const transcribe = mock(async () => 'complete text');
    let liveOpened = 0;
    const transcriber: Transcriber = {
      id: 'custom-open-ai-compatible' as TranscriptionProviderId,
      capabilities: { maxDurationSeconds: null },
      acceptsCompressedAudio: true,
      transcribe,
      startLiveUpload: ({ signal }) => {
        liveOpened += 1;
        return openLiveUpload({
          url: 'https://stub.test/transcribe', headers: {}, fields: [['model', 'm']], fileName: 'audio.webm', mediaType: 'audio/webm',
          unreachable: 'unreachable',
          read: async (response) => {
            if (!response.ok) throw failureForHttpStatus(response.status);
            return 'live text';
          },
          signal,
        });
      },
    };
    // The provider answers 503 before the body ends, as a provider that refuses streamed bodies does.
    const seen = fakeFetch(() => textResponse('unused'), (request) => (request.streamed ? { ok: false, status: 503 } as Response : null));
    startRecording(transcriber);
    collect(0, 20);
    // The refusal arrives while the user is still talking.
    await seen[0]!.stopped;
    // A refused request must not cost work for the rest of a long recording: the packets are read once more at most.
    const read = mock((_index: number) => new Uint8Array(40));
    for (let count = 100; count <= 400; count += 100) {
      handlers.onOpusAppended?.(1, presentation.recordingSessionId, presentation.sequence, { head: OPUS_HEAD, packetCount: count, packet: read });
    }
    expect(read.mock.calls.length).toBeLessThanOrEqual(100);
    const ending = session.end(null);
    collect(20, PACKET_COUNT);
    await stop(speechWav());
    expect(await ending).toEqual(expect.objectContaining({ text: 'complete text' }));
    expect(transcribe).toHaveBeenCalledTimes(1);
    expect(seen).toHaveLength(1);
    expect(liveOpened).toBe(1);

    // The provider took the complete upload after refusing the live body: no live request for the next recording.
    startRecording(transcriber);
    collect(0, 20);
    expect(liveOpened).toBe(1);
    expect(seen).toHaveLength(1);
  });

  it.each(['dictation', 'agent'] as const)('a recording (%s) sends nothing while it runs until it holds sound the silence gate accepts', async (intent: 'dictation' | 'agent') => {
    const seen = fakeFetch(() => textResponse('unused'));
    startRecording(getTranscriber(OPENAI, OPENAI_VAULT), intent);
    // Ten seconds of a quiet room.
    collect(0, 500, 20);
    expect(seen).toHaveLength(0);
    collect(500, 520);
    expect(seen).toHaveLength(1);
    await session.cancel();
  });

  it('an Agent Mode command too quiet to open a live upload is still recognized after stop', async () => {
    const seen = fakeFetch(() => textResponse('quiet command'));
    startRecording(getTranscriber(OPENAI, OPENAI_VAULT), 'agent');
    collect(0, 20, 20);
    const ending = session.end(null);
    collect(20, PACKET_COUNT, 20);
    await stop(speechWav(20));
    expect(await ending).toEqual(expect.objectContaining({ text: 'quiet command' }));
    expect(seen.map(request => request.streamed)).toEqual([false]);
  });

  it('a quiet Agent Mode command that comes back empty as WebM is sent again as WAV', async () => {
    let answers = 0;
    const seen = fakeFetch(() => textResponse(++answers === 1 ? '' : 'quiet command'));
    startRecording(getTranscriber(OPENAI, OPENAI_VAULT), 'agent');
    collect(0, 20, 20);
    const ending = session.end(null);
    collect(20, PACKET_COUNT, 20);
    await stop(speechWav(20));
    expect(await ending).toEqual(expect.objectContaining({ text: 'quiet command' }));
    expect(seen).toHaveLength(2);
  });

  it('sound after the provider\'s duration limit, which is never transcribed, opens no live request', async () => {
    const seen = fakeFetch(() => textResponse('unused'));
    startRecording({ ...getTranscriber(OPENAI, OPENAI_VAULT), capabilities: { maxDurationSeconds: 1 } });
    // One quiet second, then speech recorded because the stop came late.
    collect(0, 50, 20);
    collect(50, 120);
    expect(seen).toHaveLength(0);
    await session.cancel();
  });

  it('a cancelled recording aborts its live request, and the provider never receives a finished body', async () => {
    const seen = fakeFetch(() => textResponse('must not be used'));
    startRecording(getTranscriber(OPENAI, OPENAI_VAULT));
    collect(0, 20);
    expect(seen).toHaveLength(1);
    await session.cancel();
    await seen[0]!.stopped;
    expect(seen[0]!.finished).toBe(false);
    expect(seen[0]!.aborted).toBe(true);
  });

  it('a connection that died without an error costs a wait, not the recording', async () => {
    const { transcribeRecording, LIVE_ANSWER_GRACE_MS } = await import('../transcription');
    const abort = mock();
    const transcribe = mock(async () => 'complete text');
    vi.useFakeTimers();
    try {
      const result = transcribeRecording({ id: 'azure-speech', capabilities: { maxDurationSeconds: null }, transcribe }, {
        audio: speechWav(), recognition: RECOGNITION, liveUpload: { write: () => true, finish: () => new Promise(() => {}), abort },
      });
      vi.advanceTimersByTime(LIVE_ANSWER_GRACE_MS - 1);
      await Promise.resolve();
      expect(transcribe).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(await result).toBe('complete text');
      expect(abort).toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('an empty complete answer does not throw away the live text that arrives after it', async () => {
    const { transcribeRecording, LIVE_ANSWER_GRACE_MS } = await import('../transcription');
    const live = deferred<string>();
    const asked = deferred<void>();
    vi.useFakeTimers();
    try {
      const result = transcribeRecording({
        id: 'azure-speech', capabilities: { maxDurationSeconds: null },
        transcribe: async () => { asked.resolve(); return ''; },
      }, { audio: speechWav(), recognition: RECOGNITION, liveUpload: { write: () => true, finish: () => live.promise, abort: () => live.reject(new Error('aborted')) } });
      vi.advanceTimersByTime(LIVE_ANSWER_GRACE_MS);
      await asked.promise;
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      live.resolve('live text');
      expect(await result).toBe('live text');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a backup upload rate limited by its own live request does not throw away the live text, however late it arrives', async () => {
    const { transcribeRecording, failureForHttpStatus: refusal, LIVE_ANSWER_GRACE_MS } = await import('../transcription');
    const live = deferred<string>();
    const asked = deferred<void>();
    vi.useFakeTimers();
    try {
      const result = transcribeRecording({
        id: 'azure-speech', capabilities: { maxDurationSeconds: null },
        transcribe: async () => { asked.resolve(); throw refusal(429); },
      }, { audio: speechWav(), recognition: RECOGNITION, liveUpload: { write: () => true, finish: () => live.promise, abort: () => live.reject(new Error('aborted')) } });
      vi.advanceTimersByTime(LIVE_ANSWER_GRACE_MS);
      await asked.promise;
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      vi.advanceTimersByTime(LIVE_ANSWER_GRACE_MS * 3);
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      live.resolve('live text');
      expect(await result).toBe('live text');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a backup upload that cannot connect does not throw away the live text that arrives after it', async () => {
    const { transcribeRecording, TranscriptionFailure, LIVE_ANSWER_GRACE_MS } = await import('../transcription');
    const live = deferred<string>();
    const asked = deferred<void>();
    vi.useFakeTimers();
    try {
      const result = transcribeRecording({
        id: 'azure-speech', capabilities: { maxDurationSeconds: null },
        transcribe: async () => { asked.resolve(); throw new TranscriptionFailure('network', 'unreachable'); },
      }, { audio: speechWav(), recognition: RECOGNITION, liveUpload: { write: () => true, finish: () => live.promise, abort: () => live.reject(new Error('aborted')) } });
      vi.advanceTimersByTime(LIVE_ANSWER_GRACE_MS);
      await asked.promise;
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
      live.resolve('live text');
      expect(await result).toBe('live text');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a provider that answers live uploads with nothing is not sent every recording twice', async () => {
    const { transcribeRecording, acceptsLiveUpload } = await import('../transcription');
    const live = { write: () => true, finish: async () => '', abort: () => {} };
    const transcriber: Transcriber = {
      id: 'sarvam', capabilities: { maxDurationSeconds: null }, acceptsCompressedAudio: true,
      startLiveUpload: () => live, transcribe: async () => 'complete text',
    };
    expect(acceptsLiveUpload(transcriber)).toBe(true);
    expect(await transcribeRecording(transcriber, { audio: speechWav(), recognition: RECOGNITION, liveUpload: live })).toBe('complete text');
    expect(acceptsLiveUpload(transcriber)).toBe(false);
  });

  it('an accidental tap, shorter than the hold minimum, opens no request', async () => {
    const seen = fakeFetch(() => textResponse('unused'));
    startRecording(getTranscriber(OPENAI, OPENAI_VAULT));
    collect(0, 10);
    expect(await session.end({ heldMs: 120 })).toBeNull();
    expect(seen).toHaveLength(0);
  });
});
