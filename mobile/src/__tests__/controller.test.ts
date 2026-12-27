import { describe, expect, test } from 'bun:test';
import { MobileController, RecordingInterruptedError, type Recorder } from '../controller';
import { defaultSettings, type MobileSettings } from '../settings';
import type { RecordingFormat } from '../providers';
import { chatReply } from './model-stream';

function recorder(permission = Promise.resolve(true)) {
  const calls = { starts: 0, stops: 0, discards: 0 };
  return {
    calls,
    port: {
      requestPermission: () => permission,
      start: async (_signal: AbortSignal, format: RecordingFormat) => { calls.starts++; return format; },
      stop: async (onClosed: () => void) => { calls.stops++; onClosed(); return new Blob(['RIFF-audio'], { type: 'audio/wav' }); },
      discard: async () => { calls.discards++; },
    } satisfies Recorder,
  };
}

function createController(native: Recorder, settings: MobileSettings = defaultSettings) {
  return new MobileController({ recorder: native, fetch,
    loadSettings: async () => settings,
    saveSettings: async value => value,
  });
}

function when(controller: MobileController, predicate: () => boolean): Promise<void> {
  if (predicate()) return Promise.resolve();
  return new Promise(resolve => {
    const unsubscribe = controller.subscribe(() => { if (predicate()) { unsubscribe(); resolve(); } });
  });
}

describe('mobile command lifecycle', () => {
  test('edited drafts survive cancelled and failed takes, and undo restores the exact prior text', async () => {
    const controller = new MobileController({
      recorder: recorder().port, fetch,
      loadSettings: async () => ({ ...defaultSettings, transcriptionSource: 'on-device' }),
      saveSettings: async value => value,
      transcribeOnDevice: async () => { throw new Error('No speech'); },
    });
    await controller.initialize();
    controller.editDraft('Edited line.\n');
    await controller.startRecording('dictation');
    controller.cancel();
    await when(controller, () => controller.getSnapshot().phase === 'idle');
    expect(controller.getSnapshot().draft).toBe('Edited line.\n');
    await controller.startRecording('dictation');
    await controller.stopRecording();
    expect(controller.getSnapshot().error).toBeTruthy();
    expect(controller.getSnapshot().draft).toBe('Edited line.\n');
    controller.showSystemDictation('Second line.');
    expect(controller.getSnapshot().draft).toBe('Edited line.\nSecond line.');
    controller.showSystemDictation('Third line.');
    expect(controller.getSnapshot().draft).toBe('Edited line.\nSecond line.\nThird line.');
    controller.editDraft(controller.getSnapshot().draftBeforeTake!);
    expect(controller.getSnapshot()).toMatchObject({ draft: 'Edited line.\nSecond line.', draftBeforeTake: null, status: 'Ready to record.' });
  });

  test('Control Center dictation stays local even when ordinary Dictation uses a remote endpoint', async () => {
    const native = recorder();
    let uploads = 0;
    const controller = new MobileController({
      recorder: native.port,
      fetch: Object.assign(async () => { uploads++; return Response.json({ text: 'Remote text' }); }, { preconnect: fetch.preconnect }),
      loadSettings: async () => ({ ...defaultSettings, transcriptionSource: 'endpoint', transcriptionProvider: 'sarvam' }),
      saveSettings: async value => value,
      transcribeOnDevice: async () => 'Local text',
    });
    await controller.initialize();
    await controller.startControlDictation();

    expect(controller.getSnapshot().phase).toBe('recording');
    expect(controller.recordingLimitSeconds()).toBeGreaterThan(28);
    await controller.stopRecording();
    expect(controller.getSnapshot()).toMatchObject({ transcript: 'Local text', draft: 'Local text' });
    expect(controller.getSnapshot().settings.transcriptionSource).toBe('endpoint');
    expect(uploads).toBe(0);
  });

  test('connects to the speech service while recording, and to the Agent model once speech ends, without sending audio or a key early', async () => {
    const requests: string[] = [];
    const native = recorder();
    const controller = new MobileController({
      recorder: native.port,
      fetch: Object.assign(async (input: string | URL | Request, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        requests.push(`${init?.method} ${new URL(String(input)).hostname} body=${init?.body != null} key=${headers.has('api-subscription-key') || headers.has('authorization')}`);
        return new Response('{}', { status: 404 });
      }, { preconnect: fetch.preconnect }),
      loadSettings: async () => ({ ...defaultSettings, transcriptionSource: 'endpoint', transcriptionProvider: 'sarvam', transcriptionKey: 'k', agentEnabled: true, agentKey: 'k' }),
      saveSettings: async value => value,
    });
    await controller.initialize();
    await controller.startRecording('agent');
    expect(requests).toEqual(['GET api.sarvam.ai body=false key=false']);
    await controller.stopRecording();
    expect(requests.slice(1, 3)).toEqual(['GET api.openai.com body=false key=false', 'POST api.sarvam.ai body=true key=true']);
  });

  test('a late Cancel after the take reaches the draft does not claim to discard it', async () => {
    const native = recorder();
    let release!: () => void;
    let controller!: MobileController;
    controller = new MobileController({
      recorder: { ...native.port, discard: () => controller.getSnapshot().draft ? new Promise<void>(resolve => { release = resolve; }) : Promise.resolve() },
      fetch,
      loadSettings: async () => ({ ...defaultSettings, transcriptionSource: 'on-device' }),
      saveSettings: async value => value,
      transcribeOnDevice: async () => 'Kept take.',
    });
    await controller.initialize();
    await controller.startRecording('dictation');
    const stopped = controller.stopRecording();
    await when(controller, () => controller.getSnapshot().draft === 'Kept take.');
    await when(controller, () => release !== undefined);
    expect(controller.getSnapshot().phase).toBe('finishing');
    controller.cancel();
    expect(controller.getSnapshot().status).not.toStartWith('Cancelling');
    release();
    await stopped;
    await when(controller, () => controller.getSnapshot().phase === 'idle');
    expect(controller.getSnapshot()).toMatchObject({ draft: 'Kept take.', status: 'Done.' });
  });

  test('an interruption detected at file closure discards partial audio without a cue or transcription', async () => {
    const native = recorder();
    let cues = 0;
    let decodes = 0;
    const controller = new MobileController({
      recorder: { ...native.port,
        stop: async () => { throw new RecordingInterruptedError(); },
        playCue: async () => { cues++; },
      },
      fetch,
      loadSettings: async () => ({ ...defaultSettings, transcriptionSource: 'on-device' }),
      saveSettings: async value => value,
      transcribeOnDevice: async () => { decodes++; return 'Partial audio.'; },
    });
    await controller.initialize();
    await controller.startRecording('dictation');
    await controller.stopRecording();
    expect(native.calls.discards).toBe(1);
    expect(cues).toBe(0);
    expect(decodes).toBe(0);
    expect(controller.getSnapshot().error).toContain('Recording was interrupted');
  });
  test('local dictation never uploads audio', async () => {
    const order: string[] = [];
    let selectedLanguage: string | undefined;
    let networkCalls = 0;
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() {
      networkCalls++;
      return Response.json({ text: 'Unexpected remote result.' });
    } });
    try {
      const native = recorder();
      const controller = new MobileController({ recorder: { ...native.port,
        requestPermission: async () => { order.push('permission'); return true; },
      },
        fetch,
        loadSettings: async () => ({ ...defaultSettings, transcriptionSource: 'on-device',
          language: 'en',
          allowInsecureHTTP: true, transcriptionEndpoint: `http://127.0.0.1:${server.port}/inference` }),
        saveSettings: async value => value,
        transcribeOnDevice: async (_signal, language) => { selectedLanguage = language; return '  Local speech.  '; },
      });
      await controller.initialize();
      await controller.startRecording('dictation');
      await controller.stopRecording();
      expect(order).toEqual(['permission']);
      expect(networkCalls).toBe(0);
      expect(selectedLanguage).toBe('en');
      expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', transcript: 'Local speech.', error: null });
      await controller.clearResults();
      expect(controller.getSnapshot().transcript).toBe('');
    } finally { await server.stop(true); }
  });

  test('cancelled native inference retains its recording until completion and ignores the late text', async () => {
    const result = Promise.withResolvers<string>();
    const entered = Promise.withResolvers<void>();
    let discarded = false;
    const native = recorder();
    const controller = new MobileController({ recorder: { ...native.port, discard: async () => { discarded = true; } }, fetch,
      loadSettings: async () => ({ ...defaultSettings, transcriptionSource: 'on-device' }),
      saveSettings: async value => value,
      transcribeOnDevice: async () => { entered.resolve(); return result.promise; },
    });
    await controller.initialize();
    await controller.startRecording('dictation');
    const pending = controller.stopRecording();
    await entered.promise;
    controller.cancel();
    await controller.startRecording('dictation');
    expect(native.calls.starts).toBe(1);
    expect(discarded).toBe(false);
    result.resolve('A cancelled transcript.');
    await pending;
    expect(discarded).toBe(true);
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', transcript: '', error: null });
  });

  test('a cancelled permission request cannot start a late recording or overlap a new one', async () => {
    const permission = Promise.withResolvers<boolean>();
    const native = recorder(permission.promise);
    const controller = createController(native.port);
    await controller.initialize();
    const pending = controller.startRecording('dictation');
    controller.cancel();
    await controller.startRecording('dictation');
    permission.resolve(true);
    await pending;
    expect(native.calls.starts).toBe(0);
    expect(controller.getSnapshot().phase).toBe('idle');
    await controller.startRecording('dictation');
    expect(controller.getSnapshot().phase).toBe('recording');
    expect(native.calls.starts).toBe(1);
    controller.cancel();
    await when(controller, () => controller.getSnapshot().phase === 'idle');
  });

  test('dictation works with Agent Mode disabled and a double stop sends audio only once', async () => {
    let uploads = 0;
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      await request.formData(); uploads++;
      return Response.json({ text: 'Hello from dictation.' });
    } });
    try {
      const native = recorder();
      const controller = createController(native.port, { ...defaultSettings, transcriptionProvider: 'custom-open-ai-compatible', agentProvider: 'openai-compatible', allowInsecureHTTP: true, transcriptionEndpoint: `http://127.0.0.1:${server.port}/inference` });
      await controller.initialize();
      await controller.startRecording('dictation');
      const finishing = controller.stopRecording();
      await controller.stopRecording();
      await expect(controller.saveSettings(defaultSettings)).rejects.toThrow('Wait for the current command');
      await finishing;
      expect(uploads).toBe(1);
      expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', transcript: 'Hello from dictation.', response: '', error: null });
    } finally { await server.stop(true); }
  });
  test('agent work releases audio before requesting the model and preserves a failed command for retry', async () => {
    let uploads = 0;
    let modelCalls = 0;
    const native = recorder();
    const cleanupBeforeModel: number[] = [];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      if (new URL(request.url).pathname === '/inference') { await request.formData(); uploads++; return Response.json({ text: 'Explain a rainbow.' }); }
      modelCalls++;
      cleanupBeforeModel.push(native.calls.discards);
      // A non-retryable status: the SDK retries 5xx itself before the run fails.
      if (modelCalls === 1) return new Response('private diagnostic', { status: 400 });
      return chatReply('Light refracts in water droplets.');
    } });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const controller = createController(native.port, { ...defaultSettings, transcriptionProvider: 'custom-open-ai-compatible', agentProvider: 'openai-compatible', allowInsecureHTTP: true, agentEnabled: true, transcriptionEndpoint: `${base}/inference`, agentEndpoint: `${base}/chat` });
      await controller.initialize();
      await controller.startRecording('agent');
      await controller.stopRecording();
      expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', transcript: 'Explain a rainbow.', response: '' });
      expect(controller.getSnapshot().error).toContain('400');
      expect(controller.getSnapshot().error).not.toContain('private diagnostic');
      controller.retryAgent();
      await when(controller, () => controller.getSnapshot().phase === 'idle');
      expect(controller.getSnapshot()).toMatchObject({ response: 'Light refracts in water droplets.', error: null });
      expect(uploads).toBe(1);
      expect(native.calls.starts).toBe(1);
      expect(modelCalls).toBe(2);
      expect(cleanupBeforeModel[0]).toBeGreaterThan(0);
    } finally { await server.stop(true); }
  });

  // The answer on screen is the conversation an Agent recording replies to; Clear is the way back to a fresh command.
  test('an agent recording replies to the answer on screen until it is cleared', async () => {
    const spoken = ['What is the weather?', 'Pune.', 'Tell me a joke.'];
    const bodies: string[] = [];
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, async fetch(request) {
      if (new URL(request.url).pathname === '/inference') { await request.formData(); return Response.json({ text: spoken.shift() }); }
      bodies.push(await request.text());
      return chatReply(bodies.length === 1 ? 'Which city?' : 'Done.');
    } });
    try {
      const base = `http://127.0.0.1:${server.port}`;
      const controller = createController(recorder().port, { ...defaultSettings, transcriptionProvider: 'custom-open-ai-compatible', agentProvider: 'openai-compatible', allowInsecureHTTP: true, agentEnabled: true, transcriptionEndpoint: `${base}/inference`, agentEndpoint: `${base}/chat` });
      await controller.initialize();
      const ask = async () => { await controller.startRecording('agent'); await controller.stopRecording(); };
      await ask();
      expect(controller.getSnapshot()).toMatchObject({ response: 'Which city?', canReply: true });
      await ask();
      expect(bodies[1]).toContain('Which city?');
      expect(controller.getSnapshot()).toMatchObject({ turns: [{ command: 'What is the weather?', response: 'Which city?' }], transcript: 'Pune.', response: 'Done.' });
      await controller.clearResults();
      expect(controller.getSnapshot()).toMatchObject({ canReply: false, turns: [] });
      await ask();
      expect(bodies[2]).not.toContain('Which city?');
      expect(bodies[2]).not.toContain('Pune.');
      controller.editDraft('Summarize my revised note.');
      controller.sendDraft();
      await when(controller, () => controller.getSnapshot().phase === 'idle');
      expect(bodies[3]).toContain('Summarize my revised note.');
      expect(bodies[3]).not.toContain('Tell me a joke.');
      expect(controller.getSnapshot().draft).toBe('Summarize my revised note.');
    } finally { await server.stop(true); }
  });

  test('unreadable saved settings cannot be silently overwritten or used to start recording', async () => {
    const native = recorder();
    let writes = 0;
    const controller = new MobileController({ recorder: native.port, fetch,
      loadSettings: async () => { throw new Error('SecureStore unavailable'); },
      saveSettings: async settings => { writes++; return settings; },
    });
    await controller.initialize();
    await controller.startRecording('dictation');
    await expect(controller.saveSettings(defaultSettings)).rejects.toThrow();
    expect(native.calls.starts).toBe(0);
    expect(writes).toBe(0);
    expect(controller.getSnapshot().error).toContain('saved settings are intact');
    await controller.resetSettings();
    expect(writes).toBe(1);
    expect(controller.getSnapshot()).toMatchObject({ phase: 'idle', settings: defaultSettings, error: null });
  });
});

test('Stop during interruption cleanup never sends the retained audio', async () => {
  const cleanup = Promise.withResolvers<void>();
  const native = recorder();
  const controller = createController({ ...native.port, discard: () => cleanup.promise });
  await controller.initialize();
  await controller.startRecording('dictation');
  controller.recordingInterrupted();
  await controller.stopRecording();
  expect(native.calls.stops).toBe(0);
  cleanup.resolve();
});

test('a Cancel during recording cleanup keeps the finished take and does not call it discarded', async () => {
  const cleanup = Promise.withResolvers<void>();
  const controller = new MobileController({
    recorder: { ...recorder().port, discard: () => cleanup.promise }, fetch,
    loadSettings: async () => ({ ...defaultSettings, transcriptionSource: 'on-device' }),
    saveSettings: async value => value,
    transcribeOnDevice: async () => 'Kept line.',
  });
  await controller.initialize();
  controller.editDraft('Edited.');
  await controller.startRecording('dictation');
  const stopped = controller.stopRecording();
  await when(controller, () => controller.getSnapshot().draft === 'Edited.\nKept line.');
  controller.cancel();
  cleanup.resolve();
  await stopped;
  await when(controller, () => controller.getSnapshot().phase === 'idle');
  expect(controller.getSnapshot()).toMatchObject({ draft: 'Edited.\nKept line.', status: 'Done.', error: null });
});

test('a provider that refuses a compressed recording makes the next recording WAV', async () => {
  const native = recorder();
  const formats: RecordingFormat[] = [];
  const uploadNames: string[] = [];
  const controller = new MobileController({
    recorder: { ...native.port, start: async (_signal, format) => { formats.push(format); return format; } },
    fetch: Object.assign(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = init?.body;
      const file = body instanceof FormData ? body.get('file') : null;
      if (file instanceof File) uploadNames.push(file.name);
      return new Response('unsupported container', { status: 415 });
    }, { preconnect: fetch.preconnect }),
    loadSettings: async () => ({ ...defaultSettings, transcriptionSource: 'endpoint', transcriptionProvider: 'sarvam', transcriptionKey: 'key', language: 'en' }),
    saveSettings: async value => value,
  });
  await controller.initialize();
  await controller.startRecording('dictation');
  await controller.stopRecording();
  expect(controller.getSnapshot().error).toContain('will be uncompressed');
  await controller.startRecording('dictation');
  await controller.stopRecording();
  expect(formats).toEqual(['m4a', 'wav']);
  expect(uploadNames).toEqual(['recording.m4a', 'recording.wav']);
});

test('a phone that cannot record M4A uploads its WAV fallback as WAV', async () => {
  const native = recorder();
  const requested: RecordingFormat[] = [];
  const uploadNames: string[] = [];
  const controller = new MobileController({
    recorder: { ...native.port, start: async (_signal, format) => { requested.push(format); return 'wav'; } },
    fetch: Object.assign(async (_url: string | URL | Request, init?: RequestInit) => {
      const file = init?.body instanceof FormData ? init.body.get('file') : null;
      if (file instanceof File) uploadNames.push(file.name);
      return Response.json({ text: 'heard' });
    }, { preconnect: fetch.preconnect }),
    loadSettings: async () => ({ ...defaultSettings, transcriptionSource: 'endpoint', transcriptionProvider: 'openai',
      transcriptionEndpoint: 'https://api.openai.com/v1/audio/transcriptions', transcriptionModel: 'gpt-4o-transcribe', transcriptionKey: 'key', language: 'en' }),
    saveSettings: async value => value,
  });
  await controller.initialize();
  await controller.startRecording('dictation');
  await controller.stopRecording();
  expect(requested).toEqual(['m4a']);
  expect(uploadNames).toEqual(['recording.wav']);
});
